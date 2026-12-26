// Account-specific display preferences. The workday recurrence rule stays independent.
let holidayMask = 25;
const toolEl = id => document.getElementById(id);
const holidayShort = { CN: "内地", HK: "香港", US: "美国" };
const holidayYear = toolEl("holidayYear"), holidayMonth = toolEl("holidayMonth");

function holidayMarkers(items) {
  if (!items.length) return "";
  const markers = items.map(({region,name,work}) => {
    const label = holidayShort[region] + " · " + name;
    return `<span class="holiday-tag" data-region="${region}" title="${esc(label)}" aria-label="${esc(label)}"><b>${holidayShort[region]}</b><i>${esc(work ? "补班" : name)}</i></span>`;
  });
  return '<div class="holiday-markers' + (items.length > 1 ? ' multiple' : '') + '">' + markers.join("") + '</div>';
}
function holidayLabels(date) {
  return Holidays.entries(date,holidayMask).map(({region,name}) =>
    `<span class="holiday-tag" data-region="${region}">${holidayShort[region]} · ${esc(name)}</span>`).join("");
}
function showSelectedHolidays() {
  const strip = toolEl("holidayStrip");
  strip.innerHTML = holidayLabels(selDate);
  strip.hidden = !strip.innerHTML || matrix.querySelector(".day-agenda") !== null;
}

function loadHolidayYears(years) {
  for (const year of years) {
    if (year <= 2027 || year > new Date().getFullYear() + 1) continue;
    Holidays.refresh(year,holidayMask,api).then(changed => {
      if (!currentUser || !changed) return;
      if (Math.abs(curY - year) <= 1) {
        const expanded = matrix.querySelector(".day-agenda");
        renderMatrix();
        if (expanded) expandDay(selDate);
        showSelectedHolidays();
      }
      if (+holidayYear.value === year && toolEl("holidayModal").classList.contains("open")) renderHolidays();
    });
  }
}

function openHolidays() {
  stopSpreadsheet();
  const now = new Date().getFullYear();
  holidayYear.replaceChildren();
  const years = new Set([curY]);
  for (let year = 2021; year <= now + 5; year++) years.add(year);
  for (const year of [...years].sort((a,b)=>a-b)) holidayYear.add(new Option(year+"年",year));
  holidayYear.value = String(curY);
  holidayMonth.replaceChildren(new Option("全年",0));
  for (let month=1; month<=12; month++) holidayMonth.add(new Option(month+"月",month));
  toolEl("holidaySaveState").textContent = "";
  renderHolidays();
  openModal("holidayModal");
}

function holidayTable() {
  const regions = Holidays.selected(holidayMask);
  const year = Number(holidayYear.value), month = Number(holidayMonth.value);
  const data = Holidays.forYear(year);
  const missing = regions.filter(r => !data[r]);
  const rows = Holidays.annual(year,holidayMask,month).map(({date,items}) => [
    date, WK[parseD(date).getDay()],
    ...regions.map(r => items.find(e=>e.region===r)?.name || (data[r] ? "" : "待更新"))
  ]);
  return {year,month,regions,missing,rows};
}

function renderHolidays() {
  const {year,regions,missing,rows} = holidayTable();
  loadHolidayYears([year]);
  for (const button of toolEl("holidayRegions").children) {
    button.setAttribute("aria-pressed",String(regions.includes(button.dataset.region)));
  }
  toolEl("showWork").checked = !!(holidayMask & Holidays.flags.work);
  toolEl("showObserved").checked = !!(holidayMask & Holidays.flags.observed);
  const info = [];
  if (missing.length) info.push(missing.map(r=>holidayShort[r]).join("、") + "暂缺全年数据，不能据此判断是否上班");
  if (regions.includes("US")) info.push("美国按联邦规则计算，含节日当天");
  if (regions.includes("HK")) info.push("香港不重复列出普通星期日");
  toolEl("holidayStatus").textContent = info.join("。");
  toolEl("exportHolidays").disabled = !rows.length || !!exportWorker;
  const list = toolEl("holidayList");
  list.scrollTop = 0;
  if (!rows.length) {
    list.innerHTML = '<div class="empty-state">' + (regions.length ? "所选范围暂无可列出的假期" : "请选择上方地区，关闭全部可隐藏日历上的假期") + '</div>';
    return;
  }
  const columns = regions.map(r=>`<b data-region="${r}">${holidayShort[r]}</b>`).join("");
  list.style.setProperty("--regions",regions.length);
  list.innerHTML = '<div class="holiday-row holiday-head"><b>日期</b>'+columns+'</div>' +
    rows.map(([date,weekday,...cells]) =>
      `<button type="button" data-day="${date}" class="holiday-row${date===TODAY?" current":""}">
        <span>${date.slice(5).replace("-","/")}<small>${weekday}</small></span>
        ${cells.map((cell,i)=>cell ? `<span data-region="${regions[i]}">${esc(cell)}</span>` : "<span>—</span>").join("")}
      </button>`).join("");
}
holidayYear.onchange = holidayMonth.onchange = () => {
  stopSpreadsheet();
  renderHolidays();
};
toolEl("holidayList").onclick = e => {
  const date = e.target.closest("[data-day]")?.dataset.day;
  if (date) {
    closeModal("holidayModal");
    jumpDate(date);
    if (narrowCalendar.matches && viewMode === "month") expandDay(date);
  }
};

let savingSettings = Promise.resolve();
function toggleHolidayOption(flag) {
  stopSpreadsheet();
  holidayMask ^= flag;
  const mask = holidayMask, token = getToken();
  renderHolidays();
  renderMatrix();
  showSelectedHolidays();
  const state = toolEl("holidaySaveState");
  state.textContent = "同步中…";
  savingSettings = savingSettings.then(async()=>{
    if (token !== getToken()) return;
    try {
      await api("/api/settings/holidays",{method:"PUT",body:JSON.stringify({mask})});
      if (mask===holidayMask && token===getToken()) state.textContent = "已保存";
    } catch {
      if (mask===holidayMask && token===getToken()) state.textContent = "同步失败，仅本次有效";
    }
  });
}
toolEl("holidayRegions").onclick = e => {
  const r = e.target.closest("[data-region]")?.dataset.region;
  if (r) toggleHolidayOption(Holidays.flags[r]);
};
toolEl("showWork").onchange = ()=>toggleHolidayOption(Holidays.flags.work);
toolEl("showObserved").onchange = ()=>toggleHolidayOption(Holidays.flags.observed);

// Only use the cached month when it actually includes today. No badge polling timer.
let badgeRevision = 0;
// Share only the account ID with the push handler, never the login token.
let badgeOwner, ownerWrite = Promise.resolve();
function rememberBadgeOwner(owner) {
  if (!navigator.setAppBadge || !window.caches || badgeOwner === owner) return;
  badgeOwner = owner;
  ownerWrite = ownerWrite.then(async () => {
    const store = await caches.open("chrono-badge-device");
    if (owner == null) await store.delete("/__chrono-badge-owner");
    else await store.put("/__chrono-badge-owner", new Response(String(owner)));
  }).catch(() => { badgeOwner = undefined; });
}
async function syncBadge(remote = false) {
  const revision = ++badgeRevision;
  if (!currentUser) return;
  rememberBadgeOwner(currentUser.id);
  const date = dateString(new Date());
  const coversToday = !loadedRange || (date >= loadedRange.from && date <= loadedRange.to);
  try {
    const count = remote || !coversToday ? (await api("/api/todo-count?date=" + date)).count :
      (byDate.get(date)?.plans || []).filter(p=>!p.done).length;
    if (revision !== badgeRevision || !currentUser || !Number.isInteger(count)) return;
    const el = toolEl("todayCount");
    el.hidden = count === 0;
    el.textContent = count > 99 ? "99+" : String(count);
    el.title = "今天还有 " + count + " 项工作计划";
    if (count) await navigator.setAppBadge?.(count);
    else await navigator.clearAppBadge?.();
  } catch { /* Offline and unsupported platforms keep the calendar usable. */ }
}

function resetCalendarTools() {
  rememberBadgeOwner(null);
  badgeRevision++;
  toolEl("todayCount").hidden = true;
  navigator.clearAppBadge?.().catch(()=>{});
  toolEl("holidayStrip").replaceChildren();
  toolEl("holidayStrip").hidden = true;
  holidayMask = 25;
}

// The XLSX writer lives in a short-lived dedicated worker and is not preloaded.
let exportWorker = null, fileUrl = "";
function stopSpreadsheet() {
  exportWorker?.terminate();
  exportWorker = null;
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = "";
  toolEl("excelSave").disabled = false;
  toolEl("exportHolidays").disabled = false;
  toolEl("excelStatus").replaceChildren();
  toolEl("holidayFoot").textContent = "点日期跳转 · 地区多选会同步到日历，不改变工作日提醒";
}
function startSpreadsheet(job, name, isHoliday = false) {
  if (exportWorker || !currentUser) return;
  stopSpreadsheet();
  const status = toolEl(isHoliday ? "holidayFoot" : "excelStatus");
  const button = toolEl(isHoliday ? "exportHolidays" : "excelSave");
  button.disabled = true;
  status.textContent = "正在生成工作簿…";
  const fail = message => {
    stopSpreadsheet();
    status.textContent = message || "导出失败，请稍后重试";
  };
  try {
    const worker = exportWorker = new Worker("/js/xlsx.js");
    worker.onerror = () => { if (worker === exportWorker) fail("导出模块加载失败，请联网再试"); };
    worker.onmessage = ({data}) => {
      if (worker !== exportWorker) return;
      if (data.error) return fail(data.error);
      worker.terminate();
      exportWorker = null;
      button.disabled = false;
      const a = document.createElement("a");
      fileUrl = URL.createObjectURL(data.blob);
      a.href = fileUrl;
      a.download = name + ".xlsx";
      a.textContent = "若未下载，点此保存 Excel";
      status.replaceChildren(a);
      a.click();
    };
    worker.postMessage(job);
  } catch (err) { fail(err.message); }
}
function setExcelPeriod(period) {
  stopSpreadsheet();
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  let start = now, end = now;
  if (period === "week") {
    const first = now.getDate() - (now.getDay()+6)%7;
    start = new Date(y,m,first);
    end = new Date(y,m,first+6);
  } else if (period === "month") {
    start = new Date(y,m,1);
    end = new Date(y,m+1,0);
  } else if (period === "year") {
    start = new Date(y,0,1);
    end = new Date(y,11,31);
  }
  for (const b of toolEl("excelPeriods").children) b.classList.toggle("active",b.dataset.period===period);
  const from = toolEl("excelFrom"), to = toolEl("excelTo");
  from.disabled = to.disabled = period==="all";
  toolEl("excelDates").style.display = period==="all" ? "none" : "";
  if (period!=="custom") { from.value=dateString(start); to.value=dateString(end); }
}
function openExcel() {
  closeModal("accountModal");
  toolEl("excelForm").reset();
  toolEl("xlsDone").disabled = false;
  setExcelPeriod("month");
  openModal("excelModal");
}
toolEl("excelPeriods").onclick = e => { if (e.target.dataset.period) setExcelPeriod(e.target.dataset.period); };
toolEl("excelFrom").oninput = toolEl("excelTo").oninput = ()=>setExcelPeriod("custom");
toolEl("xlsPlans").onchange = e => { toolEl("xlsDone").disabled = !e.target.checked; };
toolEl("excelForm").onchange = stopSpreadsheet;
toolEl("excelForm").onsubmit = e => {
  e.preventDefault();
  const status = toolEl("excelStatus");
  const plans = toolEl("xlsPlans").checked, notes = toolEl("xlsNotes").checked;
  if (!plans && !notes) { status.textContent = "请至少选择工作计划或随手记"; return; }
  const params = new URLSearchParams({lists:plans && notes ? "both" : plans ? "plans" : "notes"});
  let range = "全部";
  if (!toolEl("excelFrom").disabled) {
    const from = toolEl("excelFrom").value, to = toolEl("excelTo").value;
    if (!from || !to || from > to || to.length!==10 || from.length!==10) {
      status.textContent = "请选择有效的日期范围"; return;
    }
    params.set("from",from);
    params.set("to",to);
    range = from+"至"+to;
  }
  startSpreadsheet({query:params.toString(),token:getToken(),plans,notes,range,
    done:toolEl("xlsDone").checked,summary:toolEl("xlsSummary").checked},"行历_工作记录_"+range);
};
toolEl("exportHolidays").onclick = ()=>{
  const {year,month,regions,rows} = holidayTable();
  if (!rows.length) return;
  startSpreadsheet({headers:["日期","星期",...regions.map(r=>Holidays.regions[r])],rows},
    "行历_假期_"+year+"年"+(month?month+"月":""),true);
};
