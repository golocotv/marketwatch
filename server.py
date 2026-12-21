#!/usr/bin/env python3
"""Local HTTP server for the S&P 500 2026 Intraday Drawdown Dashboard."""

from __future__ import annotations

import argparse
import json
import threading
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from fetch_data import OUTPUT_JSON, fetch_sp500_drawdowns

BASE_DIR = Path(__file__).resolve().parent


class RefreshState:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.running = False
        self.completed = 0
        self.total = 0
        self.message = "Idle"
        self.error: str | None = None
        self.last_updated: str | None = None

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "running": self.running,
                "completed": self.completed,
                "total": self.total,
                "message": self.message,
                "error": self.error,
                "last_updated": self.last_updated,
            }

    def start_refresh(self, force_constituents: bool = False) -> bool:
        with self._lock:
            if self.running:
                return False
            self.running = True
            self.completed = 0
            self.total = 500
            self.message = "Starting S&P 500 data refresh…"
            self.error = None

        thread = threading.Thread(
            target=self._run_worker,
            args=(force_constituents,),
            daemon=True,
        )
        thread.start()
        return True

    def _run_worker(self, force_constituents: bool) -> None:
        def _on_progress(done: int, total: int, msg: str) -> None:
            with self._lock:
                self.completed = done
                self.total = total
                self.message = msg

        try:
            payload = fetch_sp500_drawdowns(
                force_constituents=force_constituents,
                progress_callback=_on_progress,
            )
            with self._lock:
                self.last_updated = payload["meta"]["generated_at"]
                self.message = f"Loaded {payload['meta']['loaded_count']} S&P 500 stocks."
                self.error = None
        except Exception as exc:  # noqa: BLE001
            with self._lock:
                self.error = str(exc)
                self.message = f"Refresh failed: {exc}"
        finally:
            with self._lock:
                self.running = False


REFRESH_STATE = RefreshState()


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def _send_json(self, data: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/stocks":
            if OUTPUT_JSON.exists():
                raw = OUTPUT_JSON.read_bytes()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return

            # Kick off initial fetch if no cached data exists yet
            REFRESH_STATE.start_refresh()
            self._send_json(
                {
                    "status": "loading",
                    "refresh": REFRESH_STATE.snapshot(),
                },
                status=HTTPStatus.ACCEPTED,
            )
            return

        if parsed.path == "/api/refresh/status":
            self._send_json(REFRESH_STATE.snapshot())
            return

        super().do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/refresh":
            started = REFRESH_STATE.start_refresh(force_constituents=False)
            self._send_json(
                {
                    "started": started,
                    "refresh": REFRESH_STATE.snapshot(),
                },
                status=HTTPStatus.ACCEPTED if started else HTTPStatus.OK,
            )
            return

        self._send_json({"error": "Not found"}, status=HTTPStatus.NOT_FOUND)

    def log_message(self, format: str, *args: Any) -> None:
        # Keep console output clean and readable
        print(f"[server] {self.address_string()} - {format % args}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the S&P 500 Drawdown Dashboard server.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8080, help="Bind port (default: 8080)")
    parser.add_argument("--open", action="store_true", help="Open dashboard in browser on start")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), DashboardHandler)
    url = f"http://{args.host}:{args.port}"
    print(f"S&P 500 2026 Drawdown Dashboard running at {url}", flush=True)
    if args.open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server…")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
