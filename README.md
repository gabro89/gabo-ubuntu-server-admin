# Gabo Ubuntu Server Admin

A small web interface for a personal Ubuntu server. It lists systemd services and shows which ones start at boot,
starts, stops and enables them, checks and installs Ubuntu package updates, updates itself, and can reboot the server.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/overview-dark.png">
  <img src="docs/overview-light.png" alt="The overview page: everything is fine, links to the installed programs, then CPU, memory, swap, uptime, temperature and disk usage">
</picture>

The backend uses only Python's standard library, the UI is plain JavaScript, HTML and CSS: no pip, no npm,
no database. It needs Python 3.8 or newer and systemd.

The interface is available in **English and Hungarian**: switch it on the sign-in page or under **Settings**.

## Install

On the Ubuntu (or Debian) server:

```bash
curl -fsSL https://raw.githubusercontent.com/gabro89/gabo-ubuntu-server-admin/main/install.sh | sudo bash
```

or from a clone:

```bash
git clone https://github.com/gabro89/gabo-ubuntu-server-admin.git
sudo bash gabo-ubuntu-server-admin/install.sh
```

The **setup wizard** asks a few questions. Press Enter to accept the default for each one:

1. **Language**: the default language of the UI (English, Hungarian, German, Spanish, French or Italian; the wizard itself
   speaks English and Hungarian)
2. **Port**, default **28100**. The wizard checks that the port is free and suggests another one if it isn't.
3. **Password**, at least 8 characters, stored as a PBKDF2 hash, never in plain text
4. **Updates**: whether the UI should tell you when a new version is out, and allow updating from there.
   Optionally **automatic updates**: new app versions are installed by themselves every night between 4 and 5 am
   (log: `sudo journalctl -u gabo-server-admin-autoupdate`). Ubuntu packages are never upgraded automatically.

The app is set up for the **home network**: it listens on every address of the server, and you open it from a
browser on any machine of the network at `http://SERVER_IP:28100/`. If `ufw` or `firewalld` is on, the wizard opens
the port for the local network only (192.168.x, 10.x, 172.16–31.x), without asking.

The wizard also installs missing packages (`python3`, `git`, `sudo`) and sets the program up as a
**systemd service** that starts on every boot.

To just **look at the wizard** without installing anything, run `bash install.sh --demo`. It asks every question,
then only lists what it would do. It needs no root or systemd, so it also runs in Git Bash on Windows.

For an unattended install:

```bash
sudo GSA_PASSWORD='your password' bash install.sh --yes --lang en --port 28100
```

### HTTPS through Tailscale

With [Tailscale](https://tailscale.com) installed and signed in (*Programs*), **HTTPS for this panel** on the
Tailscale card makes the panel reachable at `https://<server>.<your-tailnet>.ts.net`, with a real certificate that
Tailscale renews by itself. It runs `tailscale serve` (port 443 of the server's Tailscale address, passed on to the
panel), so only devices in your Tailscale network reach it, and the home network address keeps working over http.

The first time, Tailscale needs HTTPS certificates allowed for your tailnet: in the
[admin console](https://login.tailscale.com/admin/dns) turn on MagicDNS and, under *HTTPS Certificates*, click
*Enable*; the panel links there when this is missing. If port 443 of the Tailscale address already serves something
else, the panel leaves it alone and says so. Changing the panel's port moves it along; uninstalling turns it off.

### Advanced: behind an HTTPS reverse proxy

To reach it only through an HTTPS proxy on the same server (e.g. Caddy) instead of the home network, install with
`--host 127.0.0.1 --https`. The app then listens only on localhost and marks the sign-in cookie Secure:

```caddy
admin.example.com {
    reverse_proxy 127.0.0.1:28100
}
```

Running `sudo gabo-server-admin config` later keeps this. To go back to the home network:
`sudo gabo-server-admin config --host 0.0.0.0 --no-https`.

A proxy on another machine (or in a Docker container) needs its name in `GSA_ALLOWED_HOSTS` (see [Security](#security)).

## Update

```bash
sudo gabo-server-admin update
```

This goes to the newest **release** on GitHub (the latest `vX.Y.Z` tag), prints what changed and restarts the service
with your settings. Code that is on GitHub but not released yet is not installed, and an update never goes back to an
older release. To try the newest unreleased code anyway: `sudo gabo-server-admin update --main`.
When a newer version is available, a green **"New version"** badge appears in the top bar, and the
*Application update* card offers **Update now**: the server runs the same command and the page reloads by itself.

The web process does not get root rights for this. It only drops a request file into `/var/lib/gabo-server-admin`,
which the `gabo-server-admin-update.path` systemd unit watches; that runs `gabo-server-admin update` as root,
outside the web service. The log is in `/var/log/gabo-server-admin-update.log`.

**Signed releases.** The release tags are signed with SSH, and an update installs a release only if its tag is signed
by a key in `/etc/gabo-server-admin.signers`: the copy already on the server, never the one in the new download. So
someone who gets push access to the GitHub repository, or tampers with the download, still cannot make servers run
their code. The keys come from `release-signers` in the repository (a new key arrives in a release signed by the old
one). This needs git 2.34 or newer (Ubuntu 22.04 and later). `--main` installs unreleased code without the check, as
it is not signed. A fork either signs its releases with its own key and lists it in `release-signers`, or switches
the check off with `GSA_VERIFY_RELEASES=0` in `/etc/gabo-server-admin.env`.

## Management command

| Command | What it does |
|---|---|
| `sudo gabo-server-admin status` | is it running, version, address |
| `gabo-server-admin version` | installed version |
| `sudo gabo-server-admin check` | is there a new version on GitHub |
| `sudo gabo-server-admin update` | update to the latest release and restart (`--main`: the newest unreleased code) |
| `sudo gabo-server-admin config` | run the setup wizard again (port, password, updates) |
| `sudo gabo-server-admin password` | change the password |
| `sudo gabo-server-admin 2fa-off` | switch off two-step sign-in (lost phone) |
| `sudo gabo-server-admin restart` | restart the service (`start` and `stop` also work) |
| `sudo gabo-server-admin logs` | follow the log |
| `sudo gabo-server-admin uninstall` | remove it |

Commands that need root ask for sudo by themselves. Settings are stored in `/etc/gabo-server-admin.env`
(readable only by root) and the program in `/opt/gabo-ubuntu-server-admin`, which is a git clone.

## Features

[docs/functions.md](docs/functions.md) lists every button: what it runs on the server, and what can go wrong.

- The menu has four items, on phones at the bottom of the screen: **Overview** (warnings, system status, backup and updates at
  a glance), **Programs** (installed and recommended programs, Docker containers), **System** (services, timers, ports,
  Ubuntu updates) and **Settings** (backups, this app's update, switching on remotely, language and theme). A red number counts what
  failed there, and the overview lists those failures with a link.
- **Programs** page: Jellyfin, Samba share, Syncthing, Tailscale, AdGuard Home, Uptime Kuma,
  Vaultwarden and Fail2ban, installed with one click (Ubuntu packages or Docker containers with their data in
  `/srv/gabo-apps`), with their web page, status and an uninstall button that keeps the data. The Docker programs
  listen only on the home network address, the Tailscale address and 127.0.0.1 (Docker opens published ports past
  ufw, so a port on every address would be open to the internet on a server with a public address). Until you finish a
  program's own first setup, anyone on the home network can do it instead of you, so do it right after installing.
  A program's card shows when there is a newer version; it is installed only when you press **Update**.
- **System status**: CPU use and load, memory, swap, uptime, temperature, and how full each disk is
  (yellow above 80 %, red above 90 %). It refreshes every 10 seconds while the page is open.
- **Docker containers** (the tab shows when Docker is installed): state and health, CPU and memory, published ports with
  links, restart policy, grouped by Compose project. Start, stop, restart, update (Compose containers), delete, and
  the container's log.
- **Ports**: which program listens on which TCP port, whether it can be reached from the network or only on the
  server, and a link to open the web pages (the services list shows the same links, like `↗ :8096`).
- Installed programs by category, with an **Update** button when their package has a new version and an
  **Uninstall** button (with a preview of what apt removes) in their details. The base system's services are hidden
  behind a switch, and the base system itself cannot be removed from the UI.
- Lists systemd services in two folding groups: **installed programs** (software installed after the base system,
  and your own services) and **system services** (part of the Ubuntu base system). Each shows its package version,
  whether an update is available, and, when you click its name, a few sentences about what the program is (from its
  package description).
- Search by name or description, and quick filters: running, stopped, failed, can be updated, starts at boot.
- Failed services are listed first in red, with a warning above the list.
- **Log** button: the last 200 lines of a service's journal, newest first, errors in red.
- Starts, stops, restarts, enables or disables a service (the last two in its details). The app's own service is protected.
- Checks the Ubuntu package repositories and installs the available upgrades, new kernels too (`apt-get upgrade --with-new-pkgs`,
  not a distribution upgrade).
- **Cleanup**: shows which replaced Docker images, old kernels and unneeded packages can go and how much space they take,
  and removes them after a confirmation.
- **Automatic security updates** (`unattended-upgrades`): whether they are on, when they last ran and what they installed,
  and their log. When they are off, have failed or have not run for a week, the overview warns; one button switches
  them on (installs the package if needed, sets `/etc/apt/apt.conf.d/20auto-upgrades`, enables the apt-daily timers).
- **Timers**: scheduled tasks with their next and last run and its result; run now, enable, disable, log.
- Shows when a restart is needed after updates; restarts or shuts down the server after a confirmation.
- **Disk health**: what each disk reports about itself (SMART), with a warning at the top when one has errors or is failing.
- **Backups**: every night, copies the data of the Docker programs, the shared folder (`/srv/share`) and the settings to
  another disk or a NAS that is mounted on the server, and keeps the last few. The overview warns when a backup failed
  or the disk is missing. A program or the shared folder can be restored from the page; the present data is kept beside
  it. The backup is not encrypted and leaves out `/srv/media`.
- **Switching on remotely**: switches on Wake-on-LAN for the wired network card and keeps it on after restarts
  (a small `gabo-server-admin-wol.service` runs `ethtool` at boot), with the MAC address and how to send the magic
  packet. When shutting down, it can set a time for the server to switch itself back on (the motherboard's wake
  alarm, `rtcwake`). Waking needs another device on the home network (a phone app, the router, another machine), and
  Wake-on-LAN has to be allowed in the BIOS too.
- Shows when a new app version is out, and updates itself from the UI.
- In English, Hungarian, German, Spanish, French and Italian, with a light and a dark theme (Settings → Appearance; by
  default it follows the device). Each browser remembers its own choice.
- **Optional, off by default** (Settings → Security): two-step sign-in with an authenticator app, and an overview of failed
  SSH sign-ins, blocked addresses and the firewall.
- Sign-ins survive restarts and updates; repeated wrong passwords are blocked for 15 minutes.
  Every request needs the session cookie and a per-session token that only the panel's own page has.

## Security

This application performs privileged system administration, so:

- The web process runs as the dedicated unprivileged `gabo-server-admin` user.
- A root-owned helper (`/usr/local/libexec/gabo-server-admin-helper`, called through one sudo rule) accepts only
  fixed operations: listing services, listening ports and Docker containers, acting on a named, existing systemd
  service, timer or container, running `apt-get` updates, switching automatic security updates, Wake-on-LAN and HTTPS through Tailscale, rebooting and
  shutting down (with a wake alarm), writing and restoring backups on a mounted disk, and installing or removing the programs of its
  own fixed catalog (the page only sends a program's name; the commands, images and settings are in the helper).
  It does not expose a shell or arbitrary command execution.
- App updates go through the systemd path unit described above, not through the helper.
- The page opens only by an IP address, `localhost` or the server's own name (also as `name.local`, `name.lan` and
  the like, and as its Tailscale name). Any other name gets *421*: a web page elsewhere cannot point a name of its own
  at the server and reach the panel through your browser (DNS rebinding). Requests from the server itself (an HTTPS
  proxy in front of it) are let through. To open it by another name of yours, add it to `/etc/gabo-server-admin.env`,
  then run `sudo systemctl restart gabo-server-admin`:

  ```bash
  GSA_ALLOWED_HOSTS=admin.example.com,nas.home    # several names: separated by commas; * switches the check off
  ```

  A refused name is also written to the log (`journalctl -u gabo-server-admin`). The setting stays on update and
  reinstall.

On the home network the browser talks plain HTTP to it, so use it only on a network you trust, and never forward
the port to the internet on your router. To reach it from outside, use a VPN (Tailscale, WireGuard).

## Development

Python 3 and Node.js are needed only to run the local checks.

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile server.py admin_helper.py packages.py sysinfo.py
for f in static/*.js; do node --check "$f"; done
node tests/check_i18n.js       # every language has every text, and every key the page uses exists
for f in *.sh; do bash -n "$f"; done
```

To look at the page with sample data, without a server or root:

```bash
python3 dev/preview.py         # then open http://127.0.0.1:8000/?lang=en
python3 dev/smoke.py           # opens every view in headless Chrome/Edge and fails on a script error (CI runs it)
```

The address parameters (language, Wake-on-LAN state, which dialog to open…) are listed at the top of `dev/mock.js`.
When the API answers change, update the sample data there too.

To run the web app locally:

```bash
export GSA_PASSWORD_HASH="$(python3 server.py --hash-password)"   # type the password, then Enter
GSA_COOKIE_SECURE=0 python3 server.py
```

The authenticated UI expects the privileged helper and sudo rule installed on an Ubuntu host; locally you can still
check sign-in, layout, translations and API error handling.

## Releasing a new version (for the developer)

1. While developing, note the changes under `## Unreleased` in `CHANGELOG.md` (optional: if it is empty,
   the commit messages are used).
2. Release with one command (on Windows from Git Bash):
   ```bash
   ./release.sh            # patch: 0.2.0 → 0.2.1   (also: minor, major, or an exact 1.0.0; --dry-run to preview)
   ```
   It runs the checks and tests, updates `VERSION` and `CHANGELOG.md`, commits, creates the signed `vX.Y.Z` tag and
   pushes everything. Signing is set up once per clone (the key's public half must be in `release-signers`):
   `git config gpg.format ssh && git config user.signingkey ~/.ssh/id_ed25519`.
   GitHub Actions then creates the release page under *Releases*.
3. Servers show the update badge within a day (*Check for updates* shows it right away). Only released versions reach
   the servers, so pushing to `main` alone changes nothing there.

## Files

| File | What it is |
|---|---|
| `server.py` | HTTP server and API |
| `admin_helper.py` | the root-owned helper with the fixed list of operations |
| `packages.py` | package facts for the services list: version, description, available update, base system or installed |
| `sysinfo.py` | system status (CPU, memory, disks…) and which listening ports are web pages |
| `static/` | the UI (HTML, JS, CSS, icon) without frameworks or a build step: `core.js` (shared), one script per view (`services.js`, `timers.js`, `overview.js`, `ports.js`, `containers.js`, `apps.js`, `logs.js`), `app.js` (starts the page, loaded last); translations in `lang-XX.js` ([how to add a language](docs/translating.md)), the recommended programs in `catalog.js`, the light and dark theme in `theme.js`. A new script goes in `SCRIPTS` in `server.py` and in `index.html`, in the same order (a test checks it) |
| `install.sh` | setup wizard / reinstall as a systemd service |
| `gabo-server-admin.sh` | the `gabo-server-admin` management command (update, status, config…) |
| `VERSION`, `CHANGELOG.md` | version number and change history |
| `release.sh` | releases a new version (developer tool) |
| `release-signers` | the public keys that sign the releases (servers check updates against their own copy) |
| `docs/functions.md` | every button: what it does on the server, its limits |
| `tests/` | unit tests, and `check_i18n.js` for the translations |
| `dev/` | `preview.py` and `mock.js`: the page with sample data; `smoke.py`: every view in a headless browser |

## License

MIT. See [LICENSE](LICENSE).
