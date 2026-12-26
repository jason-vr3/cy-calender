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

    print("\n[步骤 1/3] 检查 Cloudflare 账号登录状态...")
    who = run_cmd(["npx", "wrangler", "whoami"], capture=True)
    if who.returncode != 0 or "not authenticated" in (who.stdout + who.stderr).lower():
        print("正在打开浏览器进行 Cloudflare 官方授权登录，请在网页点击 Allow...")
        login = run_cmd(["npx", "wrangler", "login"])
        if login.returncode != 0:
            print("Cloudflare 登录未完成，请重试。")
            return 1
    else:
        print("Cloudflare 账号已连接！")

    print("\n[步骤 2/3] 正在检查 DB 绑定声明...")
    toml_text = WRANGLER_TOML.read_text(encoding="utf-8")
    if not re.search(r'^\s*binding\s*=\s*"DB"\s*$', toml_text, re.M):
        print("请先在 wrangler.toml 中配置 D1 绑定 DB。")
        return 1
    print("升级时请确保同一 Worker 已绑定原 D1 数据库。缺少绑定时 Wrangler 可能创建新库。")
    print("表和索引将在首次访问时自动初始化。")
    print("\n[步骤 3/3] 正在部署日历与定时提醒...")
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
