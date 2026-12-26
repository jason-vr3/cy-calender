import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync("frontend/js/holidays.js","utf8");
function load(localStorage = {}) {
  class Today extends Date {
    constructor(...args) { super(...(args.length ? args : ["2028-06-12T10:00:00Z"])); }
    static now() { return +new Today(); }
  }
  return vm.runInNewContext(source + "; Holidays", {Date:Today,localStorage});
}

test("published holidays, work days, substitutions, regional and month filters",()=>{
  const h = load();
  for (const [year, size] of [[2023,33],[2024,36],[2025,33],[2026,39],[2027,34]]) {
    assert.equal(h.annual(year,9).length,size);
    assert.equal(h.annual(year,18).length,17);
  }
  assert.equal(h.entries("2026-02-14",9)[0].work,true);
  assert.equal(h.entries("2026-02-14",1).length,0);
  assert.equal(h.entries("2027-02-13",9)[0].work,false);
  assert.equal(h.entries("2027-02-14",9)[0].work,true);
  assert.equal(h.entries("2026-04-07",18)[0].observed,true);
  assert.equal(h.entries("2027-02-09",2).length,0);
  assert.equal(h.entries("2026-01-01",31).length,3);
  assert.equal(h.annual(2026,0).length,0);
  assert.equal(h.annual(2026,31,10).every(e=>e.date.startsWith("2026-10-")),true);
});

test("federal rules include weekend and cross-year observance without fabricating CN or HK dates",()=>{
  const h = load();
  assert.equal(h.entries("2026-07-03",20)[0].name,"独立日补休");
  assert.equal(h.entries("2026-07-03",4).length,0);
  assert.equal(h.entries("2026-07-04",4)[0].name,"独立日");
  assert.equal(h.entries("2027-12-31",20)[0].name,"元旦补休");
  assert.equal(h.entries("2030-11-28",4)[0].name,"感恩节");
  assert.equal(h.entries("2031-05-26",4)[0].name,"阵亡将士纪念日");
  assert.equal(h.annual(2031,27).length,0);
});

test("automatic updates coalesce, tolerate Sunday substitution, cache valid years and reject partial feeds",async()=>{
  const cache = new Map();
  const storage = { getItem:k=>cache.get(k), setItem:(k,v)=>cache.set(k,v) };
  const h = load(storage);
  const days = [...Array.from({length:15},(_,i)=>"01"+String(i+1).padStart(2,"0")),"1002","1225"];
  const vevent = days.map(md=>({dtstart:["2028"+md],summary:"测试假期"}));
  const data = {vcalendar:[{vevent}]};
  let calls=0;
  const read = async()=>{calls++; return data};
  await Promise.all([h.refresh(2028,2,read),h.refresh(2028,2,read)]);
  assert.equal(calls,1);
  assert.equal(load(storage).annual(2028,18).length,17);
  await load(storage).refresh(2028,2,read);
  assert.equal(calls,1);
  assert.throws(()=>h.normalize("CN",2028,{year:2028,days:[]}));
  assert.throws(()=>h.normalize("HK",2028,{vcalendar:[{vevent:vevent.slice(1)}]}));
  assert.throws(()=>h.normalize("HK",2028,{vcalendar:[{vevent:[...vevent,vevent[0]]}]}));
  cache.set("chrono-holidays-HK2028", JSON.stringify({dates:{"bad-key":"bad"}}));
  assert.equal(load(storage).annual(2028,18).length,0);
});

test("push badge follows the device date, skips other accounts and clears at zero",async()=>{
  const calls=[];
  const now = new Date();
  const day = [now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,"0")).join("-");
  const apply=vm.runInNewContext(readFileSync("frontend/sw.js","utf8")+";applyPushBadge",{
    self:{addEventListener(){}},
    navigator:{setAppBadge:n=>calls.push(n),clearAppBadge:()=>calls.push(0)},
    caches:{open:async()=>({match:async()=>new Response("42")})}
  });
  await apply({owner:3,counts:{[day]:4}});
  await apply({owner:42,counts:{}});
  await apply({owner:42,counts:{[day]:7}});
  await apply({owner:42,counts:{[day]:0}});
  assert.deepEqual(calls,[7,0]);
});
