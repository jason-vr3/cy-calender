// Optional integration suite. Run with Playwright, local Chrome and the project's Wrangler installed.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { chromium } = require("playwright");
const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve("wrangler"))("miniflare");

async function run() {
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: "127.0.0.1",
    workers: [{
      name: "chrono", modules: true, scriptPath: "cloudflare/src/worker.js",
      compatibilityDate: "2025-02-01", d1Databases: ["DB"],
      assets: { directory: path.resolve("frontend"), binding: "ASSETS", routerConfig: { has_user_worker: true } },
      outboundService: () => new Response("mocked", {status: 503})
    }]
  }));
  let browser;
  try {
    const db = await mf.getD1Database("DB");
    const url = (await mf.ready).origin;
    const errors = [];
    // Simulate the original five-table installation, before upgrade.
    const schema = fs.readFileSync("cloudflare/schema.sql","utf8").replace(/^--.*$/gm,"");
    const old = schema.split(";").filter(s => s.trim() && !/reminder_deliveries|idx_plans_(pending|desktop)/.test(s));
    await db.batch(old.map(s => db.prepare(s)));
    await db.prepare("INSERT INTO system_config(key,value) VALUES('existing','keep')").run();
    browser = await chromium.launch({channel:"chrome",headless:true});
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    await page.addInitScript(()=>{
      window.badgeCalls = [];
      Object.defineProperties(navigator,{
        setAppBadge:{value:async n=>window.badgeCalls.push(n)},
        clearAppBadge:{value:async()=>window.badgeCalls.push(0)}
      });
    });
    page.on("pageerror", err => errors.push(err.message));
    page.on("response", res => { if (res.status() >= 500) errors.push(res.url()+" HTTP "+res.status()); });
    page.setDefaultTimeout(8000);
    await page.goto(url+"/manifest.json");
    await page.evaluate(async()=>{
      await caches.open("unrelated");
      await caches.open("chrono-glass-v3");
    });
    const index = await page.goto(url+"/?date=2027-01-31");
    assert.equal(index.status(),200,(await page.textContent("body")).slice(0,300));
    const appleIcon = page.locator('link[rel="apple-touch-icon"]');
    const favicon = await page.request.get(url+"/favicon.ico");
    assert.equal(favicon.status(),200);
    const ico = await favicon.body();
    assert.equal(ico.subarray(0,6).toString("hex"),"000001000300");
    assert.deepEqual([ico[6],ico[22],ico[38]],[16,32,48]);
    assert.equal(await page.locator('link[rel="icon"][href="/favicon.ico"]').count(),1);
    assert.equal(await appleIcon.getAttribute("sizes"), "180x180");
    const manifest = await (await page.request.get(url+"/manifest.json")).json();
    const icons = [await appleIcon.getAttribute("href")];
    for (const size of ["192x192", "512x512"]) {
      icons.push(manifest.icons.find(icon => icon.sizes === size && icon.type === "image/png").src);
    }
    for (const [i, src] of icons.entries()) {
      const response = await page.request.get(new URL(src, url).href);
      assert.equal(response.status(), 200);
      assert.match(response.headers()["content-type"], /^image\/png/);
      const png = await response.body();
      assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      const size = [180, 192, 512][i];
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)], [size,size]);
      assert.equal(png[25], 2, "opaque RGB PNG");
    }
    console.log("PASS home screen icons served as RGB PNGs");
    const status = await page.request.get(url+"/api/auth/status");
    assert.equal(status.status(),200,(await status.text()).slice(0,500));
    assert.ok(await page.locator("#authGate").count(),(await page.textContent("body")).slice(0,300));
    assert.deepEqual(errors,[]);
    await page.waitForFunction(() => typeof authMode !== "undefined" && authMode === "register");
    await page.fill("#authUsername","owner");
    await page.fill("#authPassword","local-calendar-test");
    await page.click("#authSubmitBtn");
    await page.waitForSelector(".day-tile.selected");
    assert.equal((await db.prepare("SELECT value FROM system_config WHERE key='existing'").first()).value, "keep");
    assert.ok(await db.prepare("SELECT name FROM sqlite_master WHERE name='reminder_deliveries'").first());
    console.log("PASS existing schema, registration, sign-in");
    const above = async (first, second) => page.evaluate(([a,b]) =>
      document.querySelector(a).getBoundingClientRect().bottom <=
      document.querySelector(b).getBoundingClientRect().top, [first, second]);
    for (const width of [320, 375, 390, 430, 560, 568]) {
      await page.setViewportSize({width, height:844});
      for (const id of ["btnWeek", "btnMonth"]) {
        await page.click("#"+id);
        assert.equal(await page.locator("#"+id+".active").count(), 1);
        const clipped = await page.evaluate(() => {
          const bar = document.querySelector(".topbar").getBoundingClientRect();
          return [...document.querySelectorAll(".topbar button")].some(button => {
            const r = button.getBoundingClientRect();
            return r.width && (r.left < bar.left || r.right > bar.right);
          });
        });
        assert.equal(clipped, false, "toolbar overflow at "+width+"px in "+id);
        assert.ok(await above(".calendar-stage", ".notes-box"));
        assert.ok(await above(".notes-box", ".plans-box"), "notes first in "+id+" at "+width+"px");
      }
    }
    await page.setViewportSize({width:1440,height:900});
    assert.ok(await above(".notes-box", ".plans-box"), "notes first in desktop sidebar");
    assert.ok(await page.evaluate(() => document.querySelector(".calendar-stage").getBoundingClientRect().right <=
      document.querySelector(".notes-box").getBoundingClientRect().left));
    console.log("PASS mobile toolbar, month/week switching and responsive card order");
    await page.evaluate(async()=>{await navigator.serviceWorker.ready});
    await page.waitForFunction(async()=>!(await caches.keys()).includes("chrono-glass-v3"));
    assert.equal(await page.evaluate(()=>caches.has("unrelated")),true);
    const request = async (p, body, method=body?"POST":"GET") =>
      page.evaluate(([p,body,method])=>api("/api/"+p,{method,body:body&&JSON.stringify(body)}),[p,body,method]);
    await page.click('[onclick="shiftPeriod(1)"]');
    assert.equal(await page.evaluate(()=>selDate),"2027-02-28");
    const text = "计划 <test> / '引号' & 中文";
    await page.fill("#quickPlanInput",text);
    await page.press("#quickPlanInput","Enter");
    await page.waitForSelector(".pr-title");
    assert.equal(await page.textContent(".pr-title"),text);
    assert.equal((await request("bootstrap")).plans[0].date,"2027-02-28");
    await page.click(".pr-body");
    await page.fill("#mPlanDetails","test description");
    await page.click('#quickModal .btn-save');
    await page.waitForSelector("#quickModal",{state:"hidden"});
    await page.fill("#quickNoteInput","记录 <test>");
    await page.press("#quickNoteInput","Shift+Enter");
    await page.locator("#quickNoteInput").pressSequentially("line 2");
    const noteText = "记录 <test>\nline 2";
    assert.equal(await page.inputValue("#quickNoteInput"), noteText);
    await page.press("#quickNoteInput","Enter");
    await page.waitForSelector(".nr-content");
    assert.equal(await page.textContent(".nr-content"), noteText);
    assert.equal((await request("bootstrap")).notes[0].content, noteText);
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({width,height:844});
      await page.waitForSelector(".compact-month");
      const fits = await page.locator(".tile-lunar, .tile-num-wrap, .tile-stream time").evaluateAll(labels =>
        labels.every(el => {
          const tile = el.closest(".day-tile").getBoundingClientRect();
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.left >= tile.left && r.right <= tile.right &&
            el.clientWidth >= el.scrollWidth && r.bottom <= tile.bottom;
        }));
      assert.ok(fits,"lunar dates, holidays and plan times at "+width+"px");
      assert.equal(await page.textContent(".selected .tile-more"),"+1");
      await page.click(".day-tile.selected");
      assert.ok((await page.textContent(".day-agenda .t-chip")).endsWith(text));
      assert.equal(await page.textContent(".day-agenda .t-note"),noteText);
      assert.ok(await page.locator("#notesContainer").evaluate(el => el.scrollHeight <= el.clientHeight + 1),
        "short note fits without scrolling at "+width+"px");
      assert.equal(await page.locator(".day-agenda").evaluate(el => el.previousElementSibling.dataset.date),"2027-02-28");
      await page.click(".day-agenda header button");
      assert.equal(await page.locator(".day-agenda").count(), 0);
    }
    await page.click('[data-date="2027-02-27"]');
    const longNote = "手机随手记\n".repeat(40) + "A".repeat(300) + "末行";
    await page.fill("#quickNoteInput",longNote);
    await page.click(".notes-box .ic-btn");
    await page.waitForSelector(".notes-box .list-toggle:visible");
    for (let i=1; i<=6; i++) {
      await page.fill("#quickPlanInput","计划 "+i+" 会议准备和项目进展核对");
      await page.click(".plans-box .ic-btn");
      await page.waitForFunction(n => document.querySelectorAll(".plan-glass-row").length === n, i);
    }
    await page.click(".day-tile.selected");
    for (const [card, list] of [[".day-agenda",".agenda-list"],[".notes-box","#notesContainer"],[".plans-box","#plansContainer"]]) {
      await page.click(card+" .list-toggle");
      assert.equal(await page.locator(list).evaluate(el =>
        el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1 &&
        el.lastElementChild.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1), true);
      assert.ok((await page.textContent(list)).includes(card === ".plans-box" ? "计划 6" : longNote));
    }
    await page.click('[data-date="2027-02-28"]');
    await page.waitForFunction(() => [...document.querySelectorAll(".side-stack .list-toggle")].every(b => b.hidden));
    await page.click(".day-agenda header button");
    console.log("PASS full mobile notes and plans, expanding long lists and resetting on date change");
    await page.setViewportSize({width:1440,height:900});
    await page.waitForSelector(".compact-month",{state:"detached"});
    assert.equal(await page.locator(".day-tile.selected .t-note").count(), 1);
    console.log("PASS narrow month labels, daily previews, expanded entries and desktop layout");
    const tile = await page.$(".day-tile.selected");
    await page.click('[data-date="2027-02-27"]');
    assert.equal(await tile.evaluate(el=>el.isConnected),true);
    await page.click('[data-date="2027-02-28"]');
    await page.click("#btnWeek");
    assert.equal(await page.locator(".day-tile").count(),7);
    await page.click("#btnMonth");
    await page.click(".check-orb");
    await page.waitForSelector(".plan-glass-row.done");
    console.log("PASS month-end, CRUD, literal text, same-month reuse and week view");
    await page.evaluate(()=>openNotifySettings());
    const feedUrl = await page.inputValue("#icsUrlBox");
    assert.equal((await page.request.head(feedUrl)).status(),200);
    const subscription = await page.request.get(feedUrl);
    assert.match(subscription.headers()["content-type"], /^text\/calendar/);
    assert.ok((await subscription.text()).includes("SUMMARY:[已完成] "+text));
    await page.evaluate(async()=>{
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async()=>{throw Error("denied")}}});
      try { await copyIcsUrl(); } finally { delete navigator.clipboard; }
    });
    assert.match(await page.textContent("#toastPill"),/自动复制失败/);
    await page.click("#settingsModal .nav-circle");
    console.log("PASS calendar subscription URL, HEAD, completed events and copy failure");
    const notes = Array.from({length:1500},(_,i)=>({date:"2019-02-03",content:"archive "+i}));
    notes[0].content="remote marker";
    await request("backup/import",{notes});
    assert.equal((await request("bootstrap?from=2027-01-01&to=2027-03-01")).notes.length,2);
    await page.fill("#searchInput","remote marker");
    await page.click(".s-item");
    await page.waitForFunction(()=>selDate==="2019-02-03" && store.notes.length===1500);
    await page.click("#periodTriggerBtn");
    await page.waitForSelector(".ym-day-btn.has-dot");
    await page.keyboard.press("Escape");
    await page.evaluate(()=>{jumpDate("2027-02-28");jumpDate("2018-05-06");jumpDate("2027-02-28");});
    await page.waitForFunction(()=>!regionRequest && store.notes.length===2);
    assert.equal(await page.textContent(".pr-title"),text);
    console.log("PASS 1500-row local D1 import, cross-year search, mini-calendar and rapid navigation");
    await page.evaluate(async()=>{
      const account={username:"member",password:"local-test-only"};
      await api("/api/admin/users",{method:"POST",body:JSON.stringify(account)});
      const {token}=await api("/api/auth/login",{method:"POST",body:JSON.stringify(account)});
      const {notes}=await api("/api/backup/export");
      const remote=(path,body)=>fetch("/api/"+path,{
        headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
        method:body?"POST":"GET",body:body&&JSON.stringify(body)
      });
      const conflict=await remote("backup/import",{
        plans:[{date:"2028-11-02",title:"rolled back"}],notes:[notes[0]]
      });
      if(conflict.status!==409)throw Error("Expected 409, got "+conflict.status+" "+await conflict.text());
      const other=await (await remote("bootstrap")).json();
      if(other.plans.length || other.notes.length)throw Error("Unexpected partial import");
    });
    const missing=await request("plans",{date:"2027-02-28",title:"deleted on another device"});
    await request("plans",{date:"2027-02-28",title:"remaining"});
    await page.evaluate(()=>bootstrapData());
    await request("plans/"+missing.plan.id,undefined,"DELETE");
    await page.evaluate(async()=>{ctxTargetDate=selDate;await ctxMarkAllDone()});
    assert.match(await page.textContent("#toastPill"),/已完成 1 项，1 项未完成/);
    console.log("PASS cross-account rollback and partial bulk completion");
    await request("settings/notifications",{notify_config:{desktop_enabled:true,sound_enabled:false}},"PUT");
    await page.evaluate(()=>{currentUser.notify_config={desktop_enabled:true,sound_enabled:false};stopPolling()});
    const a=await request("plans",{date:"2027-02-28",title:"one"});
    const b=await request("plans",{date:"2027-02-28",title:"two"});
    await db.prepare("UPDATE plans SET desktop_ack=0,next_remind_at=1 WHERE id=?").bind(a.plan.id).run();
    await db.prepare("UPDATE plans SET desktop_ack=0,next_remind_at=2 WHERE id=?").bind(b.plan.id).run();
    await page.evaluate(()=>Promise.all([pollDueReminders(),pollDueReminders()]));
    assert.equal(await page.textContent("#islandTitle"),"one");
    assert.deepEqual((await request("reminders/poll")).due.map(p=>p.title),["two"]);
    await page.click("#liquidIsland button:last-child");
    await page.waitForFunction(()=>islandPlanId!==null && document.querySelector("#islandTitle").textContent==="two");
    await page.waitForFunction(async()=>!(await api("/api/reminders/poll")).due.length);
    await page.evaluate(()=>dismissIsland());
    await page.evaluate(()=>{currentUser.notify_config.desktop_enabled=false});
    await db.prepare("UPDATE plans SET desktop_ack=0 WHERE id=?").bind(b.plan.id).run();
    await page.evaluate(()=>pollDueReminders());
    assert.equal((await request("reminders/poll")).due.length,1);
    console.log("PASS simultaneous reminders, individual acknowledgement, snooze and disabled state");
    await page.evaluate(async()=>{
      await navigator.serviceWorker.ready;
      await fetch("/?date=2025-03-03"); await fetch("/?date=2025-03-04");
    });
    assert.deepEqual(await page.evaluate(async()=>{
      const name=(await caches.keys()).find(k=>k.startsWith("chrono-glass-"));
      const keys=await (await caches.open(name)).keys();
      return [!!navigator.serviceWorker.controller,keys.length,keys.some(k=>k.url.includes("?"))];
    }),[true,9,false]);
    const download = async (selector,name) => {
      const pending = page.waitForEvent("download");
      await page.click(selector);
      const file = await pending;
      assert.match(file.suggestedFilename(),/\.xlsx$/);
      assert.equal(fs.readFileSync(await file.path()).subarray(0,4).toString("hex"), "504b0304");
      if (process.env.EXPORT_TEST_DIR) await file.saveAs(path.resolve(process.env.EXPORT_TEST_DIR,name+".xlsx"));
    };
    assert.equal(await page.evaluate(()=>performance.getEntriesByType("resource").some(r=>r.name.endsWith("xlsx.js"))),false);
    await request("notes",{date:"2027-02-28",content:"=1+1"});
    await page.click("#userAvatarBtn");
    assert.equal(await page.textContent("#editionName"),"Cloudflare 云端版 v3.0");
    assert.equal(await page.textContent(".edition-info a"),"作者 jason-vr3");
    await page.click("#btnExcel");
    await page.click('#excelPeriods [data-period="all"]');
    await download("#excelSave","calendar");
    await page.click('#excelPeriods [data-period="custom"]');
    await page.fill("#excelFrom","2027-02-28");
    await page.fill("#excelTo","2027-02-28");
    await page.uncheck("#xlsPlans");
    await download("#excelSave","notes");
    await page.click("#excelModal .btn-cancel");
    await page.setViewportSize({width:390,height:844});
    await page.click("#btnHolidays");
    await page.selectOption("#holidayYear","2026");
    for (const region of ["HK","US"]) await page.click('#holidayRegions [data-region="'+region+'"]');
    await page.waitForFunction(()=>document.querySelector("#holidaySaveState").textContent==="已保存");
    assert.equal((await request("bootstrap?preferences=1")).user.holiday_mask,31);
    await download("#exportHolidays","holidays");
    await page.selectOption("#holidayMonth","10");
    assert.equal(await page.locator('#holidayList [data-day="2026-10-01"] [data-region]').count(),2);
    await page.click('#holidayList [data-day="2026-10-01"]');
    await page.waitForSelector('[data-date="2026-10-01"].selected');
    await page.waitForFunction(()=>!regionRequest);
    assert.equal(await page.locator(".day-agenda .holiday-tag, #holidayStrip:visible .holiday-tag").count(),2);
    console.log("PASS lazy XLSX, range selection, holiday comparison, saved regions and mobile jump");
    await page.setViewportSize({width:1440,height:900});
    await page.clock.setFixedTime(new Date("2027-03-01T09:00:00"));
    await page.evaluate(()=>{refreshToday();goToday()});
    await page.waitForFunction(()=>!regionRequest);
    assert.equal(await page.getAttribute(".day-tile.is-today","data-date"),"2027-03-01");
    assert.equal(await page.getAttribute(".day-tile.selected","data-date"),"2027-03-01");
    await page.fill("#quickPlanInput","今天的任务");
    await page.press("#quickPlanInput","Enter");
    await page.waitForFunction(()=>badgeCalls.at(-1)===1);
    assert.equal(await page.textContent("#todayCount"),"1");
    await page.click('[data-date="2027-03-02"]');
    assert.equal(await page.textContent("#todayCount"),"1");
    await page.click(".capsule-action");
    await page.click(".check-orb");
    await page.waitForFunction(()=>badgeCalls.at(-1)===0 && document.querySelector("#todayCount").hidden);
    await page.click(".check-orb");
    await page.waitForFunction(()=>badgeCalls.at(-1)===1);
    await page.evaluate(()=>logout());
    assert.equal(await page.evaluate(()=>badgeCalls.at(-1)),0);
    await page.waitForSelector("#authGate.open");
    assert.equal(await page.locator(".day-tile").count(),0);
    assert.deepEqual(errors,[]);
    console.log("PASS service worker cache, date rollover and logout");
  } finally {
    await browser?.close();
    await mf.dispose();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
