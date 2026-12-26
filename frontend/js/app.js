/* ==========================================================================
   行历 Chrono — Production Frontend Application Logic
   Unified Client for Python FastAPI (Windows/VPS/Docker) & Cloudflare Workers
   ========================================================================== */

const VALID_THEMES = ["aurora", "alpine", "titanium"];
const REMIND_LABELS = {
  "0": "准点提醒",
  "5": "提前5分",
  "15": "提前15分",
  "30": "提前30分",
  "60": "提前1小时",
  "1440": "提前1天"
};
const REPEAT_LABELS = {
  "daily": "每天",
  "workday": "工作日",
  "weekly": "每周",
  "monthly": "每月",
  "yearly": "每年"
};

// Built-in Solar Terms, Festivals & Official Holiday Adjustments (2025-2028)
const FESTIVALS = {
  "2026-01-01": { fest: "元旦", badge: "rest" },
  "2026-01-02": { badge: "rest" },
  "2026-01-03": { badge: "rest" },
  "2026-01-04": { badge: "work" },
  "2026-02-15": { badge: "rest" },
  "2026-02-16": { fest: "除夕", badge: "rest" },
  "2026-02-17": { fest: "春节", badge: "rest" },
  "2026-02-18": { badge: "rest" },
  "2026-02-19": { badge: "rest" },
  "2026-02-20": { badge: "rest" },
  "2026-02-21": { badge: "rest" },
  "2026-02-22": { badge: "rest" },
  "2026-02-23": { badge: "rest" },
  "2026-02-28": { badge: "work" },
  "2026-04-04": { badge: "rest" },
  "2026-04-05": { fest: "清明", badge: "rest" },
  "2026-04-06": { badge: "rest" },
  "2026-05-01": { fest: "劳动节", badge: "rest" },
  "2026-05-02": { badge: "rest" },
  "2026-05-03": { badge: "rest" },
  "2026-05-04": { badge: "rest" },
  "2026-05-05": { badge: "rest" },
  "2026-05-09": { badge: "work" },
  "2026-06-19": { fest: "端午", badge: "rest" },
  "2026-06-20": { badge: "rest" },
  "2026-06-21": { badge: "rest" },
  "2026-09-25": { fest: "中秋", badge: "rest" },
  "2026-09-26": { badge: "rest" },
  "2026-09-27": { badge: "rest" },
  "2026-10-01": { fest: "国庆", badge: "rest" },
  "2026-10-02": { badge: "rest" },
  "2026-10-03": { badge: "rest" },
  "2026-10-04": { badge: "rest" },
  "2026-10-05": { badge: "rest" },
  "2026-10-06": { badge: "rest" },
  "2026-10-07": { badge: "rest" },
  "2026-10-10": { badge: "work" },
  "2026-12-21": { fest: "冬至" },
  "2026-12-24": { fest: "平安夜" },
  "2026-12-25": { fest: "圣诞" },
  "2027-01-01": { fest: "元旦", badge: "rest" },
  "2027-01-02": { badge: "rest" },
  "2027-01-03": { badge: "rest" },
  "2027-01-05": { fest: "小寒" },
  "2027-01-20": { fest: "大寒" },
  "2027-02-04": { fest: "立春" },
  "2027-02-05": { fest: "除夕", badge: "rest" },
  "2027-02-06": { fest: "春节", badge: "rest" },
  "2027-02-07": { badge: "rest" },
  "2027-02-08": { badge: "rest" },
  "2027-02-09": { badge: "rest" },
  "2027-02-10": { badge: "rest" },
  "2027-02-11": { badge: "rest" },
  "2027-04-05": { fest: "清明", badge: "rest" },
  "2027-05-01": { fest: "劳动节", badge: "rest" },
  "2027-06-09": { fest: "端午", badge: "rest" },
  "2027-09-15": { fest: "中秋", badge: "rest" },
  "2027-10-01": { fest: "国庆", badge: "rest" }
};

const CN_M = ["正月","二月","三月","四月","五月","六月","七月","八月","九月","十月","冬月","腊月"];
const CN_D = ["","初一","初二","初三","初四","初五","初六","初七","初八","初九","初十",
  "十一","十二","十三","十四","十五","十六","十七","十八","十九","二十",
  "廿一","廿二","廿三","廿四","廿五","廿六","廿七","廿八","廿九","三十"];
const WK = ["周日","周一","周二","周三","周四","周五","周六"];

// App State
const nowInit = new Date();
let TODAY = fmt(nowInit.getFullYear(), nowInit.getMonth(), nowInit.getDate());
let curY = nowInit.getFullYear();
let curM = nowInit.getMonth();
let selDate = TODAY;
let pickerYear = curY;
let pickerMonth = curM;

let viewMode = "month";
let activeCat = "work";
let searchScope = "all";
let ctxTargetDate = TODAY;
let modalType = "plan";
let editId = null;
let islandPlanId = null;
let authMode = "login";
let currentUser = null;
let pollTimer = null;

let store = { plans: [], notes: [] };
let loadedRange = null;
let lastLoadedDate = selDate;
let regionRequest = null;
let activity = null;
let activityRequest = null;
let byDate = new Map();

function indexDates() {
  byDate = new Map();
  for (const key of ["plans", "notes"]) {
    for (const row of store[key]) {
      if (!byDate.has(row.date)) byDate.set(row.date, { plans: [], notes: [] });
      byDate.get(row.date)[key].push(row);
    }
  }
}

function dataChanged() {
  activity = null;
  activityRequest?.abort();
  activityRequest = null;
  regionRequest?.abort();
  regionRequest = null;
  indexDates();
  renderAll();
}

function currentRange() {
  // The outer weeks also cover the adjacent month tiles and week view.
  const start = new Date(curY, curM - 1, -5);
  const end = new Date(curY, curM + 2, 6);
  return { from: dateString(start), to: dateString(end) };
}

function dateString(d) { return fmt(d.getFullYear(), d.getMonth(), d.getDate()); }

function coversMonth(range) {
  return !range || (range.from <= dateString(new Date(curY, curM, -5)) &&
    range.to >= dateString(new Date(curY, curM + 1, 6)));
}

async function loadCalendar() {
  regionRequest?.abort();
  const request = regionRequest = new AbortController();
  try {
    const params = new URLSearchParams(currentRange());
    const data = await api("/api/bootstrap?" + params, { signal: request.signal });
    if (request.signal.aborted) return false;
    loadedRange = data.range || null;
    store = { plans: data.plans || [], notes: data.notes || [] };
    indexDates();
    return data.user;
  } finally {
    if (regionRequest === request) regionRequest = null;
  }
}

// Check URL query `?date=YYYY-MM-DD` (e.g. clicked from Bark or Web Push notification!)
try {
  const urlDate = new URLSearchParams(window.location.search).get("date");
  if (urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate)) {
    selDate = urlDate;
    const d = parseD(urlDate);
    curY = d.getFullYear();
    curM = d.getMonth();
  }
} catch (e) {}

// Helpers
function fmt(y, m, d) {
  return `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
function parseD(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function esc(s) {
  return String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function getToken() {
  try { return localStorage.getItem("chrono_jwt") || ""; } catch (e) { return ""; }
}
function setToken(tok) {
  try {
    if (tok) localStorage.setItem("chrono_jwt", tok);
    else localStorage.removeItem("chrono_jwt");
  } catch (e) {}
}

async function api(path, options = {}) {
  const headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
  const tok = getToken();
  if (tok) headers["Authorization"] = `Bearer ${tok}`;
  const res = await fetch(path, Object.assign({}, options, { headers }));
  if (tok && tok !== getToken()) throw new DOMException("会话已变更", "AbortError");
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    logout();
    throw new Error("登录状态已过期，请重新登录");
  }
  const data = await res.json().catch(() => { throw new Error("无法读取服务器响应，请检查部署或网络连接"); });
  if (tok && tok !== getToken()) throw new DOMException("会话已变更", "AbortError");
  if (!res.ok) {
    throw new Error(data.detail || data.error || `请求失败 (${res.status})`);
  }
  return data;
}

function showToast(msg) {
  const t = document.getElementById("toastPill");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._tm);
  t._tm = setTimeout(() => t.classList.remove("show"), 2400);
}

// Web Audio Crystal Chime
function playChime() {
  try {
    const cfg = (currentUser && currentUser.notify_config) || {};
    if (cfg.sound_enabled === false) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const cleanup = setTimeout(() => ctx.close().catch(() => {}), 2500);
    [587.33, 880, 1174.66].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine";
      o.frequency.setValueAtTime(f, ctx.currentTime + i * 0.08);
      g.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.08);
      g.gain.exponentialRampToValueAtTime(0.11, ctx.currentTime + i * 0.08 + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.08 + 0.72);
      o.connect(g); g.connect(ctx.destination);
      if (i === 2) o.onended = () => {
        clearTimeout(cleanup);
        if (ctx.state !== "closed") ctx.close().catch(() => {});
      };
      o.start(ctx.currentTime + i * 0.08);
      o.stop(ctx.currentTime + i * 0.08 + 0.76);
    });
  } catch (e) {}
}

// Theme Engine (Default: 晨曦流光 'aurora')
function applyTheme(name, btn, syncRemote = false) {
  const target = VALID_THEMES.includes(name) ? name : "aurora";
  document.body.setAttribute("data-theme", target);
  try { localStorage.setItem("chrono_theme", target); } catch (e) {}
  document.querySelectorAll(".topbar .liquid-capsule [onclick^='applyTheme']").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  else {
    const m = Array.from(document.querySelectorAll("[onclick^='applyTheme']")).find(b => b.getAttribute("onclick").includes(`'${target}'`));
    if (m) m.classList.add("active");
  }
  if (syncRemote && currentUser) {
    api("/api/auth/theme", { method: "PUT", body: JSON.stringify({ theme: target }) }).catch(() => {});
  }
}

try {
  const savedTheme = localStorage.getItem("chrono_theme");
  applyTheme(savedTheme && VALID_THEMES.includes(savedTheme) ? savedTheme : "aurora");
} catch (e) {
  applyTheme("aurora");
}

// Chinese Lunar Formatter
let lunarFormatter;
const lunarCache = new Map();
function lunarOf(dObj, dStr) {
  if (lunarCache.has(dStr)) return lunarCache.get(dStr);
  const f = FESTIVALS[dStr] || {};
  try {
    lunarFormatter ||= new Intl.DateTimeFormat("zh-CN-u-ca-chinese", { month: "numeric", day: "numeric" });
    const parts = lunarFormatter.formatToParts(dObj);
    let mr = "", dn = 1;
    parts.forEach(p => {
      if (p.type === "month") mr = p.value;
      if (p.type === "day") dn = parseInt(p.value, 10) || 1;
    });
    const leap = mr.includes("闰") ? "闰" : "";
    const mi = (parseInt(mr.replace(/[^\d]/g, ""), 10) || 1) - 1;
    const ms = leap + (CN_M[mi] || "");
    const ds = CN_D[dn] || "";
    let lunarFest = f.fest || "";
    if (!lunarFest) {
      if (ms === "正月" && dn === 1) lunarFest = "春节";
      else if (ms === "正月" && dn === 15) lunarFest = "元宵";
      else if (ms === "五月" && dn === 5) lunarFest = "端午";
      else if (ms === "七月" && dn === 7) lunarFest = "七夕";
      else if (ms === "八月" && dn === 15) lunarFest = "中秋";
      else if (ms === "九月" && dn === 9) lunarFest = "重阳";
      else if (ms === "腊月" && dn === 8) lunarFest = "腊八";
    }
    const result = {
      short: lunarFest || (dn === 1 ? ms : ds),
      full: `${ms}${ds}` + (lunarFest ? ` · ${lunarFest}` : ""),
      isFest: Boolean(lunarFest),
      badge: f.badge || ""
    };
    if (lunarCache.size >= 366) lunarCache.delete(lunarCache.keys().next().value);
    lunarCache.set(dStr, result);
    return result;
  } catch (e) {
    return { short: f.fest || "", full: f.fest || "", isFest: Boolean(f.fest), badge: f.badge || "" };
  }
}

// ==========================================================================
// Authentication & Bootstrap
// ==========================================================================
async function showAuthGate() {
  stopPolling();
  const gate = document.getElementById("authGate");
  gate.classList.add("open");
  try {
    const st = await api("/api/auth/status");
    const notice = document.getElementById("authNotice");
    const tabs = document.getElementById("authSwitchTabs");
    if (!st.has_users) {
      notice.style.display = "block";
      notice.textContent = "首次启动初始化：请创建首个管理员账号（创建完成后系统将自动关闭陌生人公开注册，保障公网安全）。";
      tabs.style.display = "none";
      setAuthMode("register");
    } else if (st.allow_registration) {
      notice.style.display = "none";
      tabs.style.display = "inline-flex";
      setAuthMode("login");
    } else {
      notice.style.display = "none";
      tabs.style.display = "none";
      setAuthMode("login");
    }
  } catch (e) {
    setAuthMode("login");
    const notice = document.getElementById("authNotice");
    notice.style.display = "block";
    notice.textContent = e.message;
  }
}

function setAuthMode(mode) {
  authMode = mode;
  const isReg = mode === "register";
  document.getElementById("authTitle").textContent = isReg ? "创建行历账号" : "登录行历";
  document.getElementById("authNickGroup").style.display = isReg ? "flex" : "none";
  document.getElementById("authSubmitBtn").textContent = isReg ? "注册并进入日历" : "进入我的日历";
  document.getElementById("tabAuthLogin").classList.toggle("active", !isReg);
  document.getElementById("tabAuthReg").classList.toggle("active", isReg);
}

async function submitAuth(ev) {
  ev.preventDefault();
  const username = document.getElementById("authUsername").value.trim();
  const password = document.getElementById("authPassword").value;
  const display_name = document.getElementById("authDisplayName").value.trim() || username;
  if (!username || !password) return;
  const btn = document.getElementById("authSubmitBtn");
  btn.disabled = true;
  try {
    const endpoint = authMode === "register" ? "/api/auth/register" : "/api/auth/login";
    const res = await api(endpoint, {
      method: "POST",
      body: JSON.stringify({ username, password, display_name })
    });
    setToken(res.token);
    document.getElementById("authPassword").value = "";
    await bootstrapData();
    if (!currentUser) return;
    showToast(`欢迎回来，${currentUser.display_name}`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
}

function logout() {
  setToken("");
  currentUser = null;
  regionRequest?.abort();
  activityRequest?.abort();
  searchRequest?.abort();
  clearTimeout(searchTimer);
  clearTimeout(islandTimeout);
  reminderQueue.length = 0;
  islandPlanId = null;
  loadedRange = activity = null;
  store = { plans: [], notes: [] };
  indexDates();
  ["accountModal", "settingsModal", "quickModal", "searchPopover", "ymPopover"].forEach(closeModal);
  document.getElementById("liquidIsland").classList.remove("show");
  for (const id of ["matrixGrid", "plansContainer", "notesContainer", "searchResults", "adminUsersList"]) {
    document.getElementById(id).replaceChildren();
  }
  for (const input of document.querySelectorAll("#settingsModal input, #quickModal input, #quickModal textarea, #searchInput, #quickPlanInput, #quickNoteInput")) {
    if (!["checkbox", "radio"].includes(input.type)) input.value = "";
  }
  showAuthGate();
}

async function bootstrapData() {
  if (!getToken()) {
    await showAuthGate();
    return;
  }
  try {
    const user = await loadCalendar();
    if (!user) return;
    currentUser = user;
    document.getElementById("authGate").classList.remove("open");
    activity = null;
    if (currentUser.theme && VALID_THEMES.includes(currentUser.theme)) {
      applyTheme(currentUser.theme, null, false);
    }
    const firstChar = (currentUser.display_name || currentUser.username || "我").slice(0, 1).toUpperCase();
    document.getElementById("userAvatarBtn").textContent = firstChar;
    renderAll();
    startPolling();
  } catch (e) {
    if (e.name !== "AbortError") {
      if (!currentUser) await showAuthGate();
      showToast(e.message);
      throw e;
    }
  }
}

// ==========================================================================
// Top-Left Year-Month & Mini Calendar Picker (左上角年月+缩小版日历选择器)
// ==========================================================================
function toggleYmPopover() {
  const pop = document.getElementById("ymPopover");
  const btn = document.getElementById("periodTriggerBtn");
  const willOpen = !pop.classList.contains("open");
  if (willOpen) {
    pickerYear = curY;
    pickerMonth = curM;
    renderYmPopover();
    pop.classList.add("open");
    btn.classList.add("open");
  } else {
    closeYmPopover();
  }
}

function closeYmPopover() {
  document.getElementById("ymPopover").classList.remove("open");
  document.getElementById("periodTriggerBtn").classList.remove("open");
}

function selectMonth(year, month) {
  const day = viewMode === "week" ? 1 : parseD(selDate).getDate();
  const next = new Date(year, month, 1);
  curY = next.getFullYear();
  curM = next.getMonth();
  selDate = fmt(curY, curM, Math.min(day, new Date(curY, curM + 1, 0).getDate()));
}

function shiftPickerYear(delta) {
  pickerYear += delta;
  selectMonth(pickerYear, pickerMonth);
  renderYmPopover();
  renderAll();
}

function promptYearJump() {
  const val = window.prompt("请输入要跳转的年份（例如 2026）：", String(pickerYear));
  if (!val) return;
  const y = parseInt(val, 10);
  if (y >= 1970 && y <= 2100) {
    pickerYear = y;
    selectMonth(y, pickerMonth);
    renderYmPopover();
    renderAll();
  }
}

function pickMonthInPopover(mIdx) {
  pickerMonth = mIdx;
  selectMonth(pickerYear, mIdx);
  renderYmPopover();
  renderAll();
}

function pickMiniDay(dateStr) {
  selDate = dateStr;
  const d = parseD(dateStr);
  curY = d.getFullYear();
  curM = d.getMonth();
  closeYmPopover();
  renderAll();
}

function renderYmPopover() {
  document.getElementById("ymYearLabel").textContent = `${pickerYear}年`;
  document.getElementById("ymMiniTitle").textContent = `${pickerYear}年 ${pickerMonth + 1}月`;

  // Months 1..12 Grid
  const mGrid = document.getElementById("ymMonthsGrid");
  if (activity?.year !== pickerYear && activityRequest?.year !== pickerYear) {
    activityRequest?.abort();
    const request = activityRequest = new AbortController();
    request.year = pickerYear;
    api("/api/activity?year=" + pickerYear, { signal: request.signal }).then(data => {
      if (request.signal.aborted || pickerYear !== request.year) return;
      activity = { year: request.year, dates: data.dates };
      if (document.getElementById("ymPopover").classList.contains("open")) renderYmPopover();
    }).catch(err => {
      if (!request.signal.aborted) showToast(err.message);
    }).finally(() => { if (activityRequest === request) activityRequest = null; });
  }
  const busyDates = new Set(activity?.year === pickerYear ? activity.dates : []);
  for (const date of byDate.keys()) busyDates.add(date);
  const activeMonths = new Set();
  for (const date of busyDates) {
    if (date.startsWith(pickerYear + "-")) activeMonths.add(Number(date.slice(5, 7)) - 1);
  }

  let mHtml = "";
  for (let m = 0; m < 12; m++) {
    const cls = "ym-month-btn" + (m === pickerMonth && pickerYear === curY ? " active" : "") + (activeMonths.has(m) ? " has-data" : "");
    mHtml += `<button type="button" class="${cls}" onclick="pickMonthInPopover(${m})">${m + 1}月</button>`;
  }
  mGrid.innerHTML = mHtml;

  // Mini Month Days Grid
  const dGrid = document.getElementById("ymMiniDays");
  const first = new Date(pickerYear, pickerMonth, 1);
  const off = (first.getDay() + 6) % 7;
  const days = new Date(pickerYear, pickerMonth + 1, 0).getDate();
  const total = off + days > 35 ? 42 : 35;

  let dHtml = "";
  for (let i = 0; i < total; i++) {
    const d = new Date(pickerYear, pickerMonth, 1 - off + i);
    const dStr = fmt(d.getFullYear(), d.getMonth(), d.getDate());
    const inM = d.getMonth() === pickerMonth;
    const cls = "ym-day-btn" +
      (!inM ? " muted" : "") +
      (dStr === TODAY ? " is-today" : "") +
      (dStr === selDate ? " is-sel" : "") +
      (busyDates.has(dStr) ? " has-dot" : "");
    dHtml += `<button type="button" class="${cls}" onclick="pickMiniDay('${dStr}')">${d.getDate()}</button>`;
  }
  dGrid.innerHTML = dHtml;
}

// ==========================================================================
// Main Calendar Matrix & Right Side Cards Rendering
// ==========================================================================
function selectDate(str) {
  if (!str) return;
  matrix.querySelector(".day-agenda")?.remove();
  const d = parseD(str);
  const sameGrid = viewMode === "week" || (curY === d.getFullYear() && curM === d.getMonth());
  selDate = str;
  curY = d.getFullYear();
  curM = d.getMonth();
  if (!sameGrid || regionRequest) return renderAll();
  const grid = document.getElementById("matrixGrid");
  grid.querySelector(".selected")?.classList.remove("selected");
  grid.querySelector('[data-date="' + str + '"]')?.classList.add("selected");
  renderSideCards();
}

const matrix = document.getElementById("matrixGrid");
const narrowCalendar = window.matchMedia("(max-width: 700px)");
narrowCalendar.addEventListener("change", () => {
  if (currentUser && viewMode === "month") renderMatrix();
});

function planChip(p, preview = false) {
  const title = esc(p.title);
  const label = p.time ? esc(p.time) + " " + title : title;
  const clock = preview && p.time ? `<time>${esc(p.time)}</time>` : "";
  const content = preview ? `${clock}<span>${title}</span>` : label;
  return `<div class="t-chip cat-${esc(p.cat || 'work')} ${p.done ? 'done' : ''}" title="${label}">${content}</div>`;
}

function dayStream(plans, notes, compact) {
  if (compact) {
    const count = plans.length + notes.length;
    if (!count) return "";
    const first = plans.length ? planChip(plans[0], true) :
      `<div class="t-note"><span>${esc(notes[0].content.trim())}</span></div>`;
    return first + (count > 1 ? `<span class="tile-more">+${count - 1}</span>` : "");
  }
  return [
    ...plans.map(p => planChip(p)),
    ...notes.map(n => `<div class="t-note" title="${esc(n.content)}">${esc(n.content.split('\n')[0])}</div>`)
  ].join("");
}

// Mobile lists keep a compact height until the reader asks for the full text.
const sideCards = document.querySelectorAll(".side-stack .side-glass-card");
const stackedCards = window.matchMedia("(max-width: 1040px)");
function updateListToggle(card) {
  if (!card) return;
  const button = card.querySelector(".list-toggle");
  if (!button) return;
  const list = card.querySelector(".sc-list, .agenda-list");
  const expanded = card.classList.contains("show-all");
  button.hidden = !stackedCards.matches || (!expanded && list.scrollHeight <= list.clientHeight + 1);
  button.textContent = expanded ? "折叠" : "展开全部";
  button.setAttribute("aria-expanded", String(expanded));
}
function toggleList(card) {
  card.classList.toggle("show-all");
  card.querySelector(".sc-list, .agenda-list").scrollTop = 0;
  updateListToggle(card);
  card.scrollIntoView({ block: "start" });
}
for (const card of sideCards) {
  card.querySelector(".list-toggle")?.addEventListener("click", () => toggleList(card));
}
let listFrame;
function scheduleListCheck() {
  cancelAnimationFrame(listFrame);
  listFrame = requestAnimationFrame(() => {
    sideCards.forEach(updateListToggle);
    updateListToggle(matrix.querySelector(".day-agenda"));
  });
}
window.addEventListener("resize", scheduleListCheck);

// Insert one full-width row after Sunday so the seven weekday columns stay aligned.
function expandDay(date) {
  const entries = byDate.get(date);
  const tile = matrix.querySelector(".selected");
  if (!entries || tile?.dataset.date !== date) return;
  const panel = document.createElement("section");
  panel.className = "day-agenda";
  panel.innerHTML = `
    <header><strong>${esc(document.getElementById("activeDateLabel").textContent)}</strong>
      <button type="button">收起</button></header>
    <div class="agenda-list" id="dayEntries">
      ${entries.plans.map(p => planChip(p)).join("")}
      ${entries.notes.map(n => `<div class="t-note">${esc(n.content)}</div>`).join("")}
    </div>
    <button type="button" class="list-toggle" aria-controls="dayEntries" hidden>展开全部</button>`;
  panel.querySelector("button").onclick = () => panel.remove();
  panel.querySelector(".list-toggle").onclick = () => toggleList(panel);
  let last = tile;
  while (last.nextElementSibling && !last.matches(":nth-child(7n)")) last = last.nextElementSibling;
  last.after(panel);
  updateListToggle(panel);
  panel.scrollIntoView({ block: "nearest" });
}

let pressTimer;
function cancelPress() { clearTimeout(pressTimer); }
matrix.addEventListener("click", ev => {
  const tile = ev.target.closest(".day-tile");
  if (!tile) return;
  const date = tile.dataset.date;
  const collapse = date === selDate && matrix.querySelector(".day-agenda");
  selectDate(date);
  if (!collapse && narrowCalendar.matches && viewMode === "month") expandDay(date);
});
matrix.addEventListener("contextmenu", ev => {
  const date = ev.target.closest(".day-tile")?.dataset.date;
  if (!date) return;
  ev.preventDefault();
  cancelPress();
  openCtxMenu(ev.clientX, ev.clientY, date);
});
matrix.addEventListener("touchstart", ev => {
  cancelPress();
  const date = ev.target.closest(".day-tile")?.dataset.date;
  if (!date || ev.touches.length !== 1) return;
  const { clientX, clientY } = ev.touches[0];
  pressTimer = setTimeout(() => openCtxMenu(clientX, clientY, date), 460);
}, { passive: true });
for (const event of ["touchmove", "touchend", "touchcancel"]) {
  matrix.addEventListener(event, cancelPress, { passive: true });
}

function renderMatrix() {
  cancelPress();
  const grid = document.getElementById("matrixGrid");
  const compact = narrowCalendar.matches && viewMode === "month";
  document.getElementById("calendarStage").classList.toggle("compact-month", compact);
  grid.innerHTML = "";
  let cells = [];

  if (viewMode === "month") {
    document.getElementById("periodLabel").textContent = `${curY}年 ${curM + 1}月`;
    const first = new Date(curY, curM, 1);
    const off = (first.getDay() + 6) % 7;
    const days = new Date(curY, curM + 1, 0).getDate();
    const total = off + days > 35 ? 42 : 35;
    for (let i = 0; i < total; i++) {
      const d = new Date(curY, curM, 1 - off + i);
      cells.push({ d, str: fmt(d.getFullYear(), d.getMonth(), d.getDate()), cur: d.getMonth() === curM });
    }
  } else {
    const base = parseD(selDate);
    const off = (base.getDay() + 6) % 7;
    const mon = new Date(base.getFullYear(), base.getMonth(), base.getDate() - off);
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
    document.getElementById("periodLabel").textContent = `${mon.getMonth()+1}月${mon.getDate()}日 - ${sun.getMonth()+1}月${sun.getDate()}日`;
    for (let i = 0; i < 7; i++) {
      const d = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
      cells.push({ d, str: fmt(d.getFullYear(), d.getMonth(), d.getDate()), cur: true });
    }
  }

  cells.forEach(c => {
    const lun = lunarOf(c.d, c.str);
    const dow = c.d.getDay();
    const isWknd = (dow === 0 || dow === 6);
    const plans = (byDate.get(c.str)?.plans || []).sort((a, b) => (a.time || "99:99").localeCompare(b.time || "99:99"));
    const notes = byDate.get(c.str)?.notes || [];

    const tile = document.createElement("div");
    tile.className = "day-tile" +
      (isWknd ? " is-weekend" : "") +
      (!c.cur ? " other-month" : "") +
      (c.str === TODAY ? " is-today" : "") +
      (c.str === selDate ? " selected" : "");

    tile.dataset.date = c.str;
    const badge = lun.badge === "rest" ? `<span class="hol-badge hol-rest">休</span>` :
                  lun.badge === "work" ? `<span class="hol-badge hol-work">班</span>` :
                  (c.str === TODAY ? `<span class="today-micro">今日</span>` : "");

    const stream = dayStream(plans, notes, compact);

    tile.innerHTML = `
      <div class="tile-head">
        <span class="tile-num-wrap"><span class="tile-num">${c.d.getDate()}</span>${badge}</span>
        <span class="tile-lunar ${lun.isFest ? 'fest' : ''}">${lun.short}</span>
      </div>
      <div class="tile-stream">${stream}</div>
    `;
    grid.appendChild(tile);
  });
}

function formatRemindLabel(val) {
  if (val === "" || val === null || val === undefined) return "";
  return REMIND_LABELS[String(val)] || String(val);
}
function formatRepeatLabel(val) {
  if (!val) return "";
  return REPEAT_LABELS[val] || val;
}

const rowActions = { togglePlan, editPlanModal, pushSinglePlanNow, removePlan, removeNote };
for (const id of ["plansContainer", "notesContainer"]) {
  document.getElementById(id).addEventListener("click", ev => {
    const target = ev.target.closest("[data-action]");
    if (target && Object.hasOwn(rowActions, target.dataset.action)) {
      rowActions[target.dataset.action](target.dataset.id);
    }
  });
}
document.getElementById("notesContainer").addEventListener("focusout", ev => {
  if (ev.target.matches(".nr-content")) updateNote(ev.target.dataset.id, ev.target.innerText);
});

function renderSideCards() {
  if (coversMonth(loadedRange)) lastLoadedDate = selDate;
  for (const card of sideCards) {
    if (card.dataset.listDate === selDate) continue;
    card.classList.remove("show-all");
    card.querySelector(".sc-list").scrollTop = 0;
    card.dataset.listDate = selDate;
  }
  const d = parseD(selDate);
  const lun = lunarOf(d, selDate);
  document.getElementById("activeDateLabel").textContent = `${d.getMonth()+1}月${d.getDate()}日 ${WK[d.getDay()]} · ${lun.full}`;
  document.getElementById("brandDayNum").textContent = d.getDate();

  const plans = [...(byDate.get(selDate)?.plans || [])]
    .sort((a, b) => Number(a.done) - Number(b.done) || (a.time || "99:99").localeCompare(b.time || "99:99"));
  document.getElementById("planRatio").textContent = `${plans.filter(p => p.done).length} / ${plans.length}`;

  const barColors = { urgent: "var(--cat-urgent-bar)", work: "var(--cat-work-bar)", personal: "var(--cat-personal-bar)", cycle: "var(--cat-cycle-bar)" };
  const pBox = document.getElementById("plansContainer");
  pBox.innerHTML = !plans.length ? `<div class="empty-state">暂无工作计划（可右键或长按左侧日期新建）</div>` :
    plans.map(p => {
      const remTxt = formatRemindLabel(p.remind);
      const repTxt = formatRepeatLabel(p.repeat);
      return `
        <div class="plan-glass-row ${p.done ? 'done' : ''}">
          <button class="check-orb" data-action="togglePlan" data-id="${esc(p.id)}" title="切换完成状态">
            ${p.done ? '<svg class="ico" style="width:10px;height:10px;stroke-width:2.8" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>' : ''}
          </button>
          <div class="pr-body" data-action="editPlanModal" data-id="${esc(p.id)}">
            <div class="pr-top">
              <span class="pr-bar" style="background:${Object.hasOwn(barColors, p.cat) ? barColors[p.cat] : barColors.work}"></span>
              <span class="pr-title">${esc(p.title)}</span>
            </div>
            <div class="pr-meta">
              ${p.time ? `<span>${esc(p.time)}</span>` : ""}
              ${remTxt ? `<span class="pr-remind">${esc(remTxt)}</span>` : ""}
              ${repTxt ? `<span>${esc(repTxt)}</span>` : ""}
            </div>
          </div>
          <div class="row-actions">
            <button class="mini-icon-btn" title="立即向已配置设备发送此条提醒" data-action="pushSinglePlanNow" data-id="${esc(p.id)}">
              <svg class="ico" style="width:13px;height:13px" viewBox="0 0 24 24"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
            </button>
            <button class="mini-icon-btn" title="删除" data-action="removePlan" data-id="${esc(p.id)}">
              <svg class="ico" style="width:13px;height:13px" viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>
            </button>
          </div>
        </div>`;
    }).join("");

  const notes = byDate.get(selDate)?.notes || [];
  document.getElementById("notesTotal").textContent = String(notes.length);
  const nBox = document.getElementById("notesContainer");
  nBox.innerHTML = !notes.length ? `<div class="empty-state">暂无随手记</div>` :
    notes.map(n => `
      <div class="note-glass-row">
        <div class="nr-head">
          <span>${esc(n.time_label || "记录")}</span>
          <div class="row-actions">
            <button class="mini-icon-btn" style="width:20px;height:20px" data-action="removeNote" data-id="${esc(n.id)}">✕</button>
          </div>
        </div>
        <div class="nr-content" contenteditable="true" data-id="${esc(n.id)}">${esc(n.content)}</div>
      </div>
    `).join("");
  if (stackedCards.matches) scheduleListCheck();
}

// ==========================================================================
// Plans & Quick Notes CRUD
// ==========================================================================
function selectCat(cat, btn) {
  activeCat = cat;
  document.querySelectorAll(".cat-orb").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
}

async function addQuickPlan() {
  const inp = document.getElementById("quickPlanInput");
  const title = inp.value.trim();
  if (!title) { inp.focus(); return; }
  const payload = {
    date: selDate,
    time: document.getElementById("quickPlanTime").value || "",
    title,
    details: "",
    cat: activeCat,
    remind: document.getElementById("quickPlanRemind").value,
    repeat: document.getElementById("quickPlanRepeat").value
  };
  inp.value = "";
  try {
    const res = await api("/api/plans", { method: "POST", body: JSON.stringify(payload) });
    store.plans.push(res.plan);
    dataChanged();
  } catch (err) {
    inp.value = title;
    showToast(err.message);
  }
}

document.getElementById("quickNoteInput").addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  // Touch keyboards need Return for line breaks because they lack Shift+Enter.
  if (window.matchMedia("(pointer: coarse)").matches && !event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  addQuickNote();
});

async function addQuickNote() {
  const inp = document.getElementById("quickNoteInput");
  const content = inp.value.trim();
  if (!content) { inp.focus(); return; }
  const now = new Date();
  const payload = {
    date: selDate,
    time_label: `${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}`,
    content
  };
  inp.value = "";
  try {
    const res = await api("/api/notes", { method: "POST", body: JSON.stringify(payload) });
    store.notes.unshift(res.note);
    dataChanged();
  } catch (err) {
    inp.value = content;
    showToast(err.message);
  }
}

async function togglePlan(id, batch = false) {
  try {
    const res = await api(`/api/plans/${encodeURIComponent(id)}/toggle`, { method: "POST" });
    const idx = store.plans.findIndex(p => p.id === id);
    if (idx >= 0) store.plans[idx] = res.plan;
    if (res.plan.done) forgetReminder(id);
    if (res.spawned_plan) {
      const exists = store.plans.some(p => p.id === res.spawned_plan.id);
      if (!exists) store.plans.push(res.spawned_plan);
      if (!batch) showToast(`已自动生成下一周期计划 (${res.spawned_plan.date})`);
    }
    if (!batch) dataChanged();
    return res.plan.done;
  } catch (err) {
    if (!batch) showToast(err.message);
    return false;
  }
}

async function removePlan(id) {
  try {
    await api(`/api/plans/${encodeURIComponent(id)}`, { method: "DELETE" });
    store.plans = store.plans.filter(p => p.id !== id);
    forgetReminder(id);
    dataChanged();
  } catch (err) {
    showToast(err.message);
  }
}

async function updateNote(id, txt) {
  const n = store.notes.find(x => x.id === id);
  const clean = (txt || "").trim();
  if (!n || !clean || clean === n.content) return;
  try {
    const res = await api(`/api/notes/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ content: clean, date: n.date })
    });
    const note = store.notes.find(x => x.id === id);
    if (note) Object.assign(note, res.note);
    renderMatrix();
  } catch (err) {
    showToast(err.message);
  }
}

async function removeNote(id) {
  try {
    await api(`/api/notes/${encodeURIComponent(id)}`, { method: "DELETE" });
    store.notes = store.notes.filter(n => n.id !== id);
    dataChanged();
  } catch (err) {
    showToast(err.message);
  }
}

// ==========================================================================
// Context Menu & Modal Edit/Create
// ==========================================================================
function openCtxMenu(x, y, dStr) {
  ctxTargetDate = dStr;
  selectDate(dStr);
  const d = parseD(dStr);
  document.getElementById("ctxDateLabel").textContent = `${d.getMonth()+1}月${d.getDate()}日 ${WK[d.getDay()]} · ${lunarOf(d, dStr).short}`;
  const menu = document.getElementById("ctxMenu");
  menu.classList.add("open");
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - 216)) + "px";
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - 190)) + "px";
}
function closeCtxMenu() {
  document.getElementById("ctxMenu").classList.remove("open");
}

function openQuickModal(type) {
  closeCtxMenu();
  modalType = type; editId = null;
  const isP = type === "plan";
  document.getElementById("qmTitle").textContent = isP ? "新建工作计划" : "新建随手记";
  document.getElementById("qmPlanBox").style.display = isP ? "flex" : "none";
  document.getElementById("qmNoteBox").style.display = isP ? "none" : "flex";
  if (isP) {
    document.getElementById("mPlanTitle").value = "";
    document.getElementById("mPlanDetails").value = "";
    document.getElementById("mPlanDate").value = ctxTargetDate;
    document.getElementById("mPlanTime").value = "09:30";
    document.getElementById("mPlanRemind").value = "15";
    document.getElementById("mPlanCat").value = "work";
    document.getElementById("mPlanRepeat").value = "";
    openModal("quickModal");
    setTimeout(() => document.getElementById("mPlanTitle").focus(), 40);
  } else {
    document.getElementById("mNoteDate").value = ctxTargetDate;
    document.getElementById("mNoteText").value = "";
    openModal("quickModal");
    setTimeout(() => document.getElementById("mNoteText").focus(), 40);
  }
}

function editPlanModal(id) {
  const p = store.plans.find(x => x.id === id);
  if (!p) return;
  modalType = "editPlan"; editId = id;
  document.getElementById("qmTitle").textContent = "编辑工作计划";
  document.getElementById("qmPlanBox").style.display = "flex";
  document.getElementById("qmNoteBox").style.display = "none";
  document.getElementById("mPlanTitle").value = p.title;
  document.getElementById("mPlanDetails").value = p.details || "";
  document.getElementById("mPlanDate").value = p.date;
  document.getElementById("mPlanTime").value = p.time || "";
  document.getElementById("mPlanRemind").value = p.remind === null || p.remind === undefined ? "" : String(p.remind);
  document.getElementById("mPlanCat").value = p.cat || "work";
  document.getElementById("mPlanRepeat").value = p.repeat || "";
  openModal("quickModal");
}

async function saveModal() {
  try {
    if (modalType === "plan" || modalType === "editPlan") {
      const title = document.getElementById("mPlanTitle").value.trim();
      const dt = document.getElementById("mPlanDate").value || selDate;
      if (!title) { document.getElementById("mPlanTitle").focus(); return; }
      const payload = {
        title,
        details: document.getElementById("mPlanDetails").value.trim(),
        date: dt,
        time: document.getElementById("mPlanTime").value || "",
        remind: document.getElementById("mPlanRemind").value,
        cat: document.getElementById("mPlanCat").value,
        repeat: document.getElementById("mPlanRepeat").value
      };
      if (modalType === "editPlan" && editId) {
        const res = await api(`/api/plans/${encodeURIComponent(editId)}`, { method: "PUT", body: JSON.stringify(payload) });
        const idx = store.plans.findIndex(p => p.id === editId);
        if (idx >= 0) store.plans[idx] = res.plan;
      } else {
        const res = await api("/api/plans", { method: "POST", body: JSON.stringify(payload) });
        store.plans.push(res.plan);
      }
      selDate = dt;
    } else {
      const content = document.getElementById("mNoteText").value.trim();
      const dt = document.getElementById("mNoteDate").value || selDate;
      if (!content) { document.getElementById("mNoteText").focus(); return; }
      const now = new Date();
      const res = await api("/api/notes", {
        method: "POST",
        body: JSON.stringify({
          date: dt,
          content,
          time_label: `${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}`
        })
      });
      store.notes.unshift(res.note);
      selDate = dt;
    }
    const dObj = parseD(selDate);
    curY = dObj.getFullYear();
    curM = dObj.getMonth();
    closeModal("quickModal");
    dataChanged();
  } catch (err) {
    showToast(err.message);
  }
}

async function ctxMarkAllDone() {
  closeCtxMenu();
  const targets = store.plans.filter(p => p.date === ctxTargetDate && !p.done);
  if (!targets.length) { showToast("该日暂无未完成计划"); return; }
  let completed = 0;
  const token = getToken();
  for (const p of targets) {
    if (token !== getToken()) return;
    if (await togglePlan(p.id, true)) completed++;
  }
  dataChanged();
  showToast(completed === targets.length ? `已完成 ${completed} 项计划` :
    `已完成 ${completed} 项，${targets.length - completed} 项未完成，请检查后重试`);
}

function ctxCopyDay() {
  closeCtxMenu();
  const ps = store.plans.filter(p => p.date === ctxTargetDate);
  const ns = store.notes.filter(n => n.date === ctxTargetDate);
  const out = [`【${ctxTargetDate} 日程记录】`];
  ps.forEach((p, i) => out.push(`${i+1}. [${p.done ? "完成" : "待办"}] ${p.time ? p.time + " " : ""}${p.title}`));
  ns.forEach(n => out.push(`- ${n.content}`));
  if (!ps.length && !ns.length) out.push("暂无记录");
  navigator.clipboard?.writeText(out.join("\n"));
  showToast(`已复制 ${ctxTargetDate} 日程摘要`);
}

// ==========================================================================
// Live Search
// ==========================================================================
function openSearch() { document.getElementById("searchPopover").classList.add("open"); renderSearch(); }
function onSearchType() {
  const v = document.getElementById("searchInput").value;
  document.getElementById("searchClear").style.display = v ? "inline" : "none";
  document.getElementById("searchKbd").style.display = v ? "none" : "inline";
  openSearch();
}
function clearSearch() { document.getElementById("searchInput").value = ""; onSearchType(); document.getElementById("searchInput").focus(); }
function setScope(sc, btn) {
  searchScope = sc;
  document.querySelectorAll(".s-pill").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  renderSearch();
}
let searchRequest, searchTimer;
const searchResults = document.getElementById("searchResults");
searchResults.addEventListener("click", ev => {
  const date = ev.target.closest(".s-item")?.dataset.date;
  if (date) jumpDate(date);
});
function renderSearch() {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  const q = document.getElementById("searchInput").value.trim();
  searchTimer = setTimeout(async () => {
    if (!currentUser) return;
    const request = searchRequest = new AbortController();
    const params = new URLSearchParams({ q, scope: searchScope });
    try {
      const { results } = await api("/api/search?" + params, { signal: request.signal });
      if (request.signal.aborted) return;
      searchResults.innerHTML = !results.length ? `<div class="empty-state">无匹配内容</div>` :
        results.map(r => {
          const note = r.type === "note";
          const sub = note ? r.date + " · 随手记" :
            `${r.date} ${r.time || ""} · ${r.done ? "已完成" : "待办"}`;
          return `<div class="s-item" data-date="${esc(r.date)}">
            <div style="min-width:0;flex:1">
              <div class="s-item-title">${esc(r.title)}</div>
              <div class="s-item-sub">${esc(sub)}</div>
            </div>
            <span class="badge-count">${note ? "记录" : "计划"}</span>
          </div>`;
        }).join("");
    } catch (err) {
      if (!request.signal.aborted) searchResults.textContent = err.message;
    }
  }, q ? 120 : 0);
}
function jumpDate(dStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dStr)) return;
  selDate = dStr;
  const d = parseD(dStr);
  curY = d.getFullYear();
  curM = d.getMonth();
  document.getElementById("searchPopover").classList.remove("open");
  renderAll();
}

// ==========================================================================
// Automatic Background Reminder Poller (Visibility-Aware to Save CPU/Quota)
// ==========================================================================
let islandTimeout, midnightTimer, polling = false;
const reminderQueue = [];

function refreshToday() {
  const now = new Date();
  const today = dateString(now);
  if (TODAY !== today) {
    TODAY = today;
    if (currentUser) renderMatrix();
    if (document.getElementById("ymPopover").classList.contains("open")) renderYmPopover();
  }
  clearTimeout(midnightTimer);
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  midnightTimer = setTimeout(refreshToday, next - now + 100);
}

function startPolling() {
  stopPolling();
  refreshToday();
  if (!document.hidden) {
    pollDueReminders();
    pollTimer = setInterval(pollDueReminders, 30000);
  }
}
function stopPolling() {
  clearInterval(pollTimer);
  clearTimeout(midnightTimer);
  pollTimer = null;
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopPolling();
  else if (currentUser) startPolling();
});

async function pollDueReminders() {
  if (polling || document.hidden || !getToken() || !currentUser ||
      currentUser.notify_config?.desktop_enabled === false) return;
  polling = true;
  try {
    const { due } = await api("/api/reminders/poll");
    // The server remains authoritative for all reminders still waiting to be shown.
    reminderQueue.length = 0;
    for (const plan of due || []) {
      if (plan.id !== islandPlanId) reminderQueue.push(plan);
    }
    await showNextReminder();
  } catch (err) {
    if (err.name !== "AbortError") console.warn("提醒轮询失败", err.message);
  } finally {
    polling = false;
  }
}

async function showNextReminder() {
  if (document.hidden || !currentUser || currentUser.notify_config?.desktop_enabled === false ||
      document.getElementById("liquidIsland").classList.contains("show")) return;
  const plan = reminderQueue.shift();
  if (!plan) return;
  showIslandNotification(plan);
  try {
    await api("/api/reminders/ack", {
      method: "POST", body: JSON.stringify({ ids: [plan.id] })
    });
  } catch (err) {
    if (err.name !== "AbortError") console.warn("提醒确认失败", err.message);
  }
}

function forgetReminder(id) {
  const pos = reminderQueue.findIndex(plan => plan.id === id);
  if (pos !== -1) reminderQueue.splice(pos, 1);
  if (islandPlanId === id) dismissIsland();
}

function dismissIsland() {
  clearTimeout(islandTimeout);
  islandPlanId = null;
  document.getElementById("liquidIsland").classList.remove("show");
  showNextReminder();
}

function showIslandNotification(plan) {
  const cfg = (currentUser && currentUser.notify_config) || {};
  if (cfg.desktop_enabled === false) return;

  islandPlanId = plan.id || null;
  const prefix = plan.time ? `${plan.time} ` : "";
  document.getElementById("islandTitle").textContent = `${prefix}${plan.title}`;
  document.getElementById("islandSub").textContent = `${plan.date} · 工作计划自动提醒`;
  document.getElementById("liquidIsland").classList.add("show");
  playChime();

  if ("Notification" in window && Notification.permission === "granted") {
    try {
      new Notification("行历 · 工作计划提醒", {
        body: `${prefix}${plan.title} (${plan.date})`,
        icon: "/icons/icon.svg"
      });
    } catch (e) {}
  }

  clearTimeout(islandTimeout);
  islandTimeout = setTimeout(dismissIsland, 15000);
}

async function completeIslandPlan() {
  const id = islandPlanId;
  dismissIsland();
  if (id) await togglePlan(id);
}

async function snoozeIslandPlan() {
  const id = islandPlanId;
  dismissIsland();
  if (!id) { showToast("已延后 10 分钟提醒"); return; }
  try {
    await api(`/api/plans/${encodeURIComponent(id)}/snooze`, {
      method: "POST",
      body: JSON.stringify({ minutes: 10 })
    });
    showToast("已延后 10 分钟再次自动推送提醒");
  } catch (err) {
    showToast(err.message);
  }
}

async function pushSinglePlanNow(planId) {
  const p = store.plans.find(x => x.id === planId);
  if (!p) return;
  showIslandNotification(p);
  try {
    const res = await api(`/api/plans/${encodeURIComponent(planId)}/push-now`, { method: "POST" });
    if (res.sent_channels && res.sent_channels.length) {
      showToast(`已推送至：${res.sent_channels.join(" / ")}`);
    } else {
      showToast("已在桌面提醒（如需推手机请在「提醒设置」配置 Bark 或 Web Push）");
    }
  } catch (err) {
    showToast(err.message);
  }
}

// ==========================================================================
// Multi-Channel Notification Settings & Web Push Subscription
// ==========================================================================
function openNotifySettings() {
  if (!currentUser) return;
  const c = currentUser.notify_config || {};
  document.getElementById("cfgBarkOn").checked = Boolean(c.bark_enabled);
  document.getElementById("cfgBarkKey").value = c.bark_key || "";
  document.getElementById("cfgBarkLevel").value = c.bark_level || "timeSensitive";
  document.getElementById("cfgDesktopOn").checked = c.desktop_enabled !== false;
  document.getElementById("cfgSoundOn").checked = c.sound_enabled !== false;
  document.getElementById("cfgWebpushOn").checked = Boolean(c.webpush_enabled);

  document.getElementById("cfgServerchanOn").checked = Boolean(c.serverchan_enabled);
  document.getElementById("cfgServerchanKey").value = c.serverchan_key || "";
  document.getElementById("cfgWecomOn").checked = Boolean(c.wecom_enabled);
  document.getElementById("cfgWecomUrl").value = c.wecom_webhook || "";
  document.getElementById("cfgFeishuOn").checked = Boolean(c.feishu_enabled);
  document.getElementById("cfgFeishuUrl").value = c.feishu_webhook || "";
  document.getElementById("cfgDingtalkOn").checked = Boolean(c.dingtalk_enabled);
  document.getElementById("cfgDingtalkUrl").value = c.dingtalk_webhook || "";
  document.getElementById("cfgWebhookOn").checked = Boolean(c.webhook_enabled);
  document.getElementById("cfgWebhookUrl").value = c.webhook_url || "";
  document.getElementById("cfgEmailOn").checked = Boolean(c.email_enabled);
  document.getElementById("cfgEmailTo").value = c.email_to || "";
  document.getElementById("cfgResendKey").value = c.resend_api_key || "";
  document.getElementById("cfgResendFrom").value = c.resend_from || "";
  document.getElementById("cfgSmtpHost").value = c.smtp_host || "";
  document.getElementById("cfgSmtpPass").value = c.smtp_pass || "";

  document.getElementById("icsUrlBox").value = `${window.location.origin}/api/ics/${currentUser.ics_token}.ics`;
  openModal("settingsModal");
}

function collectNotifyForm() {
  return {
    bark_enabled: document.getElementById("cfgBarkOn").checked,
    bark_key: document.getElementById("cfgBarkKey").value.trim(),
    bark_level: document.getElementById("cfgBarkLevel").value,
    desktop_enabled: document.getElementById("cfgDesktopOn").checked,
    sound_enabled: document.getElementById("cfgSoundOn").checked,
    webpush_enabled: document.getElementById("cfgWebpushOn").checked,
    serverchan_enabled: document.getElementById("cfgServerchanOn").checked,
    serverchan_key: document.getElementById("cfgServerchanKey").value.trim(),
    wecom_enabled: document.getElementById("cfgWecomOn").checked,
    wecom_webhook: document.getElementById("cfgWecomUrl").value.trim(),
    feishu_enabled: document.getElementById("cfgFeishuOn").checked,
    feishu_webhook: document.getElementById("cfgFeishuUrl").value.trim(),
    dingtalk_enabled: document.getElementById("cfgDingtalkOn").checked,
    dingtalk_webhook: document.getElementById("cfgDingtalkUrl").value.trim(),
    webhook_enabled: document.getElementById("cfgWebhookOn").checked,
    webhook_url: document.getElementById("cfgWebhookUrl").value.trim(),
    email_enabled: document.getElementById("cfgEmailOn").checked,
    email_to: document.getElementById("cfgEmailTo").value.trim(),
    resend_api_key: document.getElementById("cfgResendKey").value.trim(),
    resend_from: document.getElementById("cfgResendFrom").value.trim(),
    smtp_host: document.getElementById("cfgSmtpHost").value.trim(),
    smtp_pass: document.getElementById("cfgSmtpPass").value.trim()
  };
}

async function saveNotifySettings() {
  const cfg = collectNotifyForm();
  try {
    const res = await api("/api/settings/notifications", {
      method: "PUT",
      body: JSON.stringify({ notify_config: cfg })
    });
    currentUser.notify_config = res.notify_config;
    if (cfg.desktop_enabled) pollDueReminders();
    else {
      reminderQueue.length = 0;
      dismissIsland();
    }
    closeModal("settingsModal");
    showToast("提醒推送配置已保存");
  } catch (err) {
    showToast(err.message);
  }
}

async function testChannel(channel) {
  const cfg = collectNotifyForm();
  try {
    const res = await api("/api/settings/notifications/test", {
      method: "POST",
      body: JSON.stringify({ channel, notify_config: cfg })
    });
    showToast(res.message || "测试通知已发送，请查看手机/客户端");
  } catch (err) {
    showToast(err.message);
  }
}

function requestBrowserNotifyPerm() {
  if (!("Notification" in window)) {
    showToast("当前浏览器环境不支持系统桌面弹窗");
    return;
  }
  Notification.requestPermission().then(perm => {
    showToast(perm === "granted" ? "已开启系统弹窗通知权限" : "通知权限未授予，可在浏览器地址栏左侧开启");
  });
}

function localBannerPreview() {
  showIslandNotification({ id: null, date: selDate, time: "16:30", title: "桌面提醒弹窗与音效预览" });
}

function copyIcsUrl() {
  const v = document.getElementById("icsUrlBox").value;
  navigator.clipboard?.writeText(v);
  showToast("已复制 .ics 日历订阅地址");
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

async function subscribeCurrentDevicePush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    showToast("iPhone 请先在 Safari 点「分享 → 添加到主屏幕」，从主屏幕图标打开后再点订阅");
    return;
  }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      showToast("需要允许通知权限才能订阅 Web Push");
      return;
    }
    const keyRes = await api("/api/push/vapid-public-key");
    if (!keyRes.publicKey) {
      showToast("当前服务端未启用 Web Push 密钥（推荐使用 Bark 推送到 iPhone）");
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyRes.publicKey)
    });
    await api("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify(sub.toJSON())
    });
    document.getElementById("cfgWebpushOn").checked = true;
    showToast("已订阅当前设备，请点击「保存配置」启用 Web Push");
  } catch (err) {
    showToast(`订阅失败：${err.message}`);
  }
}

// ==========================================================================
// Account, Backup Portability & Admin Controls
// ==========================================================================
async function openAccountModal() {
  if (!currentUser) return;
  document.getElementById("accUserLabel").textContent = `${currentUser.display_name} (@${currentUser.username})`;
  document.getElementById("accRoleSub").textContent = currentUser.is_admin ? "系统管理员 · 多账号数据隔离" : "独立成员账号";
  document.getElementById("accDisplayName").value = currentUser.display_name || "";
  document.getElementById("accTimezone").value = currentUser.timezone || "Asia/Shanghai";
  document.getElementById("accNewPwd").value = "";

  const adminBox = document.getElementById("adminPanel");
  if (currentUser.is_admin) {
    adminBox.style.display = "flex";
    await loadAdminPanel();
  } else {
    adminBox.style.display = "none";
  }
  openModal("accountModal");
}

async function saveProfile() {
  const display_name = document.getElementById("accDisplayName").value.trim();
  const timezone = document.getElementById("accTimezone").value;
  const new_password = document.getElementById("accNewPwd").value;
  try {
    const res = await api("/api/auth/profile", {
      method: "PUT",
      body: JSON.stringify({ display_name, timezone, new_password })
    });
    currentUser = res.user;
    document.getElementById("userAvatarBtn").textContent = (currentUser.display_name || "我").slice(0, 1).toUpperCase();
    document.getElementById("accNewPwd").value = "";
    showToast("个人资料已更新");
  } catch (err) {
    showToast(err.message);
  }
}

async function exportBackupJson() {
  try {
    const data = await api("/api/backup/export");
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `chrono-backup-${currentUser.username}-${dateString(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("备份文件已导出");
  } catch (err) {
    showToast(err.message);
  }
}

async function importBackupJson(ev) {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const res = await api("/api/backup/import", {
      method: "POST",
      body: JSON.stringify(parsed)
    });
    await bootstrapData();
    showToast(`已导入 ${res.imported_plans} 条计划、${res.imported_notes} 条随手记`);
  } catch (err) {
    showToast(`导入失败：${err.message}`);
  } finally {
    ev.target.value = "";
  }
}

async function loadAdminPanel() {
  try {
    const res = await api("/api/admin/users");
    document.getElementById("adminAllowReg").checked = Boolean(res.allow_registration);
    const box = document.getElementById("adminUsersList");
    box.innerHTML = (res.users || []).map(u => `
      <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;padding:5px 8px;background:#f8fafc;border-radius:8px;">
        <span><b>${esc(u.display_name)}</b> (@${esc(u.username)}) ${u.is_admin ? "· 管理员" : ""}</span>
        ${u.id !== currentUser.id ? `<button type="button" class="btn-danger" style="padding:2px 9px;font-size:11px;" onclick="adminDeleteUser(${u.id})">删除</button>` : ""}
      </div>
    `).join("");
  } catch (e) {}
}

async function togglePublicReg(allow) {
  try {
    await api("/api/admin/registration", {
      method: "PUT",
      body: JSON.stringify({ allow_registration: allow })
    });
    showToast(allow ? "已开启新用户公开注册" : "已关闭公开注册（仅管理员可创建账号）");
  } catch (err) {
    showToast(err.message);
  }
}

async function adminCreateUser() {
  const username = document.getElementById("newMemberUser").value.trim();
  const display_name = document.getElementById("newMemberName").value.trim() || username;
  const password = document.getElementById("newMemberPwd").value;
  if (!username || !password) { showToast("请填写用户名和初始密码"); return; }
  try {
    await api("/api/admin/users", {
      method: "POST",
      body: JSON.stringify({ username, display_name, password })
    });
    document.getElementById("newMemberUser").value = "";
    document.getElementById("newMemberName").value = "";
    document.getElementById("newMemberPwd").value = "";
    await loadAdminPanel();
    showToast(`账号 ${username} 已创建`);
  } catch (err) {
    showToast(err.message);
  }
}

async function adminDeleteUser(uid) {
  if (!window.confirm("确定删除该账号及其全部日历数据吗？")) return;
  try {
    await api(`/api/admin/users/${uid}`, { method: "DELETE" });
    await loadAdminPanel();
    showToast("账号已删除");
  } catch (err) {
    showToast(err.message);
  }
}

// ==========================================================================
// Navigation, Pointer Sheen & Global Listeners
// ==========================================================================
function setView(m) {
  viewMode = m;
  document.getElementById("btnMonth").classList.toggle("active", m === "month");
  document.getElementById("btnWeek").classList.toggle("active", m === "week");
  renderAll();
}

function shiftPeriod(delta) {
  if (viewMode === "month") {
    selectMonth(curY, curM + delta);
  } else {
    const d = parseD(selDate);
    d.setDate(d.getDate() + delta * 7);
    selDate = fmt(d.getFullYear(), d.getMonth(), d.getDate());
    curY = d.getFullYear();
    curM = d.getMonth();
  }
  if (document.getElementById("ymPopover").classList.contains("open")) {
    pickerYear = curY;
    pickerMonth = curM;
    renderYmPopover();
  }
  renderAll();
}

function goToday() {
  refreshToday();
  const now = new Date();
  const tStr = fmt(now.getFullYear(), now.getMonth(), now.getDate());
  selDate = tStr;
  curY = now.getFullYear();
  curM = now.getMonth();
  renderAll();
}

function openModal(id) { document.getElementById(id).classList.add("open"); }
function closeModal(id) { document.getElementById(id).classList.remove("open"); }

window.addEventListener("click", (e) => {
  if (!e.target.closest("#ctxMenu")) closeCtxMenu();
  if (!e.target.closest("#searchHost")) document.getElementById("searchPopover").classList.remove("open");
  if (!e.target.closest("#periodHost")) closeYmPopover();
});

window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    document.getElementById("searchInput").focus();
    openSearch();
  } else if (e.key === "Escape") {
    closeCtxMenu();
    closeYmPopover();
    document.getElementById("searchPopover").classList.remove("open");
    ["quickModal","settingsModal","accountModal"].forEach(closeModal);
  }
});

// Register PWA Service Worker
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
  navigator.serviceWorker.addEventListener("message", (ev) => {
    if (ev.data && ev.data.type === "JUMP_DATE" && ev.data.url) {
      const d = new URL(ev.data.url, window.location.origin).searchParams.get("date");
      if (d) jumpDate(d);
    }
  });
}

function renderAll() {
  if (!currentUser) return;
  if (!coversMonth(loadedRange)) {
    const requestedDate = selDate;
    loadCalendar().then(user => {
      if (user) {
        const expanded = matrix.querySelector(".day-agenda") && requestedDate === selDate;
        renderMatrix();
        renderSideCards();
        if (expanded) expandDay(selDate);
      }
    }).catch(err => {
      if (err.name === "AbortError" || !currentUser) return;
      if (requestedDate === selDate) {
        jumpDate(lastLoadedDate);
      }
      showToast("日程加载失败，请重试：" + err.message);
    });
  } else if (regionRequest) {
    regionRequest.abort();
    regionRequest = null;
  }
  renderMatrix();
  renderSideCards();
}

bootstrapData().catch(() => {});
