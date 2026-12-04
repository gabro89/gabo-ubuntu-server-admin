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
CONTAINER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$")
DOCKER_PATHS = ("/usr/bin/docker", "/usr/local/bin/docker", "/snap/bin/docker")
CONTAINER_ACTIONS = ("start", "stop", "restart")
SIZE_UNITS = {
    "b": 1, "kb": 1000, "mb": 1000 ** 2, "gb": 1000 ** 3, "tb": 1000 ** 4,
    "kib": 1024, "mib": 1024 ** 2, "gib": 1024 ** 3, "tib": 1024 ** 4,
}


def run(command, timeout=120):
    env = os.environ.copy()
    env.update({"LC_ALL": "C", "DEBIAN_FRONTEND": "noninteractive", "NEEDRESTART_MODE": "a"})
    result = subprocess.run(
        command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, check=False, env=env,
    )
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


def dispatch(args):
    if args == ["services"]:
        return service_inventory()
    if args == ["ports"]:
        return listening_ports()
    if args == ["containers"]:
        return containers()
    if len(args) == 2 and args[0] == "container-logs":
        return container_logs(args[1])
    if len(args) == 3 and args[0] == "container":
        if args[1] not in CONTAINER_ACTIONS:
            raise ValueError("Unsupported container action.")
        docker, name = known_container(args[2])
        return run([docker, args[1], name], timeout=5 * 60).stdout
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
