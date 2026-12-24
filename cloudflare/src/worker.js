/**
 * 行历 Chrono — Cloudflare Workers + D1 + Cron Triggers Serverless Backend
 * Zero external runtime dependencies (100% Native Web Crypto PBKDF2, JWT, RFC8291 Web Push, D1 SQLite)
 */

const PBKDF2_ITERS = 100000;
const GRACE_WINDOW_SEC = 7200;
let schemaInitialized = false;

const TZ_OFFSETS = {
  "Asia/Shanghai": 8,
  "Asia/Singapore": 8,
  "Asia/Tokyo": 9,
  "Europe/London": 0,
  "America/New_York": -5,
  "America/Los_Angeles": -8,
  "UTC": 0
};

// ==========================================================================
// Encoding & Web Crypto Helpers
// ==========================================================================
const enc = new TextEncoder();
const dec = new TextDecoder();

function toHex(buf) {
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function b64urlEncode(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  const pad = "=".repeat((4 - (str.length % 4)) % 4);
  const bin = atob((str + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function randomHex(byteLen = 16) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return toHex(b);
}
function concatBytes(...arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const res = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) { res.set(a, off); off += a.length; }
  return res;
}

async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMat = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERS, hash: "SHA-256" },
    keyMat,
    256
  );
  return `pbkdf2_sha256$${PBKDF2_ITERS}$${toHex(salt)}$${toHex(bits)}`;
}

async function verifyPassword(password, stored) {
  try {
    const [algo, iterStr, saltHex, hashHex] = stored.split("$");
    if (algo !== "pbkdf2_sha256") return false;
    const salt = fromHex(saltHex);
    const keyMat = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: parseInt(iterStr, 10), hash: "SHA-256" },
      keyMat,
      256
    );
    return toHex(bits) === hashHex;
  } catch {
    return false;
  }
}

async function hmacSha256(keyBytes, dataBytes) {
  const k = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, dataBytes));
}

async function createJwt(userId, username, secret, ttl = 86400 * 30) {
  const h = b64urlEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64urlEncode(enc.encode(JSON.stringify({ sub: userId, usr: username, exp: Math.floor(Date.now() / 1000) + ttl })));
  const sig = await hmacSha256(enc.encode(secret), enc.encode(`${h}.${p}`));
  return `${h}.${p}.${b64urlEncode(sig)}`;
}

async function verifyJwt(token, secret) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid JWT");
  const expected = b64urlEncode(await hmacSha256(enc.encode(secret), enc.encode(`${parts[0]}.${parts[1]}`)));
  if (expected !== parts[2]) throw new Error("Signature mismatch");
  const payload = JSON.parse(dec.decode(b64urlDecode(parts[1])));
  if ((payload.exp || 0) < Math.floor(Date.now() / 1000)) throw new Error("Expired");
  return payload;
}

// ==========================================================================
// Native RFC 8291 (aes128gcm) + RFC 8292 (VAPID ES256) Web Push via Web Crypto
// ==========================================================================
async function ensureVapidKeys(db) {
  const row = await db.prepare("SELECT value FROM system_config WHERE key = 'vapid_jwk'").first();
  if (row && row.value) {
    const jwk = JSON.parse(row.value);
    const pubRaw = concatBytes(new Uint8Array([0x04]), b64urlDecode(jwk.x), b64urlDecode(jwk.y));
    return { jwk, publicKeyB64: b64urlEncode(pubRaw) };
  }
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  await db.prepare("INSERT OR REPLACE INTO system_config(key, value) VALUES ('vapid_jwk', ?)").bind(JSON.stringify(jwk)).run();
  const pubRaw = concatBytes(new Uint8Array([0x04]), b64urlDecode(jwk.x), b64urlDecode(jwk.y));
  return { jwk, publicKeyB64: b64urlEncode(pubRaw) };
}

async function sendNativeWebPush(sub, payloadStr, vapid) {
  const endpointUrl = new URL(sub.endpoint);
  const aud = endpointUrl.origin;

  // 1. Build ES256 VAPID JWT
  const vapidPriv = await crypto.subtle.importKey(
    "jwk",
    vapid.jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
  const jwtH = b64urlEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const jwtP = b64urlEncode(enc.encode(JSON.stringify({
    aud,
    exp: Math.floor(Date.now() / 1000) + 43200,
    sub: "mailto:notify@chrono.app"
  })));
  const jwtSig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    vapidPriv,
    enc.encode(`${jwtH}.${jwtP}`)
  );
  const vapidJwt = `${jwtH}.${jwtP}.${b64urlEncode(jwtSig)}`;

  // 2. RFC 8291 ECDH + HKDF + AES-128-GCM Encryption
  const uaPubBytes = b64urlDecode(sub.p256dh);
  const authSecret = b64urlDecode(sub.auth);
  const uaPubKey = await crypto.subtle.importKey(
    "raw",
    uaPubBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const asKeyPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPubBytes = new Uint8Array(await crypto.subtle.exportKey("raw", asKeyPair.publicKey));
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaPubKey }, asKeyPair.privateKey, 256)
  );

  const keyInfo = concatBytes(enc.encode("WebPush: info\0"), uaPubBytes, asPubBytes, new Uint8Array([1]));
  const prkKey = await hmacSha256(authSecret, ecdhSecret);
  const ikm = await hmacSha256(prkKey, keyInfo);

  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk, concatBytes(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concatBytes(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const paddedPlain = concatBytes(enc.encode(payloadStr), new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, paddedPlain));

  const rsBuf = new Uint8Array([0x00, 0x00, 0x10, 0x00]); // 4096 record size
  const header = concatBytes(salt, rsBuf, new Uint8Array([asPubBytes.length]), asPubBytes);
  const body = concatBytes(header, cipher);

  return fetch(sub.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      "TTL": "86400",
      "Urgency": "high",
      "Authorization": `vapid t=${vapidJwt}, k=${vapid.publicKeyB64}`
    },
    body
  });
}

// ==========================================================================
// D1 Auto-Init & Timezone / Repeat Math
// ==========================================================================
async function ensureSchema(db) {
  if (schemaInitialized) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS system_config (key TEXT PRIMARY KEY, value TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      theme TEXT NOT NULL DEFAULT 'aurora',
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      ics_token TEXT UNIQUE NOT NULL,
      notify_config TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      cat TEXT NOT NULL DEFAULT 'work',
      remind TEXT NOT NULL DEFAULT '',
      repeat TEXT NOT NULL DEFAULT '',
      done INTEGER NOT NULL DEFAULT 0,
      next_remind_at INTEGER DEFAULT NULL,
      last_reminded_at INTEGER DEFAULT NULL,
      desktop_ack INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_plans_user_date ON plans(user_id, date)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_plans_due ON plans(done, next_remind_at)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      time_label TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_notes_user_date ON notes(user_id, date)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, endpoint)
    )`)
  ]);

  const jwtRow = await db.prepare("SELECT value FROM system_config WHERE key = 'jwt_secret'").first();
  if (!jwtRow) {
    await db.prepare("INSERT OR IGNORE INTO system_config(key, value) VALUES ('jwt_secret', ?)").bind(randomHex(32)).run();
  }
  const regRow = await db.prepare("SELECT value FROM system_config WHERE key = 'allow_registration'").first();
  if (!regRow) {
    await db.prepare("INSERT OR IGNORE INTO system_config(key, value) VALUES ('allow_registration', '1')").run();
  }
  await ensureVapidKeys(db);
  schemaInitialized = true;
}

async function getConfig(db, key, defVal = "") {
  const r = await db.prepare("SELECT value FROM system_config WHERE key = ?").bind(key).first();
  return r ? r.value : defVal;
}

function computeRemindEpoch(dateStr, timeStr, remindStr, tzName) {
  if (remindStr === null || remindStr === undefined || String(remindStr).trim() === "") return null;
  const map = { "准点": 0, "准点提醒": 0, "提前5分": 5, "提前15分钟": 15, "提前15分": 15, "提前30分钟": 30, "提前1小时": 60 };
  let offsetMin = parseInt(String(remindStr).trim(), 10);
  if (Number.isNaN(offsetMin)) {
    if (remindStr in map) offsetMin = map[remindStr];
    else return null;
  }
  try {
    const [y, m, d] = dateStr.split("-").map(Number);
    let hh = 9, mm = 0;
    if (timeStr && timeStr.includes(":")) {
      const tp = timeStr.split(":");
      hh = parseInt(tp[0], 10) || 0;
      mm = parseInt(tp[1], 10) || 0;
    }
    const tzHours = TZ_OFFSETS[tzName || "Asia/Shanghai"] ?? 8;
    const utcMs = Date.UTC(y, m - 1, d, hh, mm, 0) - tzHours * 3600 * 1000 - offsetMin * 60 * 1000;
    return Math.floor(utcMs / 1000);
  } catch {
    return null;
  }
}

function computeNextRepeatDate(dateStr, repeatRule) {
  if (!repeatRule) return null;
  const rMap = { "每天": "daily", "工作日": "workday", "每周": "weekly", "每月": "monthly", "每年": "yearly" };
  const rule = rMap[repeatRule] || repeatRule;
  const [y, m, d] = dateStr.split("-").map(Number);
  const cur = new Date(Date.UTC(y, m - 1, d));

  if (rule === "daily") {
    cur.setUTCDate(cur.getUTCDate() + 1);
  } else if (rule === "workday") {
    do { cur.setUTCDate(cur.getUTCDate() + 1); } while (cur.getUTCDay() === 0 || cur.getUTCDay() === 6);
  } else if (rule === "weekly") {
    cur.setUTCDate(cur.getUTCDate() + 7);
  } else if (rule === "monthly") {
    const ny = y + Math.floor(m / 12);
    const nm = (m % 12) + 1;
    const maxD = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
    return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, maxD)).padStart(2, "0")}`;
  } else if (rule === "yearly") {
    const ny = y + 1;
    const maxD = new Date(Date.UTC(ny, m, 0)).getUTCDate();
    return `${ny}-${String(m).padStart(2, "0")}-${String(Math.min(d, maxD)).padStart(2, "0")}`;
  } else {
    return null;
  }
  return `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, "0")}-${String(cur.getUTCDate()).padStart(2, "0")}`;
}

function serializeUser(u) {
  let ncfg = {};
  try { ncfg = JSON.parse(u.notify_config || "{}"); } catch {}
  return {
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    is_admin: Boolean(u.is_admin),
    theme: u.theme || "aurora",
    timezone: u.timezone || "Asia/Shanghai",
    ics_token: u.ics_token,
    notify_config: ncfg
  };
}

function serializePlan(p) {
  return {
    id: p.id,
    date: p.date,
    time: p.time || "",
    title: p.title,
    details: p.details || "",
    cat: p.cat || "work",
    remind: p.remind ?? "",
    repeat: p.repeat || "",
    done: Boolean(p.done),
    next_remind_at: p.next_remind_at
  };
}

function serializeNote(n) {
  return {
    id: n.id,
    date: n.date,
    time_label: n.time_label || "",
    content: n.content,
    pinned: Boolean(n.pinned)
  };
}

// ==========================================================================
// Multi-Channel Push Dispatcher (Bark + Web Push + IM + Resend Email)
// ==========================================================================
function parseBarkTarget(rawKey) {
  const val = (rawKey || "").trim().replace(/\/+$/, "");
  if (!val) return null;
  if (val.startsWith("http://") || val.startsWith("https://")) {
    const parts = val.split("/");
    if (parts.length >= 4) return { url: `${parts.slice(0, 3).join("/")}/push`, key: parts[3] };
  }
  return { url: "https://api.day.app/push", key: val };
}

async function dispatchNotifications(db, userRow, plan, appOrigin = "", channelFilter = "all") {
  let cfg = {};
  try { cfg = JSON.parse(userRow.notify_config || "{}"); } catch {}

  const timePre = plan.time ? `${plan.time} ` : "";
  const title = `行历提醒 · ${timePre}${plan.title}`;
  const detailsLine = plan.details ? `\n备注：${plan.details}` : "";
  const body = `日期：${plan.date} ${plan.time || "全天"}\n事项：${plan.title}${detailsLine}`;
  const jumpUrl = appOrigin ? `${appOrigin}/?date=${plan.date}` : "";
  const sent = [];

  // 1. iPhone Bark Push
  if ((channelFilter === "all" || channelFilter === "bark") && (cfg.bark_enabled || channelFilter === "bark")) {
    const target = parseBarkTarget(cfg.bark_key);
    if (target) {
      const payload = {
        device_key: target.key,
        title,
        body,
        group: "行历Chrono",
        level: cfg.bark_level || "timeSensitive",
        sound: "bell"
      };
      if (jumpUrl) payload.url = jumpUrl;
      if (payload.level === "critical") payload.volume = 5;
      try {
        const r = await fetch(target.url, {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify(payload)
        });
        if (r.ok) sent.push("iPhone Bark");
      } catch {}
    }
  }

  // 2. Native Web Push (iOS Home Screen PWA & Desktop)
  if ((channelFilter === "all" || channelFilter === "webpush") && (cfg.webpush_enabled || channelFilter === "webpush")) {
    try {
      const vapid = await ensureVapidKeys(db);
      const { results } = await db.prepare("SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?").bind(userRow.id).all();
      let okCnt = 0;
      const wpJson = JSON.stringify({ id: plan.id || "test", title, body: `${plan.date} · ${plan.title}`, date: plan.date });
      for (const sub of results || []) {
        try {
          const resp = await sendNativeWebPush(sub, wpJson, vapid);
          if (resp.status === 404 || resp.status === 410) {
            await db.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(sub.id).run();
          } else if (resp.ok || resp.status === 201) {
            okCnt++;
          }
        } catch {}
      }
      if (okCnt > 0) sent.push(`Web Push(${okCnt}台设备)`);
    } catch {}
  }

  // 3. Server酱 (WeChat)
  if ((channelFilter === "all" || channelFilter === "serverchan") && cfg.serverchan_enabled && cfg.serverchan_key) {
    try {
      const form = new URLSearchParams({ title, desp: body });
      const r = await fetch(`https://sctapi.ftqq.com/${cfg.serverchan_key.trim()}.send`, { method: "POST", body: form });
      if (r.ok) sent.push("微信Server酱");
    } catch {}
  }

  // 4. 企业微信
  if ((channelFilter === "all" || channelFilter === "wecom") && cfg.wecom_enabled && cfg.wecom_webhook) {
    try {
      const r = await fetch(cfg.wecom_webhook.trim(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ msgtype: "text", text: { content: `${title}\n${body}` } })
      });
      if (r.ok) sent.push("企业微信");
    } catch {}
  }

  // 5. 飞书
  if ((channelFilter === "all" || channelFilter === "feishu") && cfg.feishu_enabled && cfg.feishu_webhook) {
    try {
      const r = await fetch(cfg.feishu_webhook.trim(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ msg_type: "text", content: { text: `${title}\n${body}` } })
      });
      if (r.ok) sent.push("飞书");
    } catch {}
  }

  // 6. 钉钉
  if ((channelFilter === "all" || channelFilter === "dingtalk") && cfg.dingtalk_enabled && cfg.dingtalk_webhook) {
    try {
      const r = await fetch(cfg.dingtalk_webhook.trim(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ msgtype: "text", text: { content: `【行历】${title}\n${body}` } })
      });
      if (r.ok) sent.push("钉钉");
    } catch {}
  }

  // 7. 自定义 Webhook
  if ((channelFilter === "all" || channelFilter === "webhook") && cfg.webhook_enabled && cfg.webhook_url) {
    try {
      const r = await fetch(cfg.webhook_url.trim(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: "chrono_reminder", title, body, plan })
      });
      if (r.ok) sent.push("Webhook");
    } catch {}
  }

  // 8. Resend HTTP Email
  if ((channelFilter === "all" || channelFilter === "email") && cfg.email_enabled && cfg.email_to && cfg.resend_api_key) {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${cfg.resend_api_key.trim()}`
        },
        body: JSON.stringify({
          from: cfg.resend_from || "onboarding@resend.dev",
          to: [cfg.email_to.trim()],
          subject: title,
          text: body
        })
      });
      if (r.ok) sent.push("邮件(Resend)");
    } catch {}
  }

  return sent;
}

async function maybeSpawnNextRepeat(db, planRow, userTz) {
  if (!planRow.repeat) return null;
  const nextDate = computeNextRepeatDate(planRow.date, planRow.repeat);
  if (!nextDate) return null;

  const dup = await db.prepare(
    "SELECT id FROM plans WHERE user_id = ? AND date = ? AND time = ? AND title = ? AND repeat = ?"
  ).bind(planRow.user_id, nextDate, planRow.time, planRow.title, planRow.repeat).first();
  if (dup) return null;

  const newId = `p_${Date.now()}_${randomHex(3)}`;
  const nowIso = new Date().toISOString();
  const nextRem = computeRemindEpoch(nextDate, planRow.time, planRow.remind, userTz);
  await db.prepare(
    `INSERT INTO plans (
      id, user_id, date, time, title, details, cat, remind, repeat,
      done, next_remind_at, last_reminded_at, desktop_ack, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 1, ?, ?)`
  ).bind(
    newId, planRow.user_id, nextDate, planRow.time || "", planRow.title,
    planRow.details || "", planRow.cat || "work", planRow.remind || "",
    planRow.repeat, nextRem, nowIso, nowIso
  ).run();

  const created = await db.prepare("SELECT * FROM plans WHERE id = ?").bind(newId).first();
  return created ? serializePlan(created) : null;
}

async function processDueCronReminders(env) {
  await ensureSchema(env.DB);
  const nowTs = Math.floor(Date.now() / 1000);
  const { results } = await env.DB.prepare(
    `SELECT p.*, u.timezone, u.notify_config
     FROM plans p
     JOIN users u ON u.id = p.user_id
     WHERE p.done = 0
       AND p.next_remind_at IS NOT NULL
       AND p.next_remind_at <= ?
       AND (p.last_reminded_at IS NULL OR p.last_reminded_at < p.next_remind_at)`
  ).bind(nowTs).all();

  for (const row of results || []) {
    const isFresh = (nowTs - row.next_remind_at) <= GRACE_WINDOW_SEC;
    await env.DB.prepare("UPDATE plans SET last_reminded_at = ?, desktop_ack = ? WHERE id = ?")
      .bind(nowTs, isFresh ? 0 : 1, row.id).run();

    if (row.repeat) {
      await maybeSpawnNextRepeat(env.DB, row, row.timezone || "Asia/Shanghai");
    }
    if (isFresh) {
      const userRow = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(row.user_id).first();
      if (userRow) {
        await dispatchNotifications(env.DB, userRow, serializePlan(row), env.APP_ORIGIN || "", "all");
      }
    }
  }
}

// ==========================================================================
// HTTP Request Router
// ==========================================================================
function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS"
    }
  });
}

async function requireUser(request, db) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) throw { status: 401, detail: "未登录" };
  const secret = await getConfig(db, "jwt_secret");
  let payload;
  try { payload = await verifyJwt(auth.slice(7).trim(), secret); }
  catch { throw { status: 401, detail: "登录凭证已过期，请重新登录" }; }
  const user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(payload.sub).first();
  if (!user) throw { status: 401, detail: "账号不存在" };
  return user;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return jsonRes({ ok: true });
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // Serve static frontend for non-API routes
    if (!path.startsWith("/api/")) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Frontend assets binding missing", { status: 404 });
    }

    try {
      await ensureSchema(env.DB);
      const db = env.DB;

      if (path === "/api/health" && method === "GET") {
        return jsonRes({ ok: true, engine: "cloudflare-workers-d1", timestamp: Math.floor(Date.now() / 1000) });
      }

      // Auth Status
      if (path === "/api/auth/status" && method === "GET") {
        const row = await db.prepare("SELECT COUNT(*) AS c FROM users").first();
        const cnt = row ? row.c : 0;
        const allow = (await getConfig(db, "allow_registration", "1")) === "1";
        return jsonRes({ has_users: cnt > 0, allow_registration: cnt === 0 ? true : allow });
      }

      // Register
      if (path === "/api/auth/register" && method === "POST") {
        const body = await request.json();
        const username = (body.username || "").trim().toLowerCase();
        const password = body.password || "";
        if (username.length < 2 || password.length < 6) return jsonRes({ detail: "用户名至少 2 位，密码至少 6 位" }, 400);

        const cntRow = await db.prepare("SELECT COUNT(*) AS c FROM users").first();
        const cnt = cntRow ? cntRow.c : 0;
        const allow = (await getConfig(db, "allow_registration", "1")) === "1";
        if (cnt > 0 && !allow) return jsonRes({ detail: "已关闭公开注册，请联系管理员添加账号" }, 403);

        const dup = await db.prepare("SELECT id FROM users WHERE username = ?").bind(username).first();
        if (dup) return jsonRes({ detail: "该用户名已被占用" }, 400);

        const isAdmin = cnt === 0 ? 1 : 0;
        const nowIso = new Date().toISOString();
        const disp = (body.display_name || body.username || username).trim();
        const pwdHash = await hashPassword(password);
        const icsTok = randomHex(16);

        const ins = await db.prepare(
          `INSERT INTO users (username, display_name, password_hash, is_admin, theme, timezone, ics_token, notify_config, created_at)
           VALUES (?, ?, ?, ?, 'aurora', 'Asia/Shanghai', ?, '{"desktop_enabled":true,"sound_enabled":true}', ?)`
        ).bind(username, disp, pwdHash, isAdmin, icsTok, nowIso).run();

        if (isAdmin) {
          await db.prepare("INSERT OR REPLACE INTO system_config(key, value) VALUES ('allow_registration', '0')").run();
        }
        const uid = ins.meta.last_row_id;
        const userRow = await db.prepare("SELECT * FROM users WHERE id = ?").bind(uid).first();
        const secret = await getConfig(db, "jwt_secret");
        return jsonRes({ token: await createJwt(uid, username, secret), user: serializeUser(userRow) });
      }

      // Login
      if (path === "/api/auth/login" && method === "POST") {
        const body = await request.json();
        const username = (body.username || "").trim().toLowerCase();
        const userRow = await db.prepare("SELECT * FROM users WHERE username = ?").bind(username).first();
        if (!userRow || !(await verifyPassword(body.password || "", userRow.password_hash))) {
          return jsonRes({ detail: "用户名或密码不正确" }, 401);
        }
        const secret = await getConfig(db, "jwt_secret");
        return jsonRes({ token: await createJwt(userRow.id, username, secret), user: serializeUser(userRow) });
      }

      // Public .ics Feed
      const icsMatch = path.match(/^\/api\/ics\/([a-f0-9]+)\.ics$/i);
      if (icsMatch && method === "GET") {
        const user = await db.prepare("SELECT * FROM users WHERE ics_token = ?").bind(icsMatch[1]).first();
        if (!user) return new Response("Not Found", { status: 404 });
        const { results } = await db.prepare("SELECT * FROM plans WHERE user_id = ?").bind(user.id).all();
        const lines = [
          "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Chrono Glass Calendar//CN",
          "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
          `X-WR-CALNAME:行历 - ${user.display_name}`,
          `X-WR-TIMEZONE:${user.timezone || "Asia/Shanghai"}`
        ];
        for (const p of results || []) {
          const dc = p.date.replace(/-/g, "");
          lines.push("BEGIN:VEVENT", `UID:${p.id}@chrono.app`);
          if (p.time && p.time.includes(":")) {
            const tc = p.time.replace(":", "").slice(0, 4) + "00";
            lines.push(`DTSTART;TZID=${user.timezone || "Asia/Shanghai"}:${dc}T${tc}`);
            lines.push(`DTEND;TZID=${user.timezone || "Asia/Shanghai"}:${dc}T${tc}`);
          } else {
            lines.push(`DTSTART;VALUE=DATE:${dc}`);
          }
          lines.push(`SUMMARY:${(p.done ? "[已完成] " : "") + p.title.replace(/\n/g, " ")}`);
          if (p.details) lines.push(`DESCRIPTION:${p.details.replace(/\n/g, "\\n")}`);
          lines.push("END:VEVENT");
        }
        lines.push("END:VCALENDAR");
        return new Response(lines.join("\r\n"), { headers: { "Content-Type": "text/calendar; charset=utf-8" } });
      }

      // Authenticated Routes Below
      const user = await requireUser(request, db);

      if (path === "/api/bootstrap" && method === "GET") {
        const plans = await db.prepare("SELECT * FROM plans WHERE user_id = ? ORDER BY date ASC, time ASC").bind(user.id).all();
        const notes = await db.prepare("SELECT * FROM notes WHERE user_id = ? ORDER BY created_at DESC").bind(user.id).all();
        return jsonRes({
          user: serializeUser(user),
          plans: (plans.results || []).map(serializePlan),
          notes: (notes.results || []).map(serializeNote)
        });
      }

      if (path === "/api/auth/theme" && method === "PUT") {
        const body = await request.json();
        if (!["aurora", "alpine", "titanium"].includes(body.theme)) return jsonRes({ detail: "无效主题" }, 400);
        await db.prepare("UPDATE users SET theme = ? WHERE id = ?").bind(body.theme, user.id).run();
        return jsonRes({ ok: true, theme: body.theme });
      }

      if (path === "/api/auth/profile" && method === "PUT") {
        const body = await request.json();
        const disp = (body.display_name || user.display_name).trim() || user.display_name;
        const tz = (body.timezone || user.timezone).trim() || "Asia/Shanghai";
        if (body.new_password) {
          if (body.new_password.length < 6) return jsonRes({ detail: "新密码至少 6 位" }, 400);
          await db.prepare("UPDATE users SET display_name = ?, timezone = ?, password_hash = ? WHERE id = ?")
            .bind(disp, tz, await hashPassword(body.new_password), user.id).run();
        } else {
          await db.prepare("UPDATE users SET display_name = ?, timezone = ? WHERE id = ?").bind(disp, tz, user.id).run();
        }
        if (tz !== user.timezone) {
          const pending = await db.prepare("SELECT id, date, time, remind FROM plans WHERE user_id = ? AND done = 0").bind(user.id).all();
          for (const p of pending.results || []) {
            const nxt = computeRemindEpoch(p.date, p.time, p.remind, tz);
            await db.prepare("UPDATE plans SET next_remind_at = ? WHERE id = ?").bind(nxt, p.id).run();
          }
        }
        const updated = await db.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
        return jsonRes({ user: serializeUser(updated) });
      }

      // Plans CRUD
      if (path === "/api/plans" && method === "POST") {
        const body = await request.json();
        const title = (body.title || "").trim();
        if (!title) return jsonRes({ detail: "计划内容不能为空" }, 400);
        const pid = `p_${Date.now()}_${randomHex(3)}`;
        const nowIso = new Date().toISOString();
        const rem = body.remind === null || body.remind === undefined ? "" : String(body.remind).trim();
        const nxt = computeRemindEpoch(body.date, body.time || "", rem, user.timezone);
        await db.prepare(
          `INSERT INTO plans (id, user_id, date, time, title, details, cat, remind, repeat, done, next_remind_at, last_reminded_at, desktop_ack, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, 1, ?, ?)`
        ).bind(pid, user.id, body.date, body.time || "", title, body.details || "", body.cat || "work", rem, body.repeat || "", nxt, nowIso, nowIso).run();
        const created = await db.prepare("SELECT * FROM plans WHERE id = ?").bind(pid).first();
        return jsonRes({ plan: serializePlan(created) });
      }

      const planActionMatch = path.match(/^\/api\/plans\/([^/]+)(?:\/(toggle|snooze|push-now))?$/);
      if (planActionMatch) {
        const pid = decodeURIComponent(planActionMatch[1]);
        const subAct = planActionMatch[2] || "";

        if (!subAct && method === "PUT") {
          const body = await request.json();
          const rem = body.remind === null || body.remind === undefined ? "" : String(body.remind).trim();
          const nxt = computeRemindEpoch(body.date, body.time || "", rem, user.timezone);
          await db.prepare(
            `UPDATE plans SET date=?, time=?, title=?, details=?, cat=?, remind=?, repeat=?, next_remind_at=?, last_reminded_at=NULL, desktop_ack=1, updated_at=?
             WHERE id=? AND user_id=?`
          ).bind(body.date, body.time || "", (body.title || "").trim(), body.details || "", body.cat || "work", rem, body.repeat || "", nxt, new Date().toISOString(), pid, user.id).run();
          const row = await db.prepare("SELECT * FROM plans WHERE id = ? AND user_id = ?").bind(pid, user.id).first();
          if (!row) return jsonRes({ detail: "计划不存在" }, 404);
          return jsonRes({ plan: serializePlan(row) });
        }

        if (!subAct && method === "DELETE") {
          await db.prepare("DELETE FROM plans WHERE id = ? AND user_id = ?").bind(pid, user.id).run();
          return jsonRes({ ok: true });
        }

        if (subAct === "toggle" && method === "POST") {
          const row = await db.prepare("SELECT * FROM plans WHERE id = ? AND user_id = ?").bind(pid, user.id).first();
          if (!row) return jsonRes({ detail: "计划不存在" }, 404);
          const newDone = row.done ? 0 : 1;
          await db.prepare("UPDATE plans SET done = ?, desktop_ack = 1, updated_at = ? WHERE id = ?")
            .bind(newDone, new Date().toISOString(), pid).run();
          const updated = await db.prepare("SELECT * FROM plans WHERE id = ?").bind(pid).first();
          let spawned = null;
          if (newDone === 1 && updated.repeat) spawned = await maybeSpawnNextRepeat(db, updated, user.timezone);
          return jsonRes({ plan: serializePlan(updated), spawned_plan: spawned });
        }

        if (subAct === "snooze" && method === "POST") {
          const body = await request.json();
          const mins = Math.max(1, Math.min(body.minutes || 10, 1440));
          const until = Math.floor(Date.now() / 1000) + mins * 60;
          await db.prepare("UPDATE plans SET next_remind_at = ?, desktop_ack = 1 WHERE id = ? AND user_id = ?")
            .bind(until, pid, user.id).run();
          return jsonRes({ ok: true, next_remind_at: until });
        }

        if (subAct === "push-now" && method === "POST") {
          const row = await db.prepare("SELECT * FROM plans WHERE id = ? AND user_id = ?").bind(pid, user.id).first();
          if (!row) return jsonRes({ detail: "计划不存在" }, 404);
          const sent = await dispatchNotifications(db, user, serializePlan(row), env.APP_ORIGIN || url.origin, "all");
          return jsonRes({ ok: true, sent_channels: sent });
        }
      }

      // Notes CRUD
      if (path === "/api/notes" && method === "POST") {
        const body = await request.json();
        const content = (body.content || "").trim();
        if (!content) return jsonRes({ detail: "内容不能为空" }, 400);
        const nid = `n_${Date.now()}_${randomHex(3)}`;
        const nowIso = new Date().toISOString();
        await db.prepare(
          `INSERT INTO notes (id, user_id, date, time_label, content, pinned, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(nid, user.id, body.date, body.time_label || "", content, body.pinned ? 1 : 0, nowIso, nowIso).run();
        const row = await db.prepare("SELECT * FROM notes WHERE id = ?").bind(nid).first();
        return jsonRes({ note: serializeNote(row) });
      }

      const noteMatch = path.match(/^\/api\/notes\/([^/]+)$/);
      if (noteMatch) {
        const nid = decodeURIComponent(noteMatch[1]);
        if (method === "PUT") {
          const body = await request.json();
          await db.prepare("UPDATE notes SET content = ?, date = ?, updated_at = ? WHERE id = ? AND user_id = ?")
            .bind((body.content || "").trim(), body.date, new Date().toISOString(), nid, user.id).run();
          const row = await db.prepare("SELECT * FROM notes WHERE id = ? AND user_id = ?").bind(nid, user.id).first();
          return jsonRes({ note: serializeNote(row) });
        }
        if (method === "DELETE") {
          await db.prepare("DELETE FROM notes WHERE id = ? AND user_id = ?").bind(nid, user.id).run();
          return jsonRes({ ok: true });
        }
      }

      // Desktop Polling & Ack
      if (path === "/api/reminders/poll" && method === "GET") {
        const { results } = await db.prepare("SELECT * FROM plans WHERE user_id = ? AND done = 0 AND desktop_ack = 0 ORDER BY next_remind_at ASC").bind(user.id).all();
        return jsonRes({ due: (results || []).map(serializePlan) });
      }
      if (path === "/api/reminders/ack" && method === "POST") {
        const body = await request.json();
        for (const id of body.ids || []) {
          await db.prepare("UPDATE plans SET desktop_ack = 1 WHERE id = ? AND user_id = ?").bind(id, user.id).run();
        }
        return jsonRes({ ok: true });
      }

      // Notifications Settings & Test
      if (path === "/api/settings/notifications" && method === "PUT") {
        const body = await request.json();
        await db.prepare("UPDATE users SET notify_config = ? WHERE id = ?")
          .bind(JSON.stringify(body.notify_config || {}), user.id).run();
        return jsonRes({ ok: true, notify_config: body.notify_config });
      }

      if (path === "/api/settings/notifications/test" && method === "POST") {
        const body = await request.json();
        const fresh = await db.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
        const now = new Date(Date.now() + 8 * 3600 * 1000);
        const dStr = now.toISOString().slice(0, 10);
        const hm = now.toISOString().slice(11, 16);
        const sample = {
          id: "test_push",
          date: dStr,
          time: hm,
          title: "行历 Cloudflare 云端测试提醒（配置成功！）",
          details: "到点后 Cloudflare Cron 将 24 小时自动推送至您的手机。"
        };
        const sent = await dispatchNotifications(db, fresh, sample, env.APP_ORIGIN || url.origin, body.channel || "all");
        if (!sent.length) return jsonRes({ detail: "未能发出推送，请检查对应渠道开关和 Key/地址是否正确" }, 400);
        return jsonRes({ ok: true, message: `测试推送已发出：${sent.join(", ")}` });
      }

      // Web Push VAPID & Subscribe
      if (path === "/api/push/vapid-public-key" && method === "GET") {
        const vapid = await ensureVapidKeys(db);
        return jsonRes({ publicKey: vapid.publicKeyB64 });
      }
      if (path === "/api/push/subscribe" && method === "POST") {
        const sub = await request.json();
        const keys = sub.keys || {};
        if (!sub.endpoint || !keys.p256dh || !keys.auth) return jsonRes({ detail: "无效的订阅数据" }, 400);
        await db.prepare(
          `INSERT OR REPLACE INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
           VALUES (?, ?, ?, ?, ?)`
        ).bind(user.id, sub.endpoint, keys.p256dh, keys.auth, new Date().toISOString()).run();
        return jsonRes({ ok: true });
      }

      // Backup Export & Import
      if (path === "/api/backup/export" && method === "GET") {
        const plans = await db.prepare("SELECT * FROM plans WHERE user_id = ?").bind(user.id).all();
        const notes = await db.prepare("SELECT * FROM notes WHERE user_id = ?").bind(user.id).all();
        return jsonRes({
          version: "chrono-1.0",
          exported_at: new Date().toISOString(),
          plans: (plans.results || []).map(serializePlan),
          notes: (notes.results || []).map(serializeNote)
        });
      }

      if (path === "/api/backup/import" && method === "POST") {
        const payload = await request.json();
        const nowIso = new Date().toISOString();
        let pCnt = 0, nCnt = 0;
        for (const p of payload.plans || []) {
          if (!p.date || !p.title) continue;
          const pid = p.id || `p_${Date.now()}_${randomHex(3)}`;
          const rem = p.remind === null || p.remind === undefined ? "" : String(p.remind);
          const nxt = computeRemindEpoch(p.date, p.time || "", rem, user.timezone);
          await db.prepare(
            `INSERT OR REPLACE INTO plans (id, user_id, date, time, title, details, cat, remind, repeat, done, next_remind_at, last_reminded_at, desktop_ack, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`
          ).bind(pid, user.id, p.date, p.time || "", p.title, p.details || "", p.cat || "work", rem, p.repeat || "", p.done ? 1 : 0, nxt, nowIso, nowIso).run();
          pCnt++;
        }
        for (const n of payload.notes || []) {
          if (!n.date || !n.content) continue;
          const nid = n.id || `n_${Date.now()}_${randomHex(3)}`;
          await db.prepare(
            `INSERT OR REPLACE INTO notes (id, user_id, date, time_label, content, pinned, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(nid, user.id, n.date, n.time_label || n.time || "", n.content, n.pinned ? 1 : 0, nowIso, nowIso).run();
          nCnt++;
        }
        return jsonRes({ ok: true, imported_plans: pCnt, imported_notes: nCnt });
      }

      // Admin Routes
      if (path.startsWith("/api/admin/")) {
        if (!user.is_admin) return jsonRes({ detail: "需要管理员权限" }, 403);
        if (path === "/api/admin/users" && method === "GET") {
          const { results } = await db.prepare("SELECT id, username, display_name, is_admin, created_at FROM users ORDER BY id ASC").all();
          const allow = (await getConfig(db, "allow_registration", "0")) === "1";
          return jsonRes({ allow_registration: allow, users: results || [] });
        }
        if (path === "/api/admin/registration" && method === "PUT") {
          const body = await request.json();
          await db.prepare("INSERT OR REPLACE INTO system_config(key, value) VALUES ('allow_registration', ?)")
            .bind(body.allow_registration ? "1" : "0").run();
          return jsonRes({ ok: true, allow_registration: Boolean(body.allow_registration) });
        }
        if (path === "/api/admin/users" && method === "POST") {
          const body = await request.json();
          const u = (body.username || "").trim().toLowerCase();
          if (u.length < 2 || (body.password || "").length < 6) return jsonRes({ detail: "用户名至少2位，密码至少6位" }, 400);
          const dup = await db.prepare("SELECT id FROM users WHERE username = ?").bind(u).first();
          if (dup) return jsonRes({ detail: "用户名已存在" }, 400);
          await db.prepare(
            `INSERT INTO users (username, display_name, password_hash, is_admin, theme, timezone, ics_token, notify_config, created_at)
             VALUES (?, ?, ?, 0, 'aurora', 'Asia/Shanghai', ?, '{"desktop_enabled":true,"sound_enabled":true}', ?)`
          ).bind(u, (body.display_name || u).trim(), await hashPassword(body.password), randomHex(16), new Date().toISOString()).run();
          return jsonRes({ ok: true });
        }
        const delUserMatch = path.match(/^\/api\/admin\/users\/(\d+)$/);
        if (delUserMatch && method === "DELETE") {
          const targetId = parseInt(delUserMatch[1], 10);
          if (targetId === user.id) return jsonRes({ detail: "不能删除当前管理员自身" }, 400);
          await db.batch([
            db.prepare("DELETE FROM plans WHERE user_id = ?").bind(targetId),
            db.prepare("DELETE FROM notes WHERE user_id = ?").bind(targetId),
            db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(targetId),
            db.prepare("DELETE FROM users WHERE id = ?").bind(targetId)
          ]);
          return jsonRes({ ok: true });
        }
      }

      return jsonRes({ detail: "API endpoint not found" }, 404);
    } catch (err) {
      if (err && err.status) return jsonRes({ detail: err.detail }, err.status);
      return jsonRes({ detail: err.message || "Internal Server Error" }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(processDueCronReminders(env));
  }
};
