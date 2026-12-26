import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "./worker-helpers.mjs";

const webhook = { webhook_enabled: true, webhook_url: "https://notify.invalid/delivery" };

async function setup(t, cfg = webhook) {
  const app = await createApp();
  t.after(() => app.sqlite.close());
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const calls = [];
  const responses = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    const next = responses.shift() ?? 200;
    if (next instanceof Error) throw next;
    return new Response("{}", { status: next });
  });
  const save = notify_config => app.api("settings/notifications", { notify_config }, "PUT");
  await save(cfg);
  async function due(title = "会议") {
    const local = new Date(now + 8 * 3600 * 1000 - 60000).toISOString();
    const { plan } = await app.api("plans", {
      date: local.slice(0, 10), time: local.slice(11, 16), title, remind: "0"
    });
    return plan;
  }
  return { ...app, calls, responses, save, due, advance(seconds) { now += seconds * 1000; } };
}

test("scheduled pushes only retry failed destinations; desktop acknowledgement stays independent", async t => {
  const { api, cron, calls, responses, advance, due } = await setup(t, {
    ...webhook, bark_enabled: true, bark_key: "sample"
  });
  const plan = await due();
  responses.push(200, 503, 200);
  await cron();
  assert.equal(calls.length, 2);
  const failedDestination = calls[1].url;
  assert.notEqual(failedDestination, calls[0].url);
  assert.deepEqual((await api("reminders/poll")).due.map(item => item.id), [plan.id]);
  await api("reminders/ack", { ids: [plan.id] });
  advance(59);
  await cron();
  assert.equal(calls.length, 2);
  advance(1);
  await cron();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, failedDestination);
  assert.deepEqual((await api("reminders/poll")).due, []);
  advance(3600);
  await cron();
  assert.equal(calls.length, 3);
});

test("retry delays are bounded, terminal errors never expose provider details", async t => {
  const { sqlite, cron, due, advance, calls, responses } = await setup(t);
  await due();
  responses.push(new Error("secret URL"), 429, 503, 503);
  await cron();
  const job = () => sqlite.prepare("SELECT attempts, retry_at, last_error FROM reminder_deliveries").get();
  assert.equal(job().last_error, "delivery failed");
  for (const delay of [60, 300, 900]) {
    assert.equal(job().retry_at, Math.floor(Date.now() / 1000) + delay);
    advance(delay);
    await cron();
  }
  advance(2000);
  await cron();
  assert.equal(calls.length, 4);
  assert.equal(job().retry_at, null);
  assert.equal(job().last_error, "HTTP 503");
  advance(7201);
  await cron();
  assert.equal(job(), undefined);
});

test("permanent failure, snooze, completed plan and disabled channel stop pending retries", async t => {
  const { api, cron, due, calls, responses, advance, save } = await setup(t);
  responses.push(400);
  await due("无效请求");
  await cron();
  advance(60);
  await cron();
  assert.equal(calls.length, 1);
  const snoozed = await due("推迟"), completed = await due("已完成");
  responses.push(503, 503);
  await cron();
  assert.equal(calls.length, 3);
  await api("plans/" + snoozed.id + "/snooze", { minutes: 10 });
  await api("plans/" + completed.id + "/toggle", {});
  advance(60);
  await cron();
  assert.equal(calls.length, 3);
  advance(540);
  responses.push(503);
  await cron();
  assert.equal(calls.length, 4);
  await save({ ...webhook, webhook_enabled: false });
  advance(60);
  await cron();
  assert.equal(calls.length, 4);
});

test("overlapping cron ticks deliver once and allow independent acknowledgement", async t => {
  const { api, cron, due, calls } = await setup(t);
  const a = await due("A"), b = await due("B");
  await Promise.all([cron(), cron()]);
  assert.equal(calls.length, 2);
  assert.equal((await api("reminders/poll")).due.length, 2);
  await api("reminders/ack", { ids: [a.id] });
  assert.deepEqual((await api("reminders/poll")).due.map(item => item.id), [b.id]);
});

test("test push uses the draft without saving it, including on failure", async t => {
  const { api, calls, responses } = await setup(t);
  const draft = { ...webhook, webhook_url: "https://preview.invalid/" };
  await api("settings/notifications/test", { channel: "all", notify_config: draft });
  assert.equal(calls[0].url, draft.webhook_url);
  responses.push(503);
  await assert.rejects(api("settings/notifications/test", { channel: "all", notify_config: draft }), { status: 400 });
  assert.deepEqual((await api("bootstrap")).user.notify_config, webhook);
  await api("settings/notifications/test", { channel: "all" });
  assert.equal(calls[2].url, webhook.webhook_url);
});

test("each Web Push subscription retries independently; expired subscriptions are removed", async t => {
  const { api, sqlite, due, cron, responses, calls, advance } = await setup(t, { webpush_enabled: true });
  for (const device of ["first", "second", "expired"]) {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const pub = await crypto.subtle.exportKey("raw", pair.publicKey);
    await api("push/subscribe", {
      endpoint: "https://push.invalid/" + device,
      keys: {
        p256dh: Buffer.from(pub).toString("base64url"),
        auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url")
      }
    });
  }
  await due();
  responses.push(201, 503, 410);
  await cron();
  assert.equal(calls.length, 3);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get().n, 2);
  assert.equal(sqlite.prepare("SELECT id FROM push_subscriptions WHERE endpoint=?").get(calls[2].url), undefined);
  advance(60);
  await cron();
  assert.equal(calls.length, 4);
  assert.equal(calls[3].url, calls[1].url);
});

test("editing the title retains a pending retry; rescheduling resets only that occurrence", async t => {
  const { api, cron, due, sqlite, responses, advance, calls } = await setup(t);
  const plan = await due();
  const route = "plans/" + plan.id;
  responses.push(503);
  await cron();
  await api("reminders/ack", { ids: [plan.id] });
  await api(route, { ...plan, title: "修订标题" }, "PUT");
  advance(60);
  await cron();
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].options.body).plan.title, "修订标题");
  assert.deepEqual((await api("reminders/poll")).due, []);
  await api(route, { ...plan, title: "再次编辑" }, "PUT");
  await cron();
  assert.equal(calls.length, 2);
  const later = new Date(Date.now() + 9 * 3600 * 1000).toISOString();
  await api(route, { ...plan, date: later.slice(0, 10), time: later.slice(11, 16) }, "PUT");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM reminder_deliveries").get().n, 0);
  advance(3600);
  await cron();
  assert.equal(calls.length, 3);
  assert.equal((await api("reminders/poll")).due.length, 1);
});

test("deleting a user or a plan also removes jobs without relying on foreign keys", async t => {
  const { api, sqlite, due, cron, responses, calls, advance } = await setup(t);
  sqlite.exec("PRAGMA foreign_keys = OFF");
  const member = { username: "member", password: crypto.randomUUID() };
  const plan = await due("管理员的提醒");
  await api("admin/users", member);
  const { token, user } = await api("auth/login", member);
  await api("settings/notifications", { notify_config: webhook }, "PUT", token);
  await api("plans", { ...plan, title: "成员的提醒" }, "POST", token);
  responses.push(503, 503);
  await cron();
  const count = () => sqlite.prepare("SELECT COUNT(*) AS n FROM reminder_deliveries").get().n;
  assert.equal(count(), 2);
  await api("admin/users/" + user.id, null, "DELETE");
  assert.equal(count(), 1);
  await api("admin/users", member);
  const replacement = await api("auth/login", member);
  await api("settings/notifications", { notify_config: webhook }, "PUT", replacement.token);
  await api("plans/" + plan.id, null, "DELETE");
  assert.equal(count(), 0);
  advance(60);
  await cron();
  assert.equal(calls.length, 2);
});

test("queue drains in bounded batches and discards expired deliveries", async t => {
  const { sqlite, due, cron, calls, advance, responses } = await setup(t);
  for (let i = 0; i < 51; i++) await due("提醒" + i);
  responses.push(503);
  await cron();
  assert.equal(calls.length, 50);
  await cron();
  assert.equal(calls.length, 51);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM reminder_deliveries").get().n, 51);
  advance(7201);
  await cron();
  assert.equal(calls.length, 51);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM reminder_deliveries").get().n, 0);
});
