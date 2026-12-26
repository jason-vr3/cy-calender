"""Windows tray child. Stop serving when the owning launcher closes its pipe."""
import os
import sys
import threading
from pathlib import Path

root = Path(__file__).resolve().parents[1]
data = root / "data"
data.mkdir(exist_ok=True)
os.environ["CHRONO_DATA_DIR"] = str(data)
os.environ["CHRONO_EDITION"] = "windows"
sys.stderr = (data / "server.log").open("a", encoding="utf-8", buffering=1)
from backend.main import ChronoRequestHandler, ThreadingHTTPServer, init_db, start_background_scheduler

try:
    server = ThreadingHTTPServer(("127.0.0.1", 8765), ChronoRequestHandler)
except OSError:
    print("BUSY", flush=True)
    raise

with server:
    init_db()
    stop = threading.Event()
    scheduler = start_background_scheduler(stop)
    web = threading.Thread(target=server.serve_forever, daemon=True)
    web.start()
    print("READY", flush=True)
    try:
        sys.stdin.buffer.read(1)
    finally:
        stop.set()
        server.shutdown()
        scheduler.join(timeout=2)
