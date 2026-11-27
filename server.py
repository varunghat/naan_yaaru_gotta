#!/usr/bin/env python3
"""Local server for the family tree app (Python standard library only).

Serves the web UI from ./web, the CSV database at /api/people and
photos from ./data/photos. Run:  python server.py  [--port 8000]
"""
import argparse
import datetime
import json
import os
import re
import shutil
import tempfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(ROOT, "web")
DATA_DIR = os.path.join(ROOT, "data")
# The database file is chosen with --csv (default: the anonymised dev copy).
# Backups go to a "backups" folder next to whichever CSV is in use.
CSV_PATH = os.path.join(DATA_DIR, "anon_people.csv")
PHOTO_DIR = os.path.join(DATA_DIR, "photos")
KIN_DIR = os.path.join(ROOT, "kinterms")      # editable kin-term mappings
BACKUP_DIR = os.path.join(DATA_DIR, "backups")

EXPECTED_HEADER = "ID,Name,Gender,Mother,Father,Spouse,Children,DOB,DOD,Alive,Photo"
MAX_BACKUPS = 30
MAX_CSV_BYTES = 5 * 1024 * 1024
MAX_PHOTO_BYTES = 5 * 1024 * 1024
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
PHOTO_NAME_RE = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9_.-]*$")


def atomic_write(path, data):
    """Write bytes to path via a temp file so a crash never leaves a half-written file."""
    folder = os.path.dirname(path)
    os.makedirs(folder, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=folder, suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def backup_csv():
    """Copy the current CSV into BACKUP_DIR and keep only the newest MAX_BACKUPS."""
    if not os.path.exists(CSV_PATH):
        return
    os.makedirs(BACKUP_DIR, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    shutil.copy2(CSV_PATH, os.path.join(BACKUP_DIR, f"people-{stamp}.csv"))
    old = sorted(f for f in os.listdir(BACKUP_DIR) if f.startswith("people-") and f.endswith(".csv"))
    for name in old[:-MAX_BACKUPS]:
        os.remove(os.path.join(BACKUP_DIR, name))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB_DIR, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def translate_path(self, path):
        url_path = urlparse(path).path
        if url_path.startswith("/kinterms/"):
            name = unquote(url_path[len("/kinterms/"):])
            if not re.match(r"^[A-Za-z0-9_-]+\.json$", name):
                return os.path.join(KIN_DIR, "__invalid__")
            return os.path.join(KIN_DIR, name)
        if url_path.startswith("/photos/"):
            name = unquote(url_path[len("/photos/"):])
            if not PHOTO_NAME_RE.match(name):
                return os.path.join(PHOTO_DIR, "__invalid__")
            return os.path.join(PHOTO_DIR, name)
        return super().translate_path(path)

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _error(self, code, msg):
        self._send(code, json.dumps({"error": msg}))

    def _read_body(self, limit):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        if n <= 0 or n > limit:
            return None
        return self.rfile.read(n)

    def do_GET(self):
        if urlparse(self.path).path == "/api/people":
            if os.path.exists(CSV_PATH):
                with open(CSV_PATH, "rb") as f:
                    data = f.read()
            else:
                data = (EXPECTED_HEADER + "\r\n").encode("utf-8")
            return self._send(200, data, "text/csv; charset=utf-8")
        return super().do_GET()

    def do_PUT(self):
        if urlparse(self.path).path != "/api/people":
            return self._error(404, "not found")
        body = self._read_body(MAX_CSV_BYTES)
        if body is None:
            return self._error(400, "missing or oversized body")
        try:
            text = body.decode("utf-8").lstrip("﻿")
        except UnicodeDecodeError:
            return self._error(400, "body must be UTF-8")
        lines = text.splitlines()
        if not lines or lines[0].strip() != EXPECTED_HEADER:
            return self._error(400, "unexpected CSV header")
        backup_csv()
        atomic_write(CSV_PATH, body)
        return self._send(200, '{"ok": true}')

    def do_POST(self):
        match = re.fullmatch(r"/api/photo/([^/]+)", urlparse(self.path).path)
        if not match:
            return self._error(404, "not found")
        pid = unquote(match.group(1))
        if not ID_RE.match(pid):
            return self._error(400, "invalid id")
        body = self._read_body(MAX_PHOTO_BYTES)
        if body is None:
            return self._error(400, "missing or oversized image")
        if not body.startswith(b"\xff\xd8"):
            return self._error(400, "expected a JPEG image")
        name = f"{pid}.jpg"
        atomic_write(os.path.join(PHOTO_DIR, name), body)
        return self._send(200, json.dumps({"path": f"photos/{name}"}))


def main():
    global CSV_PATH, BACKUP_DIR
    parser = argparse.ArgumentParser(description="Family tree local server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--csv", default=CSV_PATH,
                        help="database file (default: data/anon_people.csv; real data: private/people.csv)")
    args = parser.parse_args()
    CSV_PATH = os.path.abspath(args.csv)
    BACKUP_DIR = os.path.join(os.path.dirname(CSV_PATH), "backups")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Naan Yaaru Gotta running at http://{args.host}:{args.port}  (Ctrl+C to stop)")
    try:
        shown = os.path.relpath(CSV_PATH, ROOT)
    except ValueError:          # CSV on a different drive (Windows)
        shown = CSV_PATH
    print(f"Database: {shown}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
