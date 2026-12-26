import os
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
VBS_SOURCE = BASE_DIR / "windows" / "2-后台静默运行(关窗口也自动推手机).vbs"


def get_startup_vbs_path() -> Path:
    appdata = os.environ.get("APPDATA", "")
    if not appdata:
        raise RuntimeError("未找到 APPDATA 环境变量")
    startup_dir = Path(appdata) / r"Microsoft\Windows\Start Menu\Programs\Startup"
    return startup_dir / "ChronoCalendarAutoStart.vbs"


def main() -> None:
    target = get_startup_vbs_path()
    print("======================================================")
    print("  行历 Chrono — Windows 开机无黑框后台自启管理")
    print("======================================================")
    if target.exists():
        print(f"当前状态：【已开启】 ({target})")
        choice = input("输入 N 关闭开机自启，直接按回车保持开启: ").strip().lower()
        if choice == "n":
            target.unlink(missing_ok=True)
            print("已关闭 Windows 开机自启动。")
    else:
        print("当前状态：【未开启】")
        choice = input("输入 Y 开启开机无黑框后台自启（关掉窗口到点也能自动推 iPhone），按回车取消: ").strip().lower()
        if choice == "y":
            vbs_code = (
                'Set ws = CreateObject("WScript.Shell")\r\n'
                f'ws.CurrentDirectory = "{BASE_DIR}"\r\n'
                f'ws.Run "wscript.exe ""{VBS_SOURCE}""", 0, False\r\n'
            )
            target.write_text(vbs_code, encoding="utf-16")
            print("已成功开启 Windows 开机后台静默自启！")


if __name__ == "__main__":
    main()
