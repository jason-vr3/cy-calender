import datetime
import json
import sqlite3
import smtplib
import urllib.parse
import urllib.request
from email.mime.text import MIMEText

from .database import get_config, get_conn


def _parse_bark_target(raw_key: str) -> tuple[str, str]:
    val = (raw_key or "").strip().rstrip("/")
    if not val:
        return "", ""
    if val.startswith("http://") or val.startswith("https://"):
        parts = val.split("/")
        if len(parts) >= 4:
            server = "/".join(parts[:3])
            device_key = parts[3]
            return f"{server}/push", device_key
    return "https://api.day.app/push", val


def _http_post_json(url: str, payload: dict, extra_headers: dict | None = None) -> int:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json; charset=utf-8", "User-Agent": "ChronoCalendar/1.0"}
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=12) as resp:
        return resp.status


def _http_post_form(url: str, form_dict: dict) -> int:
    data = urllib.parse.urlencode(form_dict).encode("utf-8")
    headers = {"Content-Type": "application/x-www-form-urlencoded; charset=utf-8", "User-Agent": "ChronoCalendar/1.0"}
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=12) as resp:
        return resp.status


def _send_smtp(smtp_host_port: str, from_addr: str, smtp_pass: str, to_addr: str, subject: str, body: str) -> None:
    if ":" in smtp_host_port:
        host, port_s = smtp_host_port.rsplit(":", 1)
        port = int(port_s)
    else:
        host, port = smtp_host_port, 465

    msg = MIMEText(body, "plain", "utf-8")
    msg["Subject"] = subject
    msg["From"] = from_addr
    msg["To"] = to_addr

    if port == 465:
        with smtplib.SMTP_SSL(host, port, timeout=12) as server:
            server.login(from_addr, smtp_pass)
            server.sendmail(from_addr, [to_addr], msg.as_string())
    else:
        with smtplib.SMTP(host, port, timeout=12) as server:
            server.starttls()
            server.login(from_addr, smtp_pass)
            server.sendmail(from_addr, [to_addr], msg.as_string())


def _push_badge(conn, user_id):
    today = datetime.datetime.now(datetime.timezone.utc).date()
    days = [(today + datetime.timedelta(days=d)).isoformat() for d in (-1, 0, 1)]
    counts = dict.fromkeys(days, 0)
    counts.update(conn.execute(
        "SELECT date, COUNT(*) FROM plans WHERE user_id=? AND date BETWEEN ? AND ? AND done=0 GROUP BY date",
        (user_id, days[0], days[2])))
    return {"owner": user_id, "counts": counts}


def _send_webpush(user_id: int, payload_json: str, subscription_id: int = 0) -> int:
    try:
        from pywebpush import webpush, WebPushException
    except ImportError:
        return 0

    conn = get_conn()
    sent = 0
    try:
        priv_key = get_config(conn, "vapid_private_key")
        if not priv_key:
            return 0
        subs = conn.execute(
            "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? AND (?=0 OR id=?)",
            (user_id, subscription_id, subscription_id),
        ).fetchall()
        if subs:
            try:
                payload_json = json.dumps({**json.loads(payload_json), "badge": _push_badge(conn, user_id)}, ensure_ascii=False)
            except sqlite3.Error:
                pass  # A badge failure must not block a reminder.
        for sub in subs:
            sub_info = {
                "endpoint": sub["endpoint"],
                "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
            }
            try:
                webpush(
                    subscription_info=sub_info,
                    data=payload_json,
                    vapid_private_key=priv_key,
                    vapid_claims={"sub": "mailto:notify@chrono.local"},
                    timeout=10,
                )
                sent += 1
            except WebPushException as ex:
                if ex.response is not None and ex.response.status_code in (404, 410):
                    conn.execute("DELETE FROM push_subscriptions WHERE id = ?", (sub["id"],))
                    conn.commit()
                elif subscription_id:
                    raise
            except Exception:
                if subscription_id:
                    raise
    finally:
        conn.close()
    return sent


CHANNELS = ("bark", "webpush", "serverchan", "wecom", "feishu", "dingtalk", "webhook", "email")


def notification_config(user_row):
    try:
        cfg = json.loads(user_row["notify_config"] or "{}")
        return cfg if isinstance(cfg, dict) else {}
    except (TypeError, ValueError):
        return {}


def send_channel(user_id, cfg, plan, app_origin, channel, subscription_id=0):
    """Send one delivery. Propagate transport failures to the retry scheduler."""
    prefix = f"{plan.get('time')} " if plan.get("time") else ""
    title = f"行历提醒 · {prefix}{plan['title']}"
    details = f"\n备注：{plan['details']}" if plan.get("details") else ""
    body = f"日期：{plan['date']} {plan.get('time') or '全天'}\n事项：{plan['title']}{details}"

    if channel == "bark":
        url, key = _parse_bark_target(cfg.get("bark_key", ""))
        if not key:
            return None
        payload = {
            "device_key": key, "title": title, "body": body, "group": "行历Chrono",
            "level": cfg.get("bark_level") or "timeSensitive", "sound": "bell",
        }
        if app_origin:
            payload["url"] = f"{app_origin}/?date={plan['date']}"
        if payload["level"] == "critical":
            payload["volume"] = 5
        _http_post_json(url, payload)
        return "iPhone Bark"

    if channel == "webpush":
        payload = json.dumps({
            "id": plan.get("id") or "test", "title": title,
            "body": f"{plan['date']} · {plan['title']}", "date": plan["date"],
        }, ensure_ascii=False)
        count = _send_webpush(user_id, payload, subscription_id)
        return f"Web Push({count}台设备)" if count else None

    if channel == "serverchan" and cfg.get("serverchan_key"):
        key = cfg["serverchan_key"].strip()
        _http_post_form(f"https://sctapi.ftqq.com/{key}.send", {"title": title, "desp": body})
        return "微信Server酱"

    if channel == "wecom" and cfg.get("wecom_webhook"):
        _http_post_json(cfg["wecom_webhook"].strip(), {"msgtype": "text", "text": {"content": f"{title}\n{body}"}})
        return "企业微信"

    if channel == "feishu" and cfg.get("feishu_webhook"):
        _http_post_json(cfg["feishu_webhook"].strip(), {"msg_type": "text", "content": {"text": f"{title}\n{body}"}})
        return "飞书"

    if channel == "dingtalk" and cfg.get("dingtalk_webhook"):
        _http_post_json(cfg["dingtalk_webhook"].strip(), {"msgtype": "text", "text": {"content": f"【行历】{title}\n{body}"}})
        return "钉钉"

    if channel == "webhook" and cfg.get("webhook_url"):
        _http_post_json(cfg["webhook_url"].strip(), {"event": "chrono_reminder", "title": title, "body": body, "plan": plan})
        return "Webhook"

    if channel == "email" and cfg.get("email_to"):
        to_addr = cfg["email_to"].strip()
        if cfg.get("resend_api_key"):
            _http_post_json(
                "https://api.resend.com/emails",
                {"from": cfg.get("resend_from") or "onboarding@resend.dev", "to": [to_addr], "subject": title, "text": body},
                extra_headers={"Authorization": f"Bearer {cfg['resend_api_key'].strip()}"},
            )
            return "邮件(Resend)"
        if cfg.get("smtp_host") and cfg.get("resend_from") and cfg.get("smtp_pass"):
            _send_smtp(cfg["smtp_host"].strip(), cfg["resend_from"].strip(), cfg["smtp_pass"], to_addr, title, body)
            return "邮件(SMTP)"
    return None


def dispatch_notifications_sync(
    user_row,
    plan: dict,
    app_origin: str = "",
    channel_filter: str = "all",
) -> list[str]:
    """Manual tests and one-off pushes are independent of the scheduled queue."""
    cfg = notification_config(user_row)
    sent = []
    for channel in CHANNELS:
        if channel_filter not in ("all", channel):
            continue
        if channel_filter == "all" and not cfg.get(f"{channel}_enabled"):
            continue
        try:
            name = send_channel(user_row["id"], cfg, plan, app_origin, channel)
            if name:
                sent.append(name)
        except Exception:
            continue
    return sent
