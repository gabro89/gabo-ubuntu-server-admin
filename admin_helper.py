#!/usr/bin/python3
"""Root-owned command broker. Only fixed administrative operations are accepted."""

import concurrent.futures
import contextlib
import http.client
import ipaddress
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.parse

APP_UNIT = "gabo-server-admin.service"
LOG_LINES = 200
SERVICE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}\.service$")
CONTAINER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$")
TIMER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}\.timer$")
APP_TIMER_PREFIX = "gabo-server-admin"
TIMER_PROPERTIES = ("Id", "Description", "ActiveState", "UnitFileState", "NextElapseUSecRealtime", "LastTriggerUSec",
                    "Unit", "TimersCalendar", "TimersMonotonic")
TIMER_SERVICE_PROPERTIES = ("Id", "ActiveState", "Result", "ExecMainStatus")
DOCKER_PATHS = ("/usr/bin/docker", "/usr/local/bin/docker", "/snap/bin/docker")
DOCKER_SOCKET = "/var/run/docker.sock"
CONTAINER_ACTIONS = ("start", "stop", "restart", "update", "remove")
COMPOSE_LABEL = "com.docker.compose.project."
NO_NEWER_IMAGE = "There is no newer image."   # the page looks for this sentence (jobFinished in app.js)
PACKAGE_RE = re.compile(r"^[a-z0-9][a-z0-9+.-]{0,127}$")
# never removed from the UI, whatever apt would like to take with them
PROTECTED_PACKAGES = {
    "apt", "dpkg", "sudo", "systemd", "systemd-sysv", "openssh-server", "openssh-client", "netplan.io",
    "network-manager", "ifupdown", "python3", "python3-minimal", "bash", "coreutils", "util-linux", "login",
    "passwd", "linux-image-generic", "linux-generic", "grub-pc", "grub-efi-amd64", "grub-efi-arm64", "shim-signed",
    "ca-certificates", "iproute2", "git",
}
# automatic security updates (unattended-upgrades)
AUTO_UPDATES_CONF = "/etc/apt/apt.conf.d/20auto-upgrades"
AUTO_UPDATES_LOG = "/var/log/unattended-upgrades/unattended-upgrades.log"
AUTO_UPDATES_KEYS = ("APT::Periodic::Update-Package-Lists", "APT::Periodic::Unattended-Upgrade", "APT::Periodic::Enable")
AUTO_UPDATES_TIMERS = ("apt-daily.timer", "apt-daily-upgrade.timer")
AUTO_UPDATES_LINE = re.compile(r"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d),\d+ (\w+) (.*)$")
# powering on: Wake-on-LAN and the RTC wake alarm
NET_DIR = "/sys/class/net"
IFACE_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,15}$")
ETHTOOL_PATHS = ("/usr/sbin/ethtool", "/sbin/ethtool")
WOL_UNIT = "gabo-server-admin-wol.service"
WOL_UNIT_FILE = "/etc/systemd/system/" + WOL_UNIT
RTC_WAKEALARM = "/sys/class/rtc/rtc0/wakealarm"
AUTH_LOG = "/var/log/auth.log"
FAIL2BAN_JAIL = "/etc/fail2ban/jail.d/gabo-server-admin.local"
WAKE_MIN_SECONDS = 2 * 60
WAKE_MAX_SECONDS = 366 * 86400
SIZE_UNITS = {
    "b": 1, "kb": 1000, "mb": 1000 ** 2, "gb": 1000 ** 3, "tb": 1000 ** 4,
    "kib": 1024, "mib": 1024 ** 2, "gib": 1024 ** 3, "tib": 1024 ** 4,
}


APT_GET = "/usr/bin/apt-get"
# apt waits this long for the lock when the daily automatic update (or another apt) is running, instead of failing at once
APT_LOCK_WAIT = 600


def run(command, timeout=120):
    if command and command[0] == APT_GET:
        command = [APT_GET, "-o", "DPkg::Lock::Timeout={}".format(APT_LOCK_WAIT), *command[1:]]
    env = os.environ.copy()
    env.update({"LC_ALL": "C", "DEBIAN_FRONTEND": "noninteractive", "NEEDRESTART_MODE": "a"})
    result = subprocess.run(
        command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, check=False, env=env,
    )
    if result.returncode:
        message = result.stderr.strip() or result.stdout.strip() or "Command failed."
        raise RuntimeError(message[-3000:])
    return result


def apt_update(log=None):
    """Refreshes the package lists. With a log (before an install) one broken repository is only noted there: apt still
    refreshes the others, and the install itself fails if it really cannot go on."""
    deadline = time.monotonic() + APT_LOCK_WAIT
    while True:
        try:
            run([APT_GET, "update"], timeout=30 * 60)
            return
        except RuntimeError as error:
            # DPkg::Lock::Timeout does not cover the lock of the lists, which the daily apt job also takes
            if "/lists/lock" in str(error) and time.monotonic() < deadline:
                time.sleep(5)
                continue
            if log is None:
                raise
            log.append("apt-get update: " + str(error))
            return


def service_inventory():
    files = run(["/usr/bin/systemctl", "list-unit-files", "--type=service", "--no-pager", "--no-legend"])
    units = {}
    for line in files.stdout.splitlines():
        fields = line.split()
        if len(fields) >= 2 and fields[0].endswith(".service") and not fields[0].endswith("@.service"):   # no templates
            units[fields[0]] = {"unit": fields[0], "enabled": fields[1] in ("enabled", "enabled-runtime"), "enablement": fields[1]}

    # --plain: without it failed units start with a "●" mark and would not be recognised
    active = run(["/usr/bin/systemctl", "list-units", "--type=service", "--all", "--plain", "--no-pager", "--no-legend"])
    apply_unit_states(units, active.stdout)
    instances = [name for name, item in units.items() if "enabled" not in item]   # e.g. wg-quick@wg0.service
    for item in systemctl_show(instances, ("Id", "UnitFileState")):
        if item.get("Id") in units:
            units[item["Id"]].update(enabled=item.get("UnitFileState") in ("enabled", "enabled-runtime"),
                                     enablement=item.get("UnitFileState", ""))
    for item in units.values():
        item.setdefault("enabled", False)
        item.setdefault("enablement", "")
        item.setdefault("active", "unknown")
        item.setdefault("description", "")
        item["protected"] = item["unit"] == APP_UNIT
    return sorted(units.values(), key=lambda item: (not item["enabled"], item["unit"].casefold()))


def apply_unit_states(units, text):
    """Fills active state and description from `systemctl list-units` output (UNIT LOAD ACTIVE SUB DESCRIPTION).
    Adds the loaded instances of templates (postgresql@16-main.service): `list-unit-files` lists only the template."""
    for line in text.splitlines():
        fields = line.lstrip("●*× ").split(None, 4)
        if len(fields) >= 4 and "@" in fields[0] and fields[1] == "loaded" and SERVICE_RE.fullmatch(fields[0]):
            units.setdefault(fields[0], {"unit": fields[0]})
        if len(fields) >= 4 and fields[0] in units:
            units[fields[0]]["active"] = fields[2]
            units[fields[0]]["sub"] = fields[3]
            units[fields[0]]["description"] = fields[4] if len(fields) == 5 else ""


def known_service(unit):
    if not SERVICE_RE.fullmatch(unit):
        raise ValueError("Invalid service unit.")
    if unit not in {item["unit"] for item in service_inventory()}:
        raise ValueError("Unknown service unit.")
    return unit


def checked_service(unit):
    """A unit that may be changed: known, and not this application's own service."""
    if unit == APP_UNIT:
        raise ValueError("Invalid or protected service unit.")
    return known_service(unit)


def service_logs(unit):
    """The last lines of a service's journal (reading only, so the app's own service is allowed too)."""
    return run(
        ["/usr/bin/journalctl", "-u", known_service(unit), "-n", str(LOG_LINES), "--no-pager", "-o", "short-iso", "--no-hostname"],
        timeout=60,
    ).stdout[-80000:]


# ------------------------------------------------------------------ systemd timers
def parse_show(text):
    """Blocks of `systemctl show` output: [{key: value}]; repeated keys (timer lists) are joined by newlines."""
    blocks, current = [], {}
    for line in text.split("\n"):
        if not line.strip():
            if current:
                blocks.append(current)
            current = {}
            continue
        key, _, value = line.partition("=")
        current[key] = current[key] + "\n" + value if key in current else value
    if current:
        blocks.append(current)
    return blocks


def show_timestamp(value):
    """Seconds since 1970 from `systemctl show --timestamp=unix` ("@1764806400") or the default
    "Thu 2026-12-04 06:00:00 CET" format of older systemd; None when there is none."""
    value = (value or "").strip()
    match = re.match(r"^@(\d+)", value)
    if match:
        return int(match.group(1)) or None
    match = re.match(r"^\w{3} (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)", value)
    if match:
        return int(time.mktime(time.strptime(match.group(1), "%Y-%m-%d %H:%M:%S")))
    return None


def timer_schedule(calendar, monotonic):
    """The OnCalendar= expressions and the On…Sec= delays of a timer."""
    schedule = [value.strip() for value in re.findall(r"OnCalendar=([^;]+);", calendar or "")]
    schedule += ["{}={}".format(key, value.strip()) for key, value in re.findall(r"(On\w+Sec)=([^;]+);", monotonic or "")]
    return schedule


def systemctl_show(units, properties):
    if not units:
        return []
    command = ["/usr/bin/systemctl", "show", "--no-pager", "--property=" + ",".join(properties)]
    try:
        output = run(command + ["--timestamp=unix", *units], timeout=60).stdout
    except RuntimeError:   # systemd older than 248 has no --timestamp
        output = run(command + list(units), timeout=60).stdout
    return parse_show(output)


def timer_inventory():
    names = set()
    files = run(["/usr/bin/systemctl", "list-unit-files", "--type=timer", "--no-pager", "--no-legend"]).stdout
    for line in files.splitlines():
        fields = line.split()
        if fields and fields[0].endswith(".timer") and "@." not in fields[0]:
            names.add(fields[0])
    loaded = run(["/usr/bin/systemctl", "list-units", "--type=timer", "--all", "--plain", "--no-pager", "--no-legend"]).stdout
    for line in loaded.splitlines():
        fields = line.lstrip("●*× ").split()
        if fields and fields[0].endswith(".timer"):
            names.add(fields[0])
    timers = systemctl_show(sorted(names), TIMER_PROPERTIES)
    services = {item.get("Id", ""): item for item in systemctl_show(
        sorted({item.get("Unit", "") for item in timers if item.get("Unit")}), TIMER_SERVICE_PROPERTIES)}
    result = []
    for item in timers:
        unit = item.get("Id", "")
        if not unit.endswith(".timer"):
            continue
        service = services.get(item.get("Unit", ""), {})
        result.append({
            "unit": unit,
            "description": item.get("Description", ""),
            "active": item.get("ActiveState", ""),
            "enabled": item.get("UnitFileState", "") in ("enabled", "enabled-runtime", "static", "linked"),
            "fileState": item.get("UnitFileState", ""),
            "next": show_timestamp(item.get("NextElapseUSecRealtime")),
            "last": show_timestamp(item.get("LastTriggerUSec")),
            "activates": item.get("Unit", ""),
            "schedule": timer_schedule(item.get("TimersCalendar"), item.get("TimersMonotonic")),
            "result": service.get("Result", ""),
            "serviceState": service.get("ActiveState", ""),
            "exitStatus": service.get("ExecMainStatus", ""),
            "protected": unit.startswith(APP_TIMER_PREFIX),
        })
    return sorted(result, key=lambda entry: entry["unit"])


def checked_timer(unit):
    if not TIMER_RE.fullmatch(unit) or unit.startswith(APP_TIMER_PREFIX):
        raise ValueError("Invalid or protected timer.")
    if unit not in {item["unit"] for item in timer_inventory()}:
        raise ValueError("Unknown timer.")
    return unit


# ------------------------------------------------------------------ single packages
def installed_package(name):
    if not PACKAGE_RE.fullmatch(name):
        raise ValueError("Invalid package name.")
    result = subprocess.run(
        ["/usr/bin/dpkg-query", "-W", "-f", "${Status}", name], capture_output=True, text=True, timeout=30, check=False,
    )
    if result.returncode or not result.stdout.endswith(" installed"):
        raise ValueError("The package is not installed.")
    return name


def upgrade_package(name):
    """Upgrades one installed package (and what it needs), never installing it anew. The lists are refreshed first: the
    archive no longer has the version that an old list names (404)."""
    name = installed_package(name)
    log = []
    apt_update(log)
    log.append(run(["/usr/bin/apt-get", "-o", "Dpkg::Options::=--force-confold", "install", "--only-upgrade", "-y", name],
                   timeout=60 * 60).stdout)
    return "\n".join(log)[-12000:]


def parse_simulated_removal(text):
    """Package names apt would remove ("Remv name [version]" lines of `apt-get -s remove`)."""
    return [line.split()[1].split(":")[0] for line in text.splitlines() if line.startswith("Remv ") and len(line.split()) > 1]


def package_priorities(names):
    """{name: (priority, essential)} of installed packages."""
    if not names:
        return {}
    result = subprocess.run(
        ["/usr/bin/dpkg-query", "-W", "-f", "${Package}\t${Priority}\t${Essential}\n", *names],
        capture_output=True, text=True, timeout=30, check=False,
    )
    found = {}
    for line in result.stdout.splitlines():
        name, _, rest = line.partition("\t")
        priority, _, essential = rest.partition("\t")
        found[name] = (priority, essential.strip() == "yes")
    return found


def blocked_removals(names, priorities):
    """The ones that belong to the base system: protected, required/important, essential, or Ubuntu metapackages."""
    blocked = []
    for name in names:
        priority, essential = priorities.get(name, ("", False))
        if name in PROTECTED_PACKAGES or essential or priority in ("required", "important") or name.startswith("ubuntu-") \
                or name.startswith("linux-image-") or name == "gabo-server-admin":
            blocked.append(name)
    return blocked


def removal_preview(name):
    name = installed_package(name)
    output = run(["/usr/bin/apt-get", "-s", "-o", "Debug::NoLocking=1", "remove", name], timeout=120).stdout
    removed = parse_simulated_removal(output)
    return {"package": name, "remove": removed, "blocked": blocked_removals(removed, package_priorities(removed))}


def remove_package(name):
    """Removes a package (its settings stay), unless that would take anything of the base system with it."""
    preview = removal_preview(name)
    if preview["blocked"]:
        raise ValueError("Refused: this would also remove part of the base system: " + ", ".join(preview["blocked"]))
    return run(["/usr/bin/apt-get", "remove", "-y", preview["package"]], timeout=30 * 60).stdout[-12000:]


def check_package_updates():
    """--with-new-pkgs (as in `apt upgrade`): without it a new kernel, which is a new package, is left out silently."""
    apt_update()
    result = run(["/usr/bin/apt-get", "-s", "--with-new-pkgs", "upgrade"], timeout=5 * 60)
    updates = []
    for line in result.stdout.splitlines():
        if not line.startswith("Inst "):
            continue
        fields = line.split()
        if len(fields) >= 2:
            updates.append(fields[1])
    return {"updates": updates}


# ------------------------------------------------------------------ automatic security updates
def apt_settings(text):
    """`apt-config dump` lines like `APT::Periodic::Unattended-Upgrade "1";` as a dict."""
    values = {}
    for line in text.splitlines():
        match = re.match(r'^(\S+) "(.*)";$', line.strip())
        if match:
            values[match.group(1)] = match.group(2)
    return values


def setting_on(value):
    """APT::Periodic values are a number of days ("0" = never) or a time span like "always"."""
    return bool(value) and value.strip() not in ("0", "false", "no")


def log_time(stamp):
    try:
        return int(time.mktime(time.strptime(stamp, "%Y-%m-%d %H:%M:%S")))
    except ValueError:
        return None


def parse_auto_updates_log(text):
    """The last run of unattended-upgrade, and the last one that installed something."""
    runs = []
    for line in text.splitlines():
        match = AUTO_UPDATES_LINE.match(line)
        if not match:
            continue
        stamp, level, message = match.groups()
        if message.startswith("Starting unattended upgrades script"):
            runs.append({"time": log_time(stamp), "result": "running", "packages": [], "errors": []})
            continue
        if not runs:
            continue
        current = runs[-1]
        if message.startswith("Packages that will be upgraded:"):
            current["packages"] = message.split(":", 1)[1].split()
        elif message.startswith("All upgrades installed"):
            current["result"] = "upgraded"
        elif message.startswith("No packages found that can be upgraded unattended"):
            current["result"] = "none"
        elif level in ("ERROR", "CRITICAL") or "upgrades failed" in message:
            current["result"] = "error"
            if len(current["errors"]) < 5:
                current["errors"].append(message[:300])
    last = runs[-1] if runs else None
    if last and last["result"] == "running" and last["errors"]:
        last["result"] = "error"
    upgraded = next((run for run in reversed(runs) if run["result"] == "upgraded" and run["packages"]), None)
    return last, upgraded


def read_tail(path, size=256 * 1024):
    try:
        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - size))
            return handle.read().decode("utf-8", "replace")
    except OSError:
        return ""


def auto_updates_status():
    if not os.access("/usr/bin/apt-config", os.X_OK):
        return {"available": False}
    installed = package_installed("unattended-upgrades")
    settings = apt_settings(run(["/usr/bin/apt-config", "dump"], timeout=60).stdout)
    lists = setting_on(settings.get(AUTO_UPDATES_KEYS[0], ""))
    upgrade = setting_on(settings.get(AUTO_UPDATES_KEYS[1], ""))
    periodic = setting_on(settings.get(AUTO_UPDATES_KEYS[2], "1"))   # unset means on; "0" stops the whole daily apt job
    timers = {item.get("Id", ""): item for item in systemctl_show(
        list(AUTO_UPDATES_TIMERS), ("Id", "UnitFileState", "ActiveState", "NextElapseUSecRealtime"))}
    timers_on = all(timers.get(name, {}).get("ActiveState") == "active" for name in AUTO_UPDATES_TIMERS)
    problems = [name for name, ok in (("not-installed", installed), ("lists-off", lists), ("upgrade-off", upgrade),
                                      ("periodic-off", periodic), ("timers-off", timers_on)) if not ok]
    last, upgraded = parse_auto_updates_log(read_tail(AUTO_UPDATES_LOG)) if installed else (None, None)
    return {
        "available": True,
        "enabled": not problems,
        "problems": problems,
        "installed": installed,
        "next": show_timestamp(timers.get("apt-daily-upgrade.timer", {}).get("NextElapseUSecRealtime")) if timers_on else None,
        "automaticReboot": settings.get("Unattended-Upgrade::Automatic-Reboot", "").lower() in ("1", "true", "yes"),
        "lastRun": last,
        "lastUpgrade": upgraded,
    }


def auto_updates_config(text, unattended):
    """The 20auto-upgrades file with the switches set; any other line in it stays. Switched on, it also overrides an
    `APT::Periodic::Enable "0"` of an earlier file (10periodic), which would stop the daily apt job altogether."""
    kept = [line for line in text.splitlines() if line.strip() and not line.strip().startswith(AUTO_UPDATES_KEYS)]
    lines = ['{} "1";'.format(AUTO_UPDATES_KEYS[0]), '{} "{}";'.format(AUTO_UPDATES_KEYS[1], "1" if unattended else "0")]
    if unattended:
        lines.append('{} "1";'.format(AUTO_UPDATES_KEYS[2]))
    return "\n".join(kept + lines) + "\n"


def set_auto_updates(enable):
    log = []
    if enable and not package_installed("unattended-upgrades"):
        apt_update(log)
        apt_install(["unattended-upgrades"], log)
    try:
        current = open(AUTO_UPDATES_CONF, encoding="utf-8").read()
    except FileNotFoundError:
        current = ""
    write_file(AUTO_UPDATES_CONF, auto_updates_config(current, enable))
    log.append("{}: Unattended-Upgrade \"{}\"".format(AUTO_UPDATES_CONF, "1" if enable else "0"))
    if enable:
        run(["/usr/bin/systemctl", "unmask", *AUTO_UPDATES_TIMERS], timeout=60)
        run(["/usr/bin/systemctl", "enable", "--now", *AUTO_UPDATES_TIMERS], timeout=2 * 60)
        log.append("systemctl enable --now " + " ".join(AUTO_UPDATES_TIMERS))
    status = auto_updates_status()
    if enable and not status["enabled"]:
        raise RuntimeError("Still not switched on ({}). Another file in /etc/apt/apt.conf.d may override {}.".format(
            ", ".join(status["problems"]), AUTO_UPDATES_CONF))
    if not enable and "upgrade-off" not in status["problems"]:
        raise RuntimeError("Still switched on: another file in /etc/apt/apt.conf.d sets APT::Periodic::Unattended-Upgrade.")
    log.append("Automatic security updates are {}.".format("on" if enable else "off"))
    return "\n".join(log)


def auto_updates_log():
    lines = read_tail(AUTO_UPDATES_LOG, 128 * 1024).splitlines()
    return "\n".join(lines[-LOG_LINES:])


# ------------------------------------------------------------------ Wake-on-LAN, wake alarm
def read_sys(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        return ""


def ethtool_binary():
    return next((path for path in ETHTOOL_PATHS if os.access(path, os.X_OK)), "")


def parse_ethtool_wol(text):
    """`ethtool <iface>`: the Wake-on modes the card supports and the ones switched on ("g" = magic packet)."""
    supports = re.search(r"^\s*Supports Wake-on:\s*(\S+)", text, re.M)
    current = re.search(r"^\s*Wake-on:\s*(\S+)", text, re.M)
    return (supports.group(1) if supports else ""), (current.group(1) if current else "")


def wol_unit_iface():
    """The interface the boot-time unit switches Wake-on-LAN on for, if the unit is there."""
    match = re.search(r"^ExecStart=\S+ -s (\S+) wol g$", read_sys(WOL_UNIT_FILE), re.M)
    return match.group(1) if match else ""


def ip_json(*args):
    try:
        return json.loads(run(["/usr/sbin/ip" if os.access("/usr/sbin/ip", os.X_OK) else "/sbin/ip", "-j", *args],
                              timeout=30).stdout or "[]")
    except (RuntimeError, ValueError):
        return []


def network_cards():
    """The physical network cards (no loopback, bridges, Docker, VPN or other virtual interfaces)."""
    ethtool = ethtool_binary()
    routes = {route.get("dev") for route in ip_json("route", "show", "default")}
    addresses = {item.get("ifname"): item.get("addr_info") or [] for item in ip_json("-4", "addr", "show")}
    unit_iface = wol_unit_iface()
    unit_on = unit_iface and subprocess.run(["/usr/bin/systemctl", "is-enabled", "--quiet", WOL_UNIT],
                                            timeout=30, check=False).returncode == 0
    cards = []
    for name in sorted(os.listdir(NET_DIR)) if os.path.isdir(NET_DIR) else []:
        base = os.path.join(NET_DIR, name)
        if not IFACE_RE.fullmatch(name) or not os.path.exists(os.path.join(base, "device")):
            continue
        wireless = os.path.exists(os.path.join(base, "wireless")) or os.path.exists(os.path.join(base, "phy80211"))
        supports, current = "", ""
        if ethtool and not wireless:
            result = subprocess.run([ethtool, name], capture_output=True, text=True, timeout=30, check=False,
                                    env={"LC_ALL": "C", "PATH": "/usr/sbin:/usr/bin:/sbin:/bin"})
            supports, current = parse_ethtool_wol(result.stdout)
        speed = read_sys(os.path.join(base, "speed"))
        cards.append({
            "name": name,
            "mac": read_sys(os.path.join(base, "address")),
            "state": read_sys(os.path.join(base, "operstate")),
            "speed": int(speed) if speed.isdigit() else None,
            "wireless": wireless,
            "default": name in routes,
            "addresses": [{"address": info.get("local"), "broadcast": info.get("broadcast", ""), "prefix": info.get("prefixlen")}
                          for info in addresses.get(name, []) if info.get("local")],
            "supported": "g" in supports,
            "enabled": "g" in current,
            "persistent": bool(unit_on) and unit_iface == name,
        })
    return sorted(cards, key=lambda card: (not card["default"], card["wireless"], card["name"]))


def rtc_status():
    alarm = read_sys(RTC_WAKEALARM)
    local_rtc = "LocalRTC=yes" in subprocess.run(["/usr/bin/timedatectl", "show", "--property=LocalRTC"],
                                                 capture_output=True, text=True, timeout=30, check=False).stdout
    return {"supported": os.path.exists(RTC_WAKEALARM), "alarm": int(alarm) if alarm.isdigit() else None,
            "localRtc": local_rtc}


def power_status():
    return {"cards": network_cards(), "ethtool": bool(ethtool_binary()), "rtc": rtc_status()}


def wol_unit_text(ethtool, iface):
    return """[Unit]
Description=Gabo Ubuntu Server Admin - Wake-on-LAN on {iface}
After=network.target

[Service]
Type=oneshot
ExecStart={ethtool} -s {iface} wol g

[Install]
WantedBy=multi-user.target
""".format(ethtool=ethtool, iface=iface)


def network_manager_wol(iface, mode, log):
    """NetworkManager sets Wake-on-LAN itself when a connection comes up, so its connection is told too."""
    if not os.access("/usr/bin/nmcli", os.X_OK) or not unit_active("NetworkManager.service"):
        return
    result = subprocess.run(["/usr/bin/nmcli", "-g", "GENERAL.CONNECTION", "device", "show", iface],
                            capture_output=True, text=True, timeout=30, check=False)
    connection = result.stdout.strip()
    if result.returncode or not connection or connection == "--":
        return
    subprocess.run(["/usr/bin/nmcli", "connection", "modify", connection, "802-3-ethernet.wake-on-lan", mode],
                   capture_output=True, timeout=30, check=False)
    log.append("NetworkManager ({}): 802-3-ethernet.wake-on-lan {}".format(connection, mode))


def set_wol(iface, enable):
    if not IFACE_RE.fullmatch(iface):
        raise ValueError("Invalid network interface.")
    log = []
    if enable and not ethtool_binary():
        apt_update(log)
        apt_install(["ethtool"], log)
    card = next((card for card in network_cards() if card["name"] == iface), None)
    if not card:
        raise ValueError("Unknown network card.")
    ethtool = ethtool_binary()
    if not enable:
        if ethtool and not card["wireless"]:
            subprocess.run([ethtool, "-s", iface, "wol", "d"], capture_output=True, timeout=30, check=False)
        if wol_unit_iface() == iface:
            subprocess.run(["/usr/bin/systemctl", "disable", WOL_UNIT], capture_output=True, timeout=60, check=False)
            os.remove(WOL_UNIT_FILE)
            run(["/usr/bin/systemctl", "daemon-reload"], timeout=60)
        network_manager_wol(iface, "ignore", log)
        log.append("Wake-on-LAN is off on {}.".format(iface))
        return "\n".join(log)
    if card["wireless"]:
        raise ValueError("Wake-on-LAN works only over a cable; {} is a wireless card.".format(iface))
    if not card["supported"]:
        raise ValueError("The network card {} does not support waking by a magic packet.".format(iface))
    run([ethtool, "-s", iface, "wol", "g"], timeout=30)
    log.append("$ ethtool -s {} wol g".format(iface))
    write_file(WOL_UNIT_FILE, wol_unit_text(ethtool, iface))
    run(["/usr/bin/systemctl", "daemon-reload"], timeout=60)
    run(["/usr/bin/systemctl", "enable", WOL_UNIT], timeout=60)
    log.append("{}: switches it on at every boot".format(WOL_UNIT_FILE))
    network_manager_wol(iface, "magic", log)
    if not next(card for card in network_cards() if card["name"] == iface)["enabled"]:
        raise RuntimeError("The card did not accept the setting (ethtool still shows it off).")
    log.append("Wake-on-LAN is on on {} ({}).".format(iface, card["mac"]))
    return "\n".join(log)


def checked_wake_time(text):
    if not text.isdigit():
        raise ValueError("Invalid wake time.")
    wake = int(text)
    now = int(time.time())
    if not now + WAKE_MIN_SECONDS <= wake <= now + WAKE_MAX_SECONDS:
        raise ValueError("The wake time must be between 2 minutes and a year from now.")
    return wake


def shutdown(wake_text=""):
    """Powers off; with a wake time, only after the RTC wake alarm has been set (rtcwake knows a local-time RTC)."""
    output = ""
    if wake_text:
        wake = checked_wake_time(wake_text)
        if not os.path.exists(RTC_WAKEALARM):
            raise ValueError("This machine has no wake alarm (RTC), so it cannot switch itself on.")
        output = run(["/usr/sbin/rtcwake", "-m", "no", "-t", str(wake)], timeout=60).stdout
        if not read_sys(RTC_WAKEALARM).isdigit():
            raise RuntimeError("The wake alarm was not accepted; the server stays on.")
    return output + run(["/usr/bin/systemctl", "poweroff"], timeout=30).stdout


def split_address(local):
    """("0.0.0.0", 22) from "0.0.0.0:22", "[::]:22", "127.0.0.53%lo:53" or "*:80"."""
    host, _, port = local.rpartition(":")
    host = host.strip("[]").split("%")[0]
    return ("*" if host in ("", "*") else host), int(port)


def unit_of_pid(pid, proc="/proc"):
    """The systemd unit a process runs in, from its cgroup path ("" when not in a service)."""
    try:
        with open("{}/{}/cgroup".format(proc, pid), encoding="utf-8") as handle:
            text = handle.read()
    except OSError:
        return ""
    for line in text.splitlines():
        for part in reversed(line.rsplit(":", 1)[-1].split("/")):
            if part.endswith(".service"):
                return part
    return ""


def parse_listening(text, unit_lookup=unit_of_pid):
    """Listening TCP sockets from `ss -H -ltnp`, one entry per port and program, addresses merged."""
    entries = {}
    for line in text.splitlines():
        fields = line.split(None, 5)
        if len(fields) < 4 or not fields[3][-1:].isdigit():
            continue
        try:
            host, port = split_address(fields[3])
        except ValueError:
            continue
        users = re.findall(r'\("([^"]+)",pid=(\d+)', fields[5] if len(fields) > 5 else "")
        process, pid = users[0] if users else ("", "")
        unit = unit_lookup(pid) if pid else ""
        entry = entries.setdefault((port, unit or process), {
            "port": port, "process": process, "pid": int(pid) if pid else None, "unit": unit, "addresses": [],
        })
        if host not in entry["addresses"]:
            entry["addresses"].append(host)
    return sorted(entries.values(), key=lambda item: (item["port"], item["unit"], item["process"]))


def listening_ports():
    return parse_listening(run(["/usr/bin/ss", "-H", "-ltnp"], timeout=30).stdout)


# ------------------------------------------------------------------ Docker
def docker_binary():
    for path in DOCKER_PATHS:
        if os.access(path, os.X_OK):
            return path
    return ""


def parse_labels(text):
    labels = {}
    for item in (text or "").split(","):
        key, sep, value = item.partition("=")
        if sep:
            labels[key.strip()] = value.strip()
    return labels


PUBLISHED_RE = re.compile(r"^(?:(.*):)?(\d+)(?:-(\d+))?->(\d+)(?:-(\d+))?/(\w+)$")


def parse_published(text):
    """Published ports from `docker ps` ("0.0.0.0:8096->8096/tcp, :::8096->8096/tcp, 1900/udp"), one per host port."""
    found = {}
    for item in (text or "").split(","):
        match = PUBLISHED_RE.match(item.strip())
        if not match:
            continue   # exposed but not published
        host, first, last, target, _, proto = match.groups()
        host = (host or "*").strip("[]")
        host = "*" if host in ("", "0.0.0.0", "::") else host
        first, last, target = int(first), int(last or first), int(target)
        for offset, port in enumerate(range(first, min(last, first + 20) + 1)):
            entry = found.setdefault((port, proto), {"port": port, "target": target + offset, "proto": proto, "addresses": []})
            if host not in entry["addresses"]:
                entry["addresses"].append(host)
    return sorted(found.values(), key=lambda entry: (entry["port"], entry["proto"]))


def parse_size(text):
    match = re.match(r"^\s*([\d.]+)\s*([A-Za-z]+)", text or "")
    if not match:
        return 0
    return int(float(match.group(1)) * SIZE_UNITS.get(match.group(2).lower(), 1))


def parse_percent(text):
    try:
        return round(float((text or "").strip().rstrip("%")), 2)
    except ValueError:
        return None


def parse_stats(text):
    """{container id prefix: {cpu, memory, memPercent}} from `docker stats --no-stream --format '{{json .}}'`."""
    stats = {}
    for line in text.splitlines():
        try:
            item = json.loads(line)
        except ValueError:
            continue
        stats[item.get("ID", "")[:12]] = {
            "cpu": parse_percent(item.get("CPUPerc")),
            "memory": parse_size((item.get("MemUsage") or "").split("/")[0]),
            "memPercent": parse_percent(item.get("MemPerc")),
        }
    return stats


def parse_containers(ps_text, stats=None, policies=None):
    stats = stats or {}
    policies = policies or {}
    containers = []
    for line in ps_text.splitlines():
        try:
            item = json.loads(line)
        except ValueError:
            continue
        status = item.get("Status", "")
        exit_code = re.match(r"^Exited \((-?\d+)\)", status)
        health = re.search(r"\((healthy|unhealthy|health: starting)\)", status)
        short_id = item.get("ID", "")[:12]
        labels = parse_labels(item.get("Labels"))
        containers.append({
            "id": short_id,
            "name": item.get("Names", "").split(",")[0],
            "image": item.get("Image", ""),
            "state": item.get("State", ""),
            "status": status,
            "exitCode": int(exit_code.group(1)) if exit_code else None,
            "health": health.group(1).replace("health: ", "") if health else "",
            "project": labels.get("com.docker.compose.project", ""),
            "ports": parse_published(item.get("Ports")),
            "restart": policies.get(short_id, ""),
            "stats": stats.get(short_id),
        })
    return sorted(containers, key=lambda entry: (entry["project"] == "", entry["project"], entry["name"]))


def containers():
    docker = docker_binary()
    if not docker:
        return {"available": False}
    try:
        listing = run([docker, "ps", "-a", "--no-trunc", "--format", "{{json .}}"], timeout=30).stdout
    except (RuntimeError, subprocess.TimeoutExpired) as exc:
        return {"available": True, "running": False, "error": str(exc)[-500:]}
    items = []
    for line in listing.splitlines():
        try:
            items.append(json.loads(line))
        except ValueError:
            continue
    ids = [item.get("ID", "") for item in items if item.get("ID")]
    policies, stats = {}, {}
    if ids:
        try:
            inspect = run([docker, "inspect", "--format", "{{.Id}} {{.HostConfig.RestartPolicy.Name}}", *ids], timeout=30)
            for line in inspect.stdout.splitlines():
                full_id, _, policy = line.partition(" ")
                policies[full_id[:12]] = policy.strip()
        except (RuntimeError, subprocess.TimeoutExpired):
            pass
    if any(item.get("State") == "running" for item in items):
        try:
            stats = parse_stats(run([docker, "stats", "--no-stream", "--no-trunc", "--format", "{{json .}}"], timeout=45).stdout)
        except (RuntimeError, subprocess.TimeoutExpired):
            pass   # the list still shows without CPU and memory
    return {"available": True, "running": True, "containers": parse_containers(listing, stats, policies)}


def known_container(name):
    docker = docker_binary()
    if not docker:
        raise ValueError("Docker is not installed.")
    if not CONTAINER_RE.fullmatch(name):
        raise ValueError("Invalid container name.")
    names = run([docker, "ps", "-a", "--format", "{{.Names}}"], timeout=30).stdout.split()
    if name not in names:
        raise ValueError("Unknown container.")
    return docker, name


def compose_command(docker):
    """`docker compose` (the plugin) or the old docker-compose program, or None."""
    if subprocess.run([docker, "compose", "version"], capture_output=True, timeout=30, check=False).returncode == 0:
        return [docker, "compose"]
    for path in ("/usr/bin/docker-compose", "/usr/local/bin/docker-compose"):
        if os.access(path, os.X_OK):
            return [path]
    return None


def container_labels(docker, name):
    output = run([docker, "inspect", "--format", "{{json .Config.Labels}}", name], timeout=30).stdout
    return json.loads(output or "null") or {}


def update_container(name):
    """Pulls the newer image of a Compose container and recreates it when there was one. The last line says which."""
    docker, name = known_container(name)
    labels = container_labels(docker, name)
    # An image can carry labels too. Compose sets these two only on containers, so on an image they are forged: they
    # would make root run a compose file that the image's author chose.
    image_of = [docker, "inspect", "--format", "{{.Image}}", name]
    image = run(image_of, timeout=30).stdout.strip()
    if any(COMPOSE_LABEL + key in container_labels(docker, image) for key in ("working_dir", "config_files")):
        raise ValueError("The image of this container sets Compose labels itself, so it is not updated here.")
    project = labels.get("com.docker.compose.project", "")
    service = labels.get("com.docker.compose.service", "")
    folder = labels.get(COMPOSE_LABEL + "working_dir", "")
    files = [item for item in labels.get(COMPOSE_LABEL + "config_files", "").split(",") if item]
    if not (project and service and folder):
        raise ValueError("Only containers started with Docker Compose can be updated here.")
    compose = compose_command(docker)
    if not compose:
        raise ValueError("Docker Compose is not installed.")
    command = compose + ["-p", project, "--project-directory", folder]
    for path in files:
        path = os.path.join(folder, path)   # docker-compose v1 may store a relative one
        if not os.path.isfile(path):
            raise ValueError("The Compose file is missing: " + path)
        command += ["-f", path]
    pulled = run(command + ["pull", service], timeout=30 * 60)
    started = run(command + ["up", "-d", service], timeout=10 * 60)
    outcome = NO_NEWER_IMAGE if run(image_of, timeout=30).stdout.strip() == image else "Updated to a newer image."
    return "\n".join(part for part in (pulled.stdout, pulled.stderr, started.stdout, started.stderr, outcome)
                     if part.strip())[-12000:]


def registry_digest(image):
    """The digest the registry has now for an image name. Docker's own API asks for it, so mirrors work and no other
    program (buildx) is needed; nothing is downloaded but the description. None: no answer (offline, private, limit)."""
    if ":" not in image.rsplit("/", 1)[-1]:
        image += ":latest"
    connection = http.client.HTTPConnection("localhost")
    try:
        connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.sock.settimeout(30)
        connection.sock.connect(DOCKER_SOCKET)
        connection.request("GET", "/distribution/{}/json".format(urllib.parse.quote(image, safe="/:")))
        response = connection.getresponse()
        return json.loads(response.read())["Descriptor"]["digest"] if response.status == 200 else None
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
        return None
    finally:
        connection.close()


def image_updates():
    """The Compose containers whose image name leads to a newer image in the registry than the one they run."""
    docker = docker_binary()
    ids = docker and run([docker, "ps", "-aq", "--filter", "label=com.docker.compose.project"], timeout=30).stdout.split()
    if not ids:
        return {"newer": [], "unknown": []}
    rows = run([docker, "inspect", "--format", "{{.Name}}\t{{.Config.Image}}\t{{.Image}}", *ids], timeout=30).stdout
    items = [line.lstrip("/").split("\t") for line in rows.splitlines()]
    # a missing image is an error for docker, but it still prints the others
    listing = subprocess.run([docker, "image", "inspect", "--format", "{{.Id}}\t{{json .RepoDigests}}", *{item[2] for item in items}],
                             capture_output=True, text=True, timeout=30, check=False).stdout
    present = {}
    for line in listing.splitlines():
        image_id, _, digests = line.partition("\t")
        present[image_id] = {digest.rpartition("@")[2] for digest in json.loads(digests) or []}
    # not the ones built here (no digest) or fixed to one image (name@sha256:…)
    items = [item for item in items if present.get(item[2]) and "sha256:" not in item[1]]
    names = sorted({item[1] for item in items})
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        latest = dict(zip(names, pool.map(registry_digest, names)))
    return {"newer": sorted(name for name, image, image_id in items if latest[image] and latest[image] not in present[image_id]),
            "unknown": sorted(name for name, image, _ in items if not latest[image])}


# ------------------------------------------------------------------ cleanup: what updates and uninstalls leave behind
KERNEL_PACKAGE = re.compile(r"^linux-image-(?:unsigned-)?\d")


def unused_images(docker):
    """Images without a name (an update took it over) that no container uses; what `docker image prune` removes."""
    ids = run([docker, "ps", "-aq"], timeout=30).stdout.split()
    used = set(run([docker, "inspect", "--format", "{{.Image}}", *ids], timeout=30).stdout.split()) if ids else set()
    listing = run([docker, "image", "ls", "--no-trunc", "--filter", "dangling=true", "--format", "{{.ID}}\t{{.Repository}}\t{{.Size}}"],
                  timeout=60).stdout
    images = {}
    for line in listing.splitlines():
        image_id, name, size = line.split("\t")
        if image_id not in used:
            images[image_id] = {"name": image_id.split(":")[-1][:12] if name == "<none>" else name, "size": parse_size(size)}
    return list(images.values())


def unused_packages():
    """What `apt autoremove` would remove. Old kernels may go, the running one and the base system may not."""
    names = parse_simulated_removal(run([APT_GET, "-s", "-o", "Debug::NoLocking=1", "autoremove"], timeout=120).stdout)
    running = os.uname().release
    blocked = [name for name in blocked_removals(names, package_priorities(names))
               if not KERNEL_PACKAGE.match(name) or name.endswith(running)]
    size = 0
    if names:
        sizes = run(["/usr/bin/dpkg-query", "-W", "-f", "${Installed-Size}\n", *names], timeout=30).stdout
        size = sum(int(line) * 1024 for line in sizes.split() if line.isdigit())
    return {"packages": names, "packagesSize": size, "blocked": blocked}


def cleanup_preview():
    docker = docker_binary()
    try:
        images = unused_images(docker) if docker else []
    except RuntimeError:   # Docker is stopped: the packages can still go
        images = []
    return {"images": images, **unused_packages()}


def cleanup():
    preview = cleanup_preview()
    log = []
    if preview["images"]:
        log.append(run([docker_binary(), "image", "prune", "-f"], timeout=30 * 60).stdout)
    if preview["packages"] and not preview["blocked"]:
        log.append(run([APT_GET, "autoremove", "-y"], timeout=60 * 60).stdout)
    return "\n".join(log)[-12000:]


def container_logs(name):
    """The last lines of a container's output; Docker writes the container's stderr to its own stderr, so both are merged."""
    docker, name = known_container(name)
    result = subprocess.run(
        [docker, "logs", "--tail", str(LOG_LINES), "--timestamps", name],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
        timeout=60, check=False,
    )
    if result.returncode:
        raise RuntimeError(result.stdout.strip()[-3000:] or "docker logs failed.")
    return result.stdout[-80000:]


# ------------------------------------------------------------------ recommended programs
# What each program of the catalog is and how it is installed. The web page only sends an id; everything that runs
# as root comes from here. Docker programs get a folder under APPS_DIR with their compose.yaml and their data.
APPS_DIR = "/srv/gabo-apps"
APP_ID_RE = re.compile(r"^[a-z0-9-]{1,40}$")
LAN_NETS = ("192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12")
MEDIA_DIR = "/srv/media"
SHARE_DIR = "/srv/share"
SAMBA_MARK_BEGIN = "# BEGIN gabo-server-admin share"
SAMBA_MARK_END = "# END gabo-server-admin share"
RESOLVED_DROPIN = "/etc/systemd/resolved.conf.d/gabo-adguardhome.conf"
TAILSCALE_KEYRING = "/usr/share/keyrings/tailscale-archive-keyring.gpg"
TAILSCALE_LIST = "/etc/apt/sources.list.d/tailscale.list"
TAILSCALE_DNS_ADMIN = "https://login.tailscale.com/admin/dns"   # where HTTPS certificates are switched on
PANEL_ENV = "/etc/gabo-server-admin.env"

APPS = {
    "jellyfin": {
        "kind": "docker", "container": "jellyfin", "dirs": ["config", "cache"], "media": True,
        "ports": [(8096, 8096, "tcp")],
        "compose": """services:
  jellyfin:
    image: jellyfin/jellyfin:latest
    container_name: jellyfin
    restart: unless-stopped
    ports:
{ports}
    volumes:
      - ./config:/config
      - ./cache:/cache
      - {media}:/media
""",
    },
    "syncthing": {
        "kind": "docker", "container": "syncthing", "dirs": ["data"], "owned": True,
        "ports": [(8384, 8384, "tcp"), (22000, 22000, "tcp"), (22000, 22000, "udp"), (21027, 21027, "udp")],
        "compose": """services:
  syncthing:
    image: syncthing/syncthing:latest
    container_name: syncthing
    hostname: {hostname}
    restart: unless-stopped
    environment:
      - PUID={uid}
      - PGID={gid}
    ports:
{ports}
    volumes:
      - ./data:/var/syncthing
""",
    },
    "uptime-kuma": {
        "kind": "docker", "container": "uptime-kuma", "dirs": ["data"], "ports": [(3001, 3001, "tcp")],
        "compose": """services:
  uptime-kuma:
    image: louislam/uptime-kuma:1
    container_name: uptime-kuma
    restart: unless-stopped
    ports:
{ports}
    volumes:
      - ./data:/app/data
""",
    },
    "vaultwarden": {
        "kind": "docker", "container": "vaultwarden", "dirs": ["data"], "ports": [(8222, 80, "tcp")],
        "compose": """services:
  vaultwarden:
    image: vaultwarden/server:latest
    container_name: vaultwarden
    restart: unless-stopped
    ports:
{ports}
    volumes:
      - ./data:/data
""",
    },
    "adguardhome": {
        "kind": "docker", "container": "adguardhome", "dirs": ["work", "conf"], "dns": True,
        # 3000: its setup, and the admin page if that port is chosen there; 8053: the admin page on the setup's default, 80
        "ports": [(53, 53, "tcp"), (53, 53, "udp"), (3000, 3000, "tcp"), (8053, 80, "tcp")],
        "compose": """services:
  adguardhome:
    image: adguard/adguardhome:latest
    container_name: adguardhome
    restart: unless-stopped
    ports:
{ports}
    volumes:
      - ./work:/opt/adguardhome/work
      - ./conf:/opt/adguardhome/conf
""",
    },
    "samba": {"kind": "apt", "packages": ["samba"], "service": "smbd.service", "password": True,
              "lan_ports": [("139", "tcp"), ("445", "tcp"), ("137", "udp"), ("138", "udp")]},
    "fail2ban": {"kind": "apt", "packages": ["fail2ban"], "service": "fail2ban.service"},
    "tailscale": {"kind": "apt", "packages": ["tailscale"], "service": "tailscaled.service", "repo": "tailscale"},
}


def app_definition(app_id):
    if not APP_ID_RE.fullmatch(app_id) or app_id not in APPS:
        raise ValueError("Unknown program.")
    return APPS[app_id]


def main_user():
    """The server's first regular user (the one the installer was likely run by)."""
    import pwd
    users = sorted(
        (entry for entry in pwd.getpwall()
         if 1000 <= entry.pw_uid < 60000 and not entry.pw_shell.endswith(("nologin", "false"))),
        key=lambda entry: entry.pw_uid,
    )
    if not users:
        raise ValueError("No regular user account was found on the server.")
    return users[0]


def package_installed(name):
    result = subprocess.run(["/usr/bin/dpkg-query", "-W", "-f", "${Status}", name],
                            capture_output=True, text=True, timeout=30, check=False)
    return result.returncode == 0 and result.stdout.endswith(" installed")


def unit_active(unit):
    return subprocess.run(["/usr/bin/systemctl", "is-active", "--quiet", unit], timeout=30, check=False).returncode == 0


def apt_install(packages, log):
    log.append("$ apt-get install " + " ".join(packages))
    output = run(["/usr/bin/apt-get", "-o", "Dpkg::Options::=--force-confold", "install", "-y", *packages], timeout=60 * 60)
    log.append(output.stdout[-4000:])


def ensure_docker(log):
    """Docker and Compose from the Ubuntu repositories, unless they are already there (from any source)."""
    docker = docker_binary()
    if docker and compose_command(docker):
        return docker
    apt_update(log)
    if not docker:
        apt_install(["docker.io"], log)
    docker = docker_binary()
    if not docker:
        raise RuntimeError("Docker could not be installed.")
    if not compose_command(docker):
        try:
            apt_install(["docker-compose-v2"], log)
        except RuntimeError:
            apt_install(["docker-compose"], log)
    run(["/usr/bin/systemctl", "enable", "--now", "docker.service"], timeout=5 * 60)
    return docker


def firewall_lan(app_id, ports, open_them):
    """Opens (or closes) ports for the home network in ufw or firewalld, when one of them is active."""
    if not ports:
        return
    if os.access("/usr/sbin/ufw", os.X_OK) and "Status: active" in run(["/usr/sbin/ufw", "status"], timeout=30).stdout:
        for net in LAN_NETS:
            for port, proto in ports:
                rule = ["allow", "from", net, "to", "any", "port", port, "proto", proto]
                if open_them:
                    run(["/usr/sbin/ufw", *rule, "comment", "gabo-app " + app_id], timeout=30)
                else:
                    subprocess.run(["/usr/sbin/ufw", "delete", *rule], capture_output=True, timeout=30, check=False)
    elif os.access("/usr/bin/firewall-cmd", os.X_OK) and unit_active("firewalld.service"):
        for net in LAN_NETS:
            for port, proto in ports:
                rule = "rule family=ipv4 source address={} port port={} protocol={} accept".format(net, port, proto)
                flag = "--add-rich-rule=" if open_them else "--remove-rich-rule="
                subprocess.run(["/usr/bin/firewall-cmd", "--permanent", flag + rule], capture_output=True, timeout=30, check=False)
        subprocess.run(["/usr/bin/firewall-cmd", "--reload"], capture_output=True, timeout=60, check=False)


def write_file(path, text, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temporary = path + ".tmp"
    with open(temporary, "w", encoding="utf-8") as handle:
        handle.write(text)
    os.chmod(temporary, mode)
    os.replace(temporary, path)


# ------------------------------------------------------------------ where the Docker programs can be reached
# Docker opens published ports past ufw, so a port on every address would be open to the internet on a server with a
# public address. The programs listen only on the home network address, the Tailscale address and 127.0.0.1 (for
# `tailscale serve` and the panel's own checks).
NONLOCAL_BIND = "/proc/sys/net/ipv4/ip_nonlocal_bind"
NONLOCAL_BIND_CONF = "/etc/sysctl.d/60-gabo-server-admin.conf"
PUBLISHED_LINE_RE = re.compile(r'^[ \t]*- "(?:(\d{1,3}(?:\.\d{1,3}){3}):)?(\d+):(\d+)(?:/(\w+))?"[ \t]*(?:\n|\Z)', re.M)


def is_lan(address):
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return ip.version == 4 and any(ip in ipaddress.ip_network(net) for net in LAN_NETS)


def lan_addresses():
    """The home network IPv4 addresses of the cards with a default route; none on a server with only a public one."""
    devices = {route.get("dev") for route in ip_json("route", "show", "default")}
    found = []
    for item in ip_json("-4", "addr", "show"):
        if item.get("ifname") not in devices:
            continue
        for info in item.get("addr_info") or []:
            address = info.get("local", "")
            if is_lan(address) and address not in found:
                found.append(address)
    return found


def tailscale_address():
    if not os.access("/usr/bin/tailscale", os.X_OK):
        return ""
    state = tailscale_state()
    if state.get("state") != "Running":
        return ""
    return next((ip for ip in state.get("ips") or [] if "." in ip), "")


def app_binds():
    tailscale = tailscale_address()
    return lan_addresses() + ([tailscale] if tailscale else []) + ["127.0.0.1"]


def compose_ports(ports, binds):
    """The lines of a compose `ports:` list: every port on every address."""
    return "\n".join('      - "{}:{}:{}{}"'.format(address, host, inside, "/udp" if proto == "udp" else "")
                     for address in binds for host, inside, proto in ports)


def rebind_compose(text, ports, binds):
    """compose.yaml with the program's own ports on the given addresses. Everything else in it stays, because the user
    may have edited it: other ports with an address too, only those on every address are moved."""
    own = {(str(inside), proto) for _, inside, proto in ports}
    done = set()

    def replace(match):
        address, host, inside, proto = match.group(1), match.group(2), match.group(3), match.group(4) or "tcp"
        if address and (inside, proto) not in own:
            return match.group(0)
        if (host, inside, proto) in done:
            return ""
        done.add((host, inside, proto))
        return compose_ports([(host, inside, proto)], binds) + "\n"

    return PUBLISHED_LINE_RE.sub(replace, text)


def bound_addresses(compose_text):
    """The addresses a compose.yaml publishes ports on; "*" for a port on every address (installed before 0.16)."""
    found = []
    for match in PUBLISHED_LINE_RE.finditer(compose_text):
        address = match.group(1) or "*"
        if address not in found:
            found.append(address)
    return found


def needs_rebind(bound, wanted):
    """An address that is gone does no harm (see allow_nonlocal_bind); a missing one or "every address" does."""
    return "*" in bound or not set(wanted) <= set(bound)


def reach_text(binds):
    outside = [address for address in binds if address != "127.0.0.1"]
    text = "Reachable at: {} and on the server itself; not from the internet.".format(", ".join(outside) or "-")
    if not any(is_lan(address) for address in binds):
        text += " No home network address was found, so from other machines only through Tailscale."
    return text


def allow_nonlocal_bind(log):
    """At boot Docker may start the programs before the network or Tailscale has its address: with this the ports
    can be opened on it anyway, and they work as soon as the address is there."""
    if not os.path.exists(NONLOCAL_BIND_CONF):
        write_file(NONLOCAL_BIND_CONF, "# Gabo Ubuntu Server Admin: Docker programs listen on the home network and "
                   "Tailscale addresses,\n# which may come up after Docker at boot\nnet.ipv4.ip_nonlocal_bind = 1\n")
        log.append("{}: net.ipv4.ip_nonlocal_bind = 1".format(NONLOCAL_BIND_CONF))
    if read_sys(NONLOCAL_BIND) != "1":
        with open(NONLOCAL_BIND, "w", encoding="utf-8") as handle:
            handle.write("1")


def app_compose(docker, app_id, app, binds, rebind=False):
    """Writes the program's folder and compose.yaml; returns the folder and the `docker compose` command for it.
    rebind: only the ports change in the existing file. An install writes a new one and keeps an edited old one."""
    folder = os.path.join(APPS_DIR, app_id)
    os.makedirs(folder, exist_ok=True)
    os.chmod(APPS_DIR, 0o755)
    # programs write their databases and keys readable for everyone (Vaultwarden): keep other accounts out here
    os.chmod(folder, 0o755 if app.get("owned") else 0o700)
    values = {"media": MEDIA_DIR, "hostname": os.uname().nodename, "uid": 0, "gid": 0,
              "ports": compose_ports(app.get("ports", []), binds)}
    if app.get("owned"):
        user = main_user()
        values.update(uid=user.pw_uid, gid=user.pw_gid)
    for name in app.get("dirs", []):
        path = os.path.join(folder, name)
        os.makedirs(path, exist_ok=True)
        if app.get("owned"):
            os.chown(path, values["uid"], values["gid"])
            os.chmod(path, 0o700)
    if app.get("media"):
        os.makedirs(MEDIA_DIR, exist_ok=True)
    compose_file = os.path.join(folder, "compose.yaml")
    text, current = app["compose"].format(**values), ""
    if os.path.isfile(compose_file):
        with open(compose_file, encoding="utf-8") as handle:
            current = rebind_compose(handle.read(), app.get("ports", []), binds)
    if current and rebind:
        text = current
    elif current and current != text:
        os.replace(compose_file, compose_file + time.strftime(".bak-%Y%m%d-%H%M%S"))
    write_file(compose_file, text)
    return folder, compose_command(docker) + ["-p", app_id, "--project-directory", folder, "-f", compose_file]


# ------------------------------------------------------------------ per-program steps
def fail2ban_setup(log):
    """On Ubuntu 22.04 the sshd jail reads /var/log/auth.log; without that file (no rsyslog) fail2ban does not start.
    Then it reads the systemd journal instead, as it does by default on 24.04. The file stays on removal, like apt's."""
    if os.path.exists(AUTH_LOG) or os.path.exists(FAIL2BAN_JAIL):
        return
    apt_install(["python3-systemd"], log)
    write_file(FAIL2BAN_JAIL, "# Gabo Ubuntu Server Admin: there is no " + AUTH_LOG + ", so read the journal\n"
               "[sshd]\nbackend = systemd\n")
    log.append("{} written; fail2ban reads the systemd journal.".format(FAIL2BAN_JAIL))
    run(["/usr/bin/systemctl", "restart", "fail2ban.service"], timeout=120)


def replace_samba_share(config, block):
    """smb.conf with our share as `block`, in place of an earlier one; everything around it stays."""
    before, begin, rest = config.partition(SAMBA_MARK_BEGIN)
    after = rest.partition(SAMBA_MARK_END)[2] if begin else ""
    return before.rstrip("\n") + "\n\n" + block + "\n" + ("\n" + after.lstrip("\n") if after.strip() else "")


def samba_setup(password, log):
    if len(password) < 8:
        raise ValueError("The share password must be at least 8 characters.")
    if len(password) > 128 or re.search(r"[\x00-\x1f\x7f]", password):   # smbpasswd reads it line by line
        raise ValueError("The share password must not contain line breaks or control characters.")
    user = main_user()
    os.makedirs(SHARE_DIR, exist_ok=True)
    os.chown(SHARE_DIR, user.pw_uid, user.pw_gid)
    os.chmod(SHARE_DIR, 0o2775)
    block = "\n".join([
        SAMBA_MARK_BEGIN,
        "[share]",
        "   comment = Gabo home server share",
        "   path = " + SHARE_DIR,
        "   read only = no",
        "   browseable = yes",
        "   valid users = " + user.pw_name,
        # the firewall rules help only when a firewall is on; 100.64.0.0/10 and fd7a:…: Tailscale
        "   hosts allow = 127.0.0.1 ::1 " + " ".join(LAN_NETS) + " 100.64.0.0/10 fd7a:115c:a1e0::/48 fe80::/10",
        "   force user = " + user.pw_name,
        "   create mask = 0664",
        "   directory mask = 2775",
        SAMBA_MARK_END,
    ])
    with open("/etc/samba/smb.conf", encoding="utf-8") as handle:
        config = handle.read()
    write_file("/etc/samba/smb.conf", replace_samba_share(config, block))
    subprocess.run(["/usr/bin/smbpasswd", "-a", "-s", user.pw_name], input=password + "\n" + password + "\n",
                   capture_output=True, text=True, timeout=60, check=True)
    run(["/usr/bin/smbpasswd", "-e", user.pw_name], timeout=60)
    run(["/usr/bin/systemctl", "restart", "smbd.service"], timeout=120)
    log.append("Share: \\\\{}\\share  (user: {})".format(os.uname().nodename, user.pw_name))


def tailscale_repository(log):
    import urllib.request
    codename, system = "", ""
    with open("/etc/os-release", encoding="utf-8") as handle:
        for line in handle:
            if line.startswith("VERSION_CODENAME="):
                codename = line.split("=", 1)[1].strip().strip('"')
            elif line.startswith("ID="):
                system = line.split("=", 1)[1].strip().strip('"')
    if not re.fullmatch(r"[a-z]+", codename):
        raise RuntimeError("Unknown Ubuntu release.")
    base = "https://pkgs.tailscale.com/stable/{}/{}".format("debian" if system == "debian" else "ubuntu", codename)
    with urllib.request.urlopen(base + ".noarmor.gpg", timeout=60) as response:
        key = response.read(1 << 20)
    with open(TAILSCALE_KEYRING, "wb") as handle:
        handle.write(key)
    os.chmod(TAILSCALE_KEYRING, 0o644)
    with urllib.request.urlopen(base + ".tailscale-keyring.list", timeout=60) as response:
        listing = response.read(1 << 16).decode("utf-8")
    if "pkgs.tailscale.com" not in listing:
        raise RuntimeError("Unexpected Tailscale repository description.")
    write_file(TAILSCALE_LIST, listing)
    log.append("Tailscale repository added: " + base)


def on_host_network(app_id):
    """AdGuard Home set up before 0.18 runs on the host network, with ports chosen in its setup: it stays so."""
    folder = os.path.join(APPS_DIR, app_id)
    try:
        with open(os.path.join(folder, "compose.yaml"), encoding="utf-8") as handle:
            return "network_mode: host" in handle.read() and os.path.isfile(os.path.join(folder, "conf", "AdGuardHome.yaml"))
    except OSError:
        return False


def dns_stub_listener(enable):
    """On the host network AdGuard Home needs port 53 of every address, where Ubuntu's own resolver listens by default.
    Newer installations take it only on the server's own addresses, beside the resolver (127.0.0.53)."""
    if enable:
        if not os.path.exists(RESOLVED_DROPIN):
            return   # never switched off
        os.remove(RESOLVED_DROPIN)
        target = "../run/systemd/resolve/stub-resolv.conf"
    else:
        if not unit_active("systemd-resolved.service"):
            return   # something else manages /etc/resolv.conf: leave it
        write_file(RESOLVED_DROPIN, "[Resolve]\nDNSStubListener=no\n")
        target = "/run/systemd/resolve/resolv.conf"
    if os.path.islink("/etc/resolv.conf") or not os.path.exists("/etc/resolv.conf"):
        if os.path.lexists("/etc/resolv.conf"):
            os.remove("/etc/resolv.conf")
        os.symlink(target, "/etc/resolv.conf")
    run(["/usr/bin/systemctl", "restart", "systemd-resolved.service"], timeout=120)


def install_app(app_id, options, keep_compose=False):
    app = app_definition(app_id)
    log = []
    if app["kind"] == "apt":
        if app.get("repo") == "tailscale":
            tailscale_repository(log)
        apt_update(log)
        apt_install(app["packages"], log)
        if app.get("password"):
            samba_setup(str(options.get("password", "")), log)
        if app_id == "fail2ban":
            fail2ban_setup(log)
        if app.get("service"):   # the package does not always start it (seen with fail2ban on Ubuntu 22.04)
            run(["/usr/bin/systemctl", "enable", "--now", app["service"]], timeout=2 * 60)
        firewall_lan(app_id, app.get("lan_ports"), True)
        return "\n".join(log)[-12000:]
    if not keep_compose:   # a restore has removed the old container already
        refuse_second_install(app_id)
    docker = ensure_docker(log)
    binds = []
    if app.get("ports"):
        allow_nonlocal_bind(log)
        binds = app_binds()
    host_network = bool(app.get("dns")) and on_host_network(app_id)
    folder, command = app_compose(docker, app_id, app, binds, rebind=host_network or keep_compose)
    log.append("$ docker compose pull")
    pulled = run(command + ["pull"], timeout=30 * 60)
    log.append((pulled.stdout + pulled.stderr)[-3000:])
    log.append("$ docker compose up -d")
    try:
        if host_network:
            dns_stub_listener(False)
        started = run(command + ["up", "-d"], timeout=10 * 60)
    except (RuntimeError, OSError, subprocess.SubprocessError):
        if host_network:
            dns_stub_listener(True)
        raise
    log.append((started.stdout + started.stderr)[-3000:])
    log.append("Folder: " + folder)
    if binds and not host_network:
        log.append(reach_text(binds))
    return "\n".join(log)[-12000:]


def rebind_app(app_id):
    """Publishes a Docker program's ports again on the current addresses (the home network address changed, Tailscale
    came later, or it was installed before 0.16 on every address). Neither the image nor the data change."""
    app = app_definition(app_id)
    if app["kind"] != "docker" or not app.get("ports"):
        raise ValueError("This program has no ports to move.")
    docker = docker_binary()
    if not docker or not compose_command(docker) or not os.path.isfile(os.path.join(APPS_DIR, app_id, "compose.yaml")):
        raise ValueError("The program is not installed here.")
    log = []
    allow_nonlocal_bind(log)
    binds = app_binds()
    _, command = app_compose(docker, app_id, app, binds, rebind=True)
    log.append("$ docker compose up -d")
    started = run(command + ["up", "-d"], timeout=10 * 60)
    log.append((started.stdout + started.stderr)[-3000:])
    log.append(reach_text(binds))
    return "\n".join(log)[-12000:]


def remove_app(app_id):
    """Removes the program; its settings and data stay (apt keeps the config files, Docker programs keep their folder)."""
    app = app_definition(app_id)
    if app["kind"] == "apt":
        firewall_lan(app_id, app.get("lan_ports"), False)
        return run(["/usr/bin/apt-get", "remove", "-y", *app["packages"]], timeout=30 * 60).stdout[-12000:]
    docker = docker_binary()
    folder = os.path.join(APPS_DIR, app_id)
    compose_file = os.path.join(folder, "compose.yaml")
    if not os.path.isfile(compose_file):   # a container of the same name may be the user's own
        raise ValueError("The program is not installed from here.")
    output = ""
    if docker and compose_command(docker):
        result = run(compose_command(docker) + ["-p", app_id, "--project-directory", folder, "-f", compose_file, "down"],
                     timeout=10 * 60)
        output = result.stdout + result.stderr
    elif docker:
        output = run([docker, "rm", "-f", app["container"]], timeout=5 * 60).stdout
    if app.get("dns"):
        dns_stub_listener(True)
    return (output + "\nThe data stays in " + folder)[-12000:]


def program_pattern(app_id):
    return "adguard-?home" if app_id == "adguardhome" else app_id


def own_container(app_id, containers_by_name):
    """Installed from here: the container has our name and there is a compose.yaml of ours."""
    return APPS[app_id]["container"] in containers_by_name and os.path.isfile(os.path.join(APPS_DIR, app_id, "compose.yaml"))


def installed_elsewhere(app_id, containers_by_name, units):
    """The same program installed another way: {"kind": "service" | "container", "name", "running"}, or None.
    containers_by_name: {name: (state, image)}, units: {unit: running}.
    shortcut: a program started by hand or by a user's own systemd is not seen; add its process name if that matters."""
    pattern = program_pattern(app_id)
    unit_re = re.compile(r"(snap\.)?{}([.@].+)?\.service".format(pattern), re.I)
    image_re = re.compile(r"(.+/)?{}(/server)?".format(pattern), re.I)
    found = [("service", unit, runs) for unit, runs in units.items() if unit_re.fullmatch(unit)]
    for name, (state, image) in containers_by_name.items():
        repository = re.sub(r":[^:/]*$", "", image.split("@")[0])
        if name == APPS[app_id]["container"] or image_re.fullmatch(repository):
            found.append(("container", name, state == "running"))
    if not found:
        return None
    kind, name, running = max(found, key=lambda item: item[2])   # a running one first
    return {"kind": kind, "name": name, "running": running}


def service_units():
    """{unit: running} of every service that can be started: also the stopped ones and the instances of templates."""
    units = {}
    files = run(["/usr/bin/systemctl", "list-unit-files", "--type=service", "--no-pager", "--no-legend"]).stdout
    for line in files.splitlines():
        fields = line.split()
        if len(fields) > 1 and "@." not in fields[0] and not fields[1].startswith("masked"):
            units[fields[0]] = False
    loaded = run(["/usr/bin/systemctl", "list-units", "--type=service", "--all", "--plain", "--no-pager", "--no-legend"]).stdout
    for line in loaded.splitlines():
        fields = line.lstrip("●*× ").split()
        if len(fields) > 2 and fields[1] == "loaded":
            units[fields[0]] = fields[2] == "active"
    return units


def docker_containers(docker):
    """{name: (state, image)}; an error when Docker is stopped."""
    listing = run([docker, "ps", "-a", "--format", "{{.Names}}\t{{.State}}\t{{.Image}}"], timeout=30).stdout
    found = {}
    for line in listing.splitlines():
        name, state, image = (line.split("\t") + ["", ""])[:3]
        found[name] = (state, image)
    return found


def refuse_second_install(app_id):
    """The same program twice would fight for its ports, and a container of the user's own must not be replaced."""
    docker = docker_binary()
    try:
        found = docker_containers(docker) if docker else {}
    except (RuntimeError, subprocess.TimeoutExpired):
        found = {}
    if own_container(app_id, found):
        return
    other = installed_elsewhere(app_id, found, service_units())
    if other:
        raise ValueError("It is already installed on this server, not from here: {} ({}).".format(other["name"], other["kind"]))


def apps_status():
    docker = docker_binary()
    docker_runs = False
    containers_by_name = {}
    units = service_units()
    if docker:
        try:
            containers_by_name = docker_containers(docker)
            docker_runs = True
        except (RuntimeError, subprocess.TimeoutExpired):
            pass
    status = {}
    wanted = None   # the addresses the Docker programs should listen on, looked up once when needed
    for app_id, app in APPS.items():
        if app["kind"] == "apt":
            installed = package_installed(app["packages"][0])
            entry = {"installed": installed, "running": installed and unit_active(app["service"]), "service": app["service"]}
        else:
            own = own_container(app_id, containers_by_name)
            state = containers_by_name[app["container"]][0] if own else ""
            entry = {"installed": bool(state), "running": state == "running", "folder": os.path.join(APPS_DIR, app_id)}
            other = None if own else installed_elsewhere(app_id, containers_by_name, units)
            if other:
                entry = {"installed": True, "running": other["running"], "external": {"kind": other["kind"], "name": other["name"]}}
            elif docker and not docker_runs:   # its containers cannot be seen now, which does not mean "not installed"
                entry["unknown"] = True
            if state:
                try:
                    with open(os.path.join(APPS_DIR, app_id, "compose.yaml"), encoding="utf-8") as handle:
                        bound = bound_addresses(handle.read())
                except OSError:
                    bound = None
                entry["managed"] = True
                if bound:   # empty on the host network
                    if wanted is None:
                        wanted = app_binds()
                    entry["binds"] = [address for address in bound if address != "127.0.0.1"]
                    entry["rebind"] = needs_rebind(bound, wanted)
        status[app_id] = entry
    status["docker"] = {"installed": bool(docker), "running": docker_runs}
    if status["samba"]["installed"]:
        try:
            status["samba"]["share"] = "\\\\{}\\share".format(os.uname().nodename)
            status["samba"]["user"] = main_user().pw_name
        except ValueError:
            pass
    if status["tailscale"]["installed"]:
        status["tailscale"].update(tailscale_state())
    return status


def tailscale_state():
    result = subprocess.run(["/usr/bin/tailscale", "status", "--json"], capture_output=True, text=True, timeout=30, check=False)
    try:
        data = json.loads(result.stdout or "{}")
    except ValueError:
        return {"state": "unknown"}
    me = data.get("Self") or {}
    state = {
        "state": data.get("BackendState", "unknown"),
        "authUrl": data.get("AuthURL", ""),
        "ips": me.get("TailscaleIPs") or [],
        "dnsName": (me.get("DNSName") or "").rstrip("."),
        "certDomains": bool(data.get("CertDomains")),   # HTTPS certificates are allowed in the tailnet
    }
    if state["state"] == "Running":
        state["https"] = serve_https(serve_status(), panel_port())
        state["httpsUrl"] = "https://" + state["dnsName"] if state["https"] == "on" and state["dnsName"] else ""
    return state


# ------------------------------------------------------------------ HTTPS through Tailscale (tailscale serve)
def panel_port():
    """The port the panel listens on, from its settings file (only root can read it)."""
    try:
        with open(PANEL_ENV, encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("GSA_PORT="):
                    port = int(line.split("=", 1)[1].strip().strip("'\""))
                    if 1 <= port <= 65535:
                        return port
    except (OSError, ValueError):
        pass
    return 28100


def serve_status():
    """`tailscale serve status --json`: {"TCP": {"443": {"HTTPS": true}}, "Web": {"name:443": {"Handlers": {"/": {"Proxy":
    "http://127.0.0.1:28100"}}}}}; {} when nothing is served."""
    result = subprocess.run(["/usr/bin/tailscale", "serve", "status", "--json"], capture_output=True, text=True,
                            timeout=30, check=False)
    try:
        value = json.loads(result.stdout or "{}")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def serve_target(status):
    """Where https://<name>/ (port 443) is passed on to, or "" when nothing is served there."""
    for host, site in (status.get("Web") or {}).items():
        if host.endswith(":443"):
            handler = ((site or {}).get("Handlers") or {}).get("/") or {}
            return handler.get("Proxy") or handler.get("Path") or handler.get("Text") or "?"
    if "443" in (status.get("TCP") or {}):
        return "?"   # a TCP forward, not a web page
    return ""


def serve_https(status, port):
    """"on": port 443 passes on to the panel; "off": nothing on 443; "other": something else is there."""
    target = serve_target(status)
    if not target:
        return "off"
    return "on" if re.fullmatch(r"https?://(127\.0\.0\.1|localhost):{}/?".format(port), target) else "other"


def tailscale_https(action):
    """Turns HTTPS for the panel on or off. Returns {"ok": True, "url"} or {"ok": False, "problem", …}."""
    state = tailscale_state()
    if state["state"] != "Running":
        return {"ok": False, "problem": "not-connected"}
    port = panel_port()
    current = serve_https(serve_status(), port)
    if action == "disable":
        if current == "on":
            run(["/usr/bin/tailscale", "serve", "--https=443", "off"], timeout=60)
        return {"ok": True}
    if current == "other":
        return {"ok": False, "problem": "busy", "detail": serve_target(serve_status())}
    if current == "on":
        return {"ok": True, "url": "https://" + state["dnsName"]}
    if not state["certDomains"]:
        return {"ok": False, "problem": "https-off", "adminUrl": TAILSCALE_DNS_ADMIN}
    try:
        result = subprocess.run(["/usr/bin/tailscale", "serve", "--bg", "--https=443", "http://127.0.0.1:{}".format(port)],
                                capture_output=True, text=True, timeout=60, check=False, stdin=subprocess.DEVNULL)
        output, code = result.stdout + result.stderr, result.returncode
    except subprocess.TimeoutExpired as exc:   # it waits when Tailscale wants a consent in the browser first
        output = "".join(part.decode("utf-8", "replace") if isinstance(part, bytes) else part
                         for part in (exc.stdout or "", exc.stderr or ""))
        code = -1
    if serve_https(serve_status(), port) == "on":
        return {"ok": True, "url": "https://" + state["dnsName"]}
    consent = re.search(r"https://login\.tailscale\.com/\S+", output)
    if consent:
        return {"ok": False, "problem": "consent", "consentUrl": consent.group(0)}
    return {"ok": False, "problem": "failed", "detail": (output.strip() or "exit {}".format(code))[-1500:]}


def tailscale_https_move(old_port):
    """After the panel's port changed: HTTPS that passed on to the old port now goes to the new one."""
    if not os.access("/usr/bin/tailscale", os.X_OK) or tailscale_state().get("state") != "Running":
        return {"moved": False}
    port = panel_port()
    if old_port == port or serve_https(serve_status(), old_port) != "on":
        return {"moved": False}
    run(["/usr/bin/tailscale", "serve", "--bg", "--https=443", "http://127.0.0.1:{}".format(port)], timeout=60)
    return {"moved": True}


def tailscale_login():
    """Starts `tailscale up` outside this process and returns the sign-in link Tailscale gives for it."""
    state = tailscale_state()
    if state["state"] == "Running":
        return state
    subprocess.run(["/usr/bin/systemd-run", "--unit=gabo-tailscale-up", "--collect", "--quiet",
                    "/usr/bin/tailscale", "up", "--timeout=15m"], capture_output=True, timeout=30, check=False)
    for _ in range(40):
        state = tailscale_state()
        if state.get("authUrl") or state["state"] == "Running":
            return state
        time.sleep(0.5)
    return state


# ------------------------------------------------------------------ disk health: the disks' own self-check (SMART)
SMARTCTL = "/usr/sbin/smartctl"
SMART_BAD_SECTORS = (5, 197, 198)   # reallocated, waiting for reallocation, unreadable: the ones that foretell a failure
SMART_WORN = 90                     # % of an SSD's planned lifetime


def parse_smart(text):
    """{"health": "good" | "warning" | "failing" | "asleep" | "unknown", …} from the JSON answer of smartctl."""
    try:
        data = json.loads(text)
    except ValueError:
        data = None
    data = data if isinstance(data, dict) else {}
    passed = (data.get("smart_status") or {}).get("passed")
    messages = " ".join(str(item.get("string", "")) for item in (data.get("smartctl") or {}).get("messages") or [])
    nvme = data.get("nvme_smart_health_information_log") or {}
    table = (data.get("ata_smart_attributes") or {}).get("table") or []
    sectors = sum((item.get("raw") or {}).get("value", 0) for item in table if item.get("id") in SMART_BAD_SECTORS)
    errors = sectors + nvme.get("media_errors", 0)
    worn = nvme.get("percentage_used")
    if passed is False or nvme.get("critical_warning"):
        health = "failing"
    elif errors or (worn or 0) >= SMART_WORN:
        health = "warning"
    elif passed:
        health = "good"
    else:
        health = "asleep" if re.search(r"STANDBY|SLEEP", messages) else "unknown"
    return {"health": health, "errors": errors, "worn": worn, "temperature": (data.get("temperature") or {}).get("current"),
            "hours": (data.get("power_on_time") or {}).get("hours")}


def disk_health():
    if not os.access(SMARTCTL, os.X_OK):
        return {"installed": False, "disks": []}
    listing = json.loads(run(["/usr/bin/lsblk", "-J", "-b", "-d", "-o", "NAME,TYPE,SIZE,MODEL"], timeout=30).stdout)
    disks = []
    for item in listing.get("blockdevices", []):
        name = item.get("name", "")
        if item.get("type") != "disk" or not int(item.get("size") or 0) or name.startswith(("zram", "nbd", "ram", "fd")):
            continue
        answer = {}
        for kind in ([], ["-d", "sat"]):   # many USB cases answer only when asked the second way
            try:   # standby: a sleeping disk is not woken up. The exit code also tells about the disk, so it is not an error
                result = subprocess.run([SMARTCTL, "-j", "-H", "-A", "-n", "standby", *kind, "/dev/" + name],
                                        capture_output=True, text=True, errors="replace", timeout=20, check=False)
                answer = parse_smart(result.stdout)
            except subprocess.TimeoutExpired:
                answer = parse_smart("")
                break
            if answer["health"] != "unknown" or not name.startswith("sd"):
                break
        disks.append({"name": name, "model": (item.get("model") or "").strip(), "size": int(item["size"]), **answer})
    return {"installed": True, "disks": disks}


def install_smartctl():
    log = []
    apt_update(log)
    apt_install(["--no-install-recommends", "smartmontools"], log)   # the recommended ones may bring a mail server
    return "\n".join(log)[-12000:]


# ------------------------------------------------------------------ security overview (only looks, changes nothing)
SSH_FAILURE_RE = re.compile(r"^(\d+)(?:\.\d+)? .*?(?:Failed \w+ for|Invalid user) .*?from ([0-9a-fA-F.:]+) port \d+")


def parse_ssh_failures(text):
    """(attempts, [{"address", "count", "last"}] with the most frequent first) from `journalctl -o short-unix`."""
    found, seen = {}, set()
    for line in text.splitlines():
        match = SSH_FAILURE_RE.match(line)
        if not match:
            continue
        stamp, address = int(match.group(1)), match.group(2)
        port = line.rsplit(" port ", 1)[1].split()[0]
        if "Invalid user" in line and "Failed" not in line:
            seen.add((address, port))   # the same try is logged once more as "Failed password for invalid user"
        elif (address, port) in seen:
            seen.discard((address, port))
            continue
        entry = found.setdefault(address, {"address": address, "count": 0, "last": 0})
        entry["count"] += 1
        entry["last"] = max(entry["last"], stamp)
    addresses = sorted(found.values(), key=lambda entry: (-entry["count"], -entry["last"]))
    return sum(entry["count"] for entry in addresses), addresses


def security_status():
    # shortcut: at most the last 20000 lines of sshd; count per day in a file if a server gets more in a week
    log = subprocess.run(["/usr/bin/journalctl", "-t", "sshd", "-t", "sshd-session", "--since=-7d", "-n", "20000",
                          "-o", "short-unix", "--no-pager", "-q"], capture_output=True, text=True, errors="replace", timeout=60, check=False)
    failures, addresses = parse_ssh_failures(log.stdout) if log.returncode == 0 else (None, [])
    banned = None
    if os.access("/usr/bin/fail2ban-client", os.X_OK):
        jail = subprocess.run(["/usr/bin/fail2ban-client", "status", "sshd"], capture_output=True, text=True, timeout=30, check=False)
        if jail.returncode == 0:
            match = re.search(r"Banned IP list:\s*(.*)", jail.stdout)
            banned = match.group(1).split() if match else []
    firewall = "missing"
    if os.access("/usr/sbin/ufw", os.X_OK):
        state = subprocess.run(["/usr/sbin/ufw", "status"], capture_output=True, text=True, timeout=30, check=False,
                               env={"LC_ALL": "C", "PATH": "/usr/sbin:/usr/bin:/sbin:/bin"})
        firewall = "active" if "Status: active" in state.stdout else "inactive"
    if firewall != "active" and unit_active("firewalld.service"):
        firewall = "active"
    return {"failures": failures, "addresses": addresses[:50], "banned": banned, "firewall": firewall}


# ------------------------------------------------------------------ backups
# Every night one .tar.gz per program (and one of the settings, one of the share) goes to another disk or a NAS that is
# mounted on the server: <mount>/gabo-backup/<server>/<time>/<item>.tar.gz
BACKUP_STATE = "/var/lib/gabo-server-admin-backup"   # root's: the choices and the last result
BACKUP_FOLDER = "gabo-backup"
BACKUP_UNIT = "gabo-server-admin-backup.service"
BACKUP_TIMER = "gabo-server-admin-backup.timer"
UNIT_DIR = "/etc/systemd/system"
BACKUP_FS = {"ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "vfat", "exfat", "ntfs", "ntfs3", "fuseblk", "nfs", "nfs4",
             "cifs", "smb3"}
BACKUP_SKIP = ("/boot/", "/var/", "/snap/", "/run/", "/usr/", "/etc/", "/tmp/")
BACKUP_SETTINGS = (PANEL_ENV, "/etc/samba/smb.conf", "/etc/fail2ban/jail.d", "/etc/fstab")
BACKUP_KEEP_MAX = 60
BACKUP_HOST_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$")
BACKUP_STAMP_RE = re.compile(r"^\d{8}-\d{6}$")
BACKUP_LINE_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9.-]{0,63})/(\d{8}-\d{6})/([a-z0-9-]{1,40})\.tar\.gz\t(\d+)$")


def server_name():
    return os.uname().nodename


def parse_mounts(text):
    """{mount point: (device, type, options)} from /proc/self/mounts (spaces and the like are octal there: \040)."""
    mounts = {}
    for line in text.splitlines():
        fields = [re.sub(r"\\([0-7]{3})", lambda match: chr(int(match.group(1), 8)), field) for field in line.split(" ")]
        if len(fields) >= 4:
            mounts[fields[1]] = (fields[0], fields[2], fields[3].split(","))   # a later mount covers an earlier one
    return mounts


def device_of(path, mounts):
    """The device a path is on: that of the longest mount point above it."""
    above = [mount for mount in mounts if (path + "/").startswith(mount.rstrip("/") + "/")]
    return mounts[max(above, key=len)][0] if above else ""


def backup_mounts(mounts):
    """[(mount point, device)] a backup can go to: writable, and not the disk that holds the system or the data."""
    used = {device_of(path, mounts) for path in ("/", APPS_DIR, SHARE_DIR)}
    found = {}
    for mount, (device, kind, options) in mounts.items():
        if kind not in BACKUP_FS or device in used or "rw" not in options or (mount + "/").startswith(BACKUP_SKIP):
            continue
        if device not in found or len(mount) < len(found[device]):
            found[device] = mount
    return sorted((mount, device) for device, mount in found.items())


def physical_disks(device):
    """The disks under a partition, RAID or LVM volume; empty for a network share."""
    if not device.startswith("/dev/"):
        return set()
    result = subprocess.run(["/usr/bin/lsblk", "-s", "-n", "-r", "-o", "NAME,TYPE", device],
                            capture_output=True, text=True, timeout=30, check=False)
    return {line.split()[0] for line in result.stdout.splitlines() if line.split()[-1:] == ["disk"]}


def backup_file(name):
    try:
        with open(os.path.join(BACKUP_STATE, name), encoding="utf-8") as handle:
            value = json.load(handle)
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def parse_backups(text):
    """Newest first: [{"host", "stamp", "items": [{"id", "size"}]}] from "host/stamp/item.tar.gz<tab>size" lines."""
    found = {}
    for line in text.splitlines():
        match = BACKUP_LINE_RE.match(line)
        if match:
            host, stamp, item, size = match.groups()
            found.setdefault((stamp, host), []).append({"id": item, "size": int(size)})
    return [{"host": host, "stamp": stamp, "items": sorted(items, key=lambda entry: entry["id"])}
            for (stamp, host), items in sorted(found.items(), reverse=True)]


def backup_status():
    config = backup_file("config.json")
    mounts = parse_mounts(read_sys("/proc/self/mounts"))
    system = physical_disks(device_of("/", mounts))
    destinations = [{"mount": mount, "device": device, "sameDisk": bool(physical_disks(device) & system)}
                    for mount, device in backup_mounts(mounts)]
    mounted = config.get("mount") in {entry["mount"] for entry in destinations}
    backups = []
    if mounted:   # through `timeout`: a NAS that is switched off must not hold this process
        listing = subprocess.run(
            ["/usr/bin/timeout", "-k", "2", "15", "/usr/bin/find", os.path.join(config["mount"], BACKUP_FOLDER),
             "-mindepth", "3", "-maxdepth", "3", "-type", "f", "-name", "*.tar.gz", "-printf", "%P\\t%s\\n"],
            capture_output=True, text=True, timeout=30, check=False)
        backups = parse_backups(listing.stdout)
    units = {item.get("Id", ""): item for item in systemctl_show(
        [BACKUP_TIMER, BACKUP_UNIT], ("Id", "ActiveState", "NextElapseUSecRealtime"))}
    return {
        "enabled": os.path.isfile(os.path.join(UNIT_DIR, BACKUP_TIMER)),
        "mount": config.get("mount", ""), "keep": config.get("keep", 7), "share": config.get("share", True),
        "mounted": mounted, "destinations": destinations, "backups": backups,
        "shareExists": os.path.isdir(SHARE_DIR),
        "running": units.get(BACKUP_UNIT, {}).get("ActiveState") == "activating",
        "next": show_timestamp(units.get(BACKUP_TIMER, {}).get("NextElapseUSecRealtime")),
        "last": backup_file("status.json"),
    }


def checked_backup_options(options, allowed):
    mount, keep, share = options.get("mount"), options.get("keep"), options.get("share")
    if mount not in allowed:
        raise ValueError("Backups cannot go there: choose a mounted, writable disk that is not the system's.")
    if not isinstance(keep, int) or isinstance(keep, bool) or not 1 <= keep <= BACKUP_KEEP_MAX:
        raise ValueError("The number of backups to keep must be between 1 and {}.".format(BACKUP_KEEP_MAX))
    return {"mount": mount, "keep": keep, "share": share is True}


def set_backup(enable, options):
    if not enable:
        subprocess.run(["/usr/bin/systemctl", "disable", "--now", BACKUP_TIMER], capture_output=True, timeout=60, check=False)
        for unit in (BACKUP_TIMER, BACKUP_UNIT):
            if os.path.exists(os.path.join(UNIT_DIR, unit)):
                os.remove(os.path.join(UNIT_DIR, unit))
        run(["/usr/bin/systemctl", "daemon-reload"], timeout=60)
        return "Nightly backups are off. The existing ones stay."
    allowed = [mount for mount, _ in backup_mounts(parse_mounts(read_sys("/proc/self/mounts")))]
    config = checked_backup_options(options, allowed)
    write_file(os.path.join(BACKUP_STATE, "config.json"), json.dumps(config))
    write_file(os.path.join(UNIT_DIR, BACKUP_UNIT), """[Unit]
Description=Gabo Ubuntu Server Admin - backup
After=docker.service network-online.target remote-fs.target
Wants=network-online.target

[Service]
Type=oneshot
Nice=10
IOSchedulingClass=idle
TimeoutStartSec=12h
ExecStart=/usr/bin/python3 {} backup-run
""".format(os.path.realpath(__file__)))
    write_file(os.path.join(UNIT_DIR, BACKUP_TIMER), """[Unit]
Description=Gabo Ubuntu Server Admin - nightly backup

[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true

[Install]
WantedBy=timers.target
""")
    run(["/usr/bin/systemctl", "daemon-reload"], timeout=60)
    run(["/usr/bin/systemctl", "enable", "--now", BACKUP_TIMER], timeout=60)
    return "Backups go to {} every night at 02:30; the last {} are kept.".format(
        os.path.join(config["mount"], BACKUP_FOLDER), config["keep"])


@contextlib.contextmanager
def backup_lock():
    import fcntl
    os.makedirs(BACKUP_STATE, exist_ok=True)
    with open(os.path.join(BACKUP_STATE, "lock"), "w", encoding="utf-8") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("A backup or a restore is already running.")
        yield


def backup_base(mount):
    """<mount>/gabo-backup, only while the disk is really mounted: otherwise it would fill the system disk."""
    try:
        os.listdir(mount or "/nonexistent")   # an automount comes up when it is used
    except OSError:
        pass
    if mount not in [entry for entry, _ in backup_mounts(parse_mounts(read_sys("/proc/self/mounts")))]:
        raise RuntimeError("The backup disk is not mounted (or is read-only): {}".format(mount or "-"))
    return os.path.join(mount, BACKUP_FOLDER)


def backup_items(share):
    """[(id, paths, left out, container)]: the settings, every Docker program with a folder here, the share."""
    items = [("settings", [path for path in BACKUP_SETTINGS if os.path.exists(path)], [], "")]
    for app_id, app in APPS.items():
        folder = os.path.join(APPS_DIR, app_id)
        if app["kind"] == "docker" and os.path.isfile(os.path.join(folder, "compose.yaml")):
            left_out = [os.path.join(folder, "cache")] if "cache" in app["dirs"] else []
            items.append((app_id, [folder], left_out, app["container"]))
    if share and os.path.isdir(SHARE_DIR):
        items.append(("share", [SHARE_DIR], [], ""))
    return [item for item in items if item[1]]


def write_archive(target, paths, left_out):
    command = ["/usr/bin/tar", "--create", "--file=" + target, "--use-compress-program=gzip -1", "--numeric-owner",
               "--directory=/", "--anchored", "--no-wildcards"]
    command += ["--exclude=" + path.lstrip("/") for path in left_out] + ["--"] + [path.lstrip("/") for path in paths]
    result = subprocess.run(command, capture_output=True, text=True, errors="replace", timeout=12 * 60 * 60, check=False,
                            env={"LC_ALL": "C", "PATH": "/usr/bin:/bin"})
    if result.returncode > 1:   # 1: a file of the share changed while it was read; the rest is complete
        raise RuntimeError(result.stderr.strip()[-1500:] or "tar failed.")
    run(["/usr/bin/gzip", "-t", target], timeout=12 * 60 * 60)   # what is on the disk can be read back


def container_runs(docker, name):
    if not docker or not name:
        return False
    result = subprocess.run([docker, "inspect", "--format", "{{.State.Running}} {{.State.Paused}}", name],
                            capture_output=True, text=True, timeout=30, check=False)
    return result.stdout.split() == ["true", "false"]


def old_backups(names, keep):
    return sorted(name for name in names if BACKUP_STAMP_RE.fullmatch(name))[:-keep]


def make_backup(config):
    """Writes one backup and removes the ones over the limit. Returns its name (the time)."""
    folder = backup_base(config.get("mount"))
    for path in (folder, os.path.join(folder, server_name())):
        if os.path.islink(path):
            raise RuntimeError("{} is a link; the backup needs a real folder.".format(path))
        os.makedirs(path, mode=0o700, exist_ok=True)
        folder = path
    for name in os.listdir(folder):   # of a run that was cut off
        if name.startswith(".partial-") and BACKUP_STAMP_RE.fullmatch(name[len(".partial-"):]):
            shutil.rmtree(os.path.join(folder, name))
    stamp = time.strftime("%Y%m%d-%H%M%S")
    partial = os.path.join(folder, ".partial-" + stamp)
    docker = docker_binary()
    os.mkdir(partial, 0o700)
    try:
        for item, paths, left_out, container in backup_items(config.get("share", True)):
            # paused, the files of a database stay as they are while they are copied; only this program, only so long
            pause = container_runs(docker, container)
            try:
                if pause:
                    run([docker, "pause", container], timeout=60)
                write_archive(os.path.join(partial, item + ".tar.gz"), paths, left_out)
            finally:
                if pause:
                    subprocess.run([docker, "unpause", container], capture_output=True, timeout=60, check=False)
            print("{}: done".format(item), flush=True)
        os.rename(partial, os.path.join(folder, stamp))
    except BaseException:
        shutil.rmtree(partial, ignore_errors=True)
        raise
    for name in old_backups(os.listdir(folder), config["keep"]):
        shutil.rmtree(os.path.join(folder, name))
    return stamp


def backup_run():
    """The nightly service. SIGTERM (a shutdown) becomes an exception, so that a paused program goes on."""
    signal.signal(signal.SIGTERM, lambda *_: sys.exit("The backup was interrupted."))
    os.umask(0o077)
    result = {"time": int(time.time()), "ok": False, "error": ""}
    with backup_lock():
        try:
            result.update(stamp=make_backup(backup_file("config.json")), ok=True)
        except BaseException as error:
            result["error"] = str(error)[-1500:] or type(error).__name__
            raise
        finally:
            result["seconds"] = int(time.time()) - result["time"]
            write_file(os.path.join(BACKUP_STATE, "status.json"), json.dumps(result))
    return "Backup finished: " + result["stamp"]


def backup_now():
    """Runs the nightly service now, so the panel's restart does not end it."""
    if not os.path.isfile(os.path.join(UNIT_DIR, BACKUP_UNIT)):
        raise ValueError("Backups are not set up.")
    before = int(time.time())
    try:
        run(["/usr/bin/systemctl", "start", BACKUP_UNIT], timeout=3 * 60 * 60)
    except subprocess.TimeoutExpired:
        return "The backup is still running in the background."
    except RuntimeError as error:
        last = backup_file("status.json")
        raise RuntimeError(last["error"] if last.get("time", 0) >= before and last.get("error") else str(error))
    return "Backup finished: " + backup_file("status.json").get("stamp", "")


def restore_backup(host, stamp, item):
    """Puts a program's data (or the share) back from a backup. What is there now is moved aside, never deleted."""
    if not BACKUP_HOST_RE.fullmatch(host) or not BACKUP_STAMP_RE.fullmatch(stamp):
        raise ValueError("Unknown backup.")
    is_app = item != "share"
    if is_app and app_definition(item)["kind"] != "docker":
        raise ValueError("This cannot be restored here.")
    target = os.path.join(APPS_DIR, item) if is_app else SHARE_DIR
    with backup_lock():
        archive = os.path.join(backup_base(backup_file("config.json").get("mount")), host, stamp, item + ".tar.gz")
        if not os.path.isfile(archive):
            raise ValueError("Unknown backup.")
        if os.path.ismount(target):
            raise ValueError("{} is a disk of its own, so it cannot be moved aside. Restore it by hand.".format(target))
        if is_app:
            refuse_second_install(item)
        run(["/usr/bin/gzip", "-t", archive], timeout=3 * 60 * 60)   # before anything is touched
        docker = docker_binary()
        if is_app and docker and APPS[item]["container"] in run([docker, "ps", "-a", "--format", "{{.Names}}"], timeout=30).stdout.split():
            run([docker, "stop", APPS[item]["container"]], timeout=5 * 60)
            run([docker, "rm", APPS[item]["container"]], timeout=5 * 60)
        aside = ""
        if os.path.exists(target):
            aside = target + ".before-restore-" + time.strftime("%Y%m%d-%H%M%S")
            os.rename(target, aside)
        try:
            run(["/usr/bin/tar", "--extract", "--gzip", "--file=" + archive, "--directory=/", "--numeric-owner",
                 "--preserve-permissions", "--", target.lstrip("/")], timeout=3 * 60 * 60)
            log = install_app(item, {}, keep_compose=True) if is_app else ""
        except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
            if is_app and docker:   # it may already run on the folder that goes away
                subprocess.run([docker, "rm", "-f", APPS[item]["container"]], capture_output=True, timeout=5 * 60, check=False)
            shutil.rmtree(target, ignore_errors=True)
            if aside:
                os.rename(aside, target)
                if is_app:
                    with contextlib.suppress(OSError, RuntimeError, ValueError, subprocess.SubprocessError):
                        install_app(item, {}, keep_compose=True)
            raise RuntimeError("Not restored, the data from before is back. {}".format(error))
    done = "Restored from {}: {}".format(stamp, target)
    if aside:
        done += "\nThe data from before is in {}; delete it when everything works.".format(aside)
    return (log + "\n" + done).strip()[-12000:]


def read_options():
    """Options sent on standard input as JSON (a password must not be visible in the process list)."""
    if sys.stdin is None or sys.stdin.isatty():
        return {}
    text = sys.stdin.read(1 << 16).strip()
    value = json.loads(text) if text else {}
    return value if isinstance(value, dict) else {}


def dispatch(args):
    if args == ["services"]:
        return service_inventory()
    if args == ["ports"]:
        return listening_ports()
    if args == ["containers"]:
        return containers()
    if args == ["image-updates"]:
        return image_updates()
    if args == ["cleanup-preview"]:
        return cleanup_preview()
    if args == ["cleanup"]:
        return cleanup()
    if len(args) == 2 and args[0] == "container-logs":
        return container_logs(args[1])
    if len(args) == 3 and args[0] == "container":
        if args[1] not in CONTAINER_ACTIONS:
            raise ValueError("Unsupported container action.")
        if args[1] == "update":
            return update_container(args[2])
        docker, name = known_container(args[2])
        if args[1] == "remove":   # the container only; its image and volumes stay
            return run([docker, "rm", "-f", name], timeout=5 * 60).stdout
        return run([docker, args[1], name], timeout=5 * 60).stdout
    if len(args) == 2 and args[0] == "package-upgrade":
        return upgrade_package(args[1])
    if len(args) == 2 and args[0] == "remove-preview":
        return removal_preview(args[1])
    if len(args) == 2 and args[0] == "remove":
        return remove_package(args[1])
    if args == ["apps"]:
        return apps_status()
    if len(args) == 2 and args[0] == "app-install":
        return install_app(args[1], read_options())
    if len(args) == 2 and args[0] == "app-remove":
        return remove_app(args[1])
    if len(args) == 2 and args[0] == "app-rebind":
        return rebind_app(args[1])
    if args == ["tailscale-login"]:
        return tailscale_login()
    if len(args) == 2 and args[0] == "tailscale-https" and args[1] in ("enable", "disable"):
        return tailscale_https(args[1])
    if len(args) == 3 and args[0] == "tailscale-https" and args[1] == "move" and args[2].isdigit():
        return tailscale_https_move(int(args[2]))
    if args == ["auto-updates"]:
        return auto_updates_status()
    if len(args) == 2 and args[0] == "auto-updates":
        if args[1] not in ("enable", "disable"):
            raise ValueError("Unsupported action.")
        return set_auto_updates(args[1] == "enable")
    if args == ["auto-updates-log"]:
        return auto_updates_log()
    if args == ["disk-health"]:
        return disk_health()
    if args == ["disk-health-install"]:
        return install_smartctl()
    if args == ["security"]:
        return security_status()
    if args == ["backup"]:
        return backup_status()
    if args == ["backup-run"]:   # the nightly service
        return backup_run()
    if args == ["backup-now"]:
        return backup_now()
    if len(args) == 2 and args[0] == "backup-set" and args[1] in ("enable", "disable"):
        return set_backup(args[1] == "enable", read_options())
    if len(args) == 4 and args[0] == "backup-restore":
        return restore_backup(*args[1:])
    if args == ["check-updates"]:
        return check_package_updates()
    if args == ["upgrade"]:
        return run(
            ["/usr/bin/apt-get", "-o", "Dpkg::Options::=--force-confold", "--with-new-pkgs", "upgrade", "-y"],
            timeout=2 * 60 * 60,
        ).stdout[-12000:]
    if len(args) == 2 and args[0] == "logs":
        return service_logs(args[1])
    if args == ["reboot"]:
        return run(["/usr/bin/systemctl", "reboot"], timeout=30).stdout
    if args == ["shutdown"]:
        return shutdown()
    if len(args) == 2 and args[0] == "shutdown":
        return shutdown(args[1])
    if args == ["power"]:
        return power_status()
    if len(args) == 3 and args[0] == "wol":
        if args[1] not in ("enable", "disable"):
            raise ValueError("Unsupported action.")
        return set_wol(args[2], args[1] == "enable")
    if args == ["timers"]:
        return timer_inventory()
    if len(args) == 3 and args[0] == "timer":
        if args[1] not in ("enable", "disable"):
            raise ValueError("Unsupported timer action.")
        return run(["/usr/bin/systemctl", args[1], "--now", checked_timer(args[2])], timeout=2 * 60).stdout
    if len(args) == 3 and args[0] == "service":
        action, unit = args[1], checked_service(args[2])
        if action not in ("start", "stop", "restart", "enable", "disable"):
            raise ValueError("Unsupported service action.")
        command = ["/usr/bin/systemctl", action]
        if action in ("enable", "disable"):
            command.append("--now")
        command.append(unit)
        return run(command, timeout=5 * 60).stdout
    raise ValueError("Unsupported administrative operation.")


def main():
    if os.geteuid() != 0:
        raise SystemExit("This helper must be run through sudo.")
    try:
        print(json.dumps(dispatch(sys.argv[1:]), ensure_ascii=True))
    except (OSError, subprocess.SubprocessError, RuntimeError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
