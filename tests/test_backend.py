"""Run from the project root with python -m unittest discover -s tests."""

import datetime
import json
import tempfile
import threading
import time
import unittest
import urllib.error
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from backend import database, scheduler
from backend.main import ChronoRequestHandler


class CalendarTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name)
        db = patch.multiple(database, DATA_DIR=folder, DB_PATH=folder / "test.db", _generate_vapid_keys=lambda: ("", ""))
        db.start()
        self.addCleanup(db.stop)
        database.init_db()
        server = ThreadingHTTPServer(("127.0.0.1", 0), ChronoRequestHandler)
        self.addCleanup(server.server_close)
        self.address = server.server_address
        threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(server.shutdown)
        self.token = ""

    def api(self, path, body=None, *, method=None, status=200):
        with closing(HTTPConnection(*self.address, timeout=10)) as conn:
            conn.request(method or ("GET" if body is None else "POST"), "/api/" + path,
                         None if body is None else json.dumps(body),
                         {"Authorization": "Bearer " + self.token, "Content-Type": "application/json"})
            result = conn.getresponse()
            data = json.loads(result.read())
            if status is None:
                return result.status
            self.assertEqual(result.status, status, data.get("detail"))
            return data

    def register(self, name="admin"):
        self.token = self.api("auth/register", {"username": name, "password": "test12345"})["token"]

    def test_edition(self):
        self.register()
        for code, label in [("windows", "Windows 单机版 v1.0"), ("server", "NAS / 服务器版 v2.0")]:
            with patch.dict("os.environ", CHRONO_EDITION=code):
                self.assertEqual(self.api("bootstrap?preferences=1")["edition"], label)
                self.assertNotIn("edition", self.api("calendar/export?lists=both"))

    def test_ics_subscription(self):
        self.register()
        token = self.api("bootstrap")["user"]["ics_token"]
        title = "测试📆" * 18
        self.api("plans", {"date": "2030-05-01", "time": "09:00", "title": title, "details": "a,b;c\\d\nEND:VEVENT"})
        self.api("plans", {"date": "2030-05-01", "time": "", "title": "全天"})
        for method in ("HEAD", "GET"):
            with closing(HTTPConnection(*self.address, timeout=10)) as conn:
                conn.request(method, f"/api/ics/{token}.ics")
                res = conn.getresponse()
                self.assertEqual(res.status, 200)
                self.assertEqual(res.headers.get_content_type(), "text/calendar")
                body = res.read()
                if method == "HEAD":
                    self.assertEqual(body, b"")
                    continue
                self.assertTrue(all(len(line) <= 75 for line in body.split(b"\r\n")))
                raw = body.decode().replace("\r\n ", "")
                self.assertEqual(raw.count("DTSTAMP:"), 2)
                self.assertIn("DTSTART:20300501T010000Z", raw)
                self.assertIn("DTSTART;VALUE=DATE:20300501", raw)
                self.assertIn("SUMMARY:" + title, raw)
                self.assertIn(r"DESCRIPTION:a\,b\;c\\d\nEND:VEVENT", raw)
                self.assertTrue(raw.endswith("END:VCALENDAR\r\n"))

    def test_export_holidays_and_badge(self):
        self.register()
        date = "2026-10-01"
        plan = self.api("plans", {"date": date, "title": "review"})["plan"]
        self.api("notes", {"date": "2026-10-02", "content": "later"})
        self.assertEqual(self.api("todo-count?date=" + date)["count"], 1)
        self.api("plans/" + plan["id"] + "/toggle", {})
        self.assertEqual(self.api("todo-count?date=" + date)["count"], 0)
        data = self.api(f"calendar/export?from={date}&to={date}&lists=both")
        self.assertNotIn("user", data)
        self.assertTrue(data["plans"][0]["done"])
        self.assertEqual(data["notes"], [])
        self.assertEqual(self.api("calendar/export?lists=notes")["plans"], [])
        self.api("calendar/export?lists=plans&from=2026-02-30&to=2027-01-01", status=400)
        self.api("settings/holidays", {"mask": True}, method="PUT", status=400)
        self.api("settings/holidays", {"mask": 0}, method="PUT")
        self.assertEqual(self.api("bootstrap?preferences=1")["user"]["holiday_mask"], 0)
        self.api("holiday-feed?region=other&year=2026", status=400)

    def test_concurrent_first_user(self):
        with ThreadPoolExecutor(max_workers=5) as pool:
            def signup(i):
                return self.api("auth/register", {"username": f"u{i}", "password": "test12345"}, status=None)
            self.assertEqual(sorted(pool.map(signup, range(5))), [200, 403, 403, 403, 403])
        with closing(database.get_conn()) as conn:
            self.assertEqual(conn.execute("SELECT sum(is_admin) FROM users").fetchone()[0], 1)
            self.assertEqual(database.get_config(conn, "allow_registration"), "0")

    def test_restore_ownership_atomicity_and_isolation(self):
        self.register()
        self.api("admin/registration", {"allow_registration": True}, method="PUT")
        shared = {"id": "n_shared", "date": "2026-01-01", "content": "original"}
        self.api("backup/import", {"notes": [shared]})
        admin = self.token
        self.register("member")
        self.api("backup/import", {
            "plans": [{"id": "p_new", "date": "2026-02-02", "title": "new"}],
            "notes": [shared | {"content": "replacement"}],
        }, status=409)
        self.assertEqual(self.api("bootstrap")["plans"], [])
        self.assertEqual(self.api("search")["results"], [])
        self.assertEqual(self.api("activity?year=2026")["dates"], [])
        self.token = admin
        self.assertEqual(self.api("bootstrap")["notes"][0]["content"], "original")

    def test_validate_and_range_search(self):
        self.register()
        plan = {"date": "2026-01-31", "title": 'A "quote" <tag>', "details": "Meeting 50%"}
        for invalid in ({"date": "2026-02-29"}, {"time": "24:00"}, {"cat": "unknown"}, {"repeat": "?"}):
            self.api("plans", plan | invalid, status=400)
        self.api("backup/import", {"plans": [plan | {"id": "bad'id"}]}, status=400)
        self.api("bootstrap?from=2026-02-01&to=2026-01-31", status=400)
        self.api("plans", plan)
        self.api("notes", {"date": "2026-02-01", "content": "first line\nMeeting 50%"})
        self.api("plans", plan | {"date": "2027-01-01"})
        page = self.api("bootstrap?from=2026-01-31&to=2026-02-01")
        self.assertEqual([p["title"] for p in page["plans"]], [plan["title"]])
        self.assertEqual(len(page["notes"]), 1)
        self.assertEqual(page["range"], {"from": "2026-01-31", "to": "2026-02-01"})
        self.assertEqual(self.api("activity?year=2026")["dates"], ["2026-01-31", "2026-02-01"])
        self.assertEqual(self.api("search?q=meeting&scope=note")["results"][0]["title"], "first line")
        self.assertEqual(len(self.api("search?q=%25&scope=todo")["results"]), 2)
        self.assertEqual(len(self.api("search?q=2026-01&scope=all")["results"]), 1)

    def test_reimport_and_legacy_defaults(self):
        self.register()
        now = int(time.time())
        past = {"date": "2026-01-01", "title": "past", "next_remind_at": now - 5}
        data = {"plans": [past, past | {"title": "future", "next_remind_at": now + 600}],
                "notes": [{"date": "2026-01-01", "content": str(i)} for i in range(1200)]}
        for _ in range(2):
            self.api("backup/import", data)
        self.assertEqual(scheduler.check_and_fire_due_reminders_sync(), 0)
        backup = self.api("backup/export")
        self.assertEqual(backup["version"], "chrono-1.1")
        self.assertEqual(len(backup["plans"]), 2)
        self.assertEqual(len(backup["notes"]), 1200)
        self.assertEqual(len(self.api("search?scope=note")["results"]), 30)
        self.api("backup/import", backup)
        self.assertEqual(self.api("backup/export")["plans"], backup["plans"])

    def test_snooze_and_ack_survive_backup(self):
        self.register()
        now = int(time.time())
        plan = {"date": "2026-01-01", "title": "scheduled", "last_reminded_at": None, "next_remind_at": now - 5}
        self.api("backup/import", {"plans": [plan | {"id": "A"}, plan | {"id": "B"}]})
        self.assertEqual(scheduler.check_and_fire_due_reminders_sync(), 2)
        self.api("reminders/ack", {"ids": ["A"]})
        self.assertEqual([p["id"] for p in self.api("reminders/poll")["due"]], ["B"])
        snooze = self.api("plans/B/snooze", {"minutes": 10})["next_remind_at"]
        edited = self.api("plans/B", {"date": plan["date"], "title": "renamed"}, method="PUT")
        self.assertEqual(edited["plan"]["next_remind_at"], snooze)
        self.api("backup/import", self.api("backup/export"))
        self.assertEqual(scheduler.check_and_fire_due_reminders_sync(), 0)
        self.assertEqual(self.api("reminders/poll")["due"], [])
        self.api("auth/profile", {"timezone": "America/New_York"}, method="PUT")
        self.assertEqual(next(p for p in self.api("bootstrap")["plans"] if p["id"] == "B")["next_remind_at"], snooze)

    def test_retry_only_failed_channel_and_preview_does_not_save(self):
        self.register()
        settings = "settings/notifications"
        cfg = {"webhook_enabled": True, "webhook_url": "https://example.invalid/hook",
               "bark_enabled": True, "bark_key": "test"}
        self.api(settings, {"notify_config": cfg}, method="PUT")
        with patch("backend.notifier._http_post_json", return_value=200) as sender:
            draft = cfg | {"webhook_enabled": False, "webhook_url": "https://example.invalid/preview"}
            self.api(settings + "/test", {"channel": "webhook", "notify_config": draft})
            self.assertEqual(sender.call_args.args[0], draft["webhook_url"])
            self.assertEqual(self.api("bootstrap")["user"]["notify_config"], cfg)
        now = int(time.time())
        plan = {"date": "2026-01-01", "title": "test", "last_reminded_at": None, "next_remind_at": now - 1}
        self.api("backup/import", {"plans": [plan]})
        failure = urllib.error.HTTPError(cfg["webhook_url"], 503, "busy", {}, None)
        with patch("backend.notifier._http_post_json", side_effect=[200, failure, 200]) as sender:
            with self.assertLogs("backend.scheduler", level="WARNING"):
                self.assertEqual(scheduler.check_and_fire_due_reminders_sync(), 1)
            scheduler.check_and_fire_due_reminders_sync()
            self.assertEqual(sender.call_count, 2)
            database.init_db()  # restart before delayed retry
            with patch("backend.scheduler.time.time", return_value=now + 65):
                scheduler.check_and_fire_due_reminders_sync()
                scheduler.check_and_fire_due_reminders_sync()
            self.assertEqual(sender.call_count, 3)
            self.assertEqual(sender.call_args.args[0], cfg["webhook_url"])
        with closing(database.get_conn()) as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM notification_outbox").fetchone()[0], 0)

    def test_permanent_failure_and_retry_cancellation(self):
        self.register()
        self.api("settings/notifications", {"notify_config": {
            "webhook_enabled": True, "webhook_url": "https://example.invalid/hook",
        }}, method="PUT")
        now = int(time.time())
        plan = {"date": "2026-01-01", "title": "test", "last_reminded_at": None, "next_remind_at": now - 1}
        self.api("backup/import", {"plans": [plan | {"id": "A"}, plan | {"id": "B"}]})
        rejected = urllib.error.HTTPError("https://example.invalid", 400, "invalid", {}, None)
        with patch("backend.notifier._http_post_json", side_effect=[rejected, TimeoutError()]) as sender:
            with self.assertLogs("backend.scheduler", level="WARNING"):
                self.assertEqual(scheduler.check_and_fire_due_reminders_sync(), 2)
            with closing(database.get_conn()) as conn:
                jobs = conn.execute("SELECT plan_id FROM notification_outbox").fetchall()
                self.assertEqual(len(jobs), 1)
                self.api("plans/" + jobs[0]["plan_id"] + "/toggle", {})
                self.assertEqual(conn.execute("SELECT count(*) FROM notification_outbox").fetchone()[0], 0)
            with patch("backend.scheduler.time.time", return_value=now + 65):
                scheduler.check_and_fire_due_reminders_sync()
            self.assertEqual(sender.call_count, 2)

    def test_dst_and_windows_fallback(self):
        for zone, summer, winter in (("America/New_York", 13, 14), ("Europe/London", 8, 9),
                                     ("America/Los_Angeles", 16, 17), ("Asia/Shanghai", 1, 1)):
            for month, utc_hour in [(1, winter), (7, summer)]:
                date = f"2026-{month:02}-15"
                expected = datetime.datetime(2026, month, 15, utc_hour, tzinfo=datetime.timezone.utc).timestamp()
                self.assertEqual(database.compute_remind_epoch(date, "09:00", "0", zone), expected)
                with patch.object(database, "ZoneInfo", None):
                    self.assertEqual(database.compute_remind_epoch(date, "09:00", "0", zone), expected)
