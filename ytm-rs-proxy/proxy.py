"""
ytm-rs WebSocket + BetterLyrics + LRCLib HTTP proxy for iCUE widget.

Four services run in this process:

1. WebSocket proxy on ws://127.0.0.1:26541 -> ws://127.0.0.1:26540 (ytm-rs)
   ytm-rs rejects WebSocket handshakes that include an `Origin` header
   (src/remote.rs: reject_browser_origin). iCUE's widget webview sends
   `Origin: null`, which triggers a 403. This proxy accepts connections
   from the widget and forwards them using Python's websocket client,
   which does not add an `Origin` header.

2. HTTP proxy on http://127.0.0.1:26542/getLyrics?... -> https://api.betterlyrics.org/getLyrics?...
   Better Lyrics does not send Access-Control-Allow-Origin headers, so
   browsers block direct fetch() calls from origin 'null'. This proxy
   forwards the request server-side and adds the CORS header.

3. HTTP proxy on http://127.0.0.1:26542/unison/... -> https://unison.betterlyrics.org/...
   Unison is the first lyrics source. A video id lookup is /lyrics?v=<id>.

4. HTTP proxy on http://127.0.0.1:26542/lrclib?... -> https://lrclib.net/api/search?...
   LRCLib is the last fallback when Unison and Better Lyrics have no lyrics.

Requires:  pip install websockets
Run:       python proxy.py
"""

import asyncio
import http.server
import logging
import threading
import urllib.request
import urllib.error
import websockets

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
log = logging.getLogger("ytm-rs-proxy")

# ---- WebSocket proxy (ytm-rs) ----
WS_PROXY_HOST = "127.0.0.1"
WS_PROXY_PORT = 26541
WS_TARGET_URL = "ws://127.0.0.1:26540"

# ---- HTTP proxy (BetterLyrics) ----
HTTP_PROXY_HOST = "127.0.0.1"
HTTP_PROXY_PORT = 26542
HTTP_TARGET_BASE = "https://api.betterlyrics.org"

# ---- HTTP proxy (Unison) ----
UNISON_TARGET_BASE = "https://unison.betterlyrics.org"

# ---- HTTP proxy (LRCLib) ----
LRCLIB_TARGET_BASE = "https://lrclib.net/api/search"


async def ws_proxy_handler(websocket):
    """Bridge one WebSocket client to ytm-rs."""
    client_addr = websocket.remote_address
    log.info("WS client connected: %s:%s", *client_addr)

    try:
        async with websockets.connect(WS_TARGET_URL) as target:
            log.info("Connected to ytm-rs at %s", WS_TARGET_URL)

            async def client_to_target():
                try:
                    async for message in websocket:
                        await target.send(message)
                except websockets.ConnectionClosed:
                    pass

            async def target_to_client():
                try:
                    async for message in target:
                        await websocket.send(message)
                except websockets.ConnectionClosed:
                    pass

            await asyncio.gather(client_to_target(), target_to_client())
    except Exception as exc:  # noqa: BLE001
        log.error("WS proxy error for %s:%s: %s", *client_addr, exc)
    finally:
        log.info("WS client disconnected: %s:%s", *client_addr)


class LyricsHTTPHandler(http.server.BaseHTTPRequestHandler):
    """Forward lyrics GETs to Unison, Better Lyrics, and LRCLib with CORS headers."""

    def do_GET(self):
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                          "AppleWebKit/537.36 (KHTML, like Gecko) "
                          "Chrome/130.0.0.0 Safari/537.36",
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "en-US,en;q=0.9",
        }
        if self.path.startswith('/lrclib'):
            target_url = LRCLIB_TARGET_BASE + self.path[len('/lrclib'):]
            log.info("HTTP proxy (lrclib): %s -> %s", self.path, target_url)
        elif self.path.startswith('/unison'):
            target_url = UNISON_TARGET_BASE + self.path[len('/unison'):]
            log.info("HTTP proxy (unison): %s -> %s", self.path, target_url)
        else:
            target_url = HTTP_TARGET_BASE + self.path
            headers["Referer"] = "https://better-lyrics.boidu.dev/"
            headers["Origin"] = "https://better-lyrics.boidu.dev"
            log.info("HTTP proxy (betterlyrics): %s -> %s", self.path, target_url)
        try:
            req = urllib.request.Request(target_url, headers=headers)
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = resp.read()
                self.send_response(resp.status)
                for key, value in resp.headers.items():
                    if key.lower() not in ("transfer-encoding", "connection"):
                        self.send_header(key, value)
                # Only add CORS header if the upstream didn't already send it
                if not resp.headers.get("Access-Control-Allow-Origin"):
                    self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(data)
        except urllib.error.HTTPError as exc:
            # Pass through HTTP error responses (e.g., 404 Not Found) with CORS headers
            # instead of converting them to 502, so the widget can distinguish
            # "no lyrics found" from "proxy broken".
            log.info("HTTP proxy upstream error %s for %s", exc.code, self.path)
            try:
                data = exc.read()
            except Exception:
                data = b""
            self.send_response(exc.code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            if data:
                self.wfile.write(data)
        except Exception as exc:  # noqa: BLE001
            log.error("HTTP proxy error: %s", exc)
            self.send_response(502)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(str(exc).encode())

    def log_message(self, format, *args):  # noqa: A002
        log.info("HTTP %s - %s", self.address_string(), format % args)


def run_http_proxy():
    server = http.server.HTTPServer((HTTP_PROXY_HOST, HTTP_PROXY_PORT), LyricsHTTPHandler)
    log.info("HTTP proxy listening on http://%s:%d", HTTP_PROXY_HOST, HTTP_PROXY_PORT)
    log.info("Forwarding /unison to %s", UNISON_TARGET_BASE)
    log.info("Forwarding /getLyrics to %s", HTTP_TARGET_BASE)
    log.info("Forwarding /lrclib to %s", LRCLIB_TARGET_BASE)
    server.serve_forever()


async def main():
    # Start HTTP proxy in a daemon thread
    http_thread = threading.Thread(target=run_http_proxy, daemon=True)
    http_thread.start()

    # Start WebSocket proxy in the asyncio event loop
    async with websockets.serve(ws_proxy_handler, WS_PROXY_HOST, WS_PROXY_PORT):
        log.info("WS proxy listening on ws://%s:%d", WS_PROXY_HOST, WS_PROXY_PORT)
        log.info("Forwarding to %s", WS_TARGET_URL)
        await asyncio.Future()  # run forever


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        log.info("Proxy stopped.")