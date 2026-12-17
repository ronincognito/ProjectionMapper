#!/bin/sh
# Serve the app locally and open it in Chrome.
cd "$(dirname "$0")"
PORT=${PORT:-8765}
(sleep 1 && open -a "Google Chrome" "http://127.0.0.1:$PORT/") &
exec python3 serve.py "$PORT" 127.0.0.1
