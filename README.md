# 行历 Chrono — 商务毛玻璃日程、随手记与多端自动提醒系统

一套采用 **Apple iOS Liquid Glass 毛玻璃美学** 设计的紧凑单屏日程与随手记系统，支持 **Cloudflare Workers + D1 云端无服务器部署、Windows 独立桌面软件运行、VPS / NAS / Docker Web 部署**，到点全自动联动推送提醒至 **iPhone 手机与电脑桌面**。

---

## 一、 核心特性一览

- **一屏紧凑商务交互**：桌面端零整页滚动，各日期卡片与右侧「工作计划」「随手记」双独立面板内部平滑滚动；支持 **月视图 / 周视图**、**左上角点击年月弹出缩小版迷你日历速选**、**顶部常驻实时搜索 (`Ctrl + K`)**。
- **精选 3 套高反差毛玻璃主题**：默认 **晨曦流光**，支持一键切换 **冰川极昼**、**钛金浅灰**（自动同步至个人账号配置）。
- **低资源占用优化**：底层光场采用静态柔和径向渐变（零持续帧动画、零大半径 `filter: blur`、零全格 `pointermove` 重绘），配合可见性感知轮询（标签页切到后台自动暂停轮询），在保持通透玻璃质感的同时做到**静置近乎 0% CPU / GPU 占用**。
- **快捷录入体验**：
  - 桌面端在左侧任意日期卡片上 **点击鼠标右键**（iPhone / iPad Safari 支持 **手指长按日期格**），直接弹出毛玻璃快捷菜单（添加工作计划、添加随手记、当日计划全部完成、复制当日日程摘要）。
  - 支持中国农历、二十四节气、传统节日及法定节假日「休 / 班」角标。
- **后台全自动定时提醒与多端联动**：
  - 无需一直打开日历页面，后台调度引擎自动巡检到期计划（支持准点、提前 5/15/30/60 分钟、提前 1 天，支持「每天 / 工作日 / 每周 / 每月 / 每年」自动循环推进，支持提醒弹窗一键「延后 10 分钟」）。
  - 全面支持 **iPhone Bark 锁屏强提醒（APNs）**、**iOS Safari 主屏幕 / 桌面原生 Web Push**、**Windows 系统通知 + 和弦音 + 灵动岛弹窗**、**微信(Server酱) / 企业微信 / 飞书 / 钉钉 / 邮件 / Webhook**，以及 **iPhone 自带日历 `.ics` 订阅**。
- **公网多用户安全隔离 + 跨版本数据互通**：
  - 第 1 个注册的账号自动成为**系统管理员**，并**自动关闭陌生人公开注册**（管理员可在后台随时开关注册或直接添加家庭/团队成员账号）。
  - 内置 **JSON 一键备份导出 / 导入恢复**，Windows 本地、VPS 与 Cloudflare 云端之间的数据可随时无损迁移。

---

## 二、 版本 1：Cloudflare Workers + D1 纯网页部署（推荐 · 零服务器成本 · 24h 自动推手机）

将前端网页、后端接口、D1 云端数据库与每分钟 Cron 自动提醒全部运行在 Cloudflare 免费额度内，**电脑关机也能 24 小时自动推送提醒到 iPhone**。

> **隐私安全说明**：公开 GitHub 仓库中**不包含**你的数据库 ID、域名、账号密码或任何私人数据；数据库绑定（`DB`）与域名变量（`APP_ORIGIN`）均在 Cloudflare 网页控制台手动配置。

### 方式 A：纯 Cloudflare 网页后台连接 GitHub 部署（免装 Node.js，推荐）

1. **创建 D1 数据库**：
   - 登录 [Cloudflare 控制台](https://dash.cloudflare.com/) → 左侧 **存储和数据库（Storage & databases）** → **D1 SQL 数据库** → **创建（Create）**；
   - 数据库名称填 `chrono-db`，点击创建。
2. **初始化建表 SQL（无注释单行版，适配网页单行控制台）**：
   - 进入 `chrono-db` → 点击 **控制台（Console）** → 粘贴下面整段 SQL 并点击 **执行**：
   ```sql
   CREATE TABLE IF NOT EXISTS system_config (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, theme TEXT NOT NULL DEFAULT 'aurora', timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai', ics_token TEXT UNIQUE NOT NULL, notify_config TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', cat TEXT NOT NULL DEFAULT 'work', remind TEXT NOT NULL DEFAULT '', repeat TEXT NOT NULL DEFAULT '', done INTEGER NOT NULL DEFAULT 0, next_remind_at INTEGER DEFAULT NULL, last_reminded_at INTEGER DEFAULT NULL, desktop_ack INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_plans_user_date ON plans(user_id, date); CREATE INDEX IF NOT EXISTS idx_plans_due ON plans(done, next_remind_at); CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, date TEXT NOT NULL, time_label TEXT NOT NULL DEFAULT '', content TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS idx_notes_user_date ON notes(user_id, date); CREATE TABLE IF NOT EXISTS push_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(user_id, endpoint));
   ```
   - 看到 `此查询已成功执行。` 即可（也可执行 `SELECT name FROM sqlite_master WHERE type='table';` 确认已生成 5 张表）。
   > **提示**：网页控制台输入框会自动去掉换行符，若直接粘贴带 `--` 注释的 `schema.sql` 会被当成整行注释提示 `No SQL statements detected.`，请使用上面去掉注释的单行版本。
3. **连接 GitHub 创建 Worker**：
   - 左侧菜单点击 **Workers 和 Pages** → 右上角蓝色按钮 **+ 创建应用程序** → **来自 Git 仓库** → **连接 GitHub**；
   - 首次连接按提示点绿色 **Authorize** 完成授权，在仓库列表选中本仓库，点击 **下一步 →**；
   - 配置页保持默认（构建命令留空，部署命令 `npx wrangler deploy`），点击 **部署**。
4. **绑定 D1 数据库（关键！）**：
   - 部署完成后进入 Worker 详情页 → 顶部 **设置（Settings）** → **绑定（Bindings）** → **添加（Add）** → 选择 **D1 数据库**；
   - **变量名称**必须填大写 **`DB`**，数据库下拉选择 **`chrono-db`** → 点击保存/部署。
5. **绑定自有域名与 `APP_ORIGIN`**：
   - 仍在 **设置** 页面 → **域 / 域和路由（Domains & Routes）** → **添加** → **自定义域（Custom Domain）** → 填入你的子域名（例如 `cal.example.com`），等待 HTTPS 证书自动签发生效；
   - 在 **设置 → 变量和机密（Variables and Secrets）** 添加文本变量：变量名 **`APP_ORIGIN`**，值填 **`https://cal.example.com`**（末尾不加斜杠），用于点击 Bark 通知直接跳转回对应日期。
6. **确认 Cron 自动提醒触发器**：
   - 在 **设置 → 触发事件（Trigger Events）→ Cron 触发器** 中确认已存在 **`*/1 * * * *`**（每 1 分钟自动巡检一次到期提醒，24 小时推送）。
7. **可选：Cloudflare Access / Zero Trust 邮件验证双保险**：
   - 若为 Worker 开启了访问策略（Email OTP），请进入 Worker 顶部 **安全性** 标签页 → 点击 **管理 Worker 策略**，检查 **Traffic** 范围：
     - 默认可能仅为 **`仅预览`**（自定义域名不生效）；改为 **`全部` / 包含生产环境** 后自定义域名才会弹出邮件验证；
     - 若后续使用 iPhone 自带日历 `.ics` 订阅，请在 Zero Trust 中为路径 `/api/ics/*` 单独添加 **Bypass（跳过验证）** 规则；
     - 开启邮件验证**不影响**每分钟 Cron 自动向 iPhone 推送 Bark / 飞书 / 企微提醒。

### 方式 B：本地命令行一键部署（可选）
若本机已安装 Node.js（`winget install OpenJS.NodeJS.LTS`），取消 [wrangler.toml](wrangler.toml) 中 `[[d1_databases]]` 注释后双击 `4-一键部署到Cloudflare向导.bat` 即可从本机部署。

---

## 三、 Cloudflare D1 底层运维手册（重置账密 / 重置数据库 / 常用 SQL）

以下操作均在 **Cloudflare 控制台 → 存储和数据库 → D1 SQL 数据库 → `chrono-db` → 控制台（Console）** 中执行。

### 1. 查看账号列表 / 检查用户数据
```sql
SELECT id, username, display_name, is_admin, timezone, created_at FROM users;
```

### 2. 忘记密码：重置指定账号密码（100% 保留所有计划、便签与推送配置）
云端版与本地版采用相同的加密格式 `pbkdf2_sha256$100000$<salt>$<hash>`。
1. 在本地电脑终端生成新密码加密串（把 `新密码` 换成至少 6 位的新密码）：
   ```powershell
   python -c "from backend.auth import hash_password; print(hash_password('新密码'))"
   ```
2. 在 D1 控制台执行（替换为生成的字符串和你的用户名）：
   ```sql
   UPDATE users SET password_hash = 'pbkdf2_sha256$100000$...' WHERE username = '你的用户名';
   ```

### 3. 临时重新开启 / 关闭公开注册
```sql
-- 开启公开注册
UPDATE system_config SET value = '1' WHERE key = 'allow_registration';

-- 关闭公开注册（推荐平时保持关闭）
UPDATE system_config SET value = '0' WHERE key = 'allow_registration';
```

### 4. 让所有已登录设备的 Token 立即失效（强制重新登录）
```sql
DELETE FROM system_config WHERE key = 'jwt_secret';
```
*(下次访问 API 时系统会自动生成全新随机密钥，所有旧登录凭证立即作废。)*

### 5. 重置数据库（按需选择对应程度）

> **⚠️ 危险操作提醒**：执行删除前，建议先在日历页面右上角头像 → **「导出 JSON 备份」** 保存数据副本。

- **仅清空所有日历计划与随手记（保留账号和推送配置）**：
  ```sql
  DELETE FROM plans; DELETE FROM notes;
  ```
- **仅删除管理员/用户账号并重新初始化（清空账号与业务数据）**：
  ```sql
  DELETE FROM plans; DELETE FROM notes; DELETE FROM push_subscriptions; DELETE FROM users; UPDATE system_config SET value = '1' WHERE key = 'allow_registration';
  ```
  执行后重新打开网页，即可重新创建首个管理员账号。
- **彻底清库重建表结构（恢复出厂状态）**：
  ```sql
  DROP TABLE IF EXISTS push_subscriptions; DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS plans; DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS system_config;
  ```
  执行后再重新运行本文「第 2 步」中的单行建表 SQL 即可。

### 6. 查看即将触发的提醒任务
```sql
SELECT id, date, time, title, done, datetime(next_remind_at, 'unixepoch', '+8 hours') AS remind_time_bj FROM plans WHERE done = 0 AND next_remind_at IS NOT NULL ORDER BY next_remind_at ASC LIMIT 20;
```

### 7. 数据库表结构速查
| 表名 | 用途 |
| :--- | :--- |
| `system_config` | 全局配置（`jwt_secret`、`allow_registration`、`vapid_jwk`） |
| `users` | 多用户账号、加密密码、主题偏好、时区、`.ics` 令牌及通知渠道 JSON |
| `plans` | 工作计划、分类、重复规则、`next_remind_at` 提醒时间戳、完成状态 |
| `notes` | 每日随手记便签内容 |
| `push_subscriptions` | iOS / 桌面浏览器原生 Web Push 设备订阅记录 |

---

## 四、 版本 2：在 Windows 本地电脑运行（零第三方依赖）

服务端基于 **100% Python 3 标准库零依赖架构** 构建，无需安装任何 `pip` 包，双击秒开：

1. **打开独立桌面日历窗口**：双击 **`1-启动桌面日历(Windows独立窗口).bat`**，自动无黑框启动后台服务并以独立无地址栏窗口打开。
2. **无黑框后台常驻 / 开机自启**：
   - 双击 **`2-后台静默运行(关窗口也自动推手机).vbs`** 可直接静默运行；
   - 双击 **`3-设置Windows开机自启.bat`** 输入 `Y`，即可开机静默自启（关掉日历窗口照样准点推 iPhone）。
3. **同一 Wi-Fi 下手机访问**：Safari 打开 `http://你的电脑局域网IP:8765`。

---

## 五、 版本 3：部署到云服务器 VPS 或 NAS（Docker / Linux 原生）

- **Docker 一键部署**：
  ```bash
  docker compose up -d --build
  ```
  默认监听 `8765`，数据库持久化于 `./data/chrono.db`。
- **Linux 原生部署**：
  ```bash
  chmod +x deploy/start_vps.sh
  ./deploy/start_vps.sh
  ```
  `deploy/chrono.service` 与 `deploy/nginx.conf.example` 提供了 systemd 常驻服务与 HTTPS 反向代理模板。

---

## 六、 iPhone (iOS Safari) 使用与自动提醒联动

1. **iOS Safari 添加到主屏幕（推荐）**：用 Safari 打开你的日历域名 → 底部 **「分享 → 添加到主屏幕」**，获得无地址栏的全屏毛玻璃桌面图标（长按任意日期卡片可呼出快捷新建菜单）。
2. **开启 iPhone 锁屏推送**：
   - **Bark（最推荐，全版本通用）**：App Store 下载免费开源 **Bark** → 复制 Key → 填入日历右上角 **「提醒设置 → iPhone Bark 锁屏推送」** → 点 **「测试」**。
   - **iOS 原生 Web Push（免装 Bark，需 HTTPS + iOS 16.4+）**：从主屏幕图标打开「行历」→ **「提醒设置」** → 点 **「订阅当前设备」** 并允许通知权限。
