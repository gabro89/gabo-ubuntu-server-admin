#!/usr/bin/python3
"""Root-owned command broker. Only fixed administrative operations are accepted."""

import json
import os
import re
import subprocess
import sys

APP_UNIT = "gabo-server-admin.service"
LOG_LINES = 200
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

    # --plain: without it failed units start with a "●" mark and would not be recognised
    active = run(["/usr/bin/systemctl", "list-units", "--type=service", "--all", "--plain", "--no-pager", "--no-legend"])
    apply_unit_states(units, active.stdout)
    for item in units.values():
        item.setdefault("active", "unknown")
        item.setdefault("description", "")
        item["protected"] = item["unit"] == APP_UNIT
    return sorted(units.values(), key=lambda item: (not item["enabled"], item["unit"].casefold()))


def apply_unit_states(units, text):
    """Fills active state and description from `systemctl list-units` output (UNIT LOAD ACTIVE SUB DESCRIPTION)."""
    for line in text.splitlines():
        fields = line.lstrip("●*× ").split(None, 4)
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
    if len(args) == 2 and args[0] == "logs":
        return service_logs(args[1])
    if args == ["reboot"]:
        return run(["/usr/bin/systemctl", "reboot"], timeout=30).stdout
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
