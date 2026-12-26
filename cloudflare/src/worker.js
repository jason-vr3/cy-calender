/**
 * 行历 Chrono — Cloudflare Workers + D1 + Cron Triggers Serverless Backend
 * Zero external runtime dependencies (100% Native Web Crypto PBKDF2, JWT, RFC8291 Web Push, D1 SQLite)
 */

const PBKDF2_ITERS = 100000;
const GRACE_WINDOW_SEC = 7200;
let schemaInitialized = false;

const TIME_ZONES = new Set([
  "Asia/Shanghai", "Asia/Singapore", "Asia/Tokyo", "Europe/London",
  "America/New_York", "America/Los_Angeles", "UTC"
]);
const zoneFormats = new Map();
// Only for identifying pending timestamps written before the IANA conversion.
const LEGACY_STANDARD_HOURS = new Map([
  ["Europe/London", 0], ["America/New_York", -5], ["America/Los_Angeles", -8]
]);
const REMINDER_LABELS = new Map([
  ["准点", "0"], ["准点提醒", "0"], ["提前5分", "5"], ["提前15分钟", "15"],
  ["提前15分", "15"], ["提前30分钟", "30"], ["提前30分", "30"],
  ["提前1小时", "60"], ["提前1天", "1440"]
]);
const REPEAT_LABELS = new Map([
  ["每天", "daily"], ["工作日", "workday"], ["每周", "weekly"],
  ["每月", "monthly"], ["每年", "yearly"]
]);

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
  const saved = await db.prepare("INSERT OR IGNORE INTO system_config(key, value) VALUES ('vapid_jwk', ?)").bind(JSON.stringify(jwk)).run();
  if (!saved.meta.changes) return ensureVapidKeys(db); // Another cold start initialized the key first.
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
    signal: AbortSignal.timeout(12000),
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
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_plans_pending ON plans(next_remind_at)
      WHERE done = 0 AND next_remind_at IS NOT NULL AND (last_reminded_at IS NULL OR last_reminded_at < next_remind_at)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_plans_desktop ON plans(user_id, next_remind_at)
      WHERE done = 0 AND desktop_ack = 0`),
    db.prepare(`CREATE TABLE IF NOT EXISTS reminder_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL,
      trigger_at INTEGER NOT NULL,
      channel TEXT NOT NULL,
      subscription_id INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER,
      last_error TEXT,
      UNIQUE (trigger_at, plan_id, user_id, channel, subscription_id)
    )`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_delivery_retry ON reminder_deliveries(retry_at) WHERE retry_at IS NOT NULL`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_delivery_plan ON reminder_deliveries(plan_id, user_id)`),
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

function offsetAt(ms, zone) {
  if (!zoneFormats.has(zone)) {
    zoneFormats.set(zone, new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric",
      day: "numeric", hour: "numeric", minute: "numeric"
    }));
  }
  const parts = {};
  for (const { type, value } of zoneFormats.get(zone).formatToParts(ms)) {
    if (type !== "literal") parts[type] = Number(value);
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - ms;
}

function computeRemindEpoch(dateStr, timeStr, remindStr, tzName) {
  const label = String(remindStr ?? "").trim();
  if (!label) return null;
  const minutes = Number(REMINDER_LABELS.get(label) ?? label);
  const wall = Date.parse(dateStr + "T" + (timeStr || "09:00") + ":00Z");
  if (!Number.isFinite(wall) || !Number.isSafeInteger(minutes)) return null;
  const zone = TIME_ZONES.has(tzName) ? tzName : "Asia/Shanghai";
  // Prefer the first occurrence at a fall overlap. In a spring gap, using the
  // pre-transition offset moves a nonexistent wall time forward by the gap.
  const first = wall - offsetAt(wall - 86400000, zone);
  const adjusted = wall - offsetAt(first, zone);
  const utc = adjusted !== first && adjusted + offsetAt(adjusted, zone) === wall ? adjusted : first;
  return Math.floor(utc / 1000) - minutes * 60;
}

function* rescheduledPlans(rows, previousZone, zone) {
  for (const p of rows) {
    const next = computeRemindEpoch(p.date, p.time, p.remind, zone);
    if (next === null || next === p.next_remind_at) continue;
    // An explicit snooze or imported override need not match the plan's clock.
    // Only replace our previous schedule, including the old fixed-offset bug.
    if (LEGACY_STANDARD_HOURS.has(previousZone)) {
      const wall = Date.parse(p.date + "T" + (p.time || "09:00") + ":00Z") / 1000;
      const minutes = Number(REMINDER_LABELS.get(p.remind) ?? p.remind);
      const old = wall - LEGACY_STANDARD_HOURS.get(previousZone) * 3600 - minutes * 60;
      if (old === p.next_remind_at) {
        yield [p.id, p.next_remind_at, next];
        continue;
      }
    }
    if (zone !== previousZone && p.next_remind_at === computeRemindEpoch(p.date, p.time, p.remind, previousZone)) {
      yield [p.id, p.next_remind_at, next];
    }
  }
}

function computeNextRepeatDate(dateStr, repeatRule) {
  if (!repeatRule) return null;
  const rule = REPEAT_LABELS.get(repeatRule) || repeatRule;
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

// Keep the same field rules for online writes and portable backups.
function invalid(detail) {
  throw { status: 400, detail };
}

function requireDate(value) {
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value);
  if (!date || value.startsWith("0000-") || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value) {
    invalid("日期必须是有效的 YYYY-MM-DD");
  }
  return value;
}

function textField(row, key, required = false) {
  const value = row[key] ?? "";
  if (typeof value !== "string" || (required && !value.trim())) invalid(key + " 必须是有效文本");
  return value;
}

function flag(row, key, fallback = 0) {
  const value = key in row ? row[key] : fallback;
  if (![true, false, 0, 1].includes(value)) invalid(key + " 必须是布尔值或 0、1");
  return Number(value);
}

function planFields(row) {
  const date = requireDate(row?.date);
  const title = textField(row, "title", true);
  const details = textField(row, "details");
  const time = textField(row, "time");
  if (time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) invalid("时间必须是有效的 HH:MM");
  const cat = textField(row, "cat") || "work";
  if (!["work", "urgent", "personal", "cycle"].includes(cat)) invalid("无效计划分类");
  const rule = textField(row, "repeat");
  const repeat = REPEAT_LABELS.get(rule) ?? rule;
  if (!["", "daily", "workday", "weekly", "monthly", "yearly"].includes(repeat)) invalid("无效重复设置");
  const raw = Number.isInteger(row.remind) ? String(row.remind) : textField(row, "remind").trim();
  const remind = REMINDER_LABELS.get(raw) ?? raw;
  if (remind && !/^\d{1,5}$/.test(remind)) invalid("无效提醒时间");
  return { date, time, title, details, cat, remind, repeat, done: flag(row, "done") };
}

function noteFields(row) {
  return {
    date: requireDate(row?.date),
    content: textField(row, "content", true),
    time_label: textField(row, "time_label") || textField(row, "time"),
    pinned: flag(row, "pinned")
  };
}

function epoch(value) {
  if (value !== null && (!Number.isInteger(value) || value < -62135596800 || value > 253402300799)) {
    invalid("备份提醒时间戳无效");
  }
  return value;
}

function stamp(row, name, fallback) {
  const value = textField(row, name);
  if (!value) return fallback;
  if (!Number.isFinite(Date.parse(value))) invalid(name + " 必须是有效的 ISO 日期时间");
  requireDate(value.slice(0, 10));
  return value;
}

// One bound JSON array per statement, with room below D1's string limit.
// The caller sends every chunk in ONE atomic D1 batch.
function* jsonChunks(rows) {
  let chunk = [], size = 2;
  for (const row of rows) {
    const item = JSON.stringify(row);
    // UTF-8 uses at most three bytes per UTF-16 code unit. Avoid allocating
    // a second byte buffer for every small item in a long calendar history.
    const bytes = (item.length < 65536 ? item.length * 3 : enc.encode(item).length) + 1;
    if (chunk.length && size + bytes > 256 * 1024) {
      yield "[" + chunk.join(",") + "]";
      chunk = [];
      size = 2;
    }
    if (bytes + 2 > 2000000) invalid("单条记录超过 D1 大小限制");
    chunk.push(item);
    size += bytes;
  }
  if (chunk.length) yield "[" + chunk.join(",") + "]";
}

function* restoreRows(table, rows, user, stampNow, missingIdPrefix) {
  const seen = new Set();
  const now = Math.floor(Date.parse(stampNow) / 1000);
  for (const [index, row] of rows.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row)) invalid("备份包含无效记录");
    const id = "id" in row ? row.id : table[0] + "_" + missingIdPrefix + "_" + index;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || seen.has(id)) {
      invalid("备份记录 ID 格式错误或重复");
    }
    seen.add(id);
    const values = table === "plans" ? planFields(row) : noteFields(row);
    if (table === "plans") {
      const next = "next_remind_at" in row ? epoch(row.next_remind_at)
        : computeRemindEpoch(values.date, values.time, values.remind, user.timezone);
      values.next_remind_at = next;
      // Legacy exports lack delivery state. Never replay a past reminder by default.
      values.last_reminded_at = "last_reminded_at" in row ? epoch(row.last_reminded_at)
        : (next !== null && next <= now ? next : null);
      values.desktop_ack = flag(row, "desktop_ack", 1);
    }
    yield {
      id, ...values,
      created_at: stamp(row, "created_at", stampNow),
      updated_at: stamp(row, "updated_at", stampNow)
    };
  }
}

async function restoreBackup(db, user, payload) {
  if (!payload || typeof payload !== "object" || !("plans" in payload || "notes" in payload)) {
    invalid("备份中没有计划或随手记字段");
  }
  const { plans = [], notes = [] } = payload;
  if (!Array.isArray(plans) || !Array.isArray(notes)) invalid("plans 和 notes 必须是数组");
  const missingId = row => row?.id === undefined;
  let prefix = "";
  if (plans.some(missingId) || notes.some(missingId)) {
    // Retrying a legacy backup with missing IDs must not create new copies.
    const digest = await crypto.subtle.digest("SHA-256", enc.encode(JSON.stringify(payload)));
    prefix = user.id + "_" + toHex(digest).slice(0, 16);
  }
  const nowIso = new Date().toISOString();
  const writes = [];
  for (const [table, rows, columns] of [
    ["plans", plans, "date time title details cat remind repeat done next_remind_at last_reminded_at desktop_ack created_at updated_at"],
    ["notes", notes, "date time_label content pinned created_at updated_at"]
  ]) {
    const fields = columns.split(" ");
    const select = fields.map(key => `json_extract(value, '$.${key}')`).join(", ");
    const update = fields.map(key => `${key}=excluded.${key}`).join(", ");
    // A different owner forces a NOT NULL violation. D1 rolls back every
    // statement in the batch, including previously processed chunks/tables.
    const sql = `INSERT INTO ${table} (id, user_id, ${fields.join(", ")})
      SELECT json_extract(value, '$.id'), ?, ${select} FROM json_each(?) WHERE true
      ON CONFLICT(id) DO UPDATE SET
        user_id=CASE WHEN ${table}.user_id=excluded.user_id THEN excluded.user_id END,
        ${update}`;
    const records = restoreRows(table, rows, user, nowIso, prefix);
    for (const chunk of jsonChunks(records)) writes.push(db.prepare(sql).bind(user.id, chunk));
  }
  if (writes.length) {
    try {
      await db.batch(writes);
    } catch (err) {
      if (/NOT NULL constraint failed: (plans|notes)\.user_id/i.test(String(err) + " " + err.cause)) {
        throw { status: 409, detail: "备份记录 ID 与其他账号冲突，未导入任何记录" };
      }
      throw err;
    }
  }
  return { ok: true, imported_plans: plans.length, imported_notes: notes.length };
}

// Read both lists from a consistent D1 snapshot in one round trip.
async function calendarRows(db, userId, range = null, lists = "both") {
  const filter = range ? " AND date BETWEEN ? AND ?" : "";
  const args = range ? [userId, range.from, range.to] : [userId];
  const plans = db.prepare("SELECT * FROM plans WHERE user_id = ?" + filter + " ORDER BY date, time").bind(...args);
  const notes = db.prepare("SELECT * FROM notes WHERE user_id = ?" + filter + " ORDER BY created_at DESC").bind(...args);
  if (lists === "plans") return { plans: (await plans.all()).results, notes: [] };
  if (lists === "notes") return { plans: [], notes: (await notes.all()).results };
  const [p, n] = await db.batch([plans, notes]);
  return { plans: p.results, notes: n.results };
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

const CHANNELS = {
  bark: "iPhone Bark", webpush: "Web Push", serverchan: "微信Server酱", wecom: "企业微信",
  feishu: "飞书", dingtalk: "钉钉", webhook: "Webhook", email: "邮件(Resend)"
};

function notificationSettings(row) {
  try { return JSON.parse(row.notify_config) || {}; } catch { return {}; }
}

async function notificationTargets(db, userId, cfg, filter = "all") {
  const targets = [];
  for (const channel of Object.keys(CHANNELS)) {
    if (filter === "all" ? !cfg[channel + "_enabled"] : filter !== channel) continue;
    if (channel === "webpush") {
      const { results } = await db.prepare(
        "SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?"
      ).bind(userId).all();
      for (const sub of results) targets.push({ channel, sub });
    } else {
      targets.push({ channel });
    }
  }
  return targets;
}

function postJson(url, payload, headers = {}) {
  return fetch(url, {
    method: "POST", signal: AbortSignal.timeout(12000),
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
    body: JSON.stringify(payload)
  });
}

// Web Push already wakes the installed app. The device chooses its own local date.
async function pushBadge(db, owner) {
  const now = Date.now();
  const days = [-1,0,1].map(d => new Date(now + d*86400000).toISOString().slice(0,10));
  const counts = Object.fromEntries(days.map(d => [d,0]));
  const { results } = await db.prepare(
    "SELECT date, COUNT(*) AS n FROM plans WHERE user_id=? AND date BETWEEN ? AND ? AND done=0 GROUP BY date"
  ).bind(owner,days[0],days[2]).all();
  for (const row of results) counts[row.date] = row.n;
  return { owner, counts };
}

async function sendNotification(db, cfg, plan, appOrigin, { channel, sub }) {
  const title = `行历提醒 · ${plan.time ? plan.time + " " : ""}${plan.title}`;
  const detailsLine = plan.details ? `\n备注：${plan.details}` : "";
  const body = `日期：${plan.date} ${plan.time || "全天"}\n事项：${plan.title}${detailsLine}`;
  const invalid = { error: "missing configuration" };

  try {
    let response;
    switch (channel) {
      case "bark": {
        const target = parseBarkTarget(cfg.bark_key);
        if (!target) return invalid;
        const payload = {
          device_key: target.key, title, body, group: "行历Chrono",
          level: cfg.bark_level || "timeSensitive", sound: "bell"
        };
        if (appOrigin) payload.url = `${appOrigin}/?date=${plan.date}`;
        if (payload.level === "critical") payload.volume = 5;
        response = await postJson(target.url, payload);
        break;
      }
      case "webpush": {
        if (!sub) return invalid;
        const badge = await pushBadge(db, sub.user_id).catch(() => undefined);
        const message = JSON.stringify({ id: plan.id || "test", title, body: `${plan.date} · ${plan.title}`, date: plan.date, badge });
        response = await sendNativeWebPush(sub, message, await ensureVapidKeys(db));
        if (response.status === 404 || response.status === 410) {
          await db.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(sub.id).run();
        }
        break;
      }
      case "serverchan":
        if (!cfg.serverchan_key) return invalid;
        response = await fetch(`https://sctapi.ftqq.com/${cfg.serverchan_key.trim()}.send`, {
          method: "POST", signal: AbortSignal.timeout(12000), body: new URLSearchParams({ title, desp: body })
        });
        break;
      case "wecom":
        if (!cfg.wecom_webhook) return invalid;
        response = await postJson(cfg.wecom_webhook.trim(), { msgtype: "text", text: { content: `${title}\n${body}` } });
        break;
      case "feishu":
        if (!cfg.feishu_webhook) return invalid;
        response = await postJson(cfg.feishu_webhook.trim(), { msg_type: "text", content: { text: `${title}\n${body}` } });
        break;
      case "dingtalk":
        if (!cfg.dingtalk_webhook) return invalid;
        response = await postJson(cfg.dingtalk_webhook.trim(), { msgtype: "text", text: { content: `【行历】${title}\n${body}` } });
        break;
      case "webhook":
        if (!cfg.webhook_url) return invalid;
        response = await postJson(cfg.webhook_url.trim(), { event: "chrono_reminder", title, body, plan });
        break;
      case "email":
        if (!cfg.email_to || !cfg.resend_api_key) return invalid;
        response = await postJson("https://api.resend.com/emails", {
          from: cfg.resend_from || "onboarding@resend.dev", to: [cfg.email_to.trim()], subject: title, text: body
        }, { Authorization: `Bearer ${cfg.resend_api_key.trim()}` });
        break;
      default:
        return invalid;
    }
    // Release the connection. Never put provider URLs, tokens or message text into the retry log.
    if (response.body) await response.body.cancel().catch(() => {});
    if (response.ok) return { ok: true };
    const status = response.status;
    return { error: `HTTP ${status}`, retry: status >= 500 || [408, 425, 429].includes(status) };
  } catch {
    return { error: "delivery failed", retry: true };
  }
}

// Interactive push and settings tests never create background retries.
async function dispatchNotifications(db, userRow, plan, appOrigin = "", channelFilter = "all") {
  const cfg = notificationSettings(userRow);
  const targets = await notificationTargets(db, userRow.id, cfg, channelFilter);
  const sent = [];
  let webPushCount = 0;
  for (const target of targets) {
    const result = await sendNotification(db, cfg, plan, appOrigin, target);
    if (!result.ok) continue;
    if (target.channel === "webpush") webPushCount++;
    else sent.push(CHANNELS[target.channel]);
  }
  if (webPushCount) sent.push(`Web Push(${webPushCount}台设备)`);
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

const RETRY_SECONDS = [60, 300, 900];

// Keep retries for text-only edits. Discard old deliveries on completion,
// rescheduling or deletion, also for legacy stores without FK cascades.
async function applyPlanChange(db, planId, userId, change) {
  const prune = db.prepare(
    `DELETE FROM reminder_deliveries WHERE plan_id = ?1 AND user_id = ?2 AND NOT EXISTS (
       SELECT 1 FROM plans WHERE id = ?1 AND user_id = ?2 AND done = 0
        AND next_remind_at = reminder_deliveries.trigger_at AND last_reminded_at >= next_remind_at
     )`
  ).bind(planId, userId);
  await db.batch([change, prune]);
}

// D1 commits a batch atomically. Record every destination before making the
// occurrence visible to the desktop poller, including on concurrent cron ticks.
async function queueReminder(db, plan, now) {
  const fresh = now - plan.next_remind_at <= GRACE_WINDOW_SEC;
  const targets = fresh ? await notificationTargets(db, plan.user_id, notificationSettings(plan)) : [];
  const pending = `id = ? AND user_id = ? AND next_remind_at = ? AND done = 0
    AND (last_reminded_at IS NULL OR last_reminded_at < next_remind_at)`;
  const key = [plan.id, plan.user_id, plan.next_remind_at];
  const statements = targets.map(({ channel, sub }) => db.prepare(
    `INSERT OR IGNORE INTO reminder_deliveries (plan_id, user_id, trigger_at, channel, subscription_id, retry_at)
     SELECT id, user_id, next_remind_at, ?, ?, ? FROM plans WHERE ${pending}`
  ).bind(channel, sub?.id || 0, now, ...key));
  statements.push(db.prepare(
    `UPDATE plans SET last_reminded_at = ?, desktop_ack = ? WHERE ${pending}`
  ).bind(now, fresh ? 0 : 1, ...key));
  const results = await db.batch(statements);
  if (results.at(-1).meta.changes && plan.repeat) {
    await maybeSpawnNextRepeat(db, plan, plan.timezone || "Asia/Shanghai");
  }
}

async function deliverQueued(db, appOrigin, now) {
  // Keeping completed rows during the grace window prevents duplicate sends.
  await db.prepare("DELETE FROM reminder_deliveries WHERE trigger_at < ?").bind(now - GRACE_WINDOW_SEC).run();
  const { results } = await db.prepare(
    `SELECT id, attempts FROM reminder_deliveries
     WHERE retry_at <= ? AND attempts <= ? ORDER BY retry_at LIMIT 50`
  ).bind(now, RETRY_SECONDS.length).all();

  for (const job of results) {
    // Claim with a lease. If a worker exits mid-send, a later tick may recover.
    const started = Math.floor(Date.now() / 1000);
    const claim = db.prepare(
      `UPDATE reminder_deliveries SET retry_at = ?, attempts = attempts + 1, last_error = 'interrupted'
       WHERE id = ? AND attempts = ? AND retry_at <= ?`
    ).bind(started + 120, job.id, job.attempts, now);
    // Re-read the active plan, user settings and device at send time. A snooze,
    // completion, deletion or unsubscribe invalidates outstanding retries.
    const details = db.prepare(
      `SELECT p.*, u.notify_config, d.channel, s.id AS sub_id, s.endpoint, s.p256dh, s.auth
       FROM reminder_deliveries d JOIN plans p ON p.id = d.plan_id AND p.user_id = d.user_id
       JOIN users u ON u.id = d.user_id
       LEFT JOIN push_subscriptions s ON s.id = d.subscription_id AND s.user_id = d.user_id
       WHERE d.id = ? AND p.done = 0 AND p.next_remind_at = d.trigger_at AND p.last_reminded_at >= d.trigger_at`
    ).bind(job.id);
    const [lease, info] = await db.batch([claim, details]);
    if (!lease.meta.changes) continue;
    const row = info.results[0];
    const cfg = row && notificationSettings(row);
    let result = { error: "cancelled" };
    if (row && cfg[row.channel + "_enabled"]) {
      const sub = row.sub_id && { id: row.sub_id, user_id: row.user_id, endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth };
      result = await sendNotification(db, cfg, serializePlan(row), appOrigin, { channel: row.channel, sub });
    }
    const delay = result.retry && RETRY_SECONDS[job.attempts];
    const retryAt = delay ? Math.floor(Date.now() / 1000) + delay : null;
    await db.prepare(
      `UPDATE reminder_deliveries SET retry_at = ?, last_error = ? WHERE id = ? AND attempts = ?`
    ).bind(retryAt, result.error || null, job.id, job.attempts + 1).run();
  }
}

async function processDueCronReminders(env) {
  await ensureSchema(env.DB);
  const now = Math.floor(Date.now() / 1000);
  const { results } = await env.DB.prepare(
    `SELECT p.*, u.timezone, u.notify_config
     FROM plans p INDEXED BY idx_plans_pending JOIN users u ON u.id = p.user_id
     WHERE p.done = 0 AND p.next_remind_at IS NOT NULL AND p.next_remind_at <= ?
       AND (p.last_reminded_at IS NULL OR p.last_reminded_at < p.next_remind_at)
     ORDER BY p.next_remind_at DESC LIMIT 100`
  ).bind(now).all();
  for (const row of results) await queueReminder(env.DB, row, now);
  await deliverQueued(env.DB, env.APP_ORIGIN || "", now);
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

// RFC 5545: fold by UTF-8 octets, never split a Unicode code point.
function icsLine(line) {
  if (line.length <= 25 || enc.encode(line).length <= 75) return line;
  let out = "", size = 0;
  for (const char of line) {
    const cp = char.codePointAt(0);
    const n = cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    if (size + n > 75) { out += "\r\n "; size = 1; }
    out += char;
    size += n;
  }
  return out;
}

function icsText(value) {
  return String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/[\\;,]/g, "\\$&").replace(/\r\n?|\n/g, "\\n");
}

function calendarFeed(user, plans) {
  const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Chrono Glass Calendar//CN",
    "CALSCALE:GREGORIAN", "X-WR-CALNAME:行历 - " + icsText(user.display_name)
  ];
  for (const p of plans) {
    const updated = Date.parse(p.updated_at);
    lines.push("BEGIN:VEVENT", "UID:" + icsText(p.id) + "@chrono.app",
      "DTSTAMP:" + stamp(Number.isFinite(updated) ? updated : Date.now()));
    // Plans only specify a start. Omitting DTEND also gives date-only events one day.
    const epoch = p.time ? computeRemindEpoch(p.date, p.time.slice(0,5), "0", user.timezone) : null;
    lines.push(epoch === null ? "DTSTART;VALUE=DATE:" + p.date.replace(/-/g, "") : "DTSTART:" + stamp(epoch * 1000));
    lines.push("SUMMARY:" + (p.done ? "[已完成] " : "") + icsText(p.title));
    if (p.details) lines.push("DESCRIPTION:" + icsText(p.details));
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR", "");
  return lines.map(icsLine).join("\r\n");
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
      if (!env.DB) return jsonRes({ detail: "缺少 D1 绑定 DB，请在 Worker 设置中选择原数据库" }, 503);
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

        const nowIso = new Date().toISOString();
        const disp = (body.display_name || body.username || username).trim();
        const pwdHash = await hashPassword(password);
        const icsTok = randomHex(16);

        // Re-check admission and derive admin status inside the write transaction.
        // A concurrent request may already have created the very first account.
        await db.batch([
          db.prepare(
            `INSERT INTO users (username, display_name, password_hash, is_admin, theme, timezone, ics_token, notify_config, created_at)
             SELECT ?, ?, ?, NOT EXISTS(SELECT 1 FROM users), 'aurora', 'Asia/Shanghai', ?,
                    '{"desktop_enabled":true,"sound_enabled":true}', ?
             WHERE NOT EXISTS(SELECT 1 FROM users)
                OR EXISTS(SELECT 1 FROM system_config WHERE key='allow_registration' AND value='1')
             ON CONFLICT(username) DO NOTHING`
          ).bind(username, disp, pwdHash, icsTok, nowIso),
          db.prepare(
            `UPDATE system_config SET value='0' WHERE key='allow_registration'
             AND EXISTS(SELECT 1 FROM users WHERE ics_token=? AND is_admin=1)`
          ).bind(icsTok)
        ]);
        const userRow = await db.prepare("SELECT * FROM users WHERE ics_token = ?").bind(icsTok).first();
        if (!userRow) return jsonRes({ detail: "已关闭公开注册或用户名已被占用" }, 403);
        const uid = userRow.id;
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
      if (icsMatch && (method === "GET" || method === "HEAD")) {
        const user = await db.prepare("SELECT * FROM users WHERE ics_token = ?").bind(icsMatch[1]).first();
        if (!user) return new Response("Not Found", { status: 404 });
        const headers = { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "private, no-store" };
        if (method === "HEAD") return new Response(null, { headers });
        const { results } = await db.prepare("SELECT * FROM plans WHERE user_id = ?").bind(user.id).all();
        return new Response(calendarFeed(user, results), { headers });
      }

      // Authenticated Routes Below
      const user = await requireUser(request, db);

      if (path === "/api/holiday-feed" && method === "GET") {
        const region = url.searchParams.get("region"), year = Number(url.searchParams.get("year"));
        if (!["CN","HK"].includes(region) || !Number.isInteger(year) || year < 2023 ||
            year > new Date().getUTCFullYear() + 1) invalid("假期地区或年份无效");
        const source = region === "CN"
          ? `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`
          : "https://www.1823.gov.hk/common/ical/sc.json";
        try {
          const res = await fetch(source, { signal: AbortSignal.timeout(6500), redirect: "error",
            cf: { cacheTtl: 86400, cacheEverything: true } });
          if (!res.ok) throw Error("missing");
          return jsonRes(await res.json());
        } catch { return jsonRes({ detail: "暂未取得全年公告" }, 503); }
      }

      if (path === "/api/settings/holidays" && method === "PUT") {
        const { mask } = await request.json();
        if (!Number.isInteger(mask) || mask < 0 || mask > 31) invalid("假期选项无效");
        await db.prepare("INSERT OR REPLACE INTO system_config(key,value) VALUES (?,?)")
          .bind("holidays:" + user.id, String(mask)).run();
        return jsonRes({ mask });
      }

      if (path === "/api/todo-count" && method === "GET") {
        const date = requireDate(url.searchParams.get("date"));
        const row = await db.prepare("SELECT count(*) AS n FROM plans WHERE user_id=? AND date=? AND done=0")
          .bind(user.id,date).first();
        return jsonRes({ count: row.n });
      }

      if ((path === "/api/bootstrap" || path === "/api/calendar/export") && method === "GET") {
        const from = url.searchParams.get("from"), to = url.searchParams.get("to");
        const ranged = from !== null || to !== null;
        if (ranged && requireDate(from) > requireDate(to)) invalid("日期范围无效");
        const range = ranged ? { from, to } : undefined;
        const exporting = path === "/api/calendar/export";
        const lists = exporting ? url.searchParams.get("lists") : "both";
        if (!["both", "plans", "notes"].includes(lists)) invalid("导出内容无效");
        const { plans, notes } = await calendarRows(db, user.id, range, lists);
        const profile = exporting ? undefined : serializeUser(user);
        if (profile && url.searchParams.has("preferences")) {
          profile.holiday_mask = Number(await getConfig(db, "holidays:" + user.id, "25"));
        }
        return jsonRes({
          user: profile,
          edition: profile && url.searchParams.has("preferences") ? "Cloudflare 云端版 v3.0" : undefined,
          range,
          plans: plans.map(serializePlan),
          notes: notes.map(serializeNote)
        });
      }

      if (path === "/api/activity" && method === "GET") {
        const year = url.searchParams.get("year");
        if (!/^\d{4}$/.test(year) || year === "0000") invalid("年份无效");
        const { results } = await db.prepare(
          `SELECT date FROM plans WHERE user_id=?1 AND date BETWEEN ?2 AND ?3
           UNION SELECT date FROM notes WHERE user_id=?1 AND date BETWEEN ?2 AND ?3
           ORDER BY date`
        ).bind(user.id, year + "-01-01", year + "-12-31").all();
        return jsonRes({ dates: results.map(row => row.date) });
      }

      if (path === "/api/search" && method === "GET") {
        const query = (url.searchParams.get("q") || "").trim();
        const scope = url.searchParams.get("scope") || "all";
        if (!["all", "plan", "todo", "note"].includes(scope)) invalid("搜索范围无效");
        const sources = [];
        if (scope !== "note") {
          sources.push(
            `SELECT date, title, time, done, 'plan' AS type FROM plans
             WHERE user_id=?1 AND (?2='' OR instr(lower(title),lower(?2)) OR instr(lower(details),lower(?2)) OR instr(date,?2))`
            + (scope === "todo" ? " AND done=0" : "")
          );
        }
        if (scope === "note" || scope === "all") {
          sources.push(
            `SELECT date, substr(content,1,instr(content||char(10),char(10))-1) AS title,
                    '' AS time, 0 AS done, 'note' AS type FROM notes
             WHERE user_id=?1 AND (?2='' OR instr(lower(content),lower(?2)) OR instr(date,?2))`
          );
        }
        const { results } = await db.prepare(sources.join(" UNION ALL ") + " ORDER BY date DESC LIMIT 30")
          .bind(user.id, query).all();
        return jsonRes({ results: results.map(row => ({ ...row, done: Boolean(row.done) })) });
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
        if (!TIME_ZONES.has(tz)) invalid("无效时区");
        const writes = [];
        if (body.new_password) {
          if (body.new_password.length < 6) return jsonRes({ detail: "新密码至少 6 位" }, 400);
          writes.push(db.prepare("UPDATE users SET display_name = ?, timezone = ?, password_hash = ? WHERE id = ?")
            .bind(disp, tz, await hashPassword(body.new_password), user.id));
        } else {
          writes.push(db.prepare("UPDATE users SET display_name = ?, timezone = ? WHERE id = ?").bind(disp, tz, user.id));
        }
        if (tz !== user.timezone || LEGACY_STANDARD_HOURS.has(user.timezone)) {
          // Snoozed and already delivered reminders are absolute instants.
          const pending = await db.prepare(
            `SELECT id, date, time, remind, next_remind_at FROM plans WHERE user_id=? AND done=0
             AND last_reminded_at IS NULL AND next_remind_at IS NOT NULL AND remind<>''`
          ).bind(user.id).all();
          const updates = rescheduledPlans(pending.results, user.timezone, tz);
          for (const chunk of jsonChunks(updates)) {
            // Materialize once so SQLite can look up each changed plan by its
            // primary key instead of rescanning json_each for every plan.
            writes.push(db.prepare(
              `WITH changed AS MATERIALIZED (
                 SELECT json_extract(value,'$[0]') AS id, json_extract(value,'$[1]') AS previous,
                        json_extract(value,'$[2]') AS scheduled FROM json_each(?)
               )
               UPDATE plans SET next_remind_at=changed.scheduled FROM changed
               WHERE plans.id=changed.id AND plans.user_id=? AND plans.done=0
               AND plans.last_reminded_at IS NULL AND plans.next_remind_at=changed.previous`
            ).bind(chunk, user.id));
          }
        }
        await db.batch(writes);
        const updated = await db.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
        return jsonRes({ user: serializeUser(updated) });
      }

      // Plans CRUD
      if (path === "/api/plans" && method === "POST") {
        const body = planFields(await request.json());
        const title = body.title.trim();
        const pid = `p_${Date.now()}_${randomHex(3)}`;
        const nowIso = new Date().toISOString();
        const rem = body.remind;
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
          const body = planFields(await request.json());
          const rem = body.remind;
          const nxt = computeRemindEpoch(body.date, body.time || "", rem, user.timezone);
          const rescheduled = "(date<>?1 OR time<>?2 OR remind<>?6)";
          const change = db.prepare(
            `UPDATE plans SET date=?1, time=?2, title=?3, details=?4, cat=?5, remind=?6, repeat=?7,
              next_remind_at=CASE WHEN ${rescheduled} THEN ?8 ELSE next_remind_at END,
              last_reminded_at=CASE WHEN ${rescheduled} THEN NULL ELSE last_reminded_at END,
              desktop_ack=CASE WHEN ${rescheduled} THEN 1 ELSE desktop_ack END, updated_at=?9
             WHERE id=?10 AND user_id=?11`
          ).bind(body.date, body.time || "", body.title.trim(), body.details || "", body.cat || "work", rem, body.repeat || "", nxt, new Date().toISOString(), pid, user.id);
          await applyPlanChange(db, pid, user.id, change);
          const row = await db.prepare("SELECT * FROM plans WHERE id = ? AND user_id = ?").bind(pid, user.id).first();
          if (!row) return jsonRes({ detail: "计划不存在" }, 404);
          return jsonRes({ plan: serializePlan(row) });
        }

        if (!subAct && method === "DELETE") {
          await applyPlanChange(db, pid, user.id, db.prepare("DELETE FROM plans WHERE id = ? AND user_id = ?").bind(pid, user.id));
          return jsonRes({ ok: true });
        }

        if (subAct === "toggle" && method === "POST") {
          const row = await db.prepare("SELECT * FROM plans WHERE id = ? AND user_id = ?").bind(pid, user.id).first();
          if (!row) return jsonRes({ detail: "计划不存在" }, 404);
          const newDone = row.done ? 0 : 1;
          const change = db.prepare("UPDATE plans SET done = ?, desktop_ack = 1, updated_at = ? WHERE id = ? AND user_id = ?")
            .bind(newDone, new Date().toISOString(), pid, user.id);
          await applyPlanChange(db, pid, user.id, change);
          const updated = await db.prepare("SELECT * FROM plans WHERE id = ? AND user_id = ?").bind(pid, user.id).first();
          if (!updated) return jsonRes({ detail: "计划不存在" }, 404);
          let spawned = null;
          if (newDone === 1 && updated.repeat) spawned = await maybeSpawnNextRepeat(db, updated, user.timezone);
          return jsonRes({ plan: serializePlan(updated), spawned_plan: spawned });
        }

        if (subAct === "snooze" && method === "POST") {
          const body = await request.json();
          const mins = Math.max(1, Math.min(body.minutes || 10, 1440));
          const until = Math.floor(Date.now() / 1000) + mins * 60;
          const change = db.prepare("UPDATE plans SET next_remind_at = ?, desktop_ack = 1 WHERE id = ? AND user_id = ?")
            .bind(until, pid, user.id);
          await applyPlanChange(db, pid, user.id, change);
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
        const body = noteFields(await request.json());
        const content = body.content.trim();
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
          const body = noteFields(await request.json());
          await db.prepare("UPDATE notes SET content = ?, date = ?, updated_at = ? WHERE id = ? AND user_id = ?")
            .bind((body.content || "").trim(), body.date, new Date().toISOString(), nid, user.id).run();
          const row = await db.prepare("SELECT * FROM notes WHERE id = ? AND user_id = ?").bind(nid, user.id).first();
          if (!row) return jsonRes({ detail: "随手记不存在" }, 404);
          return jsonRes({ note: serializeNote(row) });
        }
        if (method === "DELETE") {
          await db.prepare("DELETE FROM notes WHERE id = ? AND user_id = ?").bind(nid, user.id).run();
          return jsonRes({ ok: true });
        }
      }

      // Desktop Polling & Ack
      if (path === "/api/reminders/poll" && method === "GET") {
        const { results } = await db.prepare("SELECT * FROM plans WHERE user_id = ? AND done = 0 AND desktop_ack = 0 ORDER BY next_remind_at ASC LIMIT 100").bind(user.id).all();
        return jsonRes({ due: (results || []).map(serializePlan) });
      }
      if (path === "/api/reminders/ack" && method === "POST") {
        const body = await request.json();
        if (!Array.isArray(body.ids) || body.ids.some(id => typeof id !== "string")) {
          return jsonRes({ detail: "提醒列表无效" }, 400);
        }
        await db.prepare(`UPDATE plans SET desktop_ack = 1
          WHERE user_id = ? AND desktop_ack = 0 AND id IN (SELECT value FROM json_each(?))`)
          .bind(user.id, JSON.stringify(body.ids)).run();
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
        const preview = body.notify_config === undefined ? user : { ...user, notify_config: JSON.stringify(body.notify_config) };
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
        const sent = await dispatchNotifications(db, preview, sample, env.APP_ORIGIN || url.origin, body.channel || "all");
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
        const { plans, notes } = await calendarRows(db, user.id);
        return jsonRes({
          version: "chrono-1.1",
          exported_at: new Date().toISOString(),
          timezone: user.timezone,
          plans: plans.map(p => ({
            ...serializePlan(p), last_reminded_at: p.last_reminded_at, desktop_ack: p.desktop_ack,
            created_at: p.created_at, updated_at: p.updated_at
          })),
          notes: notes.map(n => ({
            ...serializeNote(n), created_at: n.created_at, updated_at: n.updated_at
          }))
        });
      }

      if (path === "/api/backup/import" && method === "POST") {
        return jsonRes(await restoreBackup(db, user, await request.json()));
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
            db.prepare("DELETE FROM reminder_deliveries WHERE user_id = ?").bind(targetId),
            db.prepare("DELETE FROM plans WHERE user_id = ?").bind(targetId),
            db.prepare("DELETE FROM notes WHERE user_id = ?").bind(targetId),
            db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").bind(targetId),
            db.prepare("DELETE FROM system_config WHERE key = ?").bind("holidays:" + targetId),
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
