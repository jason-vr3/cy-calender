import json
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


def _send_webpush(user_id: int, payload_json: str) -> int:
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
            "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?",
            (user_id,),
        ).fetchall()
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
            except Exception:
                pass
    finally:
        conn.close()
    return sent


def dispatch_notifications_sync(
    user_row,
    plan: dict,
    app_origin: str = "",
    channel_filter: str = "all",
) -> list[str]:
    """Send reminder across all enabled channels using zero-dependency Python stdlib."""
    try:
        cfg = json.loads(user_row["notify_config"] or "{}")
    except Exception:
        cfg = {}

    title_prefix = f"{plan.get('time')} " if plan.get("time") else ""
    notif_title = f"行历提醒 · {title_prefix}{plan['title']}"
    details_line = f"\n备注：{plan['details']}" if plan.get("details") else ""
    notif_body = f"日期：{plan['date']} {plan.get('time') or '全天'}\n事项：{plan['title']}{details_line}"
    jump_url = f"{app_origin}/?date={plan['date']}" if app_origin else ""

    sent_channels: list[str] = []

    # 1. iPhone Bark Push (APNs)
    if channel_filter in ("all", "bark") and (cfg.get("bark_enabled") or channel_filter == "bark"):
        push_url, dev_key = _parse_bark_target(cfg.get("bark_key", ""))
        if push_url and dev_key:
            bark_payload = {
                "device_key": dev_key,
                "title": notif_title,
                "body": notif_body,
                "group": "行历Chrono",
                "level": cfg.get("bark_level") or "timeSensitive",
                "sound": "bell",
            }
            if jump_url:
                bark_payload["url"] = jump_url
            if bark_payload["level"] == "critical":
                bark_payload["volume"] = 5
            try:
                if _http_post_json(push_url, bark_payload) < 400:
                    sent_channels.append("iPhone Bark")
            except Exception:
                pass

    # 2. Native Web Push
    if channel_filter in ("all", "webpush") and (cfg.get("webpush_enabled") or channel_filter == "webpush"):
        wp_payload = json.dumps(
            {
                "id": plan.get("id") or "test",
                "title": notif_title,
                "body": f"{plan['date']} · {plan['title']}",
                "date": plan["date"],
            },
            ensure_ascii=False,
        )
        wp_cnt = _send_webpush(user_row["id"], wp_payload)
        if wp_cnt > 0:
            sent_channels.append(f"Web Push({wp_cnt}台设备)")

    # 3. Server酱 (WeChat)
    if channel_filter in ("all", "serverchan") and cfg.get("serverchan_enabled") and cfg.get("serverchan_key"):
        skey = cfg["serverchan_key"].strip()
        try:
            if _http_post_form(f"https://sctapi.ftqq.com/{skey}.send", {"title": notif_title, "desp": notif_body}) < 400:
                sent_channels.append("微信Server酱")
        except Exception:
            pass

    # 4. 企业微信机器人
    if channel_filter in ("all", "wecom") and cfg.get("wecom_enabled") and cfg.get("wecom_webhook"):
        try:
            if _http_post_json(cfg["wecom_webhook"].strip(), {"msgtype": "text", "text": {"content": f"{notif_title}\n{notif_body}"}}) < 400:
                sent_channels.append("企业微信")
        except Exception:
            pass

    # 5. 飞书机器人
    if channel_filter in ("all", "feishu") and cfg.get("feishu_enabled") and cfg.get("feishu_webhook"):
        try:
            if _http_post_json(cfg["feishu_webhook"].strip(), {"msg_type": "text", "content": {"text": f"{notif_title}\n{notif_body}"}}) < 400:
                sent_channels.append("飞书")
        except Exception:
            pass

    # 6. 钉钉机器人
    if channel_filter in ("all", "dingtalk") and cfg.get("dingtalk_enabled") and cfg.get("dingtalk_webhook"):
        try:
            if _http_post_json(cfg["dingtalk_webhook"].strip(), {"msgtype": "text", "text": {"content": f"【行历】{notif_title}\n{notif_body}"}}) < 400:
                sent_channels.append("钉钉")
        except Exception:
            pass

    # 7. 自定义 Webhook
    if channel_filter in ("all", "webhook") and cfg.get("webhook_enabled") and cfg.get("webhook_url"):
        try:
            if _http_post_json(cfg["webhook_url"].strip(), {"event": "chrono_reminder", "title": notif_title, "body": notif_body, "plan": plan}) < 400:
                sent_channels.append("Webhook")
        except Exception:
            pass

    # 8. 邮件提醒 (Resend HTTP API 或 SMTP)
    if channel_filter in ("all", "email") and cfg.get("email_enabled") and cfg.get("email_to"):
        to_addr = cfg["email_to"].strip()
        if cfg.get("resend_api_key"):
            from_addr = cfg.get("resend_from") or "onboarding@resend.dev"
            try:
                st = _http_post_json(
                    "https://api.resend.com/emails",
                    {"from": from_addr, "to": [to_addr], "subject": notif_title, "text": notif_body},
                    extra_headers={"Authorization": f"Bearer {cfg['resend_api_key'].strip()}"},
                )
                if st < 400:
                    sent_channels.append("邮件(Resend)")
            except Exception:
                pass
        elif cfg.get("smtp_host") and cfg.get("resend_from") and cfg.get("smtp_pass"):
            try:
                _send_smtp(cfg["smtp_host"].strip(), cfg["resend_from"].strip(), cfg["smtp_pass"], to_addr, notif_title, notif_body)
                sent_channels.append("邮件(SMTP)")
            except Exception:
                pass

    return sent_channels
