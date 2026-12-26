#!/usr/bin/env python3
"""Shows the page with sample data, without a server or root: serves static/ and loads dev/mock.js first.

    python3 dev/preview.py [--port 8000]      then open http://127.0.0.1:8000/?lang=en
The address parameters (language, which dialog to open…) are listed at the top of dev/mock.js.
"""

import argparse
import http.server
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from server import CSP  # noqa: E402 – the preview must block what the real server blocks
STATIC = ROOT / "static"
MOCK = ROOT / "dev" / "mock.js"
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}


def page():
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    marker = '<script src="/i18n.js"'
    if marker not in html:
        raise SystemExit("static/index.html no longer loads /i18n.js; update dev/preview.py")
    return html.replace(marker, '<script src="/dev/mock.js" defer></script>\n  ' + marker, 1)


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.split("?", 1)[0].split("#", 1)[0]
        if name == "/":
            body, kind = page().encode(), TYPES[".html"]
        elif name == "/dev/mock.js":
            body, kind = MOCK.read_bytes(), TYPES[".js"]
        else:
            file = (STATIC / name.lstrip("/")).resolve()
            if file.parent != STATIC or not file.is_file() or file.suffix not in TYPES:
                self.send_error(404)
                return
            body, kind = file.read_bytes(), TYPES[file.suffix]
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", CSP)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    http.server.ThreadingHTTPServer.request_queue_size = 64
    server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print("Preview: http://127.0.0.1:{}/?lang=en   (Ctrl+C to stop)".format(args.port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
