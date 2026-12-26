"""Package facts for the services list: which package a unit comes from, its version, description,
whether an upgrade is available, and whether it belongs to the base system or was installed later.

Everything here only reads world-readable files (or runs apt-get in simulation mode), so it runs in the
unprivileged web process, not in the root helper."""

import os
import re
import subprocess
import threading
from pathlib import Path

DPKG_STATUS = Path("/var/lib/dpkg/status")
DPKG_INFO = Path("/var/lib/dpkg/info")
APT_LISTS = Path("/var/lib/apt/lists")
SNAP_DIR = Path("/snap")
UNIT_DIRS = (
    Path("/etc/systemd/system"),
    Path("/run/systemd/system"),
    Path("/usr/local/lib/systemd/system"),
    Path("/lib/systemd/system"),
    Path("/usr/lib/systemd/system"),
)
LOCAL_UNIT_DIRS = (Path("/etc/systemd/system"), Path("/usr/local/lib/systemd/system"))
# the base system: these metapackages, and the required/important packages, with everything they pull in
BASE_METAPACKAGES = re.compile(r"^ubuntu-(minimal|standard|server|server-minimal|cloud-minimal|desktop(-minimal)?)$")
BASE_PRIORITIES = ("required", "important", "standard")
DETAILS_MAX = 700
# categories of installed programs, in display order: (id, pattern on the unit or package name)
CATEGORY_NAMES = (
    ("media", r"jellyfin|plex|emby|minidlna|navidrome|airsonic|kodi|mpd|icecast|owntone|photoprism|immich"),
    ("files", r"smbd|nmbd|samba|nfs|syncthing|nextcloud|vsftpd|proftpd|pure-ftpd|transmission|qbittorrent|deluge"
              r"|rclone|minio|seafile|filebrowser|webdav|gabo-commander|rsync"),
    ("network", r"tailscale|wireguard|wg-quick|openvpn|zerotier|adguard|pihole|pi-hole|dnsmasq|bind9|named|unbound"
                r"|avahi|hostapd|isc-dhcp|kea"),
    ("web", r"nginx|apache2|httpd|caddy|haproxy|traefik|lighttpd|php.*-fpm"),
    ("security", r"fail2ban|ufw|crowdsec|clamav|vaultwarden|bitwarden|firewalld|apparmor"),
    ("monitoring", r"netdata|prometheus|grafana|uptime|zabbix|smartd|smartmontools|collectd|telegraf|influxdb|glances"
                   r"|cockpit|gabo-server-admin"),
    ("containers", r"docker|containerd|podman|lxd|incus|portainer"),
    ("databases", r"mysql|mariadb|postgres|redis|mongod|memcached|sqlite"),
    ("home", r"home-?assistant|mosquitto|zigbee2mqtt|node-?red|esphome"),
)
SECTION_CATEGORIES = {
    "net": "network", "web": "web", "httpd": "web", "video": "media", "sound": "media", "graphics": "media",
    "database": "databases", "mail": "network", "admin": "tools", "utils": "tools",
}
_CATEGORY_RES = [(name, re.compile(r"(^|[.@_-])(" + pattern + r")($|[.@_-])")) for name, pattern in CATEGORY_NAMES]

_LOCK = threading.Lock()
_CACHE = {"facts_key": None, "facts": None, "upgrades_key": None, "upgrades": {}}


def category(unit, package="", section=""):
    """A category id for an installed program: from known names first, then from the package section."""
    for name, pattern in _CATEGORY_RES:
        if pattern.search(unit) or (package and pattern.search(package)):
            return name
    return SECTION_CATEGORIES.get((section or "").split("/")[-1], "other")


# ------------------------------------------------------------------ dpkg status
def parse_dpkg_status(text):
    """The installed packages of a dpkg status file: {name: {field: value}} (continuation lines kept)."""
    packages = {}
    for block in text.split("\n\n"):
        fields, key = {}, None
        for line in block.split("\n"):
            if line.startswith((" ", "\t")) and key:
                fields[key] += "\n" + line
            elif ":" in line:
                key, _, value = line.partition(":")
                fields[key] = value.strip()
        name = fields.get("Package")
        if name and fields.get("Status", "").endswith(" installed"):
            packages[name] = fields
    return packages


def relation_names(value):
    """Package names of a Depends-style field; every alternative of "a | b" is returned."""
    names = []
    for part in re.split(r"[,|]", value or ""):
        name = re.sub(r"\(.*?\)|\[.*?\]|<.*?>", "", part).strip().split(":")[0]
        if name:
            names.append(name)
    return names


def base_system(packages):
    """Names of the packages that belong to the base system (see BASE_METAPACKAGES)."""
    provides = {}
    for name, fields in packages.items():
        for virtual in relation_names(fields.get("Provides")):
            provides.setdefault(virtual, []).append(name)
    todo = [name for name, fields in packages.items()
            if BASE_METAPACKAGES.match(name) or fields.get("Priority") in BASE_PRIORITIES]
    seen = set()
    while todo:
        name = todo.pop()
        if name in seen:
            continue
        seen.add(name)
        fields = packages[name]
        for field in ("Pre-Depends", "Depends", "Recommends"):
            for dep in relation_names(fields.get(field)):
                targets = [dep] if dep in packages else provides.get(dep, [])
                todo.extend(target for target in targets if target not in seen)
    return seen


def describe(fields):
    """(short description, first paragraphs of the long one, at most DETAILS_MAX characters)."""
    summary, _, rest = fields.get("Description", "").partition("\n")
    paragraphs, current = [], []
    for line in rest.split("\n"):
        line = line.strip()
        if line == ".":
            if current:
                paragraphs.append(" ".join(current))
            current = []
        elif line:
            current.append(line)
    if current:
        paragraphs.append(" ".join(current))
    details = ""
    for paragraph in paragraphs:
        candidate = (details + "\n\n" + paragraph).strip()
        if len(candidate) > DETAILS_MAX:
            if not details:
                details = paragraph[:DETAILS_MAX].rsplit(" ", 1)[0] + "…"
            break
        details = candidate
    return summary.strip(), details


def unit_owners(info_dir=DPKG_INFO):
    """{unit file name: package} from dpkg's file lists (services and timers)."""
    owners = {}
    try:
        entries = list(os.scandir(str(info_dir)))
    except OSError:
        return owners
    for entry in entries:
        if not entry.name.endswith(".list"):
            continue
        package = entry.name[:-5].split(":")[0]
        try:
            with open(entry.path, encoding="utf-8", errors="replace") as handle:
                for line in handle:
                    line = line.rstrip("\n")
                    if line.endswith((".service", ".timer")) and "/systemd/system/" in line:
                        owners.setdefault(line.rsplit("/", 1)[1], package)
        except OSError:
            continue
    return owners


# ------------------------------------------------------------------ snaps
def snap_info(unit):
    """(snap name, version, summary) for a snap.<name>.<app>.service unit, else None."""
    match = re.match(r"^snap\.([a-z0-9-]+)\.", unit)
    if not match:
        return None
    name = match.group(1)
    version, summary = "", ""
    try:
        text = (SNAP_DIR / name / "current" / "meta" / "snap.yaml").read_text(encoding="utf-8", errors="replace")
        found = re.search(r"^version:\s*['\"]?([^'\"\n]+)", text, re.M)
        version = found.group(1).strip() if found else ""
        found = re.search(r"^summary:\s*['\"]?([^'\"\n]+)", text, re.M)
        summary = found.group(1).strip() if found else ""
    except OSError:
        pass
    return name, version, summary


# ------------------------------------------------------------------ upgrades
def parse_simulated_upgrade(text):
    """{package: new version} from `apt-get -s upgrade` output ("Inst name [old] (new suite [arch])")."""
    upgrades = {}
    for line in text.splitlines():
        match = re.match(r"^Inst (\S+) (?:\[([^\]]*)\] )?\((\S+)", line)
        if match:
            upgrades[match.group(1).split(":")[0]] = match.group(3)
    return upgrades


def _mtime(path):
    try:
        return path.stat().st_mtime
    except OSError:
        return 0.0


def upgradable():
    """Packages with an upgrade, from the package lists the server already has (no download).
    Cached until dpkg's database or apt's lists change."""
    key = (_mtime(DPKG_STATUS), _mtime(APT_LISTS))
    with _LOCK:
        if _CACHE["upgrades_key"] == key:
            return _CACHE["upgrades"]
    try:
        result = subprocess.run(
            ["apt-get", "-s", "-o", "Debug::NoLocking=1", "--with-new-pkgs", "upgrade"],
            capture_output=True, text=True, timeout=60, check=False,
            env=dict(os.environ, LC_ALL="C"),
        )
    except (OSError, subprocess.SubprocessError):
        result = None
    if result is None or result.returncode:   # e.g. apt is busy: the last good answer, and ask again next time
        return _CACHE["upgrades"]
    upgrades = parse_simulated_upgrade(result.stdout)
    with _LOCK:
        _CACHE.update(upgrades_key=key, upgrades=upgrades)
    return upgrades


# ------------------------------------------------------------------ putting it together
def _facts():
    key = _mtime(DPKG_STATUS)
    with _LOCK:
        if _CACHE["facts_key"] == key and _CACHE["facts"]:
            return _CACHE["facts"]
    try:
        packages = parse_dpkg_status(DPKG_STATUS.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        packages = {}
    facts = {"packages": packages, "base": base_system(packages), "owners": unit_owners()}
    with _LOCK:
        _CACHE.update(facts_key=key, facts=facts)
    return facts


def _unit_file(unit):
    for folder in UNIT_DIRS:
        path = folder / unit
        if path.exists() or path.is_symlink():
            return path
    return None


def enrich(services):
    """Adds group ("installed" or "system"), category, package, version, newVersion, summary, details, homepage and
    removable (an apt package that may be uninstalled from the UI) to each service."""
    facts = _facts()
    packages, base, owners = facts["packages"], facts["base"], facts["owners"]
    upgrades = upgradable() if packages else {}
    for service in services:
        unit = re.sub(r"@.+\.service$", "@.service", service["unit"])   # an instance belongs to its template's package
        service.update(group="system", package="", version="", newVersion="", summary="", details="", homepage="",
                       removable=False, category=category(unit))
        snap = snap_info(unit)
        if snap:
            service.update(group="installed", package=snap[0], version=snap[1], summary=snap[2],
                           category=category(unit, snap[0]))
            continue
        path = _unit_file(unit)
        package = owners.get(unit)
        if not package and path is not None and path.is_symlink():   # an alias, e.g. sshd.service → ssh.service
            package = owners.get(os.path.basename(os.path.realpath(str(path))))
        if package and package in packages:
            fields = packages[package]
            summary, details = describe(fields)
            system = package in base
            service.update(
                group="system" if system else "installed",
                package=package,
                version=fields.get("Version", ""),
                newVersion=upgrades.get(package, ""),
                summary=summary,
                details=details,
                homepage=fields.get("Homepage", "") if fields.get("Homepage", "").startswith("https://") else "",
                removable=not system and not service.get("protected"),
                category=category(unit, package, fields.get("Section", "")),
            )
        elif path is not None and any(folder in path.parents for folder in LOCAL_UNIT_DIRS):
            service["group"] = "installed"   # a unit file put there by hand or by an installer script
    return services
