"""Run python3 preview.py to try the redesign locally with the real API."""
import json
import re
import secrets
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, unquote
from urllib.request import HTTPRedirectHandler, build_opener

API = "https://90x6smwna9.execute-api.us-east-1.amazonaws.com/prod/"
TOKEN = secrets.token_hex(16)
PREFIX = "/test/" + TOKEN + "/"
EMBEDDED = None


def page():
    if EMBEDDED:
        html = EMBEDDED
    else:
        root = Path(__file__).resolve().parent
        html = (root / "index.html").read_text(encoding="utf-8")
        css = (root / "styles.css").read_text(encoding="utf-8")
        js = (root / "latency.js").read_text(encoding="utf-8")
        html = html.replace('<link rel="stylesheet" href="styles.css">', "<style>" + css + "</style>")
        html = html.replace('<script defer src="latency.js"></script>', "")
        html = html.replace("</body>", "<script>" + js + "</script></body>")
    if html.count(API) != 1:
        raise ValueError("Unexpected frontend API configuration")
    return html.replace(API, PREFIX).replace(
        "Cannot reach API. Check your connection or allowed origin.",
        "Local preview disconnected. Restart the Python launcher and use the new tab."
    ).replace("throw new Error('ServerLatency returned HTTP ' + reply.status)",
              "throw new Error((await reply.json()).error || 'Request failed')").encode()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def query(key):
    host = key[1:].split("__", 1)[0]
    if (len(key) > 4096 or key[:1] not in ("0", "1")
            or not re.fullmatch(r"(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}", host)
            or any(c in unquote(key) for c in "/\\?#\r\n\x00")):
        return 400, {"error": "Enter a public domain and optional simple path."}
    try:
        with build_opener(NoRedirect).open(API + quote(key, safe="%"), timeout=38) as reply:
            data = json.loads(reply.read(2_000_000))
        return 200, data
    except HTTPError as error:
        return 502, {"error": "API Gateway returned HTTP " + str(error.code)}
    except TimeoutError:
        return 504, {"error": "The API did not respond within 38 seconds."}
    except (URLError, OSError, ValueError) as error:
        return 502, {"error": "API request failed on this computer: " + str(error)}


class Preview(BaseHTTPRequestHandler):
    def do_GET(self):
        host = "127.0.0.1:" + str(self.server.server_port)
        if (self.headers.get("Host") != host
                or self.headers.get("Origin", "http://" + host) != "http://" + host
                or self.headers.get("Sec-Fetch-Site", "none") not in ("same-origin", "none")):
            return self.send_error(403)
        if self.path == "/":
            status, mime, body = 200, "text/html", self.server.dashboard
        elif self.path.startswith(PREFIX):
            status, payload = query(self.path[len(PREFIX):])
            mime, body = "application/json", json.dumps(payload).encode()
        else:
            return self.send_error(404)
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 0), Preview) as server:
        server.dashboard = page()
        url = "http://127.0.0.1:" + str(server.server_port) + "/"
        print("Open", url, "and keep this terminal open. Press Ctrl+C to stop.", flush=True)
        threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
