"""System status (CPU, memory, disks, uptime, temperature) and which listening ports speak HTTP.

Read from /proc, /sys and statvfs by the unprivileged web process; nothing here needs root."""

import glob
import os
import re
import socket
import ssl
import threading
import time
from concurrent.futures import ThreadPoolExecutor

PROC = "/proc"
SYS_THERMAL = "/sys/class/thermal"
# real file systems worth showing; pseudo ones (tmpfs, proc, overlay, squashfs of snaps…) are left out
DISK_TYPES = {
    "ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "jfs", "reiserfs", "vfat", "exfat", "ntfs", "ntfs3",
    "fuseblk", "nfs", "nfs4", "cifs", "smb3", "fuse.sshfs", "fuse.mergerfs",
}
SKIP_MOUNTS = ("/snap/", "/var/lib/docker/", "/var/lib/containers/", "/run/", "/proc/", "/sys/", "/dev/")
PREFERRED_THERMAL = ("x86_pkg_temp", "cpu-thermal", "cpu_thermal", "soc_thermal", "coretemp", "k10temp", "acpitz")

_CPU_LOCK = threading.Lock()
_CPU = {"sample": None}
_PROBE_LOCK = threading.Lock()
_PROBES = {}
PROBE_TTL = 30 * 60
PROBE_TTL_NOT_WEB = 2 * 60   # a program may still be starting: ask again soon
_STAT_LOCK = threading.Lock()
_STATS = {}        # mount point: (thread, [answer]) of the latest question
_STATS_HUNG = {}   # mount point: when it last did not answer in time
NOT_WEB_PORTS = {22, 25, 53, 110, 111, 139, 143, 445, 465, 587, 993, 995, 2049, 3306, 5432, 6379, 11211, 27017}
NOT_WEB_PROCESSES = {
    "sshd", "smbd", "nmbd", "systemd-resolve", "dnsmasq", "named", "rpcbind", "rpc.mountd", "rpc.statd",
    "mysqld", "mariadbd", "postgres", "redis-server", "memcached", "mongod", "master", "exim4", "dovecot",
}


# ------------------------------------------------------------------ CPU, memory, load, uptime
def cpu_times(text):
    """(total, idle) jiffies from the first line of /proc/stat."""
    values = [int(value) for value in text.split("\n", 1)[0].split()[1:]]
    idle = values[3] + (values[4] if len(values) > 4 else 0)   # idle + iowait
    return sum(values[:8]), idle


def _read(path):
    with open(path, encoding="utf-8", errors="replace") as handle:
        return handle.read()


def cpu_percent():
    """CPU use since the previous call (or over a short sample when there was none lately)."""
    now = time.monotonic()
    current = cpu_times(_read(PROC + "/stat"))
    with _CPU_LOCK:
        previous = _CPU["sample"]
    if previous is None or now - previous[0] > 60 or now - previous[0] < 0.2:
        time.sleep(0.3)
        previous = (now, current)
        now = time.monotonic()
        current = cpu_times(_read(PROC + "/stat"))
    with _CPU_LOCK:
        _CPU["sample"] = (now, current)
    total = current[0] - previous[1][0]
    idle = current[1] - previous[1][1]
    return round(100.0 * (total - idle) / total, 1) if total > 0 else 0.0


def meminfo(text):
    """{field: bytes} from /proc/meminfo."""
    values = {}
    for line in text.splitlines():
        match = re.match(r"^(\w+):\s+(\d+)(?:\s+kB)?", line)
        if match:
            values[match.group(1)] = int(match.group(2)) * 1024
    return values


def temperature():
    """CPU temperature in °C from the thermal zones (a preferred CPU sensor if there is one), or None."""
    readings = []
    for zone in glob.glob(SYS_THERMAL + "/thermal_zone*"):
        try:
            kind = _read(zone + "/type").strip()
            value = int(_read(zone + "/temp").strip()) / 1000.0
        except (OSError, ValueError):
            continue
        if 0 < value < 150:
            readings.append((kind, value))
    for kind in PREFERRED_THERMAL:
        found = [value for name, value in readings if name == kind]
        if found:
            return round(max(found), 1)
    return round(max(value for _, value in readings), 1) if readings else None


# ------------------------------------------------------------------ disks
def unescape_mount(path):
    """/proc/mounts writes spaces and the like as octal escapes (\\040)."""
    return re.sub(r"\\([0-7]{3})", lambda match: chr(int(match.group(1), 8)), path)


def disk_mounts(text):
    """[(device, mount point, fs type)] of real file systems, one per device (the shortest mount point). The type counts too:
    a FUSE mount can call itself any device name and must not hide the real disk."""
    by_device = {}
    for line in text.splitlines():
        fields = line.split()
        if len(fields) < 3:
            continue
        device, mount, kind = fields[0], unescape_mount(fields[1]), fields[2]
        if kind not in DISK_TYPES or (mount + "/").startswith(SKIP_MOUNTS):
            continue
        known = by_device.get((device, kind))
        if known is None or len(mount) < len(known[1]):
            by_device[(device, kind)] = (device, mount, kind)
    return sorted(by_device.values(), key=lambda item: (item[1] != "/", item[1]))


def mount_stat(mount, timeout=2):
    """os.statvfs, or None on an error or when the file system does not answer: a network share whose server is off
    can block the call for good. A mount that still hangs is not asked again, so the threads do not pile up."""
    with _STAT_LOCK:
        waiting = _STATS.get(mount)
        if waiting is None or not waiting[0].is_alive():
            answer = []

            def ask():
                try:
                    answer.append(os.statvfs(mount))
                except OSError:
                    pass

            waiting = _STATS[mount] = (threading.Thread(target=ask, daemon=True), answer)
            waiting[0].start()
        elif time.monotonic() - _STATS_HUNG.get(mount, 0) < 60:
            return None   # known to hang: do not make every refresh wait for it
    waiting[0].join(timeout)
    if waiting[0].is_alive():
        _STATS_HUNG[mount] = time.monotonic()
    return waiting[1][0] if waiting[1] else None


def disks():
    result = []
    for device, mount, kind in disk_mounts(_read(PROC + "/self/mounts")):
        stat = mount_stat(mount)
        if stat is None:
            continue
        total = stat.f_blocks * stat.f_frsize
        if total <= 0:
            continue
        free = stat.f_bavail * stat.f_frsize
        used = total - stat.f_bfree * stat.f_frsize
        result.append({
            "mount": mount, "device": device, "type": kind, "total": total, "used": used, "free": free,
            "percent": round(100.0 * used / (used + free), 1) if used + free else 0.0,
        })
    return result


def status():
    memory = meminfo(_read(PROC + "/meminfo"))
    load = _read(PROC + "/loadavg").split()[:3]
    total = memory.get("MemTotal", 0)
    available = memory.get("MemAvailable", memory.get("MemFree", 0))
    swap_total = memory.get("SwapTotal", 0)
    return {
        "cpu": {"percent": cpu_percent(), "cores": os.cpu_count() or 1, "load": [float(value) for value in load]},
        "memory": {"total": total, "used": total - available, "available": available},
        "swap": {"total": swap_total, "used": swap_total - memory.get("SwapFree", 0)},
        "uptime": int(float(_read(PROC + "/uptime").split()[0])),
        "temperature": temperature(),
        "disks": disks(),
    }


# ------------------------------------------------------------------ which ports are web pages
HTTP_REQUEST = b"HEAD / HTTP/1.0\r\nHost: localhost\r\nUser-Agent: GaboServerAdmin\r\n\r\n"


def _status_line(sock, timeout=1.5):
    data = b""
    deadline = time.monotonic() + timeout   # for the whole line: the socket's own timeout starts again at every byte
    while b"\n" not in data and len(data) < 64 and time.monotonic() < deadline:
        chunk = sock.recv(64 - len(data))
        if not chunk:
            break
        data += chunk
    return data.split(b"\n", 1)[0]


def _probe(host, port, timeout=0.8):
    """"http", "https" or "" for a listening port. A plain HTTP request goes first, so plain web servers see a
    normal request; TLS is tried only when the answer is not HTTP or is a 400 ("plain HTTP sent to HTTPS port")."""
    plain_answer = b""
    try:
        with socket.create_connection((host, port), timeout=timeout) as plain:
            plain.sendall(HTTP_REQUEST)
            plain_answer = _status_line(plain)
    except OSError:
        pass
    if plain_answer.startswith(b"HTTP/") and b" 400" not in plain_answer[:13]:
        return "http"
    try:
        context = ssl.create_default_context()
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        with socket.create_connection((host, port), timeout=timeout) as raw:
            with context.wrap_socket(raw, server_hostname="localhost") as tls:
                tls.sendall(HTTP_REQUEST)
                if _status_line(tls).startswith(b"HTTP/"):
                    return "https"
    except (OSError, ssl.SSLError, ValueError):
        pass
    return "http" if plain_answer.startswith(b"HTTP/") else ""


def probe_host(addresses):
    """The address to connect to for a socket listening on these addresses."""
    if "*" in addresses or "0.0.0.0" in addresses:
        return "127.0.0.1"
    if "::" in addresses:
        return "::1"
    return addresses[0] if addresses else "127.0.0.1"


def scope(addresses):
    """"all" (every address), "local" (only this machine) or "specific" (some addresses)."""
    if any(address in ("*", "0.0.0.0", "::") for address in addresses):
        return "all"
    if addresses and all(address.startswith("127.") or address == "::1" for address in addresses):
        return "local"
    return "specific"


def worth_probing(entry):
    """Known non-web services are not asked: an SSH server, for one, would log the request as a bad login."""
    return entry["port"] not in NOT_WEB_PORTS and entry.get("process", "") not in NOT_WEB_PROCESSES


def web_schemes(ports):
    """Adds "scope" and "web" ("http", "https" or "") to each port entry; probes are cached for a few minutes."""
    now = time.monotonic()
    todo = []
    for entry in ports:
        entry["scope"] = scope(entry["addresses"])
        entry["web"] = ""
        if not worth_probing(entry):
            continue
        key = (entry["port"], entry.get("pid"))
        with _PROBE_LOCK:
            cached = _PROBES.get(key)
        if cached and now - cached[0] < (PROBE_TTL if cached[1] else PROBE_TTL_NOT_WEB):
            entry["web"] = cached[1]
        else:
            todo.append((key, entry))
    if todo:
        with ThreadPoolExecutor(max_workers=min(16, len(todo))) as pool:
            results = pool.map(lambda item: _probe(probe_host(item[1]["addresses"]), item[1]["port"]), todo)
            for (key, entry), scheme in zip(todo, results):
                entry["web"] = scheme
                with _PROBE_LOCK:
                    _PROBES[key] = (now, scheme)
    return ports
