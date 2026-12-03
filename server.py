#!/usr/bin/env python3
"""Authenticated, dependency-free web interface for a small set of Ubuntu admin tasks."""

import hashlib
import hmac
import http.cookies
import http.server
import json
import os
import secrets
import socket
import subprocess
import threading
import time
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
HOST = os.environ.get("GSA_HOST", "127.0.0.1")
PORT = int(os.environ.get("GSA_PORT", "28100"))
PASSWORD_HASH = os.environ.get("GSA_PASSWORD_HASH", "")
HELPER = os.environ.get("GSA_HELPER_PATH", "/usr/local/libexec/gabo-server-admin-helper")
COOKIE_SECURE = os.environ.get("GSA_COOKIE_SECURE", "1") != "0"
SESSION_SECONDS = 8 * 60 * 60
MAX_BODY = 16 * 1024
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
}

SESSIONS = {}
SESSIONS_LOCK = threading.Lock()
LOGIN_FAILURES = {}
LOGIN_LOCK = threading.Lock()
JOB_LOCK = threading.Lock()
JOB = None


def verify_password(password):
    try:
        algorithm, iterations, salt_hex, digest_hex = PASSWORD_HASH.split(":")
        rounds = int(iterations)
        if algorithm != "pbkdf2_sha256" or not 100_000 <= rounds <= 1_000_000:
            return False
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt_hex), rounds)
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def password_hash(password, salt, iterations=310_000):
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)
    return "pbkdf2_sha256:{}:{}:{}".format(iterations, salt.hex(), digest.hex())


def helper_call(*args, timeout=45):
    result = subprocess.run(
        ["sudo", "-n", HELPER, *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    if result.returncode:
        message = result.stderr.strip() or result.stdout.strip() or "Privileged operation failed."
        raise RuntimeError(message[-3000:])
    return result.stdout.strip()


def create_job(action, args=()):
    global JOB
    with JOB_LOCK:
        if JOB and JOB["status"] == "running":
            raise RuntimeError("Another administrative task is already running.")
        job_id = secrets.token_urlsafe(12)
        JOB = {
            "id": job_id,
            "action": action,
            "status": "running",
            "started": int(time.time()),
            "finished": None,
            "output": "",
        }

    def run():
        global JOB
        timeout = 2 * 60 * 60 if action == "upgrade" else 30 * 60
        try:
            output = helper_call(action, *args, timeout=timeout)
            status = "succeeded"
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
            output = str(exc)
            status = "failed"
        with JOB_LOCK:
            if JOB and JOB["id"] == job_id:
                JOB.update(status=status, finished=int(time.time()), output=output[-12000:])

    threading.Thread(target=run, daemon=True, name="admin-" + action).start()
    return {"id": job_id, "status": "running"}


def login_delay(ip):
    now = time.time()
    with LOGIN_LOCK:
        failures = [stamp for stamp in LOGIN_FAILURES.get(ip, []) if now - stamp < 900]
        LOGIN_FAILURES[ip] = failures
        if len(failures) >= 8:
            return max(1, int(900 - (now - failures[0])))
    return 0


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "GaboServerAdmin"
    sys_version = ""

    def log_message(self, fmt, *args):
        super().log_message(fmt, *args)

    def send_json(self, status, value, headers=None):
        data = json.dumps(value, ensure_ascii=True).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self._security_headers()
        for key, val in (headers or {}).items():
            self.send_header(key, val)
        self.end_headers()
        self.wfile.write(data)

    def _security_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Invalid request length.")
        if length < 0 or length > MAX_BODY:
            raise ValueError("Request body is too large.")
        raw = self.rfile.read(length)
        try:
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("Invalid JSON request.")
        if not isinstance(value, dict):
            raise ValueError("Expected a JSON object.")
        return value

    def session(self):
        jar = http.cookies.SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
        except http.cookies.CookieError:
            return None
        morsel = jar.get("gsa_session")
        if not morsel:
            return None
        token_hash = hashlib.sha256(morsel.value.encode()).hexdigest()
        now = time.time()
        with SESSIONS_LOCK:
            session = SESSIONS.get(token_hash)
            if session and session["expires"] > now:
                return token_hash, session
            SESSIONS.pop(token_hash, None)
        return None

    def _cookie(self, value, max_age):
        secure = "; Secure" if COOKIE_SECURE else ""
        return "gsa_session={}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}{}".format(value, max_age, secure)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path in STATIC_FILES:
            filename, content_type = STATIC_FILES[path]
            body = (STATIC / filename).read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self._security_headers()
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/api/status":
            current = self.session()
            if not current:
                return self.send_json(401, {"error": "Authentication required."})
            _, session = current
            return self.send_json(200, {
                "authenticated": True,
                "csrf": session["csrf"],
                "version": VERSION,
                "host": socket.gethostname(),
                "rebootRequired": Path("/run/reboot-required").exists(),
            })
        if path == "/api/services":
            if not self.session():
                return self.send_json(401, {"error": "Authentication required."})
            try:
                output = helper_call("services")
                return self.send_json(200, json.loads(output))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                return self.send_json(502, {"error": str(exc)})
        if path == "/api/job":
            if not self.session():
                return self.send_json(401, {"error": "Authentication required."})
            with JOB_LOCK:
                return self.send_json(200, {"job": JOB})
        if path == "/api/app-update":
            if not self.session():
                return self.send_json(401, {"error": "Authentication required."})
            try:
                output = helper_call("app-update-check", timeout=5 * 60)
                return self.send_json(200, json.loads(output))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                return self.send_json(502, {"error": str(exc)})
        return self.send_json(404, {"error": "Not found."})

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        try:
            data = self.read_json()
        except ValueError as exc:
            return self.send_json(400, {"error": str(exc)})

        if path == "/api/login":
            ip = self.client_address[0]
            wait = login_delay(ip)
            if wait:
                return self.send_json(429, {"error": "Too many attempts. Try again later."})
            if not verify_password(str(data.get("password", ""))):
                with LOGIN_LOCK:
                    LOGIN_FAILURES.setdefault(ip, []).append(time.time())
                time.sleep(0.25)
                return self.send_json(403, {"error": "Incorrect password."})
            with LOGIN_LOCK:
                LOGIN_FAILURES.pop(ip, None)
            token = secrets.token_urlsafe(32)
            csrf = secrets.token_urlsafe(24)
            token_hash = hashlib.sha256(token.encode()).hexdigest()
            with SESSIONS_LOCK:
                SESSIONS[token_hash] = {"csrf": csrf, "expires": time.time() + SESSION_SECONDS}
            return self.send_json(200, {"authenticated": True}, {
                "Set-Cookie": self._cookie(token, SESSION_SECONDS),
            })

        current = self.session()
        if not current:
            return self.send_json(401, {"error": "Authentication required."})
        _, session = current
        if not hmac.compare_digest(self.headers.get("X-CSRF-Token", ""), session["csrf"]):
            return self.send_json(403, {"error": "Invalid request token."})
        try:
            if path == "/api/logout":
                with SESSIONS_LOCK:
                    SESSIONS.pop(current[0], None)
                return self.send_json(200, {"ok": True}, {"Set-Cookie": self._cookie("", 0)})
            if path == "/api/reboot":
                return self.send_json(202, create_job("reboot"))
            if path == "/api/upgrade":
                return self.send_json(202, create_job("upgrade"))
            if path == "/api/app-update":
                return self.send_json(202, create_job("app-update"))
            if path == "/api/check-updates":
                return self.send_json(202, create_job("check-updates"))
            if path == "/api/service":
                action = str(data.get("action", ""))
                unit = str(data.get("unit", ""))
                if action not in {"start", "stop", "restart", "enable", "disable"}:
                    return self.send_json(400, {"error": "Unsupported service action."})
                if len(unit) > 256 or not unit.endswith(".service"):
                    return self.send_json(400, {"error": "Invalid service unit."})
                return self.send_json(202, create_job("service", (action, unit)))
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
            return self.send_json(409, {"error": str(exc)})
        return self.send_json(404, {"error": "Not found."})


def main():
    if not PASSWORD_HASH:
        raise SystemExit("GSA_PASSWORD_HASH is required. Install with install.sh to configure a password.")
    if not 1 <= PORT <= 65535:
        raise SystemExit("GSA_PORT must be between 1 and 65535.")
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    server = http.server.ThreadingHTTPServer((HOST, PORT), Handler)
    print("Gabo Ubuntu Server Admin {} listening on {}:{}".format(VERSION, HOST, PORT), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
