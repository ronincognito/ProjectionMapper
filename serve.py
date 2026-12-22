"""Local dev server for Projection Mapper.

Like `python3 -m http.server`, but tells the browser never to cache, so a
plain reload always picks up the latest code (ES modules are otherwise
easily served stale from the cache).

It also lets the app (and only the app's own page) manage the media/ folder:

  PUT  /media/<name>   save a video or photo there (a new name like "clip (2).mp4"
                       when that name is taken); answers {"name": ...}
  POST /export-check   which of the listed media files exist, and their total size
  POST /export-zip     download the project + those media files as one zip
  POST /import-zip     unpack such a zip: its media go into media/, the project is sent back

Usage: python3 serve.py [port] [bind-address]   (defaults: 8765 127.0.0.1)
"""
import functools
import http.server
import json
import os
import re
import shutil
import sys
import tempfile
import unicodedata
import urllib.parse
import zipfile

MEDIA_EXT = re.compile(r"\.(mp4|m4v|mov|webm|ogv|mkv|jpe?g|png|gif|webp|avif|bmp)$", re.I)
CHUNK = 1 << 20
UMASK = os.umask(0)
os.umask(UMASK)


def clean_name(name):
    """A plain media file name (no folders, not hidden), or None."""
    name = unicodedata.normalize("NFC", name or "")
    if (not name or len(name) > 200 or "/" in name or "\\" in name or "\0" in name
            or name.startswith(".") or not MEDIA_EXT.search(name)):
        return None
    return name


def variants(name):
    """name, "stem (2).ext", "stem (3).ext", …"""
    stem, ext = os.path.splitext(name)
    yield name
    n = 2
    while True:
        yield f"{stem} ({n}){ext}"
        n += 1


def find_same(media, name, size):
    """The name of a file in media/ that is this one (same name, or a numbered copy of it, and the same size)."""
    for v in variants(name):
        p = os.path.join(media, v)
        if not os.path.exists(p):
            return None
        if os.path.getsize(p) == size:
            return v


def place(media, src_path, name):
    """Move a finished temp file into media/ under a free name (never overwrites); returns that name."""
    for v in variants(name):
        try:
            os.link(src_path, os.path.join(media, v))  # fails when the name exists: no race with other writers
        except FileExistsError:
            continue
        os.unlink(src_path)
        return v


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Expires", "0")
        super().end_headers()

    # ---- only the app's own page may use the media/ functions
    def own_page(self, need_header=True):
        port = self.server.server_address[1]
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if self.headers.get("Host") not in hosts:  # another name for this address (DNS rebinding)
            return False
        origin = self.headers.get("Origin")
        if origin is None or origin.removeprefix("http://") not in hosts:
            return False
        # A custom header can't be sent by another site's page without the server's consent (CORS),
        # which this server never gives. (The zip download is a form post, which can't add it.)
        return not need_header or self.headers.get("X-Projection-Mapper") == "1"

    def reply_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def media_dir(self):
        d = os.path.join(self.directory, "media")
        os.makedirs(d, exist_ok=True)
        return d

    def read_body_to(self, f):
        left = int(self.headers.get("Content-Length") or 0)
        while left > 0:
            chunk = self.rfile.read(min(CHUNK, left))
            if not chunk:
                raise IOError("upload ended early")
            f.write(chunk)
            left -= len(chunk)

    def temp_in_media(self):
        # Hidden name in the folder itself: the app's listing skips it, and os.link stays on one disk.
        tmp = tempfile.NamedTemporaryFile(dir=self.media_dir(), prefix=".upload-", delete=False)
        os.chmod(tmp.name, 0o666 & ~UMASK)  # like any other new file (temp files are private)
        return tmp

    def do_PUT(self):
        path = urllib.parse.urlsplit(self.path).path
        if not path.startswith("/media/") or not self.own_page():
            return self.reply_json(403, {"error": "not allowed"})
        name = clean_name(urllib.parse.unquote(path[len("/media/"):]))
        if not name:
            return self.reply_json(400, {"error": "not a video or photo file name"})
        tmp = self.temp_in_media()
        try:
            with tmp:
                self.read_body_to(tmp)
            final = place(self.media_dir(), tmp.name, name)
        except Exception as err:
            if os.path.exists(tmp.name):
                os.unlink(tmp.name)
            return self.reply_json(500, {"error": str(err)})
        self.reply_json(200, {"name": final})

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/export-check":
            return self.export_check()
        if path == "/export-zip":
            return self.export_zip()
        if path == "/import-zip":
            return self.import_zip()
        self.reply_json(404, {"error": "unknown"})

    def media_files(self, names):
        """(name, path, size) of the listed names that are in media/."""
        media, out = self.media_dir(), []
        for n in dict.fromkeys(names):
            n = clean_name(n)
            p = n and os.path.join(media, n)
            if p and os.path.isfile(p):
                out.append((n, p, os.path.getsize(p)))
        return out

    def export_check(self):
        if not self.own_page():
            return self.reply_json(403, {"error": "not allowed"})
        names = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"[]")
        found = self.media_files(names)
        have = {n for n, _, _ in found}
        self.reply_json(200, {"count": len(found), "bytes": sum(s for _, _, s in found),
                              "missing": [n for n in names if clean_name(n) not in have]})

    def export_zip(self):
        if not self.own_page(need_header=False):
            return self.reply_json(403, {"error": "not allowed"})
        form = urllib.parse.parse_qs(self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode())
        project = form.get("project", [""])[0]
        names = json.loads(form.get("names", ["[]"])[0])
        filename = re.sub(r"[^\w .()-]", "", form.get("filename", ["projection-map.zip"])[0]) or "projection-map.zip"
        self.send_response(200)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        # Streamed: the zip is never held in memory. Stored, not compressed: videos and photos already are.
        with zipfile.ZipFile(self.wfile, "w", zipfile.ZIP_STORED) as zf:
            zf.writestr("project.json", project)
            for n, p, _ in self.media_files(names):
                zf.write(p, "media/" + n)
        self.close_connection = True

    def import_zip(self):
        if not self.own_page():
            return self.reply_json(403, {"error": "not allowed"})
        media = self.media_dir()
        tmpzip = tempfile.NamedTemporaryFile(suffix=".zip", delete=False)
        try:
            with tmpzip:
                self.read_body_to(tmpzip)
            added, skipped, renamed = [], [], {}
            with zipfile.ZipFile(tmpzip.name) as zf:
                infos = zf.infolist()
                pj = next((i for i in infos if i.filename == "project.json"), None) \
                    or next((i for i in infos if "/" not in i.filename and i.filename.endswith(".json")), None)
                if not pj:
                    return self.reply_json(400, {"error": "no project file (project.json) in this zip"})
                project = zf.read(pj).decode("utf-8")
                for i in infos:
                    if i.is_dir() or not i.filename.startswith("media/"):
                        continue
                    name = clean_name(i.filename[len("media/"):])
                    if not name:
                        continue
                    same = find_same(media, name, i.file_size)
                    if same:  # already there
                        skipped.append(same)
                        if same != name:
                            renamed[name] = same
                        continue
                    tmp = self.temp_in_media()
                    with tmp, zf.open(i) as src:
                        shutil.copyfileobj(src, tmp, CHUNK)
                    final = place(media, tmp.name, name)
                    added.append(final)
                    if final != name:
                        renamed[name] = final
        except zipfile.BadZipFile:
            return self.reply_json(400, {"error": "not a valid zip file"})
        except Exception as err:
            return self.reply_json(500, {"error": str(err)})
        finally:
            os.unlink(tmpzip.name)
        self.reply_json(200, {"project": project, "added": added, "skipped": skipped, "renamed": renamed})


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
bind = sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1"
root = os.path.dirname(os.path.abspath(__file__))
handler = functools.partial(Handler, directory=root)
with http.server.ThreadingHTTPServer((bind, port), handler) as httpd:
    print(f"Serving {root} on http://{bind}:{port}/ (no-cache)", flush=True)
    httpd.serve_forever()
