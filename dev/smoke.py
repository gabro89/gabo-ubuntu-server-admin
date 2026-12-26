#!/usr/bin/env python3
"""Opens every view of the preview in headless Chrome (or Edge) and fails on a script error or an empty view.

    python3 dev/smoke.py [--browser /path/to/chrome]
It starts dev/preview.py itself. Used by CI; catches what the unit tests cannot, e.g. a script looking for an element
that index.html no longer has.
"""

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = 8765
BROWSERS = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
# address → an element id that must be visible there and text that must be on the page
PAGES = [
    ("?lang=en#overview", "view-overview", "System status"),
    ("?lang=hu#overview", "view-overview", "Rendszer állapot"),
    ("?lang=de#overview", "view-overview", "Das Laufwerk /mnt/media ist zu 90 % voll."),
    ("?lang=es#apps", "view-apps", "Tu propio Netflix"),
    ("?lang=fr#backup-card", "view-settings", "Sauvegarder maintenant"),
    ("?lang=it#containers", "view-containers", "Versione più recente disponibile"),
    ("?lang=en&theme=dark#settings", "view-settings", 'data-dark=""'),
    ("?lang=en&theme=light#settings", "view-settings", '<option value="it">Italiano</option>'),
    ("?lang=en#services", "view-services", "nginx.service"),
    ("?lang=en#timers", "view-timers", "certbot"),
    ("?lang=en#containers", "view-containers", "jellyfin"),
    ("?lang=en#settings", "view-settings", "Switching on remotely"),
    ("?lang=en#updates", "view-updates", "Automatic security updates are on"),
    ("?lang=en&clean=1#updates", "view-updates", "2 replaced Docker images, up to 1.5 GB"),
    ("?lang=en#apps", "view-apps", "Newer version available"),
    ("?lang=en#backup-card", "view-settings", "Back up now"),
    ("?lang=en&ok=1#overview", "view-overview", "Everything is fine"),
    ("?lang=en#overview", "view-overview", "The disk /mnt/media is 90% full"),
    ("?lang=en&sec=on#settings", "view-settings", "blocked now: 203.0.113.7"),
    ("?lang=en&twofa=1#settings", "view-settings", "JBSW Y3DP"),
    ("?lang=en&dh=bad#overview", "view-overview", "ST2000DM008-2FR102 says it is about to fail"),
    ("?lang=en&dh=off#overview", "view-overview", "installs smartmontools"),
    ("?lang=en#ports", "view-ports", "sshd"),
    ("?lang=en#apps", "view-apps", "Vaultwarden"),
    ("?lang=en#apps", "view-apps", "192.168.1.20, 100.101.102.103"),
    ("?lang=en#apps", "view-apps", "vaultwarden.service"),
    ("?lang=hu#apps", "view-apps", "Csak otthoni hálózat"),
    ("?lang=en&ts=off#apps", "view-apps", "HTTPS for this panel"),
    ("?lang=hu&ts=on#apps", "view-apps", "https://homeserver.tail1234.ts.net"),
    ("?lang=en&au=off&pw=temp#overview", "view-overview", "Automatic security updates are off"),
    ("?lang=en&open=nginx#services", "view-services", "nginx.org"),
    ("?lang=en&shutdown=1&wake=1#overview", "view-overview", "Switch back on by itself at"),
    ("?lang=en&bk=failed#overview", "view-overview", "The last backup failed."),
    ("?lang=en&bk=none#overview", "view-overview", "There is no other writable disk"),
    ("?lang=en&bk=off&bkbtn=0#overview", "view-overview", "How many backups to keep"),
    ("?lang=hu&bkbtn=2#overview", "view-overview", "Melyik mentésből"),
    ("?lang=en&aulog=1#overview", "view-overview", "Installing the upgrades failed"),
]


def find_browser(given):
    for name in ([given] if given else BROWSERS):
        path = shutil.which(name) or (name if Path(name).is_file() else None)
        if path:
            return path
    raise SystemExit("No Chrome, Chromium or Edge was found; give one with --browser.")


def dump(browser, url, profile):
    command = [browser, "--headless=new", "--disable-gpu", "--no-sandbox", "--no-first-run",
               "--user-data-dir=" + profile, "--virtual-time-budget=6000", "--dump-dom", url]
    if os.name != "nt":
        return subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=120, check=False).stdout
    # Windows: Edge hands the work to child processes; only Start-Process -Wait waits for them and gets the output
    out = Path(profile) / "dom.html"
    arguments = ",".join("'{}'".format(part.replace("'", "''")) for part in command[1:])
    script = "Start-Process -Wait -FilePath '{}' -RedirectStandardOutput '{}' -ArgumentList {}".format(
        command[0].replace("'", "''"), out, arguments)
    subprocess.run(["powershell.exe", "-NoProfile", "-Command", script], capture_output=True, timeout=180, check=False)
    return out.read_text(encoding="utf-8", errors="replace") if out.exists() else ""


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--browser")
    args = parser.parse_args()
    browser = find_browser(args.browser)
    server = subprocess.Popen([sys.executable, str(ROOT / "dev" / "preview.py"), "--port", str(PORT)],
                              stdout=subprocess.DEVNULL)
    failures = []
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen("http://127.0.0.1:{}/".format(PORT), timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        for query, view, text in PAGES:
            with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:   # Edge on Windows lingers
                dom = dump(browser, "http://127.0.0.1:{}/{}".format(PORT, query), profile)
            title = re.search(r"<title>(.*?)</title>", dom, re.S)
            problems = []
            if not dom:
                problems.append("the browser returned nothing")
            if title and title.group(1).startswith("ERR"):
                problems.append("script error: " + title.group(1)[4:])
            if 'id="dashboard" class="hidden"' in dom:
                problems.append("the dashboard is not shown")
            if re.search(r'id="{}" class="[^"]*\bhidden\b'.format(view), dom):
                problems.append(view + " is hidden")
            if text not in dom:
                problems.append("missing text: " + text)
            print("{:45} {}".format(query, "; ".join(problems) or "ok"), flush=True)
            if problems:
                failures.append(query)
    finally:
        server.terminate()
    if failures:
        raise SystemExit("{} page(s) failed".format(len(failures)))


if __name__ == "__main__":
    main()
