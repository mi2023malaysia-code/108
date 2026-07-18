from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from json import dumps
from pathlib import Path
from urllib.parse import urlparse


ROOT = Path(__file__).resolve().parent
INDEX_PATH = ROOT / "index.html"
HOST = "127.0.0.1"
PORT = 3000


class HelloHandler(BaseHTTPRequestHandler):
    def _send(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler signature
        path = urlparse(self.path).path

        if path in {"/", "/index.html"}:
            body = INDEX_PATH.read_bytes()
            self._send(200, "text/html; charset=utf-8", body)
            return

        if path == "/api/hello":
            payload = {
                "message": "Hello world from the server",
                "servedAt": datetime.now(timezone.utc).isoformat(),
            }
            body = dumps(payload).encode("utf-8")
            self._send(200, "application/json; charset=utf-8", body)
            return

        self._send(404, "text/plain; charset=utf-8", b"Not found")

    def log_message(self, format: str, *args) -> None:  # noqa: A003 - stdlib signature
        return


def main() -> None:
    server = HTTPServer((HOST, PORT), HelloHandler)
    print(f"Serving on http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
