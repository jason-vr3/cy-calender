-- Cloudflare D1 Database Schema for 行历 Chrono (100% compatible with local SQLite)

CREATE TABLE IF NOT EXISTS system_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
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
);

CREATE TABLE IF NOT EXISTS plans (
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
);

CREATE INDEX IF NOT EXISTS idx_plans_user_date ON plans(user_id, date);
CREATE INDEX IF NOT EXISTS idx_plans_due ON plans(done, next_remind_at);
CREATE INDEX IF NOT EXISTS idx_plans_pending ON plans(next_remind_at)
    WHERE done = 0 AND next_remind_at IS NOT NULL AND (last_reminded_at IS NULL OR last_reminded_at < next_remind_at);
CREATE INDEX IF NOT EXISTS idx_plans_desktop ON plans(user_id, next_remind_at)
    WHERE done = 0 AND desktop_ack = 0;

CREATE TABLE IF NOT EXISTS reminder_deliveries (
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
);
CREATE INDEX IF NOT EXISTS idx_delivery_retry ON reminder_deliveries(retry_at) WHERE retry_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_delivery_plan ON reminder_deliveries(plan_id, user_id);

CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    time_label TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notes_user_date ON notes(user_id, date);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, endpoint)
);
