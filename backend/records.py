"""Validation shared by the calendar API and transactional JSON restores."""

import datetime
import hashlib
import json
import re
import time

from .auth import ApiError
from .database import REMINDER_LABELS, REPEAT_LABELS, compute_remind_epoch


def require_date(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            datetime.date.fromisoformat(value)
            return value
        except ValueError:
            pass
    raise ApiError(400, "日期必须是有效的 YYYY-MM-DD")


def _text(row, field, required=False):
    value = row.get(field, "")
    if value is None and not required:
        return ""
    if not isinstance(value, str) or (required and not value.strip()):
        raise ApiError(400, f"{field} 必须是有效文本")
    return value


def _flag(row, field, default=0):
    value = row.get(field, default)
    if not isinstance(value, int) or value not in (0, 1):
        raise ApiError(400, f"{field} 必须是布尔值或 0、1")
    return int(value)


def validate_plan(row):
    require_date(row.get("date"))
    _text(row, "title", required=True)
    _text(row, "details")
    at = _text(row, "time")
    if at and not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", at):
        raise ApiError(400, "时间必须是有效的 HH:MM")
    if _text(row, "cat") not in ("", "work", "urgent", "personal", "cycle"):
        raise ApiError(400, "无效计划分类")
    rule = _text(row, "repeat")
    if rule and rule not in REPEAT_LABELS and rule not in REPEAT_LABELS.values():
        raise ApiError(400, "无效重复设置")
    if rule in REPEAT_LABELS:
        row["repeat"] = REPEAT_LABELS[rule]
    offset = "" if row.get("remind") is None else str(row["remind"]).strip()
    offset = str(REMINDER_LABELS.get(offset, offset))
    if offset and not re.fullmatch(r"[0-9]{1,5}", offset):
        raise ApiError(400, "无效提醒时间")
    _flag(row, "done")
    return offset


def validate_note(row):
    require_date(row.get("date"))
    _text(row, "content", required=True)
    _text(row, "time_label")
    _flag(row, "pinned")


def _epoch(value):
    if value is not None and (type(value) is not int or not -62135596800 <= value <= 253402300799):
        raise ApiError(400, "备份提醒时间戳无效")
    return value


def _stamp(row, field, default):
    value = _text(row, field) or default
    try:
        datetime.datetime.fromisoformat(value)
    except ValueError:
        raise ApiError(400, f"{field} 必须是有效的 ISO 日期时间") from None
    return value


def _entries(payload, field, uid):
    rows = payload.get(field, [])
    if not isinstance(rows, list):
        raise ApiError(400, f"{field} 必须是数组")
    seen = set()
    digest = None
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            raise ApiError(400, "备份包含无效记录")
        if "id" in row:
            key = row["id"]
        else:
            if digest is None:
                data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
                digest = hashlib.sha256(data).hexdigest()[:24]
            key = f"{field[0]}_{uid}_{digest}_{index}"
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", key) or key in seen:
            raise ApiError(400, "备份记录 ID 格式错误或重复")
        seen.add(key)
        yield key, row.copy()


def restore_backup(conn, user, payload):
    if "plans" not in payload and "notes" not in payload:
        raise ApiError(400, "备份中没有计划或随手记字段")
    uid = user["id"]
    now = int(time.time())
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    plans, notes = [], []
    for key, row in _entries(payload, "plans", uid):
        offset = validate_plan(row)
        at = row.get("time") or ""
        if "next_remind_at" in row:
            nxt = _epoch(row["next_remind_at"])
        else:
            nxt = compute_remind_epoch(row["date"], at, offset, user["timezone"])
        # Legacy backups did not say which reminders had already been delivered.
        last = _epoch(row.get("last_reminded_at", nxt if nxt is not None and nxt <= now else None))
        plans.append((
            key, uid, row["date"], at, row["title"], row.get("details") or "",
            row.get("cat") or "work", offset, row.get("repeat") or "", _flag(row, "done"),
            nxt, last, _flag(row, "desktop_ack", 1), _stamp(row, "created_at", stamp),
            _stamp(row, "updated_at", stamp),
        ))
    for key, row in _entries(payload, "notes", uid):
        validate_note(row)
        notes.append((
            key, uid, row["date"], row.get("time_label") or _text(row, "time"), row["content"],
            _flag(row, "pinned"), _stamp(row, "created_at", stamp), _stamp(row, "updated_at", stamp),
        ))

    # A conflicting ID owned by another user changes zero rows. Roll back BOTH
    # tables if that occurs, even when the conflict is the very last note.
    with conn:
        for table, columns, records in (
            ("plans", "date time title details cat remind repeat done next_remind_at last_reminded_at desktop_ack created_at updated_at", plans),
            ("notes", "date time_label content pinned created_at updated_at", notes),
        ):
            if not records:
                continue
            fields = columns.split()
            values = ", ".join("?" for _ in range(2 + len(fields)))
            update = ", ".join(f"{name}=excluded.{name}" for name in fields)
            result = conn.executemany(
                f"INSERT INTO {table} (id, user_id, {', '.join(fields)}) VALUES ({values}) "
                f"ON CONFLICT(id) DO UPDATE SET {update} WHERE {table}.user_id=excluded.user_id",
                records,
            )
            if result.rowcount != len(records):
                raise ApiError(409, "备份记录 ID 与其他账号冲突，未导入任何记录")
    return {"ok": True, "imported_plans": len(plans), "imported_notes": len(notes)}
