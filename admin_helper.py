#!/usr/bin/python3
"""Root-owned command broker. Only fixed administrative operations are accepted."""

import json
import os
import re
import subprocess
import sys

APP_UNIT = "gabo-server-admin.service"
APP_DIR = "/opt/gabo-ubuntu-server-admin"
SERVICE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,254}\.service$")


def run(command, timeout=120):
    env = os.environ.copy()
    env.update({"LC_ALL": "C", "DEBIAN_FRONTEND": "noninteractive", "NEEDRESTART_MODE": "a"})
    result = subprocess.run(command, capture_output=True, text=True, timeout=timeout, check=False, env=env)
    if result.returncode:
        message = result.stderr.strip() or result.stdout.strip() or "Command failed."
        raise RuntimeError(message[-3000:])
    return result


def service_inventory():
    files = run(["/usr/bin/systemctl", "list-unit-files", "--type=service", "--no-pager", "--no-legend"])
    units = {}
    for line in files.stdout.splitlines():
        fields = line.split()
        if len(fields) >= 2 and fields[0].endswith(".service"):
            units[fields[0]] = {"unit": fields[0], "enabled": fields[1] in ("enabled", "enabled-runtime"), "enablement": fields[1]}

    active = run(["/usr/bin/systemctl", "list-units", "--type=service", "--all", "--no-pager", "--no-legend"])
    for line in active.stdout.splitlines():
        fields = line.split(None, 4)
        if len(fields) >= 4 and fields[0] in units:
            units[fields[0]]["active"] = fields[2]
            units[fields[0]]["description"] = fields[4] if len(fields) == 5 else ""
    for item in units.values():
        item.setdefault("active", "unknown")
        item.setdefault("description", "")
        item["protected"] = item["unit"] == APP_UNIT
    return sorted(units.values(), key=lambda item: (not item["enabled"], item["unit"].casefold()))


def checked_service(unit):
    if not SERVICE_RE.fullmatch(unit) or unit == APP_UNIT:
        raise ValueError("Invalid or protected service unit.")
    if unit not in {item["unit"] for item in service_inventory()}:
        raise ValueError("Unknown service unit.")
    return unit


def check_package_updates():
    run(["/usr/bin/apt-get", "update"], timeout=30 * 60)
    result = run(["/usr/bin/apt-get", "-s", "upgrade"], timeout=5 * 60)
    updates = []
    for line in result.stdout.splitlines():
        if not line.startswith("Inst "):
            continue
        fields = line.split()
        if len(fields) >= 2:
            updates.append(fields[1])
    return {"updates": updates, "count": len(updates)}


def app_update_check():
    run(["/usr/bin/git", "-C", APP_DIR, "fetch", "--quiet", "origin", "main"], timeout=5 * 60)
    current = run(["/usr/bin/cat", APP_DIR + "/VERSION"]).stdout.strip()
    latest = run(["/usr/bin/git", "-C", APP_DIR, "show", "origin/main:VERSION"]).stdout.strip()
    return {"current": current, "latest": latest, "available": current != latest}


def dispatch(args):
    if args == ["services"]:
        return service_inventory()
    if args == ["check-updates"]:
        return check_package_updates()
    if args == ["upgrade"]:
        return run(
            ["/usr/bin/apt-get", "-o", "Dpkg::Options::=--force-confold", "upgrade", "-y"],
            timeout=2 * 60 * 60,
        ).stdout[-12000:]
    if args == ["reboot"]:
        return run(["/usr/bin/systemctl", "reboot"], timeout=30).stdout
    if args == ["app-update-check"]:
        return app_update_check()
    if args == ["app-update"]:
        return run(["/bin/bash", APP_DIR + "/gabo-server-admin.sh", "update"], timeout=30 * 60).stdout[-12000:]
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
