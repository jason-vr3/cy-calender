// Exercise the Worker routes offline, with a fresh SQLite store per test (Node 22.13+).
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

export async function createApp({ register = true } = {}) {
  const { default: worker } = await import("../cloudflare/src/worker.js?test=" + randomUUID());
  const sqlite = new DatabaseSync(":memory:");
  const stats = { calls: 0 };
  const DB = {
    prepare(sql) {
      let args = [];
      return {
        bind(...params) { args = params; return this; },
        execute(method) {
          const query = sqlite.prepare(sql);
          if (method === "first") return query.get(...args) ?? null;
          if (method === "all" || query.columns().length) {
            const results = query.all(...args);
            return { success: true, results, meta: { changes: results.length } };
          }
          const r = query.run(...args);
          return { success: true, results: [], meta: { changes: r.changes, last_row_id: r.lastInsertRowid } };
        },
        async run() { stats.calls++; return this.execute("run"); },
        async first() { stats.calls++; return this.execute("first"); },
        async all() { stats.calls++; return this.execute("all"); }
      };
    },
    async batch(statements) {
      stats.calls++;
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(s => s.execute("run"));
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    }
  };
  const env = { DB };
  let token = "";
  async function api(path, body, method = body ? "POST" : "GET", auth = token) {
    const req = new Request("https://calendar.invalid/api/" + path, {
      method, headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
      body: body && JSON.stringify(body)
    });
    const res = await worker.fetch(req, env);
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.detail || path), { status: res.status });
    return json;
  }
  async function cron() {
    const tasks = [];
    await worker.scheduled({}, env, { waitUntil: task => tasks.push(task) });
    await Promise.all(tasks);
  }
  if (register) token = (await api("auth/register", { username: "owner", password: randomUUID() })).token;
  return { api, sqlite, stats, cron, env, worker, token };
}
