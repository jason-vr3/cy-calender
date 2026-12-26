import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "./worker-helpers.mjs";

const sample = { date: "2030-05-01", title: "季度复盘", time: "09:00", remind: "15" };

test("iCalendar subscription supports unauthenticated HEAD, UTC times, civil dates and folded UTF-8", async () => {
  const {api,worker,env} = await createApp();
  const {user} = await api("bootstrap");
  const feed = (method, token=user.ics_token) =>
    worker.fetch(new Request("https://calendar.invalid/api/ics/"+token+".ics",{method}),env);
  const title = "测试📆".repeat(18);
  const {plan} = await api("plans",{...sample,title,details:"a,b;c\\d\nEND:VEVENT"});
  await api("plans",{...sample,time:"",title:"全天"});
  await api("notes",{date:sample.date,content:"private note"});
  for(const method of ["GET","HEAD"]) {
    assert.equal((await feed(method,"deadbeef")).status,404);
    const res = await feed(method);
    assert.equal(res.status,200);
    assert.match(res.headers.get("content-type"),/^text\/calendar/);
    assert.match(res.headers.get("cache-control"),/no-store/);
    const body=await res.text();
    if(method==="HEAD") { assert.equal(body,""); continue; }
    assert.ok(body.endsWith("END:VCALENDAR\r\n"));
    assert.ok(body.split("\r\n").every(s=>Buffer.byteLength(s)<=75));
    const raw=body.replace(/\r\n /g,"");
    assert.equal(raw.match(/DTSTAMP:\d{8}T\d{6}Z/g).length,2);
    assert.ok(raw.includes("UID:"+plan.id+"@chrono.app"));
    assert.ok(raw.includes("SUMMARY:"+title));
    assert.ok(raw.includes("DESCRIPTION:a\\,b\\;c\\\\d\\nEND:VEVENT"));
    assert.ok(raw.includes("DTSTART:20300501T010000Z"));
    assert.ok(raw.includes("DTSTART;VALUE=DATE:20300501"));
    assert.doesNotMatch(raw,/DTEND:|private note/);
  }
});

test("calendar exports, badge counts and regional settings stay scoped to their owner", async () => {
  const {api} = await createApp();
  const {plan} = await api("plans", sample);
  await api("notes",{date:"2030-04-30",content:"earlier"});
  const tasks = "todo-count?date=" + sample.date;
  assert.equal((await api(tasks)).count,1);
  const single = await api("calendar/export?lists=both&from=2030-05-01&to=2030-05-01");
  assert.equal(single.plans[0].id,plan.id);
  assert.deepEqual(single.notes,[]);
  assert.ok(!("user" in single));
  assert.equal((await api("calendar/export?lists=notes")).plans.length,0);
  assert.equal((await api("calendar/export?lists=plans")).notes.length,0);
  for (const path of ["calendar/export?lists=invalid","calendar/export?lists=both&from=2030-01-01",
    "todo-count?date=2026-02-29","holiday-feed?region=US&year=2026","holiday-feed?region=CN&year=9999"]) {
    await assert.rejects(api(path),{status:400});
  }
  for (const mask of [-1,32,null,"7",true]) await assert.rejects(api("settings/holidays",{mask},"PUT"),{status:400});
  await api("settings/holidays",{mask:0},"PUT");
  assert.equal((await api("bootstrap?preferences=1")).user.holiday_mask,0);
  const user = {username:"other",password:randomUUID()};
  await api("admin/users",user);
  const {token} = await api("auth/login",user);
  const read = path=>api(path,undefined,"GET",token);
  assert.equal((await read("bootstrap?preferences=1")).user.holiday_mask,25);
  assert.deepEqual(await read("calendar/export?lists=both"),{plans:[],notes:[]});
  assert.equal((await read(tasks)).count,0);
  await api("plans/"+plan.id+"/toggle",{});
  assert.equal((await api(tasks)).count,0);
});

test("initial setup admits one administrator, even with concurrent requests", async () => {
  const {api, sqlite} = await createApp({register:false});
  const results = await Promise.allSettled(["first", "second"].map(username =>
    api("auth/register", { username, password: randomUUID() })));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM users WHERE is_admin=1").get().n, 1);
  assert.equal((await api("auth/status")).allow_registration, false);
});

test("a foreign ID in either table rolls back the entire restore, including earlier chunks", async () => {
  const {api} = await createApp();
  const {plan} = await api("plans", sample);
  const {note} = await api("notes", {date: sample.date, content:"owner"});
  const user = {username:"member", password:randomUUID()};
  await api("admin/users", user);
  const {token} = await api("auth/login", user);
  const filler = Array.from({length:400}, (_,i) => ({...sample,id:"p_"+i,details:"a".repeat(1024)}));
  for (const conflict of [
    {plans:[...filler,plan]},
    {plans:filler, notes:[note]}
  ]) {
    await assert.rejects(api("backup/import", conflict, "POST", token), {status:409});
    const other = await api("bootstrap", undefined, "GET", token);
    assert.equal(other.plans.length + other.notes.length,0);
  }
  assert.equal((await api("bootstrap")).plans[0].id, plan.id);
  assert.equal((await api("bootstrap")).notes[0].id, note.id);
});

test("validation rejects invalid dates, times, categories and IDs before any writes", async () => {
  const {api} = await createApp();
  for (const invalid of [{date:"2026-02-29"}, {time:"24:01"}, {cat:"unknown"}, {repeat:"sometimes"}, {title:12}]) {
    await assert.rejects(api("plans",{...sample,...invalid}), {status:400});
  }
  for (const id of ["a b", "'abc'", ""]) {
    await assert.rejects(api("backup/import",{plans:[sample],notes:[{id,content:"x",date:sample.date}]}),{status:400});
  }
  assert.equal((await api("bootstrap")).plans.length,0);
});

test("new backup retains acknowledgements and snoozes; old past reminders are not replayed", async () => {
  const {api,cron,sqlite} = await createApp();
  const {plan} = await api("plans",sample);
  sqlite.prepare("UPDATE plans SET next_remind_at=? WHERE id=?").run(Math.floor(Date.now()/1000)-1,plan.id);
  await cron();
  await api("reminders/ack",{ids:[plan.id]});
  const sent = await api("backup/export");
  await api("backup/import", sent);
  await cron();
  assert.equal((await api("reminders/poll")).due.length,0);
  await api("plans/"+plan.id+"/snooze",{minutes:10});
  const delayed = await api("backup/export");
  await api("plans/"+plan.id,undefined,"DELETE");
  await api("backup/import",delayed);
  assert.deepEqual((await api("backup/export")).plans, delayed.plans);
  await api("backup/import",{version:"chrono-1.0",plans:[{...sample,id:"legacy",next_remind_at:Math.floor(Date.now()/1000)-10}]});
  await cron();
  assert.equal((await api("reminders/poll")).due.length,0);
});

test("1500 notes use a single batch, retrying a legacy import is idempotent", async () => {
  const {api,stats} = await createApp();
  const payload = {notes:Array.from({length:1500},(_,i)=>({date:sample.date,content:"备忘"+i}))};
  stats.calls=0;
  await api("backup/import",payload);
  assert.equal(stats.calls,3);
  await api("backup/import",payload);
  assert.equal((await api("bootstrap")).notes.length,1500);
  assert.equal((await api("search?q=备忘")).results.length,30);
});

test("date window includes both boundaries, global search and activity cover other years", async () => {
  const {api} = await createApp();
  await api("plans",{...sample,details:"Check 10% <&>",title:"A"});
  await api("notes",{date:"2024-01-01",content:"first\nOther 10%"});
  const result=await api("bootstrap?from=2030-05-01&to=2030-05-01");
  assert.deepEqual(result.range,{from:sample.date,to:sample.date});
  assert.equal(result.notes.length,0);
  assert.equal(result.plans.length,1);
  assert.deepEqual((await api("activity?year=2024")).dates,["2024-01-01"]);
  assert.deepEqual((await api("search?q=10%25")).results.map(r=>r.title),["A","first"]);
  assert.equal((await api("search?q=check&scope=todo")).results.length,1);
  assert.equal((await api("search?q=check&scope=note")).results.length,0);
});

test("IANA time zones account for DST, overlap, spring gap, and advance notification", async () => {
  const {api} = await createApp();
  for(const [timezone,date,time,utc] of [
    ["America/New_York","2026-01-15","09:00","14:00"],
    ["America/New_York","2026-07-15","09:00","13:00"],
    ["America/New_York","2026-11-01","01:30","05:30"],
    ["America/New_York","2026-03-08","02:30","07:30"],
    ["America/Los_Angeles","2026-07-15","09:00","16:00"],
    ["Europe/London","2026-07-15","09:00","08:00"],
    ["Asia/Shanghai","2026-07-15","09:00","01:00"]
  ]){
    await api("auth/profile",{timezone},"PUT");
    const {plan} = await api("plans",{...sample,date,time});
    assert.equal(plan.next_remind_at,Date.parse(date+"T"+utc+":00Z")/1000-900);
  }
});

test("saving the same profile repairs legacy DST without moving overrides or replaying deliveries", async t => {
  const {api,sqlite} = await createApp();
  t.after(() => sqlite.close());
  const profile = {timezone:"America/New_York"};
  await api("auth/profile", profile, "PUT");
  const {plan} = await api("plans", sample);
  const corrected = Date.parse(sample.date + "T12:45:00Z") / 1000;
  const legacy = corrected + 3600;
  const read = () => sqlite.prepare("SELECT * FROM plans WHERE id=?").get(plan.id);
  for (const [next, last, expected] of [
    [legacy, null, corrected],
    [corrected + 1800, null, corrected + 1800],
    [legacy, legacy - 600, legacy],
    [legacy, legacy, legacy]
  ]) {
    sqlite.prepare("UPDATE plans SET next_remind_at=?, last_reminded_at=? WHERE id=?")
      .run(next, last, plan.id);
    await api("auth/profile", profile, "PUT");
    assert.equal(read().next_remind_at, expected);
    await api("plans/" + plan.id, {...sample, title:"新标题"}, "PUT");
    assert.equal(read().next_remind_at, expected);
    assert.equal(read().last_reminded_at, last);
  }
});
