#!/usr/bin/env python3
"""Authenticated, dependency-free web interface for a small set of Ubuntu admin tasks."""

import base64
import hashlib
import hmac
import http.cookies
import http.server
import ipaddress
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

import packages
import sysinfo

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
VERSION = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
HOST = os.environ.get("GSA_HOST", "127.0.0.1")
PORT = int(os.environ.get("GSA_PORT", "28100"))
PASSWORD_HASH = os.environ.get("GSA_PASSWORD_HASH", "")
HELPER = os.environ.get("GSA_HELPER_PATH", "/usr/local/libexec/gabo-server-admin-helper")
CONTAINER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$")
PACKAGE_RE = re.compile(r"^[a-z0-9][a-z0-9+.-]{0,127}$")
APP_ID_RE = re.compile(r"^[a-z0-9-]{1,40}$")
BACKUP_PART_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$")
IFACE_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,15}$")
WAKE_MIN_SECONDS = 2 * 60
WAKE_MAX_SECONDS = 366 * 86400
TIMER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}\.timer$")
CONTAINER_ACTIONS = {"start", "stop", "restart", "update", "remove"}
COOKIE_SECURE = os.environ.get("GSA_COOKIE_SECURE", "1") != "0"
# Host names the page may be opened by, besides IP addresses and this server's own name (see host_allowed); "*": any
ALLOWED_HOSTS = frozenset(name.lower().rstrip(".") for name in re.split(r"[\s,]+", os.environ.get("GSA_ALLOWED_HOSTS", ""))
                          if name)
ENV_FILE = "/etc/gabo-server-admin.env"
LANGUAGES = ("en", "hu", "de", "es", "fr", "it")   # each has a static/lang-XX.js
LANG = os.environ.get("GSA_LANG", "en") if os.environ.get("GSA_LANG") in LANGUAGES else "en"
UPDATE_CHECK = os.environ.get("GSA_UPDATE_CHECK", "1").strip().lower() not in ("0", "no", "false", "off")
REPO = os.environ.get("GSA_REPO", "gabro89/gabo-ubuntu-server-admin").strip()
STATE_DIR = Path(os.environ.get("GSA_STATE_DIR", "/var/lib/gabo-server-admin"))
SESSIONS_FILE = STATE_DIR / "sessions.json"
TOTP_FILE = STATE_DIR / "totp.json"
UPD_REQUEST = STATE_DIR / "update-request"
UPD_LOG = Path("/var/log/gabo-server-admin-update.log")
UPD_PATH_UNIT = Path("/etc/systemd/system/gabo-server-admin-update.path")
CSP = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
SESSION_SECONDS = 8 * 60 * 60
MAX_BODY = 16 * 1024
MAX_CONNECTIONS = 40   # at once from one address; a browser opens about 6
UPDATE_EVERY = 24 * 60 * 60
# the page's scripts, in the order index.html loads them (app.js last: it starts the page)
SCRIPTS = ("i18n", *("lang-" + code for code in LANGUAGES), "catalog", "core", "services", "timers", "overview", "ports", "containers", "apps", "backup", "security", "logs", "app")
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/theme.js": ("theme.js", "text/javascript; charset=utf-8"),   # in the head, before the page is drawn
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
    **{"/{}.js".format(name): ("{}.js".format(name), "text/javascript; charset=utf-8") for name in SCRIPTS},
}

SESSIONS = {}
SESSIONS_LOCK = threading.Lock()
LOGIN_FAILURES = {}
LOGIN_LOCK = threading.Lock()
PASSWORD_LOCK = threading.Lock()   # one password check at a time, so many guesses neither fill the CPU nor go faster
JOB_LOCK = threading.Lock()
JOB = None
UPDATE_LOCK = threading.Lock()
UPDATE = {"at": 0.0, "latest": None}
IMAGES_LOCK = threading.Lock()
IMAGES = {"at": 0.0, "answer": None}   # the containers with a newer image


class ApiError(Exception):
    """An error the UI shows in the user's language: `code` is the translation key, `detail` optional raw text."""

    def __init__(self, status, code, detail=""):
        super().__init__(detail or code)
        self.status, self.code, self.detail = status, code, detail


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


# --- two-step sign-in, only when switched on in the settings: the 6-digit codes of an authenticator app (RFC 6238)
TOTP_LOCK = threading.Lock()
TOTP_PENDING = {}   # {session: secret} between showing the key and the first right code
TOTP_USED = [0]     # the time step of the last accepted code: a code works once


def totp_code(secret, step):
    digest = hmac.new(base64.b32decode(secret), step.to_bytes(8, "big"), "sha1").digest()
    offset = digest[-1] & 15
    return "{:06d}".format((int.from_bytes(digest[offset:offset + 4], "big") & 0x7FFFFFFF) % 1_000_000)


def totp_secret():
    """None when it is off. A file that cannot be read counts as on, and no code fits it: never a silent way around."""
    try:
        return str(json.loads(TOTP_FILE.read_text(encoding="utf-8"))["secret"])
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError):
        return ""


def totp_ok(secret, code):
    """One step (30 s) of difference between the clocks is accepted either way."""
    if not secret or not re.fullmatch(r"[0-9]{6}", code):
        return False
    now = int(time.time()) // 30
    with TOTP_LOCK:
        for step in (now - 1, now, now + 1):
            if step > TOTP_USED[0] and hmac.compare_digest(totp_code(secret, step), code):
                TOTP_USED[0] = step
                return True
    return False


# --- sessions: only token hashes are kept, on disk too, so a restart (e.g. an update) does not sign users out
def password_mark():
    """Ties the saved sessions to the password: after a password change they are not loaded again."""
    return hashlib.sha256(("gsa-sessions:" + PASSWORD_HASH).encode()).hexdigest()[:32]


def sessions_load():
    try:
        data = json.loads(SESSIONS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if not isinstance(data, dict) or data.get("password") != password_mark():
        return   # the password was changed since: every earlier sign-in ends
    data = data.get("sessions")
    if not isinstance(data, dict):
        return
    now = time.time()
    with SESSIONS_LOCK:
        for token_hash, item in data.items():
            try:
                expires = float(item["expires"])
            except (TypeError, KeyError, ValueError):
                continue
            if (re.fullmatch(r"[0-9a-f]{64}", token_hash) and isinstance(item.get("csrf"), str)
                    and now < expires <= now + SESSION_SECONDS):
                SESSIONS[token_hash] = {"csrf": item["csrf"], "expires": expires}


def sessions_save():
    """Call with SESSIONS_LOCK held."""
    if not STATE_DIR.is_dir() or not os.access(str(STATE_DIR), os.W_OK):
        return
    now = time.time()
    data = {"password": password_mark(),
            "sessions": {key: value for key, value in SESSIONS.items() if value["expires"] > now}}
    temp = SESSIONS_FILE.with_suffix(".tmp")
    try:
        fd = os.open(str(temp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle)
        os.replace(str(temp), str(SESSIONS_FILE))
    except OSError:
        pass


def helper_call(*args, timeout=45, stdin=""):
    result = subprocess.run(
        ["sudo", "-n", HELPER, *args],
        input=stdin,   # always a pipe, so the helper never waits for a terminal
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    if result.returncode:
        message = result.stderr.strip() or result.stdout.strip() or "Privileged operation failed."
        raise RuntimeError(message[-3000:])
    return result.stdout.strip()


def helper_text(raw):
    """The helper prints JSON; text answers (logs, command output) come back as one JSON string."""
    try:
        value = json.loads(raw)
    except ValueError:
        return raw
    return value if isinstance(value, str) else raw


def container_web_schemes(answer):
    """Marks each published TCP port of a running container with "web" ("http", "https" or "")."""
    entries = []
    for container in answer.get("containers") or []:
        for port in container.get("ports") or []:
            port["web"] = ""
            if port.get("proto") == "tcp" and container.get("state") == "running":
                entries.append((port, {
                    "port": port["port"], "pid": "container:" + container.get("id", ""), "process": "",
                    "addresses": port.get("addresses") or ["*"],
                }))
    sysinfo.web_schemes([entry for _, entry in entries])
    for port, entry in entries:
        port["web"] = entry["web"]
        port["scope"] = entry["scope"]
    return answer


def create_job(action, args=(), stdin=""):
    global JOB
    with JOB_LOCK:
        if JOB and JOB["status"] == "running":
            raise ApiError(409, "job_running")
        job_id = secrets.token_urlsafe(12)
        JOB = {
            "id": job_id,
            "action": action,
            "args": list(args),
            "status": "running",
            "started": int(time.time()),
            "finished": None,
            "output": "",
        }

    def run():
        try:
            # longer than the helper's own limits together: this process may not end the helper, which runs as root
            output = helper_text(helper_call(action, *args, timeout=4 * 60 * 60, stdin=stdin))
            status = "succeeded"
        except Exception as exc:  # noqa: BLE001 – a job left "running" would block every later one
            output = str(exc)
            status = "failed"
        with JOB_LOCK:
            if JOB and JOB["id"] == job_id:
                JOB.update(status=status, finished=int(time.time()), output=output[-12000:])

    threading.Thread(target=run, daemon=True, name="admin-" + action).start()
    return {"id": job_id, "status": "running"}


# --- app updates: the version check needs no root; installing goes through the systemd .path unit
def vtuple(version):
    return tuple(int(part) for part in re.findall(r"\d+", version)[:4])


def fetch_latest():
    """The latest released version: the GitHub release API first, then the VERSION file on main."""
    headers = {"User-Agent": "GaboServerAdmin/" + VERSION, "Cache-Control": "no-cache"}
    try:
        request = urllib.request.Request(
            "https://api.github.com/repos/{}/releases/latest".format(REPO),
            headers=dict(headers, Accept="application/vnd.github+json"),
        )
        with urllib.request.urlopen(request, timeout=6) as response:
            latest = str(json.loads(response.read(1 << 20).decode("utf-8")).get("tag_name") or "").lstrip("vV")
        if re.fullmatch(r"\d+(\.\d+){0,3}", latest):
            return latest
    except Exception:  # noqa: BLE001 – any network or API failure falls back to the VERSION file
        pass
    try:  # raw.githubusercontent.com caches for 5 minutes: the query string avoids that
        request = urllib.request.Request(
            "https://raw.githubusercontent.com/{}/main/VERSION?t={}".format(REPO, int(time.time())),
            headers=headers,
        )
        with urllib.request.urlopen(request, timeout=6) as response:
            latest = response.read(64).decode("utf-8", "replace").strip()
        if re.fullmatch(r"\d+(\.\d+){0,3}", latest):
            return latest
    except Exception:  # noqa: BLE001
        pass
    return None


def check_update(force=False):
    """Asks GitHub once a day (every 15 minutes after a failure); force: a check the user asked for."""
    if not UPDATE_CHECK or not REPO:
        return {"enabled": False, "current": VERSION}
    with UPDATE_LOCK:
        age = time.time() - UPDATE["at"]
        if (force and age > 5) or age > (UPDATE_EVERY if UPDATE["latest"] else 900):
            latest = fetch_latest()
            if latest:
                UPDATE["latest"] = latest
            UPDATE["at"] = time.time()
        latest = UPDATE["latest"]
    return {
        "enabled": True,
        "current": VERSION,
        "latest": latest,
        "repo": REPO,
        "newer": bool(latest and vtuple(latest) > vtuple(VERSION)),
        "selfupdate": self_update_ok(),
    }


def image_updates(force=False):
    """Asks the registries once a day whether the Docker programs have newer images; off with the update check."""
    if not UPDATE_CHECK:
        return {"newer": [], "unknown": []}
    with IMAGES_LOCK:
        age = time.time() - IMAGES["at"]
        if (force and age > 5) or age > UPDATE_EVERY:
            IMAGES["answer"] = json.loads(helper_call("image-updates", timeout=300))
            IMAGES["at"] = time.time()
        return IMAGES["answer"]


def self_update_ok():
    return UPDATE_CHECK and UPD_PATH_UNIT.is_file() and STATE_DIR.is_dir() and os.access(str(STATE_DIR), os.W_OK)


def self_update_status():
    log, at = "", 0.0
    try:
        with UPD_LOG.open("rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - 16384))
            log = handle.read().decode("utf-8", "replace")
            at = os.fstat(handle.fileno()).st_mtime
    except OSError:
        pass
    match = re.search(r"^== exit (\d+)\s*$", log, re.M)
    return {
        "version": VERSION,
        "pending": UPD_REQUEST.exists(),
        "log": log,
        "logAt": at,
        "done": bool(match),
        "code": int(match.group(1)) if match else None,
        "now": time.time(),
    }


LOGIN_WINDOW = 900
LOGIN_ATTEMPTS = 8


def login_attempt(ip):
    """Counts a sign-in attempt before the password is checked, so requests sent at the same moment cannot all slip
    under the limit. Returns the seconds to wait when there were too many; a successful sign-in forgets them."""
    now = time.time()
    with LOGIN_LOCK:
        if len(LOGIN_FAILURES) > 10_000:   # many addresses (IPv6): drop the ones with nothing recent
            for key in [key for key, stamps in LOGIN_FAILURES.items() if not stamps or now - stamps[-1] >= LOGIN_WINDOW]:
                del LOGIN_FAILURES[key]
        attempts = [stamp for stamp in LOGIN_FAILURES.get(ip, []) if now - stamp < LOGIN_WINDOW]
        if len(attempts) >= LOGIN_ATTEMPTS:
            LOGIN_FAILURES[ip] = attempts
            return max(1, int(LOGIN_WINDOW - (now - attempts[0])))
        LOGIN_FAILURES[ip] = attempts + [now]
    return 0


LOCAL_SUFFIXES = ("", ".local", ".lan", ".home", ".home.lan", ".home.arpa", ".localdomain", ".internal", ".fritz.box")


def host_name(header):
    """The name in a Host header, lower case, without the port: "Server:8080" → "server", "[::1]:28100" → "::1"."""
    value = header.strip().lower()
    if value.startswith("["):
        value = value[1:].split("]", 1)[0]
    elif value.count(":") == 1:
        value = value.split(":", 1)[0]
    return value.rstrip(".")


def is_loopback(peer):
    try:
        address = ipaddress.ip_address(peer)
    except ValueError:
        return False
    return address.is_loopback or bool(address.version == 6 and address.ipv4_mapped and address.ipv4_mapped.is_loopback)


def client_ip(peer, forwarded):
    """Who signs in, for the attempt limit. Behind a proxy on this server (Caddy, tailscale serve) every request comes
    from 127.0.0.1, so there the address the proxy added last to X-Forwarded-For counts; anyone else's header is not
    believed."""
    source = forwarded.split(",")[-1].strip() if is_loopback(peer) and forwarded else peer
    try:
        address = ipaddress.ip_address(source)
    except ValueError:
        return peer
    if address.version == 6 and not address.ipv4_mapped:   # one machine has a whole /64 to pick addresses from
        return str(ipaddress.ip_network((address, 64), strict=False))
    return str(address)


def host_allowed(header, peer, machine, allowed=ALLOWED_HOSTS):
    """Against DNS rebinding: a page on someone else's site must not reach the panel through a name that its owner
    pointed at this server. Allowed: any IP address, localhost, this server's own name (also with the usual home
    network endings and as a Tailscale name), and the names in GSA_ALLOWED_HOSTS. A request from this server itself
    is always allowed: that is an HTTPS proxy in front of the panel (it passes on its own public name)."""
    if is_loopback(peer):
        return True
    if "*" in allowed or not header:   # browsers always send Host; an empty one is not a rebinding attack
        return True
    name = host_name(header)
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        pass
    short = machine.lower().split(".", 1)[0]
    return (name == "localhost" or name in allowed or name == machine.lower()
            or name in {short + suffix for suffix in LOCAL_SUFFIXES}
            or bool(re.fullmatch(re.escape(short) + r"\.[a-z0-9-]+\.ts\.net", name)))


class Server(http.server.ThreadingHTTPServer):
    """One thread per connection, but at most MAX_CONNECTIONS from one address: half-sent requests must not pile up."""
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 64   # the default 5 is less than one page load opens at once

    def __init__(self, *args):
        self.open_connections = {}
        self.connections_lock = threading.Lock()
        super().__init__(*args)

    def process_request(self, request, client_address):
        ip = client_address[0]
        with self.connections_lock:
            count = self.open_connections.get(ip, 0)
            allowed = count < MAX_CONNECTIONS or is_loopback(ip)   # a proxy on this server brings everyone from 127.0.0.1
            if allowed:
                self.open_connections[ip] = count + 1
        if not allowed:
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:   # no thread could be started, so nothing else counts it down
            self.connection_closed(ip)
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connection_closed(client_address[0])

    def connection_closed(self, ip):
        with self.connections_lock:
            self.open_connections[ip] -= 1
            if not self.open_connections[ip]:
                del self.open_connections[ip]


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "GaboServerAdmin"
    sys_version = ""
    timeout = 30   # a client that stops sending (half a request) must not hold a thread forever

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

    def send_error_json(self, error):
        body = {"error": error.detail or error.code, "code": error.code}
        if error.code == "auth_required":
            body["lang"] = LANG
        self.send_json(error.status, body)

    def _security_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ApiError(400, "bad_request", "Invalid request length.")
        if length < 0 or length > MAX_BODY:
            raise ApiError(400, "bad_request", "Request body is too large.")
        raw = self.rfile.read(length)
        try:
            value = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ApiError(400, "bad_request", "Invalid JSON request.")
        if not isinstance(value, dict):
            raise ApiError(400, "bad_request", "Expected a JSON object.")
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
            if SESSIONS.pop(token_hash, None):
                sessions_save()
        return None

    def require_session(self):
        """The cookie and the token of the sign-in answer. Browsers send a cookie to every port of a host, so another
        program on this server can see it; the token stays in the page's storage, which belongs to this port only."""
        current = self.session()
        if not current or not hmac.compare_digest(self.headers.get("X-CSRF-Token", "").encode(), current[1]["csrf"].encode()):
            raise ApiError(401, "auth_required", "Authentication required.")
        return current

    def _cookie(self, value, max_age):
        secure = "; Secure" if COOKIE_SECURE else ""
        return "gsa_session={}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}{}".format(value, max_age, secure)

    def host_rejected(self):
        """Answers 421 and returns True when the Host header is not one the panel may be opened by."""
        header = self.headers.get("Host", "")
        if host_allowed(header, self.client_address[0], socket.gethostname()):
            return False
        name = host_name(header)
        print("Refused a request for host {!r} from {}. If that name is yours, add it to GSA_ALLOWED_HOSTS in {} and "
              "restart: sudo systemctl restart gabo-server-admin".format(name, self.client_address[0], ENV_FILE),
              file=sys.stderr, flush=True)
        if LANG == "hu":
            text = ("A panel ezen a néven nem nyitható meg: {0}\n\nNyisd meg a szerver IP-címével vagy a nevével. Ha ez a név "
                    "a tiéd, vedd fel a szerveren a {1} fájlba:\n    GSA_ALLOWED_HOSTS={0}\nmajd: sudo systemctl restart "
                    "gabo-server-admin\n")
        else:
            text = ("The panel cannot be opened by this name: {0}\n\nOpen it by the server's IP address or name. If this name "
                    "is yours, add it on the server to {1}:\n    GSA_ALLOWED_HOSTS={0}\nthen: sudo systemctl restart "
                    "gabo-server-admin\n")
        body = text.format(name, ENV_FILE).encode("utf-8")
        self.send_response(421)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._security_headers()
        self.end_headers()
        self.wfile.write(body)
        return True

    def do_GET(self):
        if self.host_rejected():
            return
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
        try:
            self.route_get(path, urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query))
        except ApiError as error:
            self.send_error_json(error)

    def route_get(self, path, query):
        if path == "/api/status":
            self.require_session()
            return self.send_json(200, {
                "authenticated": True,
                "version": VERSION,
                "lang": LANG,
                "host": socket.gethostname(),
                "rebootRequired": Path("/run/reboot-required").exists(),
                "updateCheck": UPDATE_CHECK,
                "selfupdate": self_update_ok(),
                "twoFactor": totp_secret() is not None,
            })
        self.require_session()
        if path == "/api/services":
            try:
                services = json.loads(helper_call("services"))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
            try:
                packages.enrich(services)
            except Exception as exc:  # noqa: BLE001 – package facts are extra; the list must still load
                print("Package details unavailable: {!r}".format(exc), file=sys.stderr, flush=True)
            return self.send_json(200, services)
        if path == "/api/system":
            try:
                return self.send_json(200, sysinfo.status())
            except (OSError, ValueError, IndexError) as exc:
                raise ApiError(500, "system_failed", str(exc))
        if path == "/api/ports":
            try:
                ports = json.loads(helper_call("ports", timeout=60))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
            return self.send_json(200, sysinfo.web_schemes(ports))
        if path == "/api/containers":
            try:
                answer = json.loads(helper_call("containers", timeout=120))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
            return self.send_json(200, container_web_schemes(answer))
        if path == "/api/image-updates":
            try:
                return self.send_json(200, image_updates(query.get("force") == ["1"]))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/cleanup":
            try:
                return self.send_json(200, json.loads(helper_call("cleanup-preview", timeout=300)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/container-logs":
            name = (query.get("name") or [""])[0]
            if not CONTAINER_RE.fullmatch(name):
                raise ApiError(400, "invalid_container", "Invalid container name.")
            try:
                return self.send_json(200, {"name": name, "log": helper_text(helper_call("container-logs", name, timeout=90))})
            except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/timers":
            try:
                timers = json.loads(helper_call("timers", timeout=90))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
            try:
                packages.enrich(timers)   # installed or base system, like the services
            except Exception as exc:  # noqa: BLE001 – the list must still load
                print("Package details unavailable: {!r}".format(exc), file=sys.stderr, flush=True)
            return self.send_json(200, timers)
        if path == "/api/apps":
            try:
                return self.send_json(200, json.loads(helper_call("apps", timeout=90)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/power":
            try:
                return self.send_json(200, json.loads(helper_call("power", timeout=60)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/auto-updates":
            try:
                return self.send_json(200, json.loads(helper_call("auto-updates", timeout=90)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/backup":
            try:
                return self.send_json(200, json.loads(helper_call("backup", timeout=90)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/disk-health":
            try:
                return self.send_json(200, json.loads(helper_call("disk-health", timeout=120)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/security":
            try:
                return self.send_json(200, json.loads(helper_call("security", timeout=90)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/auto-updates-log":
            try:
                return self.send_json(200, {"log": helper_text(helper_call("auto-updates-log", timeout=60))})
            except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/remove-preview":
            package = self.package_name((query.get("package") or [""])[0])
            try:
                return self.send_json(200, json.loads(helper_call("remove-preview", package, timeout=120)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/logs":
            unit = (query.get("unit") or [""])[0]
            if len(unit) > 256 or not unit.endswith(".service"):
                raise ApiError(400, "invalid_unit", "Invalid service unit.")
            try:
                return self.send_json(200, {"unit": unit, "log": helper_text(helper_call("logs", unit, timeout=90))})
            except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/job":
            with JOB_LOCK:
                return self.send_json(200, {"job": JOB})
        if path == "/api/update":
            return self.send_json(200, check_update(query.get("force") == ["1"]))
        if path == "/api/selfupdate":
            return self.send_json(200, self_update_status())
        raise ApiError(404, "not_found", "Not found.")

    def do_POST(self):
        if self.host_rejected():
            return
        path = urllib.parse.urlsplit(self.path).path
        try:
            data = self.read_json()
            if path == "/api/login":
                return self.login(data)
            self.route_post(path, data, self.require_session())
        except ApiError as error:
            self.send_error_json(error)

    def login(self, data):
        ip = client_ip(self.client_address[0], self.headers.get("X-Forwarded-For", ""))
        if login_attempt(ip):
            raise ApiError(429, "too_many_attempts", "Too many attempts. Try again later.")
        with PASSWORD_LOCK:
            correct = verify_password(str(data.get("password", "")))
            if not correct:
                time.sleep(0.25)
        if not correct:
            raise ApiError(403, "wrong_password", "Incorrect password.")
        secret = totp_secret()
        if secret is not None:
            code = str(data.get("code", ""))
            if not code:
                raise ApiError(403, "code_required", "The code of the authenticator app is needed too.")
            if not totp_ok(secret, code):
                raise ApiError(403, "wrong_code", "Wrong code.")
        with LOGIN_LOCK:
            LOGIN_FAILURES.pop(ip, None)
        token = secrets.token_urlsafe(32)
        csrf = secrets.token_urlsafe(24)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        with SESSIONS_LOCK:
            SESSIONS[token_hash] = {"csrf": csrf, "expires": time.time() + SESSION_SECONDS}
            sessions_save()
        return self.send_json(200, {"authenticated": True, "csrf": csrf}, {"Set-Cookie": self._cookie(token, SESSION_SECONDS)})

    def two_factor(self, data, current):
        action, code = data.get("action"), str(data.get("code", ""))
        saved = totp_secret()
        if action == "start" and saved is None:
            secret = base64.b32encode(secrets.token_bytes(20)).decode()
            TOTP_PENDING.clear()
            TOTP_PENDING[current[0]] = secret
            uri = "otpauth://totp/{}?secret={}&issuer=Gabo%20Server%20Admin".format(
                urllib.parse.quote(socket.gethostname()), secret)
            return self.send_json(200, {"secret": secret, "uri": uri})
        if action not in ("enable", "disable") or (action == "enable") != (saved is None):
            raise ApiError(400, "unsupported_action", "Unsupported action.")
        ip = client_ip(self.client_address[0], self.headers.get("X-Forwarded-For", ""))
        if login_attempt(ip):
            raise ApiError(429, "too_many_attempts", "Too many attempts. Try again later.")
        secret = TOTP_PENDING.get(current[0]) if action == "enable" else saved
        if not totp_ok(secret, code):
            raise ApiError(403, "wrong_code", "Wrong code.")
        with LOGIN_LOCK:
            LOGIN_FAILURES.pop(ip, None)
        try:
            if action == "disable":
                TOTP_FILE.unlink()
            else:
                temp = TOTP_FILE.with_suffix(".tmp")
                with os.fdopen(os.open(str(temp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as handle:
                    json.dump({"secret": secret}, handle)
                os.replace(str(temp), str(TOTP_FILE))
        except OSError as exc:
            raise ApiError(500, "two_factor_failed", str(exc))
        TOTP_PENDING.clear()
        if action == "enable":   # whoever signed in with the password alone has to do it again
            with SESSIONS_LOCK:
                for key in [key for key in SESSIONS if key != current[0]]:
                    del SESSIONS[key]
                sessions_save()
        return self.send_json(200, {"ok": True})

    @staticmethod
    def package_name(name):
        if not PACKAGE_RE.fullmatch(name):
            raise ApiError(400, "invalid_package", "Invalid package name.")
        return name

    def route_post(self, path, data, current):
        if path == "/api/logout":
            with SESSIONS_LOCK:
                SESSIONS.pop(current[0], None)
                sessions_save()
            return self.send_json(200, {"ok": True}, {"Set-Cookie": self._cookie("", 0)})
        if path == "/api/two-factor":
            return self.two_factor(data, current)
        if path == "/api/shutdown" and data.get("wakeAt") not in (None, ""):
            wake = data.get("wakeAt")
            now = time.time()
            if not isinstance(wake, int) or isinstance(wake, bool) or not now + WAKE_MIN_SECONDS <= wake <= now + WAKE_MAX_SECONDS:
                raise ApiError(400, "invalid_wake_time", "The wake time must be between 2 minutes and a year from now.")
            return self.send_json(202, create_job("shutdown", (str(wake),)))
        if path in ("/api/reboot", "/api/shutdown", "/api/upgrade", "/api/check-updates", "/api/cleanup"):
            return self.send_json(202, create_job(path.rsplit("/", 1)[1]))
        if path == "/api/wol":
            action = str(data.get("action", ""))
            iface = str(data.get("iface", ""))
            if action not in ("enable", "disable"):
                raise ApiError(400, "unsupported_action", "Unsupported action.")
            if not IFACE_RE.fullmatch(iface):
                raise ApiError(400, "invalid_iface", "Invalid network interface.")
            return self.send_json(202, create_job("wol", (action, iface)))
        if path == "/api/service":
            action = str(data.get("action", ""))
            unit = str(data.get("unit", ""))
            if action not in {"start", "stop", "restart", "enable", "disable"}:
                raise ApiError(400, "unsupported_action", "Unsupported service action.")
            if len(unit) > 256 or not unit.endswith(".service"):
                raise ApiError(400, "invalid_unit", "Invalid service unit.")
            return self.send_json(202, create_job("service", (action, unit)))
        if path == "/api/container":
            action = str(data.get("action", ""))
            name = str(data.get("name", ""))
            if action not in CONTAINER_ACTIONS:
                raise ApiError(400, "unsupported_action", "Unsupported container action.")
            if not CONTAINER_RE.fullmatch(name):
                raise ApiError(400, "invalid_container", "Invalid container name.")
            return self.send_json(202, create_job("container", (action, name)))
        if path == "/api/timer":
            action = str(data.get("action", ""))
            unit = str(data.get("unit", ""))
            if action not in ("enable", "disable"):
                raise ApiError(400, "unsupported_action", "Unsupported timer action.")
            if not TIMER_RE.fullmatch(unit):
                raise ApiError(400, "invalid_unit", "Invalid timer.")
            return self.send_json(202, create_job("timer", (action, unit)))
        if path == "/api/app":
            action = str(data.get("action", ""))
            app_id = str(data.get("id", ""))
            if action not in ("install", "remove", "rebind"):
                raise ApiError(400, "unsupported_action", "Unsupported action.")
            if not APP_ID_RE.fullmatch(app_id):
                raise ApiError(400, "invalid_app", "Unknown program.")
            options = {}
            if action == "install" and "password" in data:
                password = str(data.get("password", ""))
                if len(password) < 8:
                    raise ApiError(400, "share_password_short", "The share password must be at least 8 characters.")
                if len(password) > 128 or re.search(r"[\x00-\x1f\x7f]", password):
                    raise ApiError(400, "share_password_invalid",
                                   "The share password must not contain line breaks or control characters.")
                options["password"] = password
            return self.send_json(202, create_job("app-" + action, (app_id,), stdin=json.dumps(options)))
        if path == "/api/disk-health":
            return self.send_json(202, create_job("disk-health-install"))
        if path == "/api/auto-updates":
            action = str(data.get("action", ""))
            if action not in ("enable", "disable"):
                raise ApiError(400, "unsupported_action", "Unsupported action.")
            return self.send_json(202, create_job("auto-updates", (action,)))
        if path == "/api/backup":
            action = str(data.get("action", ""))
            if action in ("enable", "disable"):   # the helper checks the choices
                options = {key: data.get(key) for key in ("mount", "keep", "share")}
                return self.send_json(202, create_job("backup-set", (action,), stdin=json.dumps(options)))
            if action == "run":
                return self.send_json(202, create_job("backup-now"))
            if action == "restore":
                args = tuple(str(data.get(key, "")) for key in ("host", "stamp", "item"))
                if not all(BACKUP_PART_RE.fullmatch(part) for part in args):
                    raise ApiError(400, "unsupported_action", "Unknown backup.")
                return self.send_json(202, create_job("backup-restore", args))
            raise ApiError(400, "unsupported_action", "Unsupported action.")
        if path == "/api/tailscale-login":
            try:
                return self.send_json(200, json.loads(helper_call("tailscale-login", timeout=60)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path == "/api/tailscale-https":
            action = str(data.get("action", ""))
            if action not in ("enable", "disable"):
                raise ApiError(400, "unsupported_action", "Unsupported action.")
            try:
                return self.send_json(200, json.loads(helper_call("tailscale-https", action, timeout=90)))
            except (RuntimeError, OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as exc:
                raise ApiError(502, "helper_failed", str(exc))
        if path in ("/api/package-upgrade", "/api/remove"):
            package = self.package_name(str(data.get("package", "")))
            return self.send_json(202, create_job(path.rsplit("/", 1)[1], (package,)))
        if path == "/api/selfupdate":
            if not self_update_ok():
                raise ApiError(409, "selfupdate_off", "Updating from the UI is not enabled.")
            with JOB_LOCK:   # the update restarts this process, and the task's outcome would be lost
                if JOB and JOB["status"] == "running":
                    raise ApiError(409, "job_running")
            try:
                UPD_REQUEST.write_text("{}\n".format(int(time.time())), encoding="utf-8")
            except OSError as exc:
                raise ApiError(500, "selfupdate_off", str(exc))
            return self.send_json(202, {"ok": True, "now": time.time()})
        raise ApiError(404, "not_found", "Not found.")


def main():
    if "--hash-password" in sys.argv[1:]:
        password = sys.stdin.readline().rstrip("\r\n")
        if not password:
            raise SystemExit("empty password")
        print(password_hash(password, secrets.token_bytes(16)))
        return
    if "--version" in sys.argv[1:]:
        print(VERSION)
        return
    if not PASSWORD_HASH:
        raise SystemExit("GSA_PASSWORD_HASH is required. Install with install.sh to configure a password.")
    if not 1 <= PORT <= 65535:
        raise SystemExit("GSA_PORT must be between 1 and 65535.")
    sessions_load()
    if ":" in HOST:   # --host :: or another IPv6 address
        Server.address_family = socket.AF_INET6
    server = Server((HOST, PORT), Handler)
    print("Gabo Ubuntu Server Admin {} listening on {}:{}".format(VERSION, HOST, PORT), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
