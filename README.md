# 行历 Chrono

一款可自行部署的日历，支持手机和电脑。使用同一服务地址和账号，即可在不同设备查看计划和随手记。

- **日程**　月视图、周视图、农历、搜索、重复计划和今日待办角标。
- **假期**　对照中国内地、中国香港和美国联邦假期，支持全年查看和导出。[数据来源与自动更新](docs/holidays.md)
- **提醒**　支持 Web Push、Bark、邮件等渠道，也可在 iPhone 日历中只读订阅工作计划。
- **数据**　多账号独立管理。点头像可导出 Excel 报表，备份、恢复或迁移请用 JSON。

## 选择版本并下载

三个版本共用同一套界面，按运行环境选择一个即可。版本号区分部署方式，无需依次升级。

| 版本 | 适合谁 | 下载 | 安装说明 |
| --- | --- | --- | --- |
| [v1.0 · Windows 单机版](https://github.com/jason-vr3/cy-calender/releases/tag/v1.0) | 本机保存，解压双击运行，无需安装 Python | [Windows x64 便携包](https://github.com/jason-vr3/cy-calender/releases/download/v1.0/Chrono-Windows-v1.0-x64-Portable.zip) | [Windows](#windows) |
| [v2.0 · NAS / 服务器版](https://github.com/jason-vr3/cy-calender/releases/tag/v2.0) | 有常开服务器，想让多台设备共用自有数据库 | [服务器 ZIP](https://github.com/jason-vr3/cy-calender/releases/download/v2.0/Chrono-Server-v2.0-r2.zip) | [Docker](#docker) / [Linux](#linux) |
| [v3.0 · Cloudflare 云端版](https://github.com/jason-vr3/cy-calender/releases/tag/v3.0) | 无需自备服务器，使用 Workers、D1 和定时触发器 | [Cloudflare ZIP](https://github.com/jason-vr3/cy-calender/releases/download/v3.0/Chrono-Cloudflare-v3.0-r2.zip) | [Cloudflare](#cloudflare) |

**版本计划**　v1.0 和 v2.0 保留本次定稿，后续新功能以 `main` 上的 v3.x 为主。三个发布包使用同一份前端。不同部署的数据独立，迁移时先从旧版导出 JSON，再到新版导入，通知渠道和设备订阅需重新设置。

点右上角头像，在账号空间底部可查看平台、版本和作者。[Releases](https://github.com/jason-vr3/cy-calender/releases) 保留首发附件，推荐下载上表中的便携包或修订包（`r2`）。GitHub 自动生成的 **Source code** 对应首发标签。

> 首次注册的账号会成为管理员，随后自动关闭公开注册。新部署请先完成注册，再分享网址。

<a id="cloudflare"></a>
## Cloudflare Workers + D1

希望跟随更新，可按下方步骤连接自己的 GitHub 仓库。要固定使用 v3.0，可解压 Cloudflare ZIP，在包含 `wrangler.toml` 的目录使用 Node.js 24 依次执行 `npm install`、`npx wrangler login`、`npx wrangler deploy`，然后从第 4 步开始核对。已有部署请先看「已有部署升级」。

### 首次部署

1. 登录 GitHub，点击本仓库右上角 **Fork**，将代码复制到自己的账号。
2. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/)，进入 **Workers 和 Pages → 创建应用程序**。选择导入 Git 仓库，授权 GitHub 并选中刚才的仓库。
3. 核对下表，点击 **部署**。项目名需与自己仓库的 [wrangler.toml](wrangler.toml) 中的 `name` 一致。

   | 设置项 | 填写内容 |
   | --- | --- |
   | Worker 名称 | `chrono-calendar`（仓库默认值） |
   | 生产分支 | `main` |
   | 根目录 | 仓库根目录 |
   | 构建命令 | 留空 |
   | 部署命令 | `npx wrangler deploy` |

4. 部署成功后进入该 Worker 的 **设置 → 绑定**，检查生产环境是否已有名为 `DB` 的 D1 数据库绑定。Wrangler 可在首次部署时[自动创建数据库](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)。已有正确绑定就跳过下一步。
5. 若没有绑定，进入 **存储和数据库 → D1 SQL 数据库**，选择已有库或创建一个新库。回到 Worker 的 **设置 → 绑定 → 添加绑定 → D1 数据库**，变量名填大写 `DB`，选中目标库并保存部署。
6. 点击 **访问**，注册管理员。表和索引会自动创建。新增一条计划，刷新后确认仍然存在。
7. 需要定时推送时，在 **设置 → 触发事件** 核对 Cron 为 `*/1 * * * *`。进入行历的 **提醒设置**，开启所需渠道，测试后点击 **保存配置**。使用 Bark 跳转时，可在 Worker 运行时变量中设置 `APP_ORIGIN` 为实际 HTTPS 地址，末尾不加斜杠。

<a id="access-ics"></a>
### 使用 Cloudflare Access 时配置日历订阅

仅在启用 Access 且需要订阅 `.ics` 时操作。系统日历无法完成网页登录，可能在「查找」时提示连接不安全或验证失败。

1. 进入 **Zero Trust → Access controls（访问控制）→ Applications（应用程序）**，编辑保护行历的应用，打开 **目标（Destinations）**。
2. 若目标只有 **Workers**，保留原配置，点 **添加公共主机名**。以 `cal.example.com` 为例，子域名填 `cal`，域名选 `example.com`，路径留空。换成订阅链接实际使用的域名，保存后重新进入。已有该公共主机名可跳过此步。
3. 在 **公共路径覆盖 → 管理公共路径** 中选择该主机名，只添加 `/api/ics/*`，依次点 **添加路径模式 → 应用 → 保存**。不要放行整个 `/api/*`。
4. 用未登录的浏览器访问 `https://你的域名/api/ics/00.ics`。示例令牌无效，应返回 **404**，首页仍应要求 Access 验证。再用真实链接在系统日历订阅。

放行后，持有完整链接的人可读取计划和备注。请勿分享链接。[Cloudflare 官方说明](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)

### 已有部署升级

1. 点头像导出 JSON 备份，记下原 Worker 名称和 `DB` 指向的数据库。
2. 更新已连接仓库的生产分支，在原 Worker 的 **部署** 中确认构建成功。保持原项目名和绑定，无需重建数据库或手动执行初始化 SQL。
3. 用原地址登录，检查历史计划。**若意外出现首次注册页面，先别注册或导入数据**，请核对生产环境的 `DB` 是否仍指向原库。

[Cloudflare 构建设置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) · [命令行部署、D1 运维与回归测试](docs/operations.md)

<a id="windows"></a>
## Windows

1. Windows 10/11 x64 用户将便携包完整解压到可写目录，保留 `app` 文件夹。程序使用系统 .NET Framework 4.8，内含 Python 运行时。
2. 双击 **Chrono.exe** 注册并登录，也可打开 [本机网页](http://127.0.0.1:8765)。关闭窗口后仍保留后台提醒。双击托盘图标重新打开，右键可退出。
3. 数据位于程序旁的 `data/chrono.db`。升级前导出 JSON 并退出旧服务，备份整个 `data` 目录。程序未签名，可用同名 `.sha256` 校验下载文件。

**Python 脚本版**　[下载脚本包](https://github.com/jason-vr3/cy-calender/releases/download/v1.0/Chrono-Windows-v1.0-r2.zip)。安装 Python 3.11+ 并添加到 PATH，解压后运行 `windows` 目录的 1 号脚本。2 号脚本用于静默运行，3 号管理开机自启。默认仅本机可访问。

<a id="docker"></a>
## Docker

1. 安装 Docker 和 Compose，解压 `Chrono-Server-v2.0-r2.zip`。
2. 在解压后的项目根目录执行以下命令。首发包的 Compose 文件仍在根目录，使用首发包时省略 `-f deploy/docker-compose.yml`。

   ```sh
   docker compose -f deploy/docker-compose.yml up -d --build
   docker compose -f deploy/docker-compose.yml ps
   ```

3. 确认容器运行后访问 `http://服务器地址:8765`。数据保存在宿主机的 `./data/chrono.db`，升级时保留 `data` 目录。

<a id="linux"></a>
## Linux

1. 安装 Python 3.11 或更高版本，解压服务器版 ZIP。
2. 在项目根目录执行 `bash deploy/start_vps.sh`，保持终端运行。
3. 访问 `http://服务器地址:8765`。长期运行可参考 [systemd 服务](deploy/chrono.service) 和 [Nginx 反向代理](deploy/nginx.conf.example)，按实际安装目录修改配置。

服务器版默认监听 8765 端口，请限制可访问范围。公网访问建议配置 HTTPS。Python 版使用 Web Push 还需安装 `pywebpush`，详见[运维说明](docs/operations.md)。

## iPhone 使用

- **主屏幕与角标**　用 Safari 打开 HTTPS 地址，点「分享 → 添加到主屏幕」。在 iOS 16.4 及以上，从主屏幕打开行历，点「提醒设置 → 开启系统弹窗权限」并允许通知。在「设置 → 通知 → 行历」打开「标记」。返回主屏幕后，行历图标应显示今天未完成的计划数。[角标排查](docs/operations.md#ios-badge)
- **后台推送**　如需在收到提醒时更新角标，在「提醒设置」开启 Web Push，点「订阅当前设备」并保存配置。订阅系统日历与授予行历通知权限是两项独立操作。
- **系统日历订阅**　进入「提醒设置」第 5 项，复制私密 `.ics` 地址。在 iPhone「日历」App 中点「日历 → 添加日历 → 添加订阅日历」，粘贴地址并按提示完成。[Apple 操作指南](https://support.apple.com/zh-cn/102301)
- **验证订阅**　在行历中新建明天的全天计划，再到系统日历勾选该订阅，查看明天的事件。订阅只读，更新可能延迟。它包含工作计划及备注，不含随手记和假期。拿到链接即可读取，请勿公开或发到在线检测网站。

## 作者与开发说明

作者 [jason-vr3](https://github.com/jason-vr3)。本项目使用 OpenAI Codex 辅助开发，参与代码编写、审查、测试、打包和文档整理。
