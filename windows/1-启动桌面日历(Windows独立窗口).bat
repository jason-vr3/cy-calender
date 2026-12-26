@echo off
chcp 65001 >nul
cd /d "%~dp0.."
title 行历 Chrono 启动器

echo 正在启动行历后台自动提醒服务并打开桌面独立窗口...
python "windows\desktop_launcher.py" --open-window
if errorlevel 1 (
    echo 未检测到 Python 3，请确认已安装 Python 3.11+。
    pause
    exit /b 1
)
timeout /t 1 >nul
