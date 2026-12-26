# Changelog

<!-- Write new changes under "Unreleased"; release.sh turns it into the version heading. -->

## Unreleased

## 1.0.0 – 2026-12-26

- **New languages: German, Spanish, French and Italian**, beside English and Hungarian. Choose on the sign-in page or under
  Settings → Appearance; `install.sh --lang de` sets the default.
- **Light or dark theme** can be chosen under Settings → Appearance. By default it still follows the device.
- **New: disk health.** The overview shows what each disk reports about itself (SMART): healthy, has errors or failing, with
  its temperature, age and wear, and warns at the top before a disk fails. One button installs `smartmontools` for it.
- **New: Docker programs show when there is a newer version** (asked for once a day). It is still installed only when you
  press Update. Turning off the update check (`GSA_UPDATE_CHECK=0`) turns this off too.
- **New: Cleanup** under System → Ubuntu updates: lists the replaced Docker images, old kernels and packages nothing needs any
  more, with their size, and removes them after a confirmation.

## 0.19.0 – 2026-12-26

- **New menu with four items**: Overview, Programs, System and Settings; on phones it is at the bottom of the screen. The
  old addresses (`#services`…) still work. The overview starts with whether everything is fine, or with what is not (an
  almost full disk too), then links to your running programs, and shows backups and updates in one line each.
- **Two optional security functions** under Settings, both off by default: **two-step sign-in** with an authenticator app
  (lost phone: `sudo gabo-server-admin 2fa-off`), and a **security overview** with the failed SSH sign-ins of the last
  7 days, the addresses Fail2ban blocks and the state of the firewall.

## 0.18.0 – 2026-12-26

- **New: backups.** Every night, the data of the Docker programs, the shared folder and the settings are copied to another
  disk or a NAS mounted on the server. The overview shows the last one and warns when it failed or the disk is missing.
  A program or the shared folder can be restored from the page; the present data is kept beside it.
- **Security: the sign-in cookie alone no longer opens the panel.** Browsers send a cookie to every port of a server,
  so another program on it could have read the panel's cookie and used it. Every request now also needs a token that
  only the panel's own page has. After this update you have to sign in once more.
- **Security:** a container whose image carries forged Docker Compose labels can no longer make **Update** run a Compose
  file of the image's choice as root.
- **Security:** passwords are checked one at a time, and the limit of wrong passwords counts a whole IPv6 network (/64) as
  one address. Release signatures are accepted only from the SSH keys in `/etc/gabo-server-admin.signers`, never from
  a key in root's GnuPG keyring. The folders of newly installed Docker programs (Vaultwarden's database) can be read
  only by root, and a new Samba share accepts only the home network and Tailscale.
- **Fixed: a restart of the panel no longer kills a running package installation** (nightly update, password change,
  `needrestart`), which could leave dpkg half configured. The panel does not start its own update while a task runs.
- **Fixed: a failed app update goes back to the version before it** instead of staying half installed and calling itself
  up to date.
- **Fixed: new kernels are shown and installed** by the Ubuntu updates (`apt-get upgrade --with-new-pkgs`); before, they
  were left out without a word.
- **Fixed: "Home network only" changes only the ports** in a program's `compose.yaml`; before, it wrote the whole file
  again and your own edits were lost. A new installation keeps an edited old file as `compose.yaml.bak-<time>`.
  Reinstalling the Samba share keeps the shares you added after it in `smb.conf`.
- **Fixed:** the CPU, memory and disk bars always looked full in the browser.
- **Fixed:** the page no longer freezes when a network drive does not answer; a task's result is always shown, also when it
  ends at once or the panel restarts meanwhile; a slow answer can no longer enable the button of another question;
  an expired sign-in no longer leaves an invisible window over the sign-in page.
- **Fixed:** services started from a template (`wg-quick@wg0`, `postgresql@16-main`) are listed; one broken package
  repository no longer blocks installing programs; Tailscale installs on Debian; AdGuard Home's failed installation
  always gives port 53 back to Ubuntu's resolver; package scripts that need writable and executable memory (Java) run.
- **New look**, light or dark after the device's setting. The menu stays at the top, a running task and the messages float
  over the page, and on phones and tablets the tables become stacked rows with larger buttons.
- A service's row shows only what you use often (start or restart and stop, log, update); **Enable / Disable** moved into
  its details, which open when you click its name.
- **Fixed:** the panel could refuse some of the page's own files when the browser asked for all of them at once.
- **Programs can be updated from their own card**, with the answer whether there was a newer version; a stopped one can be
  started there. When Docker is stopped, the programs no longer look uninstalled, and a button starts it.
- **Fixed: a program that is already on the server is no longer offered for installation.** Jellyfin, Syncthing, Uptime
  Kuma, Vaultwarden and AdGuard Home are also recognised when they run as a service or in a container of another name.
  The page does not install a second one, and no longer offers to uninstall a container that it did not install.
- **AdGuard Home** is installed on the home network and Tailscale addresses only, like the other programs: its setup page is
  no longer open on every address, it works when ufw is on, and the server's own DNS settings are left alone. One that is
  already set up stays as it is. Its DHCP server is not available this way.
- **Fixed:** updating one package refreshes the package lists first; with old lists it failed with *404 Not Found*.
- **Fixed:** running the setup wizard again keeps `--host` and `--https`; before, it went back to plain HTTP on every address.
- **Fixed:** Enable / Disable shows only where systemd allows it, and the question says that the service starts or stops
  now too. The package check shows a list instead of raw data.
- At most 40 connections at once from one address, so half-sent requests cannot use up the server's memory.
- Starting a service or container no longer asks for confirmation; lists keep their open rows when they refresh.

## 0.17.0 – 2026-12-05

- **Security: signed releases.** Release tags are now signed (SSH signature), and `gabo-server-admin update` (also
  from the UI and the nightly automatic update) installs a release only if its tag is signed by a key in
  `/etc/gabo-server-admin.signers`, the copy already on the server. Someone with push access to the GitHub repository
  can no longer make servers install their code. `gabo-server-admin check` shows whether the new release's signature
  is valid. Needs git 2.34 or newer (Ubuntu 22.04+); `GSA_VERIFY_RELEASES=0` in the settings file switches it off
  (for forks). This release is the first signed one: the update to it is not checked yet, every later one is.

## 0.16.0 – 2026-12-05

- **Security: Docker programs only on the home network.** Jellyfin, Syncthing, Uptime Kuma and Vaultwarden now
  publish their ports only on the server's home network address (192.168.x, 10.x, 172.16–31.x), its Tailscale
  address and 127.0.0.1, instead of every address. Docker opens published ports past ufw, so on a server with a
  public address their first-run setup pages (and Vaultwarden's sign-up) were open to the internet. A program
  installed by an earlier version, or one whose server address has changed since, shows a warning and a **Home network
  only** button that restarts it on the current addresses (image and data stay). `net.ipv4.ip_nonlocal_bind` is
  switched on (`/etc/sysctl.d/60-gabo-server-admin.conf`), so the programs still start at boot when Docker comes up
  before the network or Tailscale has its address. AdGuard Home runs on the host network and is not affected: its
  setup page chooses the addresses.
- **Security:** changing the password (`sudo gabo-server-admin password` or the setup wizard) now signs out every
  browser that was signed in; before, saved sign-ins stayed valid for up to 8 hours.
- **Security:** sign-in attempts sent at the same moment no longer all slip under the limit of 8 per 15 minutes: an
  attempt is counted before the password is checked.
- **Security:** a client that stops halfway through a request is cut off after 30 seconds instead of holding a
  connection open forever.
- Installing, removing and upgrading packages waits up to 10 minutes when the daily automatic update is holding the
  apt lock, instead of failing at once with "Could not get lock". The installer waits too (on a fresh server the
  first automatic update often runs just then).
- The Samba share password is refused if it is longer than 128 characters or has a line break in it (`smbpasswd`
  would have failed on it). A damaged saved sign-in file no longer stops the panel from starting.

## 0.15.0 – 2026-12-04

- **HTTPS through Tailscale:** on the Tailscale card, *HTTPS for this panel* makes the panel reachable at
  `https://<server>.<tailnet>.ts.net` with a real certificate (`tailscale serve`; Tailscale renews it). If HTTPS
  certificates are not allowed in the tailnet yet, it links to the admin console page where they are switched on; a
  port 443 that already serves something else is left alone. It follows a port change and is turned off on uninstall.
- Behind a proxy on the same server (Caddy, `tailscale serve`) the sign-in attempt limit now counts each client
  separately (by the address the proxy passes on), instead of all of them together.
- The Vaultwarden note gives the exact `tailscale serve` command, on port 8443 (443 is for the panel).

## 0.14.0 – 2026-12-04

- For development: the page's script (`static/app.js`, almost 1900 lines) is split into one file per view plus
  `core.js` (shared) and `app.js` (starts the page). Nothing changes on the page. A test checks that the server serves
  every file and that `index.html` loads the scripts in the right order.

## 0.13.0 – 2026-12-04

- **Host header check** against DNS rebinding: the page opens only by an IP address, `localhost` or the server's own
  name (also `name.local`, `name.lan`…, and its Tailscale name); any other name gets *421* with what to do. More names:
  `GSA_ALLOWED_HOSTS=admin.example.com` in `/etc/gabo-server-admin.env`. An HTTPS proxy on the same server keeps
  working as it is.

## 0.12.0 – 2026-12-04

- **Fix for Ubuntu 22.04:** the panel could not do anything that needs root there (the lists stayed empty with an
  error), because on systemd 249 three of the service's sandbox options also block sudo. The installer now checks this
  and leaves those options out where they would. Servers that are already installed are fixed by the next update.
- A program from *Recommended programs* is now also started right after it is installed (on Ubuntu 22.04 fail2ban
  could stay stopped). fail2ban also starts on a server without `/var/log/auth.log` (no rsyslog): it then reads the
  systemd journal, as it does by default on 24.04.
- **Updates go to the newest release**, not to the newest commit: `gabo-server-admin update`, the nightly automatic
  update and **Update now** in the UI all install the latest `vX.Y.Z` tag, and never go back to an older one. Code that
  is pushed but not released no longer reaches the servers. `gabo-server-admin update --main` still installs the newest
  unreleased code for testing; `gabo-server-admin check` compares with the latest release. A new install with
  `curl … | sudo bash` also starts from the latest release (unless `GSA_BRANCH` is given).
- For development: `dev/preview.py` shows the page with sample data (no server or root needed), and `dev/smoke.py`
  opens every view in a headless browser. CI now runs it, checks the translations (`tests/check_i18n.js`), and tests
  the installation on both Ubuntu 22.04 and 24.04.

## 0.11.0 – 2026-12-04

- **Switching on remotely** card on the overview. **Wake-on-LAN**: lists the network cards with their MAC and IP
  address, whether each supports it and whether it is on; **Switch on** sets it with `ethtool` and keeps it on after
  restarts with `gabo-server-admin-wol.service` (and tells NetworkManager, where it runs). Wi-Fi cards are marked, since
  Wake-on-LAN needs a cable. When it is on, the card says how to wake the server: a phone app, the router, or
  `wakeonlan <MAC>` from another machine; and that the BIOS has to allow it too.
- **Scheduled power-on**: the Shut down dialog can set a time for the server to switch itself back on. The wake alarm of
  the motherboard is set first (`rtcwake`); if that fails, the server stays on.
- `gabo-server-admin uninstall` also removes the Wake-on-LAN unit.

## 0.10.0 – 2026-12-04

- **Automatic security updates** in the System updates card: whether Ubuntu installs security fixes by itself
  (`unattended-upgrades`), when it last ran, what it installed last, the next run, whether it restarts by itself, and
  its log. The overview warns when they are off, when the last run failed, or when they have not run for a week.
- **Switch on** installs `unattended-upgrades` if it is missing, sets both switches in `/etc/apt/apt.conf.d/20auto-upgrades`
  (other lines of the file stay) and enables the apt-daily timers; it says so if another apt setting still keeps them
  off. **Switch off** asks first.

## 0.9.0 – 2026-12-04

- The page is split into tabs: **Overview** (server, restart and shut down, system status, updates), **Services**,
  **Timers**, **Containers**, **Ports** and **Recommended programs**. Each tab has its own address (`#services`,
  `#ports`…), so it can be bookmarked; the old `#server` address opens the overview.
- A red number on the Services, Timers and Containers tabs counts the failed services, failed timer runs and
  containers that stopped with an error; the overview lists them, each with a link to its tab.
- The Containers tab is hidden when Docker is not installed.
- On a narrow screen the tabs scroll sideways.

## 0.8.0 – 2026-12-04

- **Timers** card: the scheduled tasks of systemd (backups, cleanups, certificate renewals…) with their schedule,
  next run, last run and whether it succeeded; failed ones are red and listed first. **Run now**, enable or
  disable, and the log of the task. The base system's timers are hidden like its services, behind the same switch.
  The app's own update timer is managed with `gabo-server-admin config`, so it cannot be changed here.
- **Shut down** button next to "Restart server", with a confirmation.

## 0.7.0 – 2026-12-04

- New **Recommended programs** page (menu at the top): eight popular home-server programs, installed with one
  click, grouped as media (Jellyfin), files (Samba share, Syncthing), network and remote access (Tailscale,
  AdGuard Home), monitoring and security (Uptime Kuma, Vaultwarden, Fail2ban). Each card says what the program is
  good for, whether it is installed and running, and opens its web page.
  - Ubuntu packages where that is simple (Samba, Fail2ban; Tailscale from Tailscale's own repository), Docker
    containers for the rest, with their settings and data in `/srv/gabo-apps/<program>`. Docker and Compose are
    installed first when needed.
  - Samba asks for a password and shares `/srv/share` as `\\server\share` for the server's user; its ports are
    opened for the home network when ufw or firewalld is on. Tailscale gets a sign-in button.
  - Uninstalling keeps the settings and the data, so a reinstall continues where it left off.

- Installed programs are listed by category (media, files and sharing, network, web servers, security…).
  The services of the Ubuntu base system are hidden; a switch under the list shows them. A failed one still
  shows up in the warning, and "Show them" brings it into view.
- Click a program's name for its details: what it is, its package, version, website and web page. This replaces
  the ⓘ tooltip.
- **Update** button next to a program whose package has a new version: it updates only that package.
- **Uninstall** in the details: first it shows exactly which packages apt would remove, then asks. Removing
  anything that belongs to the base system (required or important packages, the `ubuntu-*` metapackages,
  SSH server, sudo and the like) is refused by the root helper.
- Containers started with Docker Compose get an **Update** button (pull the newer image, recreate the container),
  and every container a **Delete** button (the image and the data volumes stay).
- The log window lists the newest entries at the top, with the time, the source and the message in columns;
  errors are red, warnings yellow. Lines without their own time stamp (stack traces) stay with their entry.

## 0.6.0 – 2026-12-04

- **Docker containers** card, shown when Docker is installed: each container with its image, state (failed and
  unhealthy ones in red), CPU and memory use, published ports (web pages as links) and restart policy, grouped by
  Compose project. Start, stop and restart buttons, and a **Log** button with the last 200 lines of its output.
  In the ports list, Docker's port forwarder (`docker-proxy`) shows the container's name.
- Fixed: the log window and the task output showed the text as one quoted line with `\n` marks instead of separate lines.

## 0.5.0 – 2026-12-04

- **System status** card under the server name: CPU use with the load average, memory, swap, uptime and temperature,
  plus a bar for each disk (yellow above 80 %, red above 90 %). It refreshes every 10 seconds while the tab is visible.
- **Ports** card: the listening TCP ports with the program and service behind them, and whether they are reachable
  from the network or only on the server. Web pages get an **Open** link, and their service row a `↗ :port` link.
  To tell web pages apart, the app sends one `HEAD /` request to each port (not to SSH, mail, database and similar
  ports) and remembers the answer for 30 minutes.
- The app's service now sees `/home` read-only (`ProtectHome=read-only` instead of hiding it), so disks mounted
  there show up in the disk list.

## 0.4.0 – 2026-12-04

- Search the services by name or description, and filter them: running, stopped, failed, can be updated, starts at boot.
  Groups with matches open by themselves while filtering.
- Failed services are listed first, in red, with a warning above the list ("Show them" filters to them).
  Fixed: failed services were shown as "unknown", because `systemctl` marks their line with a "●".
- **Log** button for every service (the app's own too): the last 200 lines of its journal in a window.

## 0.3.0 – 2026-12-04

- Services come in two folding groups: *Installed programs* (open) and *System services* (folded). The system ones
  are those that belong to the Ubuntu base system (`ubuntu-server`, `ubuntu-minimal` and the required packages,
  with what they pull in); everything else, and services without a package, count as installed.
- Each service shows the version of its package and, in green, the new version when an update is available.
- ⓘ next to a service tells what the program is, from its package description (tooltip, or tap to open).

## 0.2.1 – 2026-12-04

- The setup wizard is set up for the home network and asks fewer questions: no more questions about where it is
  reachable from or HTTPS. It listens on every address and you open it from a browser at `http://SERVER_IP:28100/`.
  If `ufw` or `firewalld` is on, the port is opened for the local network only, without asking.
  (`--host 127.0.0.1 --https` still sets it up behind an HTTPS reverse proxy.)
- The admin password needs at least 8 characters instead of 14.

## 0.2.0 – 2026-12-04

- New setup wizard, like Gabo Commander's: English or Hungarian, port with a free-port check, where it is reachable
  from, HTTPS or plain HTTP, password, update notice and nightly automatic updates. Summary before installing,
  optional `ufw`/`firewalld` rule, `--demo` to try it without changing anything, `--yes` for unattended installs.
- The management command learned `config`, `check`, `start` and `stop`, asks for sudo by itself and speaks Hungarian too.
- The UI is available in English and Hungarian (HU / EN in the top bar).
- A "New version" badge appears when a new release is out; *Update now* installs it from the UI and reloads the page.
  The update runs in its own systemd unit, so the app's restart no longer cuts it off, and the app is now really
  restarted after an update.
- Sign-ins survive restarts and updates.
- The settings file is readable only by root; the root helper no longer handles app updates.
- `release.sh` keeps an `## Unreleased` section, runs the checks and tests, and asks before pushing.
- CI installs the app on a fresh runner and tests signing in, a service action, the update command and updating from the UI.

## 0.1.2 - 2026-12-03

- Read the installer password from the terminal when invoked through a pipe.
- Document a private SSH-tunnel path for first-time browser testing.

## 0.1.1 - 2026-12-03

- Normalize repository text files to LF so shell checks pass on Linux.

## 0.1.0 - 2026-12-03

- Initial release with authenticated systemd service management.
- Add server reboot, Ubuntu package update, and app update controls.
- Add root-owned helper, setup installer, and versioned GitHub releases.
