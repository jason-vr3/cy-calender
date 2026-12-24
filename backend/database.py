import calendar
import datetime
import json
import os
import secrets
import sqlite3
from pathlib import Path
from typing import Optional

try:
    from zoneinfo import ZoneInfo
except ImportError:
    ZoneInfo = None

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("CHRONO_DATA_DIR", str(BASE_DIR / "data")))
DB_PATH = DATA_DIR / "chrono.db"

TZ_FALLBACK_OFFSETS = {
    "Asia/Shanghai": 8,
    "Asia/Singapore": 8,
    "Asia/Tokyo": 9,
    "Europe/London": 0,
    "America/New_York": -5,
    "America/Los_Angeles": -8,
    "UTC": 0,
}


def get_tz(tz_name: str) -> datetime.tzinfo:
    name = tz_name or "Asia/Shanghai"
    if ZoneInfo is not None:
        try:
            return ZoneInfo(name)
        except Exception:
            pass
    hours = TZ_FALLBACK_OFFSETS.get(name, 8)
    return datetime.timezone(datetime.timedelta(hours=hours))


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=20, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def _generate_vapid_keys() -> tuple[str, str]:
    """Auto-generate ECDSA P-256 VAPID keys in URL-safe base64 for Web Push."""
    try:
        import base64
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization

        priv = ec.generate_private_key(ec.SECP256R1())
        pub_bytes = priv.public_key().public_bytes(
            encoding=serialization.Encoding.X962,
            format=serialization.PublicFormat.UncompressedPoint,
        )
        priv_val = priv.private_numbers().private_value
        priv_bytes = priv_val.to_bytes(32, byteorder="big")
        pub_b64 = base64.urlsafe_b64encode(pub_bytes).rstrip(b"=").decode("ascii")
        priv_b64 = base64.urlsafe_b64encode(priv_bytes).rstrip(b"=").decode("ascii")
        return pub_b64, priv_b64
    except Exception:
        return "", ""


def init_db() -> None:
    conn = get_conn()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS system_config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                is_admin INTEGER NOT NULL DEFAULT 0,
                theme TEXT NOT NULL DEFAULT 'aurora',
                timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
                ics_token TEXT UNIQUE NOT NULL,
                notify_config TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS plans (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                date TEXT NOT NULL,
                time TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL,
                details TEXT NOT NULL DEFAULT '',
                cat TEXT NOT NULL DEFAULT 'work',
                remind TEXT NOT NULL DEFAULT '',
                repeat TEXT NOT NULL DEFAULT '',
                done INTEGER NOT NULL DEFAULT 0,
                next_remind_at INTEGER DEFAULT NULL,
                last_reminded_at INTEGER DEFAULT NULL,
                desktop_ack INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_plans_user_date ON plans(user_id, date);
            CREATE INDEX IF NOT EXISTS idx_plans_due ON plans(done, next_remind_at);

            CREATE TABLE IF NOT EXISTS notes (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                date TEXT NOT NULL,
                time_label TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_notes_user_date ON notes(user_id, date);

            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                endpoint TEXT NOT NULL,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(user_id, endpoint),
                FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )

        # Ensure initial system_config values
        cur = conn.execute("SELECT value FROM system_config WHERE key = 'jwt_secret'").fetchone()
        if not cur:
            conn.execute(
                "INSERT INTO system_config(key, value) VALUES ('jwt_secret', ?)",
                (secrets.token_hex(32),),
            )

        reg_cur = conn.execute("SELECT value FROM system_config WHERE key = 'allow_registration'").fetchone()
        if not reg_cur:
            conn.execute("INSERT INTO system_config(key, value) VALUES ('allow_registration', '1')")

        vapid_cur = conn.execute("SELECT value FROM system_config WHERE key = 'vapid_public_key'").fetchone()
        if not vapid_cur or not vapid_cur["value"]:
            pub_k, priv_k = _generate_vapid_keys()
            if pub_k and priv_k:
                conn.execute(
                    "INSERT OR REPLACE INTO system_config(key, value) VALUES ('vapid_public_key', ?)",
                    (pub_k,),
                )
                conn.execute(
                    "INSERT OR REPLACE INTO system_config(key, value) VALUES ('vapid_private_key', ?)",
                    (priv_k,),
                )

        conn.commit()
    finally:
        conn.close()


def get_config(conn: sqlite3.Connection, key: str, default: str = "") -> str:
    row = conn.execute("SELECT value FROM system_config WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default


def set_config(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT OR REPLACE INTO system_config(key, value) VALUES (?, ?)",
        (key, value),
    )


def compute_remind_epoch(date_str: str, time_str: str, remind_str: str, tz_name: str) -> Optional[int]:
    """Calculate exact UTC Unix timestamp for a plan's reminder."""
    if remind_str is None or str(remind_str).strip() == "":
        return None
    try:
        offset_minutes = int(str(remind_str).strip())
    except ValueError:
        # Backward compat with text labels if imported
        mapping = {"准点": 0, "准点提醒": 0, "提前5分": 5, "提前15分钟": 15, "提前15分": 15, "提前30分钟": 30, "提前1小时": 60}
        if remind_str in mapping:
            offset_minutes = mapping[remind_str]
        else:
            return None

    try:
        y, m, d = map(int, date_str.split("-"))
        if time_str and ":" in time_str:
            hh, mm = map(int, time_str.split(":")[:2])
        else:
            hh, mm = 9, 0  # Default 09:00 for all-day plans with reminder
        tz = get_tz(tz_name)
        dt = datetime.datetime(y, m, d, hh, mm, 0, tzinfo=tz)
        remind_dt = dt - datetime.timedelta(minutes=offset_minutes)
        return int(remind_dt.timestamp())
    except Exception:
        return None


def compute_next_repeat_date(date_str: str, repeat_rule: str) -> Optional[str]:
    if not repeat_rule:
        return None
    rule_map = {"每天": "daily", "工作日": "workday", "每周": "weekly", "每月": "monthly", "每年": "yearly"}
    rule = rule_map.get(repeat_rule, repeat_rule)
    try:
        y, m, d = map(int, date_str.split("-"))
        cur = datetime.date(y, m, d)
        if rule == "daily":
            nxt = cur + datetime.timedelta(days=1)
        elif rule == "workday":
            nxt = cur + datetime.timedelta(days=1)
            while nxt.weekday() >= 5:  # 5=Sat, 6=Sun
                nxt += datetime.timedelta(days=1)
        elif rule == "weekly":
            nxt = cur + datetime.timedelta(days=7)
        elif rule == "monthly":
            ny = y + (m // 12)
            nm = (m % 12) + 1
            max_d = calendar.monthrange(ny, nm)[1]
            nxt = datetime.date(ny, nm, min(d, max_d))
        elif rule == "yearly":
            ny = y + 1
            max_d = calendar.monthrange(ny, m)[1]
            nxt = datetime.date(ny, m, min(d, max_d))
        else:
            return None
        return nxt.strftime("%Y-%m-%d")
    except Exception:
        return None


def serialize_user(row: sqlite3.Row) -> dict:
    try:
        ncfg = json.loads(row["notify_config"] or "{}")
    except Exception:
        ncfg = {}
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "is_admin": bool(row["is_admin"]),
        "theme": row["theme"] or "aurora",
        "timezone": row["timezone"] or "Asia/Shanghai",
        "ics_token": row["ics_token"],
        "notify_config": ncfg,
    }


def serialize_plan(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "date": row["date"],
        "time": row["time"] or "",
        "title": row["title"],
        "details": row["details"] or "",
        "cat": row["cat"] or "work",
        "remind": row["remind"] if row["remind"] is not None else "",
        "repeat": row["repeat"] or "",
        "done": bool(row["done"]),
        "next_remind_at": row["next_remind_at"],
    }


def serialize_note(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "date": row["date"],
        "time_label": row["time_label"] or "",
        "content": row["content"],
        "pinned": bool(row["pinned"]),
    }
