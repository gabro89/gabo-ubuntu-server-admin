# Gabo Ubuntu Server Admin

A small, dependency-free web interface for a personal Ubuntu server. It lists systemd services, shows which ones are enabled at boot, manages individual services, checks and installs Ubuntu package updates, updates this application, and can reboot the server.

The backend uses Python's standard library. The browser UI uses plain JavaScript, HTML, and CSS. No Node.js runtime, database, or Python packages are needed.

## Important security boundary

This application performs privileged system administration. It requires a password and runs its web process as a dedicated unprivileged user. A root-owned helper accepts only fixed operations: listing services, acting on a named systemd service, running `apt-get` updates, updating this application from its configured Git remote, and rebooting. It does not expose a shell or arbitrary command execution.

Keep it on a trusted LAN and put it behind HTTPS. The default listener is `127.0.0.1`, intended for a local reverse proxy. Do not expose the HTTP port directly to the public internet. The web session cookie is Secure by default; local HTTP testing requires explicitly setting `GSA_COOKIE_SECURE=0`.

## Install

On the Ubuntu server:

```bash
curl -fsSL https://raw.githubusercontent.com/gabro89/gabo-ubuntu-server-admin/main/install.sh | sudo bash
```

The installer asks for a strong admin password and installs a systemd service. The app listens on `127.0.0.1:28100` by default. Configure a reverse proxy with TLS on the same server, for example with Caddy:

```caddy
admin.example.com {
    reverse_proxy 127.0.0.1:28100
}
```

Then open `https://admin.example.com`. For a private LAN-only setup, use a private DNS name and restrict the proxy with a firewall. Do not configure the app or proxy for unauthenticated access.

### Quick test over SSH

For a first test without setting up a domain or exposing a port, temporarily disable the Secure cookie flag on the server:

```bash
sudo sed -i 's/^GSA_COOKIE_SECURE=1$/GSA_COOKIE_SECURE=0/' /etc/gabo-server-admin.env
sudo systemctl restart gabo-server-admin
```

From your computer, open an SSH tunnel and keep it running:

```bash
ssh -L 28100:127.0.0.1:28100 YOUR_USER@YOUR_SERVER
```

Open `http://127.0.0.1:28100` in your browser and sign in with the installer password. The connection is carried inside SSH. After testing, restore the Secure cookie setting:

```bash
sudo sed -i 's/^GSA_COOKIE_SECURE=0$/GSA_COOKIE_SECURE=1/' /etc/gabo-server-admin.env
sudo systemctl restart gabo-server-admin
```

To select another listen address or port on first install:

```bash
sudo GSA_HOST=127.0.0.1 GSA_PORT=28100 bash install.sh
```

## Features

- Lists systemd services, their active state, and boot enablement.
- Starts, stops, restarts, enables, or disables an individual service.
- Checks Ubuntu package repositories and installs available package upgrades. It uses `apt-get upgrade`, not a distribution upgrade.
- Checks GitHub for a newer app version and updates the app.
- Reboots the server after an explicit confirmation.
- Requires authentication and a per-session CSRF token for administrative actions.

## Management

```bash
sudo gabo-server-admin status
sudo gabo-server-admin update
sudo gabo-server-admin password
sudo gabo-server-admin restart
sudo gabo-server-admin logs
sudo gabo-server-admin uninstall
```

Settings are stored in `/etc/gabo-server-admin.env`. The app and its root-owned helper are installed under `/opt/gabo-ubuntu-server-admin` and `/usr/local/libexec/`. The web process has no general root shell access.

## Development

Python 3 and Node.js are needed only to run the local checks. The production server itself needs Python 3 and systemd.

```bash
python3 -m unittest discover -s tests -v
python3 -m py_compile server.py admin_helper.py
node --check static/app.js
bash -n install.sh gabo-server-admin.sh release.sh
```

To run the web app locally, create a PBKDF2 hash and set `GSA_PASSWORD_HASH`:

```bash
read -r -s -p "Password: " PASSWORD
export GSA_PASSWORD_HASH="$(PASSWORD="$PASSWORD" python3 -c 'import hashlib,os,secrets; p=os.environ["PASSWORD"].encode(); s=secrets.token_bytes(16); n=310000; print("pbkdf2_sha256:{}:{}:{}".format(n,s.hex(),hashlib.pbkdf2_hmac("sha256",p,s,n).hex()))')"
unset PASSWORD
GSA_COOKIE_SECURE=0 python3 server.py
```

The authenticated UI expects the privileged helper and sudo policy installed on an Ubuntu host; local development can still verify login, layout, and API error handling.

## Releases and updates

`release.sh` updates `VERSION` and `CHANGELOG.md`, creates and pushes a version tag, and GitHub Actions publishes a Release for each `vX.Y.Z` tag. The app update check compares the installed version with `main`; publish releases from the main branch so servers can update with:

```bash
sudo gabo-server-admin update
```

## License

MIT. See [LICENSE](LICENSE).
