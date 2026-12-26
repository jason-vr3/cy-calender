# 行历部署与运维补充

[返回安装说明](../README.md)

## Python 服务启用 Web Push

在运行服务的 Python 环境执行 `python -m pip install pywebpush`，然后重启服务。Linux 上可使用虚拟环境中的 Python。Docker 部署需在自己的 Dockerfile 中加入 `RUN python -m pip install pywebpush` 并重新构建镜像。手机从 HTTPS 地址订阅。Cloudflare Worker 自带 Web Push 支持。

## iPhone 日历订阅排查

若 iPhone「查找」提示验证失败，先确认订阅地址使用 HTTPS。若使用 Cloudflare Access，请按[部署步骤](../README.md#access-ics)检查公共主机名和路径覆盖。若「管理公共路径」只有「应用」按钮且没有输入框，先添加公共主机名并保存。

将下方示例域名换成实际域名。使用无效令牌测试，不要将真实链接放入命令、截图或日志示例。

```sh
curl -I https://cal.example.com/api/ics/00.ics
curl -I https://cal.example.com/
```

若第一条返回 302 并跳到 Cloudflare Access 登录页，订阅仍被拦截。配置生效后第一条应返回 404，第二条仍需身份验证。若 HTTPS 证书校验失败，先解决证书问题再订阅。

<a id="ios-badge"></a>
## 「今天」有数字，行历图标没有

1. 从主屏幕的「行历」图标进入，确认已经登录。查看「今天」的未完成数量。这里只统计当天的工作计划。
2. 在「提醒设置」点「开启系统弹窗权限」。如果之前拒绝过通知，前往 iPhone「设置 → 通知 → 行历」，检查「允许通知」和「标记」。每台设备分别设置。
3. 在行历中新建一条今天的测试计划，回主屏幕查看数字是否增加。完成测试计划后数字应减少，归零后角标消失。观察的是行历图标，苹果自带日历的订阅不会触发行历角标。

应用打开或回到前台时会刷新角标。应用挂起期间，收到行历的 Web Push 也能更新角标。没有推送时，跨天或在另一台设备修改后可能要重新打开行历才会更新。[WebKit 角标说明](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/#badging-api)

## 从 Windows 部署到 Cloudflare
安装 Node.js 24 和 Python 3.11+，在项目目录执行 `npm install`，然后双击 `cloudflare` 目录中的 `4-一键部署到Cloudflare向导.bat`。首发包中该脚本位于根目录。部署前确认 Worker 名称和原有绑定，不要将本地生成的数据库 ID 提交到公开仓库。

## 构建 Windows x64 便携包

使用包含 `windows/portable` 的修订版完整源码。在 Windows x64 安装 Git、Python 3.11+、Node.js 24，并确认系统有 .NET Framework 4.8 编译器。以下命令在项目根目录执行，面向构建者。普通用户直接下载便携 ZIP。

```powershell
npm install --no-save --package-lock=false sharp
python windows/portable/build.py
```

脚本使用当前 Git 提交中的前后端文件和本地的启动器源码，下载并校验 [Python 3.14.11 Windows x64 嵌入包](https://www.python.org/downloads/release/python-31411/)，也可将已下载的官方 ZIP 路径作为第一个参数传入。产物在 `dist/`。EXE 图标由 iOS 主屏幕 PNG 转换而来，托盘复用 EXE 图标。更新图标时依次运行以下命令并提交结果，再重新打包。

```sh
node tools/design/render-icons.cjs
node tools/design/icon.cjs frontend/apple-touch-icon.png frontend/favicon.ico --web
```

---

## Cloudflare D1 运维

以下操作在 Cloudflare 控制台中 `DB` 实际绑定的 D1 数据库的 **控制台（Console）** 中执行。

### 1. 查看账号列表 / 检查用户数据
```sql
SELECT id, username, display_name, is_admin, timezone, created_at FROM users;
```

### 2. 忘记密码：重置指定账号密码
云端版与本地版采用相同的加密格式 `pbkdf2_sha256$100000$<salt>$<hash>`。
1. 在本地项目根目录执行以下命令，按提示输入至少 6 位的新密码。输入时屏幕不会显示密码。
   ```powershell
   python -c "from getpass import getpass; from backend.auth import hash_password; print(hash_password(getpass()))"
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
  DELETE FROM reminder_deliveries; DELETE FROM plans; DELETE FROM notes;
  ```
- **仅删除管理员/用户账号并重新初始化（清空账号与业务数据）**：
  ```sql
  DELETE FROM reminder_deliveries; DELETE FROM plans; DELETE FROM notes; DELETE FROM push_subscriptions; DELETE FROM users; DELETE FROM system_config WHERE key LIKE 'holidays:%'; UPDATE system_config SET value = '1' WHERE key = 'allow_registration';
  ```
  执行后重新打开网页，即可重新创建首个管理员账号。
- **彻底清库重建表结构（恢复出厂状态）**：
  ```sql
DROP TABLE IF EXISTS reminder_deliveries; DROP TABLE IF EXISTS push_subscriptions; DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS plans; DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS system_config;
  ```
  彻底清库会丢失所有账号和记录。需要重新建表时请执行 [schema.sql](../cloudflare/schema.sql) 并重新部署 Worker。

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

## 从标签重新打包

三个原始标签保留首发源码。要生成本次修订包，请在对应修订提交执行 `python tools/package_releases.py HEAD`。

三个标签指向同一份定稿源码，发布附件按平台筛选。使用 Git 和 Python 3.11+，在该版本的完整仓库根目录运行以下命令。生成的 ZIP 和 SHA-256 校验文件位于 `dist/`。命令只读取指定标签中的文件，运行时数据库、日志和本机登录信息不会打包。

```sh
python tools/package_releases.py v1.0 --only v1.0
python tools/package_releases.py v2.0 --only v2.0
python tools/package_releases.py v3.0 --only v3.0
```

Windows 可用 `Get-FileHash .\Chrono-Windows-v1.0.zip` 与同名 `.sha256` 文件对照。Linux 可在附件所在目录执行 `sha256sum -c Chrono-Server-v2.0.zip.sha256`。

## 本地回归测试

在仓库根目录使用 Node.js 24 和 Python 3.11+。测试生成临时数据库，外部推送使用模拟响应。

```sh
npm install
npm test
python -m unittest discover -s tests
npx wrangler deploy --dry-run
```

可选浏览器联调需本机安装 Chrome 和 Playwright（`npm install --no-save playwright`）。执行 `node tests/browser.cjs`，通过本地 Miniflare 启动 Worker 和 D1，在独立的无界面 Chrome 中检查升级和主要操作。
