import datetime
import logging
import secrets
import threading
import time
from .database import (
    compute_next_repeat_date,
    compute_remind_epoch,
    get_conn,
    serialize_plan,
)
from .notifier import CHANNELS, notification_config, send_channel

GRACE_WINDOW_SECONDS = 7200  # 2 hours max catch-up window
RETRY_DELAYS = (60, 300, 900)
logger = logging.getLogger(__name__)


def maybe_spawn_next_repeat(conn, plan_row, user_tz: str):
    """Spawn the next cycle occurrence for a repeating plan if not already present."""
    rep = plan_row["repeat"] or ""
    if not rep:
        return None
    next_date = compute_next_repeat_date(plan_row["date"], rep)
    if not next_date:
        return None

    dup = conn.execute(
        """
        SELECT id FROM plans
        WHERE user_id = ? AND date = ? AND time = ? AND title = ? AND repeat = ?
        """,
        (plan_row["user_id"], next_date, plan_row["time"], plan_row["title"], rep),
    ).fetchone()
    if dup:
        return None

    new_id = f"p_{int(time.time() * 1000)}_{secrets.token_hex(3)}"
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    next_rem = compute_remind_epoch(next_date, plan_row["time"], plan_row["remind"], user_tz)
    conn.execute(
        """
        INSERT INTO plans (
            id, user_id, date, time, title, details, cat, remind, repeat,
            done, next_remind_at, last_reminded_at, desktop_ack, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 1, ?, ?)
        """,
        (
            new_id,
            plan_row["user_id"],
            next_date,
            plan_row["time"],
            plan_row["title"],
            plan_row["details"],
            plan_row["cat"],
            plan_row["remind"],
            rep,
            next_rem,
            now_iso,
            now_iso,
        ),
    )
    created = conn.execute("SELECT * FROM plans WHERE id = ?", (new_id,)).fetchone()
    return serialize_plan(created) if created else None


def _enqueue(conn, plan, now):
    cfg = notification_config(plan)
    for channel in CHANNELS:
        if not cfg.get(f"{channel}_enabled"):
            continue
        targets = [0]
        if channel == "webpush":
            targets = [row["id"] for row in conn.execute(
                "SELECT id FROM push_subscriptions WHERE user_id=?", (plan["user_id"],)
            )]
        for target in targets:
            conn.execute(
                """INSERT OR IGNORE INTO notification_outbox
                   (plan_id,user_id,remind_at,channel,subscription_id,retry_at) VALUES (?,?,?,?,?,?)""",
                (plan["id"], plan["user_id"], plan["next_remind_at"], channel, target, now),
            )


def _drain_queue(conn, app_origin):
    jobs = conn.execute(
        "SELECT * FROM notification_outbox WHERE retry_at <= ? ORDER BY retry_at, id",
        (int(time.time()),),
    ).fetchall()
    for job in jobs:
        now = int(time.time())
        with conn:
            # Short lease allows a second server or a restart to recover abandoned jobs.
            claim = conn.execute(
                """UPDATE notification_outbox SET attempt=attempt+1, retry_at=?
                   WHERE id=? AND attempt=? AND retry_at<=?""",
                (now + 120, job["id"], job["attempt"], now),
            )
            if not claim.rowcount:
                continue
            plan = conn.execute(
                """SELECT p.*, u.notify_config FROM plans p JOIN users u ON u.id=p.user_id
                   WHERE p.id=? AND p.user_id=? AND p.next_remind_at=? AND p.done=0""",
                (job["plan_id"], job["user_id"], job["remind_at"]),
            ).fetchone()

        retry_at = None
        channel = job["channel"]
        cfg = notification_config(plan) if plan else {}
        if (cfg.get(f"{channel}_enabled") and job["attempt"] <= len(RETRY_DELAYS)
                and now - job["remind_at"] <= GRACE_WINDOW_SECONDS):
            try:
                send_channel(job["user_id"], cfg, serialize_plan(plan), app_origin, channel, job["subscription_id"])
            except Exception as exc:
                status = (getattr(exc, "code", None) or getattr(exc, "smtp_code", None)
                          or getattr(getattr(exc, "response", None), "status_code", None))
                if hasattr(exc, "smtp_code"):
                    transient = 400 <= status < 500
                else:
                    transient = status is None or status in (408, 425, 429) or status >= 500
                if transient and job["attempt"] < len(RETRY_DELAYS):
                    retry_at = int(time.time()) + RETRY_DELAYS[job["attempt"]]
                # Do not log URLs, push keys or user-provided plan details.
                logger.warning("Reminder %s failed (%s %s), attempt %s, retry=%s",
                               channel, type(exc).__name__, status, job["attempt"] + 1, retry_at)
        with conn:
            key = (job["id"], job["attempt"] + 1)
            if retry_at is None:
                conn.execute("DELETE FROM notification_outbox WHERE id=? AND attempt=?", key)
            else:
                conn.execute("UPDATE notification_outbox SET retry_at=? WHERE id=? AND attempt=?", (retry_at, *key))


def check_and_fire_due_reminders_sync(app_origin: str = "") -> int:
    now = int(time.time())
    conn = get_conn()
    fresh_count = 0
    try:
        # Commit the desktop event, recurrence and external jobs together.
        # Network calls only run after this write transaction has ended.
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            rows = conn.execute(
                """SELECT p.*, u.timezone, u.notify_config
                   FROM plans p JOIN users u ON u.id=p.user_id
                   WHERE p.done=0 AND p.next_remind_at <= ?
                     AND (p.last_reminded_at IS NULL OR p.last_reminded_at < p.next_remind_at)""",
                (now,),
            ).fetchall()
            for row in rows:
                fresh = now - row["next_remind_at"] <= GRACE_WINDOW_SECONDS
                conn.execute(
                    "UPDATE plans SET last_reminded_at=?, desktop_ack=? WHERE id=?",
                    (now, int(not fresh), row["id"]),
                )
                if row["repeat"]:
                    maybe_spawn_next_repeat(conn, row, row["timezone"] or "Asia/Shanghai")
                if fresh:
                    _enqueue(conn, row, now)
                    fresh_count += 1
        _drain_queue(conn, app_origin)
    finally:
        conn.close()
    return fresh_count


def start_background_scheduler(stop_event: threading.Event) -> threading.Thread:
    def _loop():
        while not stop_event.is_set():
            try:
                check_and_fire_due_reminders_sync()
            except Exception:
                logger.exception("Reminder scheduler failed")
            stop_event.wait(15.0)

    t = threading.Thread(target=_loop, name="ChronoReminderScheduler", daemon=True)
    t.start()
    return t
