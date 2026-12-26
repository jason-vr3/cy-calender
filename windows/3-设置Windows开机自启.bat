@echo off
chcp 65001 >nul
cd /d "%~dp0.."
python "windows\manage_autostart.py"
pause
