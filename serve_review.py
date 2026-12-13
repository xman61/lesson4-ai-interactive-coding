#!/usr/bin/env python3
"""Serve the fourth lesson and save review notes on this Mac."""

import argparse
from contextlib import contextmanager
import fcntl
from hashlib import sha256
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile
import threading
import time
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent
COURSE = ROOT / 'course.html'
SLIDE_KEYS = {f's{number:02d}' for number in range(1, 100)}
NOTE_KEYS = SLIDE_KEYS | {'overall'}
MAX_TEXT = 20_000
MAX_BODY = 256 * 1024
FILES = {
    '/': ('review.html', 'text/html; charset=utf-8'),
    '/review.html': ('review.html', 'text/html; charset=utf-8'),
    '/review.js': ('review.js', 'text/javascript; charset=utf-8'),
    '/review.css': ('review.css', 'text/css; charset=utf-8'),
    '/course.html': ('course.html', 'text/html; charset=utf-8'),
}

PUBLIC_DIRS = ('assets', 'css', 'js', 'vendor')
ASSET_TYPES = {
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.wasm': 'application/wasm',
    '.task': 'application/octet-stream',
    '.bin': 'application/octet-stream',
    '.tflite': 'application/octet-stream',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
}


def public_file(path):
    if path in FILES:
        name, content_type = FILES[path]
    else:
        name = path[1:]
        parts = name.split('/')
        if not path.startswith('/') or parts[0] not in PUBLIC_DIRS:
            return None
        if any(not part or part.startswith('.') for part in parts):
            return None
        content_type = ASSET_TYPES.get(Path(name).suffix.lower())
        if not content_type:
            return None
    target = ROOT / name
    if target.resolve() != target or not target.is_file():
        return None
    return target, content_type


def empty_notes():
    return {'slides': {}, 'overall': ''}


def read_notes(path):
    try:
        with path.open(encoding='utf-8') as handle:
            value = json.load(handle)
    except FileNotFoundError:
        return empty_notes()

    if (not isinstance(value, dict) or set(value) != {'slides', 'overall'}
            or not isinstance(value['overall'], str) or not isinstance(value['slides'], dict)
            or not all(key in SLIDE_KEYS and isinstance(text, str)
                       for key, text in value['slides'].items())):
        raise ValueError('批注文件格式有误。')
    return value


@contextmanager
def note_lock(exclusive=False):
    # Lock the same stable file across concurrent service instances. The notes file rotates on save.
    with Path(__file__).resolve().open('rb') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
        yield


def update_notes(path, key, text):
    with note_lock(exclusive=True):
        notes = read_notes(path)
        if key == 'overall':
            notes['overall'] = text
        elif text:
            notes['slides'][key] = text
        else:
            notes['slides'].pop(key, None)
        notes['slides'] = dict(sorted(notes['slides'].items()))

        temporary = None
        try:
            with NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent,
                                    prefix='.review-notes-', delete=False) as handle:
                temporary = Path(handle.name)
                json.dump(notes, handle, ensure_ascii=False, indent=2)
                handle.write('\n')
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)


def course_version():
    # Poll file metadata so a review refresh never re-reads the entire hand model.
    sources = [COURSE]
    for folder in PUBLIC_DIRS:
        for path in (ROOT / folder).rglob('*'):
            if path.suffix.lower() in ASSET_TYPES and path.is_file() and not path.is_symlink():
                sources.append(path)
    digest = sha256()
    for path in sorted(sources):
        info = path.stat()
        digest.update(os.fsencode(path))
        digest.update(str((info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)).encode())
    return digest.hexdigest()


class ReviewServer(ThreadingHTTPServer):
    def __init__(self, port, notes_file):
        self.notes_file = notes_file
        self.identity = identity(notes_file)
        super().__init__(('127.0.0.1', port), ReviewHandler)


class ReviewHandler(BaseHTTPRequestHandler):
    def response_headers(self, status, content_type, length):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(length))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'SAMEORIGIN')
        self.send_header('Permissions-Policy', 'camera=(self), microphone=()')
        self.end_headers()

    def json(self, status, value):
        data = json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.response_headers(status, 'application/json; charset=utf-8', len(data))
        if self.command != 'HEAD':
            self.wfile.write(data)

    def path_for_request(self):
        port = self.server.server_port
        hosts = self.headers.get_all('Host', [])
        origins = self.headers.get_all('Origin', [])
        allowed = {f'127.0.0.1:{port}', f'localhost:{port}'}
        if port == 80:
            allowed |= {'127.0.0.1', 'localhost'}
        if len(hosts) != 1 or hosts[0].lower() not in allowed:
            self.json(403, {'error': '请通过本机地址打开审阅页。'})
            return None
        if (self.command == 'PUT' or origins) and origins != [f'http://{hosts[0].lower()}']:
            self.json(403, {'error': '请在审阅页提交批注。'})
            return None
        try:
            path = unquote(urlsplit(self.path).path, errors='strict')
            if '\x00' in path:
                raise ValueError()
            return path
        except ValueError:
            self.json(404, {'error': '找不到页面。'})
            return None

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = self.path_for_request()
        if path is None:
            return
        if path == '/api/info':
            return self.json(200, {'id': self.server.identity})
        if path == '/api/notes':
            try:
                with note_lock():
                    notes = read_notes(self.server.notes_file)
                return self.json(200, notes)
            except (OSError, ValueError):
                return self.json(500, {'error': '无法读取批注文件。'})
        if path == '/api/version':
            try:
                version = course_version()
            except OSError:
                return self.json(503, {'error': '暂时读不到课件。'})
            return self.json(200, {'version': version})
        try:
            public = public_file(path)
            if not public or public[0] == self.server.notes_file:
                return self.json(404, {'error': '找不到页面。'})
            target, content_type = public
            handle = target.open('rb')
        except (OSError, RuntimeError):
            return self.json(404, {'error': '找不到页面。'})
        with handle:
            self.response_headers(200, content_type, os.fstat(handle.fileno()).st_size)
            if self.command != 'HEAD':
                try:
                    shutil.copyfileobj(handle, self.wfile)
                except (BrokenPipeError, ConnectionResetError):
                    pass

    def do_PUT(self):
        path = self.path_for_request()
        if path is None:
            return
        if path != '/api/notes':
            return self.json(404, {'error': '找不到页面。'})
        if self.headers.get_content_type() != 'application/json':
            return self.json(415, {'error': '批注须使用 JSON 格式。'})
        lengths = self.headers.get_all('Content-Length', [])
        if (self.headers.get('Transfer-Encoding') or len(lengths) != 1
                or not lengths[0].isascii() or not lengths[0].isdigit() or len(lengths[0]) > 12):
            return self.json(400, {'error': '缺少有效的批注长度。'})
        length = int(lengths[0])
        if length > MAX_BODY:
            return self.json(413, {'error': '本条批注太长。'})
        try:
            payload = json.loads(self.rfile.read(length).decode('utf-8'))
            if not isinstance(payload, dict) or set(payload) != {'key', 'text'}:
                raise ValueError()
            key = payload['key']
            text = payload['text']
            if (not isinstance(key, str) or key not in NOTE_KEYS
                    or not isinstance(text, str) or len(text) > MAX_TEXT):
                raise ValueError()
            text.encode('utf-8')
        except (ValueError, RecursionError):
            return self.json(400, {'error': '批注格式有误。'})
        try:
            update_notes(self.server.notes_file, key, text)
        except (OSError, ValueError):
            return self.json(500, {'error': '写入批注文件失败。'})
        return self.json(200, {'saved': True})

    def log_message(self, format, *args):
        pass


def identity(notes_file):
    return sha256(os.fsencode(ROOT) + b'\0' + os.fsencode(notes_file)).hexdigest()[:20]


def running(port, notes_file):
    connection = HTTPConnection('127.0.0.1', port, timeout=0.35)
    try:
        connection.request('GET', '/api/info')
        response = connection.getresponse()
        return response.status == 200 and json.loads(response.read(2048)).get('id') == identity(notes_file)
    except (AttributeError, ValueError, OSError, HTTPException):
        return False
    finally:
        connection.close()


def start(port, notes_file):
    if running(port, notes_file):
        return
    command = [sys.executable, str(Path(__file__).resolve()), '--port', str(port),
               '--notes-file', str(notes_file)]
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, start_new_session=True)
    for _ in range(35):
        if running(port, notes_file):
            return
        if process.poll() is not None:
            break
        time.sleep(0.08)
    if process.poll() is None:
        process.terminate()
    raise SystemExit(f'本机审阅启动失败。请检查端口 {port}，或用 --port 指定其他端口。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8788)
    parser.add_argument('--notes-file', type=Path, default=ROOT / 'review-notes.json')
    parser.add_argument('--start', action='store_true', help='start in the background and print the URL')
    args = parser.parse_args()
    if not (0 <= args.port <= 65535) or (args.start and args.port == 0):
        parser.error('Provide a port from 0 to 65535 for foreground use, or 1 to 65535 with --start.')
    notes_file = args.notes_file.expanduser().resolve()
    if notes_file in {ROOT / name for name, _ in FILES.values()} | {Path(__file__).resolve()}:
        parser.error('The notes file must be separate from the course, interface, and server.')
    if args.start:
        start(args.port, notes_file)
        print(f'http://127.0.0.1:{args.port}/')
        return
    with ReviewServer(args.port, notes_file) as server:
        print(f'http://127.0.0.1:{server.server_port}/', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
