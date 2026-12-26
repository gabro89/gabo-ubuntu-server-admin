# What each function does

What every button runs on the server, what stays afterwards, and its limits. Everything that needs root goes through
`admin_helper.py`, which accepts only these operations. One task runs at a time; its output shows in the task panel.

"CI" says whether the test on real Ubuntu 22.04 and 24.04 servers (`.github/workflows/test.yml`) covers it.

## Overview

| Function | What it does | Good to know | CI |
|---|---|---|---|
| System status | reads `/proc`, `/sys` and the disks, every 10 seconds while the page is open | a network drive that does not answer is left out | yes |
| Disk health | `smartctl -H -A` for each disk when the page opens; the button installs `smartmontools` | does not wake a sleeping disk; disks behind a RAID card, in some USB cases and in virtual machines do not report; a disk can also fail without a sign | partly (virtual disks only) |
| Check for updates (Ubuntu) | `apt-get update`, then a simulated upgrade | the list shows what *Install updates* would install, new kernels too | no |
| Install updates | `apt-get --with-new-pkgs upgrade`, changed settings files are kept | not a release upgrade (22.04 → 24.04); it says when a restart is needed | no |
| Cleanup | lists the Docker images that an update replaced and no container uses, and the packages nothing needs any more; after a confirmation `docker image prune` and `apt-get autoremove` | the running kernel and the base system stay; the image sizes are an upper limit, because images share parts; volumes and data folders are not touched | yes |
| Automatic security updates | sets `/etc/apt/apt.conf.d/20auto-upgrades` and the `apt-daily` timers | installs `unattended-upgrades` if missing; does not cover Docker programs | yes |
| Application update | installs the newest signed release of this panel | a failed update goes back to the previous version | yes |
| Wake-on-LAN | `ethtool … wol g`, and a small service that repeats it at boot | one network card; the BIOS must allow it too | partly |
| Backups: Set up, Back up now | a systemd timer at 02:30 writes `settings`, each Docker program's folder and `/srv/share` as `.tar.gz` files to `<disk>/gabo-backup/<server>/<time>/` | full copies; each program pauses while it is copied; the oldest are deleted; warns when it failed, the disk is missing or there was none for 3 days | yes |
| Backups: Restore | unpacks one program (and starts it) or the shared folder | the present data is moved to `….before-restore-<time>`; delete that by hand; a damaged archive is refused before anything changes | yes |
| Two-step sign-in (optional) | asks for the 6-digit code of an authenticator app after the password; the key is in `/var/lib/gabo-server-admin/totp.json` | off by default; the clocks must be right; no QR code, the key is typed or opened on the phone; lost phone: `sudo gabo-server-admin 2fa-off` | yes |
| Security overview (optional) | reads sshd's journal of the last 7 days, `fail2ban-client status sshd` and `ufw status` | off by default, per browser; changes nothing | partly |
| Language, Theme | stored in this browser only | until one is chosen: the language set at installation, and the device's light or dark setting; the output of tasks and logs stays English | yes |
| Restart, Shut down | `systemctl reboot` / `poweroff`, with a wake time first `rtcwake` | the wake alarm depends on the motherboard | no |

## Services and timers

| Function | What it does | Good to know | CI |
|---|---|---|---|
| Start, Stop, Restart | `systemctl start` / `stop` / `restart` | a stopped service starts again at boot if it is enabled | yes |
| Enable, Disable (in the details) | `systemctl enable --now` / `disable --now` | also starts or stops it now; not shown where systemd does not allow it | no |
| Update | refreshes the package lists, then upgrades this one package | shown when the package lists know a newer version | yes |
| Uninstall (in the details) | shows what apt would remove, then `apt-get remove` | refused if a part of the base system would go too; settings stay | yes |
| Log | the last 200 lines of the journal | | yes |
| Timers: Run now, Enable, Disable | starts the timer's service; `systemctl enable --now` / `disable --now` | | yes |

## Containers and ports

| Function | What it does | Good to know | CI |
|---|---|---|---|
| Start, Stop, Restart, Log | the same `docker` commands | | yes |
| Update | `docker compose pull` and `up -d` for that service | only for Compose containers whose compose file is on the server; the last line says whether there was a newer image; the old image stays on the disk until a *Cleanup* | yes |
| Newer version available | once a day, asks each image's registry (through Docker) whether its name leads to another image now; nothing is downloaded or installed | only Compose containers; an image with a fixed version (`:10.9.11`) shows nothing when `:10.10` comes out; off when the update check is off | yes |
| Delete | `docker rm -f` | the image and the volumes stay | yes |
| Ports | `ss -ltnp`, and a short request to see which ones are web pages | TCP only | yes |

## Programs

| Program | Installed as | Data | Page | After installing |
|---|---|---|---|---|
| Jellyfin | Docker | `/srv/gabo-apps/jellyfin`, films in `/srv/media` | 8096 | create the admin user, choose `/media` |
| Syncthing | Docker | `/srv/gabo-apps/syncthing` | 8384 | set a user name and password |
| Uptime Kuma | Docker (version 1) | `/srv/gabo-apps/uptime-kuma` | 3001 | create the admin user |
| Vaultwarden | Docker | `/srv/gabo-apps/vaultwarden` | 8222 | the Bitwarden apps need HTTPS (see its card) |
| AdGuard Home | Docker | `/srv/gabo-apps/adguardhome` | 3000 (8053 if 80 was left in its setup) | finish the setup, then set the server as DNS server in the router |
| Samba share | Ubuntu package | `/srv/share` | – | open `\\server\share` with the server's user name |
| Fail2ban | Ubuntu package | – | – | nothing, SSH is protected at once |
| Tailscale | Tailscale's package | – | – | sign in from its card; it can also give this panel HTTPS |

| Function | What it does | Good to know | CI |
|---|---|---|---|
| Install | the Ubuntu package, or a `compose.yaml` in the program's folder and `docker compose up -d` | installs Docker if it is missing; an edited older compose file is kept as `.bak-<time>` | 5 of 8 programs |
| Update | Docker: as for containers; package: as for services | the button is green when there is a newer version | Docker |
| Start | starts the stopped container or service | | no |
| Home network only | moves the program's ports to the server's current addresses | shown when the server's address changed, or for programs installed before 0.16 | yes |
| Installed another way | shown as installed, with Open and Start | found by service name, container image or name; a program started by hand is not seen | yes |
| Uninstall | `docker compose down` or `apt-get remove` | data and settings stay; delete the folder by hand if you do not need them | yes |

## Known limits

- Docker installed as a snap cannot read `/srv/gabo-apps`, so the Docker programs need Docker from Ubuntu's or Docker's packages.
- Backups leave out `/srv/media`, containers not installed from *Programs*, and Tailscale's sign-in. They are not
  encrypted. The disk or NAS must be mounted on the server; the panel does not mount it. Only restore from a disk you
  trust: a program's `compose.yaml` comes back with it and is started as root.
- The settings (`settings.tar.gz`: the panel's, Samba's and Fail2ban's files and `/etc/fstab`) are restored by hand:
  `sudo tar -xzf settings.tar.gz -C /tmp/settings`, then copy back what you need.
- To move to a new server: install the panel, mount the same disk, set up backups there, then restore each program.
- If the power fails during an application update, run `sudo gabo-server-admin update --force` on the server.
