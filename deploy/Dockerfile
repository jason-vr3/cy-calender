FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TZ=Asia/Shanghai \
    CHRONO_DATA_DIR=/app/data \
    CHRONO_PORT=8765

WORKDIR /app

COPY backend ./backend
COPY frontend ./frontend

RUN mkdir -p /app/data

EXPOSE 8765

CMD ["python3", "-m", "backend.main"]
