"""
行历 Chrono — Zero-Dependency Pure Python 3.11+ Production Web & Reminder Server
Runs out-of-the-box on Windows, Linux VPS, NAS, and Docker without needing pip packages!
"""

import datetime
import json
import mimetypes
import os
import re
import secrets
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .auth import ApiError, authenticate_header, create_jwt, hash_password, verify_password
from .database import (
    BASE_DIR,
    TZ_FALLBACK_OFFSETS,
    compute_remind_epoch,
    get_config,
    get_conn,
    init_db,
    serialize_note,
    serialize_plan,
    serialize_user,
    set_config,
)
from .notifier import dispatch_notifications_sync
from .records import require_date, restore_backup, validate_note, validate_plan
from .scheduler import maybe_spawn_next_repeat, start_background_scheduler

FRONTEND_DIR = (BASE_DIR / "frontend").resolve()

MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}


def ics_text(value):
    value = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", value)
    return re.sub(r"\r\n?|\n", r"\\n", re.sub(r"([\\;,])", r"\\\1", value))


def ics_line(line):
    parts = []
    size = 0
    for char in line:
        width = len(char.encode("utf-8"))
        if size + width > 75:
            parts.append("\r\n ")
            size = 1
        parts.append(char)
        size += width
    return "".join(parts)


def calendar_feed(user, plans):
    utc = datetime.timezone.utc
    lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Chrono Glass Calendar//CN",
        "CALSCALE:GREGORIAN", "X-WR-CALNAME:行历 - " + ics_text(user["display_name"]),
    ]
    for plan in plans:
        try:
            updated = datetime.datetime.fromisoformat(plan["updated_at"])
            if updated.tzinfo is None:
                updated = updated.replace(tzinfo=utc)
        except ValueError:
            updated = datetime.datetime.now(utc)
        lines.extend(["BEGIN:VEVENT", "UID:" + ics_text(plan["id"]) + "@chrono.local",
                      "DTSTAMP:" + updated.astimezone(utc).strftime("%Y%m%dT%H%M%SZ")])
        epoch = compute_remind_epoch(plan["date"], plan["time"], "0", user["timezone"]) if plan["time"] else None
        if epoch is None:
            lines.append("DTSTART;VALUE=DATE:" + plan["date"].replace("-", ""))
        else:
            lines.append("DTSTART:" + datetime.datetime.fromtimestamp(epoch, utc).strftime("%Y%m%dT%H%M%SZ"))
        lines.append("SUMMARY:" + ("[已完成] " if plan["done"] else "") + ics_text(plan["title"]))
        if plan["details"]:
            lines.append("DESCRIPTION:" + ics_text(plan["details"]))
        lines.append("END:VEVENT")
    lines.extend(["END:VCALENDAR", ""])
    return "\r\n".join(map(ics_line, lines)).encode("utf-8")


class ChronoRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        # Quiet clean logging
        if os.environ.get("CHRONO_VERBOSE") == "1":
            super().log_message(format, *args)

    def _send_bytes(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Cache-Control", "private, no-store" if self.path.startswith("/api/ics/") else "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, data: dict, status: int = 200) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self._send_bytes(status, "application/json; charset=utf-8", raw)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        try:
            body = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError):
            raise ApiError(400, "无效的 JSON 数据") from None
        if not isinstance(body, dict):
            raise ApiError(400, "请求数据必须是 JSON 对象")
        return body

    def _origin(self) -> str:
        proto = self.headers.get("X-Forwarded-Proto", "http")
        host = self.headers.get("Host", "127.0.0.1:8765")
        return f"{proto}://{host}"

    def _require_user(self):
        return authenticate_header(self.headers.get("Authorization", ""))

    def _require_admin(self):
        u = self._require_user()
        if not u["is_admin"]:
            raise ApiError(403, "需要管理员权限")
        return u

    def do_OPTIONS(self) -> None:
        self._send_json({"ok": True})

    def do_GET(self) -> None:
        self._dispatch("GET")

    def do_HEAD(self) -> None:
        if self.path.startswith("/api/ics/"):
            self._dispatch("GET")
        else:
            self.send_error(405)

    def do_POST(self) -> None:
        self._dispatch("POST")

    def do_PUT(self) -> None:
        self._dispatch("PUT")

    def do_DELETE(self) -> None:
        self._dispatch("DELETE")

    def _serve_static(self, url_path: str) -> None:
        rel = url_path.lstrip("/") or "index.html"
        target = (FRONTEND_DIR / rel).resolve()
        if not str(target).startswith(str(FRONTEND_DIR)) or not target.is_file():
            target = FRONTEND_DIR / "index.html"
        if not target.is_file():
            self._send_bytes(404, "text/plain; charset=utf-8", b"Not Found")
            return
        ext = target.suffix.lower()
        ctype = MIME_OVERRIDES.get(ext) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        self._send_bytes(200, ctype, target.read_bytes())

    def _dispatch(self, method: str) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if not path.startswith("/api/"):
            if method == "GET":
                self._serve_static(path)
            else:
                self._send_json({"detail": "Method not allowed"}, 405)
            return

        try:
            self._handle_api(method, path)
        except ApiError as err:
            self._send_json({"detail": err.detail}, err.status_code)
        except Exception as ex:
            self._send_json({"detail": str(ex) or "服务器内部错误"}, 500)

    def _handle_api(self, method: str, path: str) -> None:
        # 1. Health
        if path == "/api/health" and method == "GET":
            self._send_json({"ok": True, "engine": "python-stdlib-sqlite", "timestamp": int(time.time())})
            return

        # 2. Auth Status
        if path == "/api/auth/status" and method == "GET":
            conn = get_conn()
            try:
                cnt = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
                allow = get_config(conn, "allow_registration", "1") == "1"
                self._send_json({"has_users": cnt > 0, "allow_registration": True if cnt == 0 else allow})
            finally:
                conn.close()
            return

        # 3. Register
        if path == "/api/auth/register" and method == "POST":
            body = self._read_json()
            username = (body.get("username") or "").strip().lower()
            password = body.get("password") or ""
            if len(username) < 2 or len(password) < 6:
                raise ApiError(400, "用户名至少 2 位，密码至少 6 位")

            password_hash = hash_password(password)
            conn = get_conn()
            try:
                # Serialize the first-user check, insert and registration switch.
                conn.execute("BEGIN IMMEDIATE")
                cnt = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()["c"]
                allow = get_config(conn, "allow_registration", "1") == "1"
                if cnt > 0 and not allow:
                    raise ApiError(403, "当前已关闭公开注册，请联系管理员创建账号")
                if conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone():
                    raise ApiError(400, "该用户名已被使用")

                is_first_admin = 1 if cnt == 0 else 0
                now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
                disp = (body.get("display_name") or body.get("username") or username).strip()
                cur = conn.execute(
                    """
                    INSERT INTO users (
                        username, display_name, password_hash, is_admin, theme,
                        timezone, ics_token, notify_config, created_at
                    ) VALUES (?, ?, ?, ?, 'aurora', 'Asia/Shanghai', ?, '{"desktop_enabled":true,"sound_enabled":true}', ?)
                    """,
                    (username, disp, password_hash, is_first_admin, secrets.token_hex(16), now_iso),
                )
                uid = cur.lastrowid
                if is_first_admin:
                    set_config(conn, "allow_registration", "0")
                conn.commit()
                secret = get_config(conn, "jwt_secret")
                user_row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                self._send_json({"token": create_jwt(uid, username, secret), "user": serialize_user(user_row)})
            finally:
                conn.close()
            return

        # 4. Login
        if path == "/api/auth/login" and method == "POST":
            body = self._read_json()
            username = (body.get("username") or "").strip().lower()
            password = body.get("password") or ""
            conn = get_conn()
            try:
                row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
                if not row or not verify_password(password, row["password_hash"]):
                    raise ApiError(401, "用户名或密码不正确")
                secret = get_config(conn, "jwt_secret")
                self._send_json({"token": create_jwt(row["id"], username, secret), "user": serialize_user(row)})
            finally:
                conn.close()
            return

        # 5. Public .ics Feed
        ics_m = re.match(r"^/api/ics/([a-fA-F0-9]+)\.ics$", path)
        if ics_m and method == "GET":
            conn = get_conn()
            try:
                u = conn.execute("SELECT * FROM users WHERE ics_token = ?", (ics_m.group(1),)).fetchone()
                if not u:
                    raise ApiError(404, "Invalid ICS link")
                plans = conn.execute("SELECT * FROM plans WHERE user_id = ?", (u["id"],)).fetchall()
            finally:
                conn.close()

            self._send_bytes(200, "text/calendar; charset=utf-8", calendar_feed(u, plans))
            return

        # Authenticated Endpoints Below
        user = self._require_user()

        if path == "/api/holiday-feed" and method == "GET":
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            region = query.get("region", [""])[0]
            year = query.get("year", [""])[0]
            if region not in ("CN", "HK") or not re.fullmatch("[0-9]{4}", year) or not 2023 <= int(year) <= datetime.date.today().year + 1:
                raise ApiError(400, "假期地区或年份无效")
            url = (f"https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/{year}.json"
                   if region == "CN" else "https://www.1823.gov.hk/common/ical/sc.json")
            try:
                with urllib.request.urlopen(url, timeout=6) as response:
                    data = json.loads(response.read(256 * 1024))
            except (OSError, ValueError):
                raise ApiError(503, "暂未取得全年公告")
            self._send_json(data)
            return

        if path == "/api/settings/holidays" and method == "PUT":
            mask = self._read_json().get("mask")
            if type(mask) is not int or not 0 <= mask <= 31:
                raise ApiError(400, "假期选项无效")
            conn = get_conn()
            try:
                set_config(conn, f"holidays:{user['id']}", str(mask))
                conn.commit()
            finally:
                conn.close()
            self._send_json({"mask": mask})
            return

        if path == "/api/todo-count" and method == "GET":
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            date = require_date(query.get("date", [""])[0])
            conn = get_conn()
            try:
                count = conn.execute("SELECT count(*) FROM plans WHERE user_id=? AND date=? AND done=0",
                                     (user["id"], date)).fetchone()[0]
                self._send_json({"count": count})
            finally:
                conn.close()
            return

        if path in ("/api/bootstrap", "/api/calendar/export") and method == "GET":
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query, keep_blank_values=True)
            where = "WHERE user_id = ?"
            params = [user["id"]]
            exporting = path == "/api/calendar/export"
            lists = query.get("lists", [""])[0] if exporting else "both"
            if lists not in ("plans", "notes", "both"):
                raise ApiError(400, "导出内容无效")
            result = {} if exporting else {"user": serialize_user(user)}
            if "from" in query or "to" in query:
                start = require_date(query.get("from", [None])[0])
                end = require_date(query.get("to", [None])[0])
                if start > end:
                    raise ApiError(400, "起始日期不得晚于结束日期")
                where += " AND date BETWEEN ? AND ?"
                params.extend([start, end])
                result["range"] = {"from": start, "to": end}
            conn = get_conn()
            try:
                conn.execute("BEGIN")
                if not exporting and "preferences" in query:
                    result["edition"] = ("Windows 单机版 v1.0" if os.environ.get("CHRONO_EDITION") == "windows"
                                         else "NAS / 服务器版 v2.0")
                    result["user"]["holiday_mask"] = int(get_config(conn, f"holidays:{user['id']}", "25"))
                plans = [] if lists == "notes" else conn.execute(f"SELECT * FROM plans {where} ORDER BY date, time", params)
                result["plans"] = [serialize_plan(r) for r in plans]
                notes = [] if lists == "plans" else conn.execute(f"SELECT * FROM notes {where} ORDER BY created_at DESC", params)
                result["notes"] = [serialize_note(r) for r in notes]
                self._send_json(result)
            finally:
                conn.close()
            return

        if path == "/api/activity" and method == "GET":
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            year = query.get("year", [""])[0]
            if not re.fullmatch(r"[0-9]{4}", year) or year == "0000":
                raise ApiError(400, "无效年份")
            conn = get_conn()
            try:
                rows = conn.execute(
                    """SELECT date FROM plans WHERE user_id=?1 AND date BETWEEN ?2 AND ?3
                       UNION SELECT date FROM notes WHERE user_id=?1 AND date BETWEEN ?2 AND ?3
                       ORDER BY date""", (user["id"], f"{year}-01-01", f"{year}-12-31"),
                )
                self._send_json({"dates": [row["date"] for row in rows]})
            finally:
                conn.close()
            return

        if path == "/api/search" and method == "GET":
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            needle = query.get("q", [""])[0].strip()
            scope = query.get("scope", ["all"])[0]
            if scope not in ("all", "plan", "todo", "note"):
                raise ApiError(400, "无效搜索范围")
            conn = get_conn()
            try:
                rows = conn.execute(
                    """SELECT date, title, time, done, 'plan' AS type FROM plans
                       WHERE user_id=?2 AND ?3 <> 'note' AND (?3 <> 'todo' OR done=0)
                         AND (instr(lower(title),lower(?1)) OR instr(lower(details),lower(?1)) OR instr(date,?1))
                       UNION ALL
                       SELECT date, substr(content,1,instr(content || char(10),char(10))-1), '', 0, 'note'
                       FROM notes WHERE user_id=?2 AND ?3 IN ('note','all')
                         AND (instr(lower(content),lower(?1)) OR instr(date,?1))
                       ORDER BY date DESC LIMIT 30""", (needle, user["id"], scope),
                )
                self._send_json({"results": [dict(row) | {"done": bool(row["done"])} for row in rows]})
            finally:
                conn.close()
            return

        if path == "/api/auth/theme" and method == "PUT":
            body = self._read_json()
            theme = body.get("theme", "")
            if theme not in ("aurora", "alpine", "titanium"):
                raise ApiError(400, "无效主题")
            conn = get_conn()
            try:
                conn.execute("UPDATE users SET theme = ? WHERE id = ?", (theme, user["id"]))
                conn.commit()
                self._send_json({"ok": True, "theme": theme})
            finally:
                conn.close()
            return

        if path == "/api/auth/profile" and method == "PUT":
            body = self._read_json()
            disp = (body.get("display_name") or user["display_name"]).strip() or user["display_name"]
            tz = (body.get("timezone") or user["timezone"]).strip() or "Asia/Shanghai"
            if tz not in TZ_FALLBACK_OFFSETS:
                raise ApiError(400, "无效时区")
            new_pwd = body.get("new_password") or ""
            conn = get_conn()
            try:
                if new_pwd:
                    if len(new_pwd) < 6:
                        raise ApiError(400, "新密码至少需要 6 位")
                    conn.execute(
                        "UPDATE users SET display_name = ?, timezone = ?, password_hash = ? WHERE id = ?",
                        (disp, tz, hash_password(new_pwd), user["id"]),
                    )
                else:
                    conn.execute("UPDATE users SET display_name = ?, timezone = ? WHERE id = ?", (disp, tz, user["id"]))
                if tz != user["timezone"]:
                    pending = conn.execute(
                        """SELECT id, date, time, remind, next_remind_at FROM plans WHERE user_id=? AND done=0
                           AND last_reminded_at IS NULL AND next_remind_at IS NOT NULL AND remind<>''""",
                        (user["id"],),
                    ).fetchall()
                    for p in pending:
                        previous = compute_remind_epoch(p["date"], p["time"], p["remind"], user["timezone"])
                        if previous != p["next_remind_at"]:
                            continue  # Preserve imported overrides and explicit snoozes.
                        nxt = compute_remind_epoch(p["date"], p["time"], p["remind"], tz)
                        conn.execute("UPDATE plans SET next_remind_at = ? WHERE id = ?", (nxt, p["id"]))
                conn.commit()
                updated = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
                self._send_json({"user": serialize_user(updated)})
            finally:
                conn.close()
            return

        # Plans CRUD
        if path == "/api/plans" and method == "POST":
            body = self._read_json()
            rem_val = validate_plan(body)
            title = body["title"].strip()
            pid = f"p_{int(time.time() * 1000)}_{secrets.token_hex(3)}"
            now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
            nxt = compute_remind_epoch(body["date"], body.get("time") or "", rem_val, user["timezone"])
            conn = get_conn()
            try:
                conn.execute(
                    """
                    INSERT INTO plans (
                        id, user_id, date, time, title, details, cat, remind, repeat,
                        done, next_remind_at, last_reminded_at, desktop_ack, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 1, ?, ?)
                    """,
                    (pid, user["id"], body["date"], body.get("time") or "", title, body.get("details") or "", body.get("cat") or "work", rem_val, body.get("repeat") or "", nxt, now_iso, now_iso),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM plans WHERE id = ?", (pid,)).fetchone()
                self._send_json({"plan": serialize_plan(row)})
            finally:
                conn.close()
            return

        plan_m = re.match(r"^/api/plans/([^/]+)(?:/(toggle|snooze|push-now))?$", path)
        if plan_m:
            pid = urllib.parse.unquote(plan_m.group(1))
            act = plan_m.group(2) or ""

            if not act and method == "PUT":
                body = self._read_json()
                rem_val = validate_plan(body)
                nxt = compute_remind_epoch(body["date"], body.get("time") or "", rem_val, user["timezone"])
                now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
                conn = get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE plans SET date=?1, time=?2, title=?3, details=?4, cat=?5, remind=?6, repeat=?7,
                        next_remind_at=CASE WHEN date<>?1 OR time<>?2 OR remind<>?6 THEN ?8 ELSE next_remind_at END,
                        last_reminded_at=CASE WHEN date<>?1 OR time<>?2 OR remind<>?6 THEN NULL ELSE last_reminded_at END,
                        desktop_ack=CASE WHEN date<>?1 OR time<>?2 OR remind<>?6 THEN 1 ELSE desktop_ack END,
                        updated_at=?9 WHERE id=?10 AND user_id=?11
                        """,
                        (body["date"], body.get("time") or "", (body.get("title") or "").strip(), body.get("details") or "", body.get("cat") or "work", rem_val, body.get("repeat") or "", nxt, now_iso, pid, user["id"]),
                    )
                    conn.commit()
                    row = conn.execute("SELECT * FROM plans WHERE id = ? AND user_id = ?", (pid, user["id"])).fetchone()
                    if not row:
                        raise ApiError(404, "计划不存在")
                    self._send_json({"plan": serialize_plan(row)})
                finally:
                    conn.close()
                return

            if not act and method == "DELETE":
                conn = get_conn()
                try:
                    conn.execute("DELETE FROM plans WHERE id = ? AND user_id = ?", (pid, user["id"]))
                    conn.commit()
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

            if act == "toggle" and method == "POST":
                conn = get_conn()
                try:
                    conn.execute("BEGIN IMMEDIATE")
                    row = conn.execute("SELECT * FROM plans WHERE id = ? AND user_id = ?", (pid, user["id"])).fetchone()
                    if not row:
                        raise ApiError(404, "计划不存在")
                    new_done = 0 if row["done"] else 1
                    conn.execute("UPDATE plans SET done = ?, desktop_ack = 1, updated_at = ? WHERE id = ?", (new_done, datetime.datetime.now(datetime.timezone.utc).isoformat(), pid))
                    updated = conn.execute("SELECT * FROM plans WHERE id = ?", (pid,)).fetchone()
                    spawned = maybe_spawn_next_repeat(conn, updated, user["timezone"]) if (new_done == 1 and updated["repeat"]) else None
                    conn.commit()
                    self._send_json({"plan": serialize_plan(updated), "spawned_plan": spawned})
                finally:
                    conn.close()
                return

            if act == "snooze" and method == "POST":
                body = self._read_json()
                mins = max(1, min(int(body.get("minutes") or 10), 1440))
                until = int(time.time()) + mins * 60
                conn = get_conn()
                try:
                    conn.execute("UPDATE plans SET next_remind_at = ?, desktop_ack = 1 WHERE id = ? AND user_id = ?", (until, pid, user["id"]))
                    conn.commit()
                    self._send_json({"ok": True, "next_remind_at": until})
                finally:
                    conn.close()
                return

            if act == "push-now" and method == "POST":
                conn = get_conn()
                try:
                    row = conn.execute("SELECT * FROM plans WHERE id = ? AND user_id = ?", (pid, user["id"])).fetchone()
                    if not row:
                        raise ApiError(404, "计划不存在")
                    p_dict = serialize_plan(row)
                finally:
                    conn.close()
                sent = dispatch_notifications_sync(user, p_dict, app_origin=self._origin(), channel_filter="all")
                self._send_json({"ok": True, "sent_channels": sent})
                return

        # Notes CRUD
        if path == "/api/notes" and method == "POST":
            body = self._read_json()
            validate_note(body)
            content = body["content"].strip()
            nid = f"n_{int(time.time() * 1000)}_{secrets.token_hex(3)}"
            now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
            conn = get_conn()
            try:
                conn.execute(
                    "INSERT INTO notes (id, user_id, date, time_label, content, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (nid, user["id"], body["date"], body.get("time_label") or "", content, int(bool(body.get("pinned"))), now_iso, now_iso),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM notes WHERE id = ?", (nid,)).fetchone()
                self._send_json({"note": serialize_note(row)})
            finally:
                conn.close()
            return

        note_m = re.match(r"^/api/notes/([^/]+)$", path)
        if note_m:
            nid = urllib.parse.unquote(note_m.group(1))
            if method == "PUT":
                body = self._read_json()
                validate_note(body)
                conn = get_conn()
                try:
                    conn.execute(
                        "UPDATE notes SET content = ?, date = ?, updated_at = ? WHERE id = ? AND user_id = ?",
                        ((body.get("content") or "").strip(), body["date"], datetime.datetime.now(datetime.timezone.utc).isoformat(), nid, user["id"]),
                    )
                    conn.commit()
                    row = conn.execute("SELECT * FROM notes WHERE id = ? AND user_id = ?", (nid, user["id"])).fetchone()
                    if not row:
                        raise ApiError(404, "随手记不存在")
                    self._send_json({"note": serialize_note(row)})
                finally:
                    conn.close()
                return
            if method == "DELETE":
                conn = get_conn()
                try:
                    conn.execute("DELETE FROM notes WHERE id = ? AND user_id = ?", (nid, user["id"]))
                    conn.commit()
                    self._send_json({"ok": True})
                finally:
                    conn.close()
                return

        # Reminders Poll & Ack
        if path == "/api/reminders/poll" and method == "GET":
            conn = get_conn()
            try:
                rows = conn.execute(
                    "SELECT * FROM plans WHERE user_id = ? AND done = 0 AND desktop_ack = 0 ORDER BY next_remind_at ASC LIMIT 100",
                    (user["id"],),
                ).fetchall()
                self._send_json({"due": [serialize_plan(r) for r in rows]})
            finally:
                conn.close()
            return

        if path == "/api/reminders/ack" and method == "POST":
            body = self._read_json()
            ids = body.get("ids")
            if not isinstance(ids, list) or not all(isinstance(key, str) for key in ids):
                raise ApiError(400, "提醒列表无效")
            conn = get_conn()
            try:
                conn.executemany(
                    "UPDATE plans SET desktop_ack=1 WHERE id=? AND user_id=? AND desktop_ack=0",
                    ((pid, user["id"]) for pid in ids),
                )
                conn.commit()
                self._send_json({"ok": True})
            finally:
                conn.close()
            return

        # Notification Settings & Test
        if path == "/api/settings/notifications" and method == "PUT":
            body = self._read_json()
            cfg = body.get("notify_config") or {}
            conn = get_conn()
            try:
                conn.execute("UPDATE users SET notify_config = ? WHERE id = ?", (json.dumps(cfg, ensure_ascii=False), user["id"]))
                conn.commit()
                self._send_json({"ok": True, "notify_config": cfg})
            finally:
                conn.close()
            return

        if path == "/api/settings/notifications/test" and method == "POST":
            body = self._read_json()
            fresh = dict(user)
            if "notify_config" in body:
                if not isinstance(body["notify_config"], dict):
                    raise ApiError(400, "无效的提醒设置")
                fresh["notify_config"] = json.dumps(body["notify_config"], ensure_ascii=False)
            sample = {
                "id": "test_push",
                "date": datetime.date.today().strftime("%Y-%m-%d"),
                "time": datetime.datetime.now().strftime("%H:%M"),
                "title": "行历多端联动测试提醒（配置成功！）",
                "details": "当工作计划到达设定时间，后台服务将自动推送至您的手机与桌面。",
            }
            sent = dispatch_notifications_sync(fresh, sample, app_origin=self._origin(), channel_filter=body.get("channel") or "all")
            if not sent:
                raise ApiError(400, "未能发出推送，请检查对应渠道开关及 Key/Webhook 是否填写正确")
            self._send_json({"ok": True, "message": f"测试推送已发出：{', '.join(sent)}"})
            return

        # Web Push VAPID
        if path == "/api/push/vapid-public-key" and method == "GET":
            conn = get_conn()
            try:
                self._send_json({"publicKey": get_config(conn, "vapid_public_key", "")})
            finally:
                conn.close()
            return

        if path == "/api/push/subscribe" and method == "POST":
            sub = self._read_json()
            keys = sub.get("keys") or {}
            if not sub.get("endpoint") or not keys.get("p256dh") or not keys.get("auth"):
                raise ApiError(400, "无效的订阅数据")
            conn = get_conn()
            try:
                conn.execute(
                    "INSERT OR REPLACE INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)",
                    (user["id"], sub["endpoint"], keys["p256dh"], keys["auth"], datetime.datetime.now(datetime.timezone.utc).isoformat()),
                )
                conn.commit()
                self._send_json({"ok": True})
            finally:
                conn.close()
            return

        # Backup Export & Import
        if path == "/api/backup/export" and method == "GET":
            conn = get_conn()
            try:
                conn.execute("BEGIN")
                plans = conn.execute("SELECT * FROM plans WHERE user_id = ?", (user["id"],))
                notes = conn.execute("SELECT * FROM notes WHERE user_id = ?", (user["id"],))
                self._send_json({
                    "version": "chrono-1.1",
                    "timezone": user["timezone"],
                    "exported_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    "plans": [serialize_plan(p) | {
                        "last_reminded_at": p["last_reminded_at"], "desktop_ack": p["desktop_ack"],
                        "created_at": p["created_at"], "updated_at": p["updated_at"],
                    } for p in plans],
                    "notes": [serialize_note(n) | {
                        "created_at": n["created_at"], "updated_at": n["updated_at"],
                    } for n in notes],
                })
            finally:
                conn.close()
            return

        if path == "/api/backup/import" and method == "POST":
            payload = self._read_json()
            conn = get_conn()
            try:
                self._send_json(restore_backup(conn, user, payload))
            finally:
                conn.close()
            return

        # Admin Routes
        if path == "/api/admin/users" and method == "GET":
            self._require_admin()
            conn = get_conn()
            try:
                rows = conn.execute("SELECT id, username, display_name, is_admin, created_at FROM users ORDER BY id ASC").fetchall()
                allow = get_config(conn, "allow_registration", "0") == "1"
                self._send_json({"allow_registration": allow, "users": [dict(r) for r in rows]})
            finally:
                conn.close()
            return

        if path == "/api/admin/registration" and method == "PUT":
            self._require_admin()
            body = self._read_json()
            allow = bool(body.get("allow_registration"))
            conn = get_conn()
            try:
                set_config(conn, "allow_registration", "1" if allow else "0")
                conn.commit()
                self._send_json({"ok": True, "allow_registration": allow})
            finally:
                conn.close()
            return

        if path == "/api/admin/users" and method == "POST":
            self._require_admin()
            body = self._read_json()
            u = (body.get("username") or "").strip().lower()
            pwd = body.get("password") or ""
            if len(u) < 2 or len(pwd) < 6:
                raise ApiError(400, "用户名至少 2 位，密码至少 6 位")
            conn = get_conn()
            try:
                if conn.execute("SELECT id FROM users WHERE username = ?", (u,)).fetchone():
                    raise ApiError(400, "用户名已存在")
                conn.execute(
                    """
                    INSERT INTO users (
                        username, display_name, password_hash, is_admin, theme,
                        timezone, ics_token, notify_config, created_at
                    ) VALUES (?, ?, ?, 0, 'aurora', 'Asia/Shanghai', ?, '{"desktop_enabled":true,"sound_enabled":true}', ?)
                    """,
                    (u, (body.get("display_name") or u).strip(), hash_password(pwd), secrets.token_hex(16), datetime.datetime.now(datetime.timezone.utc).isoformat()),
                )
                conn.commit()
                self._send_json({"ok": True})
            finally:
                conn.close()
            return

        del_u = re.match(r"^/api/admin/users/(\d+)$", path)
        if del_u and method == "DELETE":
            admin = self._require_admin()
            uid = int(del_u.group(1))
            if uid == admin["id"]:
                raise ApiError(400, "不能删除当前管理员自身账号")
            conn = get_conn()
            try:
                conn.execute("DELETE FROM system_config WHERE key = ?", (f"holidays:{uid}",))
                conn.execute("DELETE FROM users WHERE id = ?", (uid,))
                conn.commit()
                self._send_json({"ok": True})
            finally:
                conn.close()
            return

        raise ApiError(404, "API 路由不存在")


def run_server(host: str = "0.0.0.0", port: int = 8765) -> None:
    init_db()
    stop_event = threading.Event()
    start_background_scheduler(stop_event)
    server = ThreadingHTTPServer((host, port), ChronoRequestHandler)
    print(f"[行历 Chrono] 服务已启动: http://127.0.0.1:{port} (监听 {host}:{port})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_event.set()
        server.server_close()


if __name__ == "__main__":
    host_env = os.environ.get("CHRONO_HOST", "0.0.0.0")
    port_env = int(os.environ.get("CHRONO_PORT", "8765"))
    run_server(host=host_env, port=port_env)
