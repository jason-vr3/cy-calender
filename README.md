# 行历 Chrono — 商务毛玻璃日程、随手记与多端自动提醒系统

一套采用 **Apple iOS Liquid Glass 毛玻璃美学** 设计的紧凑单屏日程与随手记系统，支持 **Cloudflare Workers + D1 云端无服务器部署、Windows 独立桌面软件运行、VPS / NAS / Docker Web 部署**，到点全自动联动推送提醒至 **iPhone 手机与电脑桌面**。

---

## 一、 核心特性一览

- **全年假期一览**。在「周视图」旁点「假期」，可多选中国内地、中国香港、美国联邦，按年或月对照、导出 Excel，点日期跳回日历。手机月视图用彩点标记，点日期查看全名。默认显示内地，地区和补班、补休选项随账号保存。详见[假期口径和自动更新](docs/holidays.md)。
- **Excel 工作簿**。点头像 → 数据导出与备份迁移 → 导出 Excel，可选本周、本月、本年、全部或自定义起止日期，可选工作计划、随手记、已完成记录和统计汇总。汇总只统计本次导出的记录。文件在浏览器内生成，导出大批记录时可分年操作。若未自动下载，可点弹窗底部的保存链接。恢复数据仍用 JSON 备份。
- **今日待办角标**。「今天」显示设备本地当天未完成的计划数，完成全部或退出后清零。iOS 16.4 及以上从 Safari 添加到主屏幕，从图标打开并允许通知，在系统通知设置中开启「标记」。打开应用、返回前台和收到本应用 Web Push 时可刷新图标。系统挂起应用期间若没有收到推送，数字可能要等下次打开才会更新。详见 [WebKit 的角标说明](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/#badging-api)。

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
  - 内置 **JSON 一键备份导出 / 导入恢复**，支持 Windows 本地、VPS 与 Cloudflare 云端之间迁移计划与随手记。

---

## 二、 版本 1：Cloudflare Workers + D1 纯网页部署（推荐 · 零服务器成本 · 24h 自动推手机）

将前端网页、后端接口、D1 云端数据库与每分钟 Cron 自动提醒全部运行在 Cloudflare 免费额度内，**电脑关机也能 24 小时自动推送提醒到 iPhone**。

### 已有部署升级

- 更新前确认生产 Worker 的 D1 绑定名是大写 `DB`，指向原库。仓库只声明绑定名，不存放账户的数据库 ID。当前锁定的 Wrangler 优先继承同一 Worker 的现有绑定，`keep_vars = true` 用来保留控制台设置的普通变量（包括 `APP_ORIGIN`）。
- 若原绑定不存在或无法读取，Wrangler 可能[自动创建资源](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)。升级后若意外出现「创建首个管理员」，先不要注册、清库或导入备份。进入 Worker 的 **Bindings**，确认 `DB` 指向原数据库，必要时改回并保存部署。可在原库用只读 SQL 核对账号数量。
- 新版首次 API 请求或定时任务会自动补齐所需表和索引。**已有数据库无需重建或手动执行初始化 SQL**。若账号使用纽约、洛杉矶或伦敦时区，请保存一次个人资料，校正旧版固定时差计算的未提醒计划。
- JSON 备份 1.1 保留提醒、延后和桌面确认状态。它包含计划和随手记，不含密码、订阅或通知凭证。旧版备份没有标明发送状态时，默认跳过已过期的提醒。导入会合并当前账号的记录，同 ID 更新，其他账号的 ID 冲突会撤销整批导入。大文件仍受平台的请求、内存和 CPU 限制。

### 方式 A：Cloudflare 网页后台连接 GitHub 部署

1. **检查项目名**。已有用户请从现有 Worker 连接仓库。新建项目时保持 Worker 名称和 [wrangler.toml](wrangler.toml) 中的 `name` 一致。
2. **连接 GitHub**。在 Workers 和 Pages 中选择从 Git 仓库创建应用，授权并选中本仓库，生产分支选择 `main`。
3. **部署**。构建命令留空，部署命令使用 `npx wrangler deploy`。仓库指定 Node.js 24。首次部署可由 Wrangler 自动创建 D1。
4. **核对 D1**。进入 Worker 的 **Bindings**，检查 `DB` 绑定。若要使用已有数据库，请选择原库并保存部署，然后再登录。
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
安装 Node.js 24 和 Python 3.11+，在项目目录执行 `npm install`，然后双击 `4-一键部署到Cloudflare向导.bat`。部署前请确认 Worker 名称和原有绑定，不要将本地生成的数据库 ID 提交到公开仓库。

---

## 三、 Cloudflare D1 底层运维手册（重置账密 / 重置数据库 / 常用 SQL）

以下操作在 Cloudflare 控制台中 `DB` 实际绑定的 D1 数据库的 **控制台（Console）** 中执行。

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
DROP TABLE IF EXISTS reminder_deliveries; DROP TABLE IF EXISTS push_subscriptions; DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS plans; DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS system_config;
  ```
  彻底清库会丢失所有账号和记录。需要重新建表时请执行 [schema.sql](cloudflare/schema.sql) 并重新部署 Worker。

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
| `reminder_deliveries` | Cloudflare 各渠道与设备的临时投递状态及下一次重试时间 |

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
   - **iOS 原生 Web Push（免装 Bark，需 HTTPS + iOS 16.4+）**：从主屏幕图标打开「行历」→ **「提醒设置」** → 点 **「订阅当前设备」** 并允许通知权限，最后点击 **「保存配置」**。测试渠道只读取当前草稿，不会替你保存配置。

## 七、 本地回归测试

在仓库根目录使用 Node.js 24 和 Python 3.11+。测试生成临时数据库，外部推送使用模拟响应。

```sh
npm install
npm test
python -m unittest discover -s tests
npx wrangler deploy --dry-run
```

可选浏览器联调需本机安装 Chrome 和 Playwright（`npm install --no-save playwright`）。执行 `node tests/browser.cjs`，通过本地 Miniflare 启动 Worker 和 D1，在独立的无界面 Chrome 中检查升级和主要操作。
