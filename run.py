"""Start the loopback-only server. Run from any working directory."""

import sys
import time
import socket
import argparse
import threading
import webbrowser
import urllib.request
import uvicorn

from app.server import api


def open_when_ready(url):
    for _ in range(180):
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status == 200:
                    webbrowser.open(url)
                    return
        except OSError:
            time.sleep(1)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="天坑净眸本地巡护系统")
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--no-browser", action="store_true")
    args = p.parse_args()
    url = f"http://127.0.0.1:{args.port}/"
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", args.port))
        except OSError:
            sys.exit("端口被占用。请查看已运行窗口，或使用 python run.py --port 8766")
    print("天坑净眸  " + url + "   按 Ctrl+C 停止", flush=True)
    if not args.no_browser:
        threading.Thread(target=open_when_ready, args=(url,), daemon=True).start()
    uvicorn.run(api, host="127.0.0.1", port=args.port, access_log=False)
