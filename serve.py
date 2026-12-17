"""Local dev server for Projection Mapper.

Like `python3 -m http.server`, but tells the browser never to cache, so a
plain reload always picks up the latest code (ES modules are otherwise
easily served stale from the cache).

Usage: python3 serve.py [port] [bind-address]   (defaults: 8765 127.0.0.1)
"""
import functools
import http.server
import os
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Expires", "0")
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
bind = sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1"
root = os.path.dirname(os.path.abspath(__file__))
handler = functools.partial(NoCacheHandler, directory=root)
with http.server.ThreadingHTTPServer((bind, port), handler) as httpd:
    print(f"Serving {root} on http://{bind}:{port}/ (no-cache)", flush=True)
    httpd.serve_forever()
