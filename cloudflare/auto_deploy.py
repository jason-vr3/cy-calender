import re
import shutil
import subprocess
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
WRANGLER_TOML = BASE_DIR / "wrangler.toml"


def run_cmd(cmd: list[str], capture: bool = False) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        cwd=str(BASE_DIR),
        shell=(sys.platform == "win32"),
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=capture,
    )


def main() -> int:
    print("==========================================================")
    print("  行历 Chrono — Cloudflare Workers + D1 一键自动部署向导")
    print("==========================================================")

    if not shutil.which("npx"):
        print("\n[提示] 当前电脑尚未安装 Node.js (用于运行 Cloudflare 官方部署工具 wrangler)。")
        print("请先任选一种方式安装 Node.js LTS (约 1 分钟)：")
        print("  方式 A：在 PowerShell 运行命令：winget install OpenJS.NodeJS.LTS")
        print("  方式 B：访问官网下载安装包：https://nodejs.org/")
        print("安装完成后重新打开本脚本即可全自动完成部署！")
        return 1

    print("\n[步骤 1/4] 检查 Cloudflare 账号登录状态...")
    who = run_cmd(["npx", "wrangler", "whoami"], capture=True)
    if who.returncode != 0 or "not authenticated" in (who.stdout + who.stderr).lower():
        print("正在打开浏览器进行 Cloudflare 官方授权登录，请在网页点击 Allow...")
        login = run_cmd(["npx", "wrangler", "login"])
        if login.returncode != 0:
            print("Cloudflare 登录未完成，请重试。")
            return 1
    else:
        print("Cloudflare 账号已连接！")

    toml_text = WRANGLER_TOML.read_text(encoding="utf-8")
    if "REPLACE_WITH_YOUR_D1_DATABASE_ID" in toml_text:
        print("\n[步骤 2/4] 正在自动创建或查找 Cloudflare D1 数据库 (chrono-db)...")
        create_res = run_cmd(["npx", "wrangler", "d1", "create", "chrono-db"], capture=True)
        combined = (create_res.stdout or "") + "\n" + (create_res.stderr or "")
        uuid_match = re.search(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})", combined, re.I)

        if not uuid_match:
            # Database might already exist in user's Cloudflare account; query d1 list
            list_res = run_cmd(["npx", "wrangler", "d1", "list", "--json"], capture=True)
            uuid_match = re.search(r'"uuid"\s*:\s*"([0-9a-f-]+)".*?"name"\s*:\s*"chrono-db"', list_res.stdout or "", re.I | re.S)
            if not uuid_match:
                uuid_match = re.search(r'"name"\s*:\s*"chrono-db".*?"uuid"\s*:\s*"([0-9a-f-]+)"', list_res.stdout or "", re.I | re.S)

        if not uuid_match:
            print("未能自动提取 D1 database_id，输出如下：")
            print(combined)
            manual_id = input("请复制上方的 database_id (UUID格式) 粘贴到这里: ").strip()
            if not manual_id:
                return 1
            db_id = manual_id
        else:
            db_id = uuid_match.group(1)

        toml_text = toml_text.replace("REPLACE_WITH_YOUR_D1_DATABASE_ID", db_id)
        WRANGLER_TOML.write_text(toml_text, encoding="utf-8")
        print(f"已自动将 D1 数据库 ID ({db_id}) 写入 wrangler.toml！")
    else:
        print("\n[步骤 2/4] wrangler.toml 中已配置好 D1 database_id。")

    print("\n[步骤 3/4] 正在初始化远端 D1 数据表结构...")
    run_cmd(["npx", "wrangler", "d1", "execute", "chrono-db", "--remote", "--file=./cloudflare/schema.sql"])

    print("\n[步骤 4/4] 正在将前端界面、后端 API 与每分钟 Cron 自动提醒任务部署至 Cloudflare...")
    dep = run_cmd(["npx", "wrangler", "deploy"])
    if dep.returncode == 0:
        print("\n==========================================================")
        print("  部署成功！接下来只需最后一步绑定你的自有域名：")
        print("  1. 打开 Cloudflare 控制台 -> Workers & Pages -> chrono-calendar")
        print("  2. 点击 Settings -> Domains & Routes -> Add -> Custom Domain")
        print("  3. 输入你的域名（例如 cal.你的域名.com），点击 Add Domain 即可！")
        print("==========================================================")
    return dep.returncode


if __name__ == "__main__":
    sys.exit(main())
