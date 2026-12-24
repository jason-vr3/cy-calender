import datetime
import secrets
import threading
import time
from .database import (
    compute_next_repeat_date,
    compute_remind_epoch,
    get_conn,
    serialize_plan,
)
from .notifier import dispatch_notifications_sync

GRACE_WINDOW_SECONDS = 7200  # 2 hours max catch-up window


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
    conn.commit()
    created = conn.execute("SELECT * FROM plans WHERE id = ?", (new_id,)).fetchone()
    return serialize_plan(created) if created else None


def check_and_fire_due_reminders_sync(app_origin: str = "") -> int:
    now_ts = int(time.time())
    conn = get_conn()
    due_items = []
    try:
        rows = conn.execute(
            """
            SELECT p.*, u.timezone, u.notify_config
            FROM plans p
            JOIN users u ON u.id = p.user_id
            WHERE p.done = 0
              AND p.next_remind_at IS NOT NULL
              AND p.next_remind_at <= ?
              AND (p.last_reminded_at IS NULL OR p.last_reminded_at < p.next_remind_at)
            """,
            (now_ts,),
        ).fetchall()

        for row in rows:
            age = now_ts - int(row["next_remind_at"])
            is_fresh = age <= GRACE_WINDOW_SECONDS
            conn.execute(
                "UPDATE plans SET last_reminded_at = ?, desktop_ack = ? WHERE id = ?",
                (now_ts, 0 if is_fresh else 1, row["id"]),
            )
            conn.commit()

            if row["repeat"]:
                maybe_spawn_next_repeat(conn, row, row["timezone"] or "Asia/Shanghai")

            if is_fresh:
                user_row = conn.execute("SELECT * FROM users WHERE id = ?", (row["user_id"],)).fetchone()
                if user_row:
                    due_items.append((user_row, serialize_plan(row)))
    finally:
        conn.close()

    for user_row, plan_dict in due_items:
        try:
            dispatch_notifications_sync(user_row, plan_dict, app_origin=app_origin, channel_filter="all")
        except Exception:
            pass

    return len(due_items)


def start_background_scheduler(stop_event: threading.Event) -> threading.Thread:
    def _loop():
        while not stop_event.is_set():
            try:
                check_and_fire_due_reminders_sync()
            except Exception:
                pass
            stop_event.wait(15.0)

    t = threading.Thread(target=_loop, name="ChronoReminderScheduler", daemon=True)
    t.start()
    return t
