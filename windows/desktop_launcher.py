import argparse
import os
import socket
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
PORT = int(os.environ.get("CHRONO_PORT", "8765"))
HOST = os.environ.get("CHRONO_HOST", "127.0.0.1")
LOCAL_URL = f"http://127.0.0.1:{PORT}"


def is_server_running() -> bool:
    try:
        with urllib.request.urlopen(f"{LOCAL_URL}/api/health", timeout=1.5) as resp:
            return resp.status == 200
    except Exception:
        return False


def get_lan_ip() -> str:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


def find_chromium_browser() -> str:
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        os.path.expandvars(r"%LocalAppData%\Microsoft\Edge\Application\msedge.exe"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
    ]
    for path in candidates:
        if os.path.isfile(path):
            return path
    return ""


def start_background_server() -> None:
    if is_server_running():
        return
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    log_file = open(DATA_DIR / "server.log", "a", encoding="utf-8")

    creation_flags = 0
    if os.name == "nt":
        creation_flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP

    subprocess.Popen(
        [sys.executable, "-m", "backend.main"],
        cwd=str(BASE_DIR),
        env={**os.environ, "CHRONO_HOST": HOST, "CHRONO_EDITION": "windows"},
        stdout=log_file,
        stderr=log_file,
        creationflags=creation_flags,
    )

    for _ in range(25):
        if is_server_running():
            break
        time.sleep(0.2)


def open_desktop_app_window() -> None:
    browser_exe = find_chromium_browser()
    if browser_exe:
        subprocess.Popen(
            [
                browser_exe,
                f"--app={LOCAL_URL}",
                "--window-size=1440,860",
            ]
        )
    else:
        webbrowser.open(LOCAL_URL)


def main() -> None:
    parser = argparse.ArgumentParser(description="Chrono Windows Desktop Launcher")
    parser.add_argument("--open-window", action="store_true", help="Open borderless desktop app window")
    parser.add_argument("--daemon-only", action="store_true", help="Run server silently in background only")
    args = parser.parse_args()

    start_background_server()
    print(f"[行历 Chrono] 后台自动提醒服务已运行：{LOCAL_URL}")
    if HOST == "0.0.0.0":
        print(f"[手机局域网访问] 同一 Wi-Fi 下 iPhone Safari 可打开：http://{get_lan_ip()}:{PORT}")

    if args.open_window and not args.daemon_only:
        open_desktop_app_window()


if __name__ == "__main__":
    main()
