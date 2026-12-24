#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."

export CHRONO_PORT="${CHRONO_PORT:-8765}"
echo "[Chrono] 正在零依赖启动行历 Web 与自动提醒服务 (0.0.0.0:${CHRONO_PORT})..."
exec python3 -m backend.main
