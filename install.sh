#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/gabro89/gabo-ubuntu-server-admin.git"
APP_DIR="/opt/gabo-ubuntu-server-admin"
APP_USER="gabo-server-admin"
ENV_FILE="/etc/gabo-server-admin.env"
HELPER="/usr/local/libexec/gabo-server-admin-helper"
SUDOERS="/etc/sudoers.d/gabo-server-admin"
UNIT="/etc/systemd/system/gabo-server-admin.service"
PORT="${GSA_PORT:-28100}"
HOST="${GSA_HOST:-127.0.0.1}"
APPLY=0
YES=0
PASSWORD_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --yes) YES=1 ;;
    --password-only) PASSWORD_ONLY=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

if [[ $EUID -ne 0 ]]; then
  echo "Run this installer as root: sudo bash install.sh" >&2
  exit 1
fi

if ! command -v systemctl >/dev/null || [[ ! -d /run/systemd/system ]]; then
  echo "A systemd-based Ubuntu or Debian server is required." >&2
  exit 1
fi

read_setting() {
  local key="$1"
  [[ -f "$ENV_FILE" ]] || return 0
  sed -n "s/^${key}=//p" "$ENV_FILE" | head -n 1
}

make_password_hash() {
  local password confirm
  while true; do
    read -r -s -p "Admin password (at least 14 characters): " password
    echo
    if [[ ${#password} -lt 14 ]]; then
      echo "Use a password with at least 14 characters." >&2
      continue
    fi
    read -r -s -p "Confirm password: " confirm
    echo
    if [[ "$password" != "$confirm" ]]; then
      echo "Passwords do not match." >&2
      continue
    fi
    break
  done
  printf '%s' "$password" | /usr/bin/python3 -c '
import hashlib, secrets, sys
password = sys.stdin.buffer.read()
salt = secrets.token_bytes(16)
iterations = 310000
digest = hashlib.pbkdf2_hmac("sha256", password, salt, iterations)
print("pbkdf2_sha256:{}:{}:{}".format(iterations, salt.hex(), digest.hex()))
'
}

if [[ $PASSWORD_ONLY -eq 1 ]]; then
  [[ -f "$ENV_FILE" ]] || { echo "Configuration not found. Install the application first." >&2; exit 1; }
  HASH="$(make_password_hash)"
  TEMP="$(mktemp)"
  awk -v hash="$HASH" '
    BEGIN { replaced = 0 }
    /^GSA_PASSWORD_HASH=/ {
      if (!replaced) print "GSA_PASSWORD_HASH=" hash
      replaced = 1
      next
    }
    { print }
    END { if (!replaced) print "GSA_PASSWORD_HASH=" hash }
  ' "$ENV_FILE" > "$TEMP"
  install -o root -g "$APP_USER" -m 640 "$TEMP" "$ENV_FILE"
  rm -f "$TEMP"
  systemctl restart gabo-server-admin.service
  echo "Admin password changed."
  exit 0
fi

if [[ $APPLY -eq 0 ]]; then
  if [[ -d "$APP_DIR/.git" ]]; then
    if [[ -n "$(git -C "$APP_DIR" status --porcelain)" ]]; then
      echo "Application directory has local changes; refusing to overwrite them." >&2
      exit 1
    fi
    git -C "$APP_DIR" fetch --quiet origin main
    git -C "$APP_DIR" merge --ff-only origin/main
  else
    command -v git >/dev/null || {
      apt-get update
      DEBIAN_FRONTEND=noninteractive apt-get install -y git
    }
    git clone --branch main "$REPO_URL" "$APP_DIR"
  fi
  if [[ $YES -eq 1 ]]; then
    exec bash "$APP_DIR/install.sh" --apply --yes
  fi
  exec bash "$APP_DIR/install.sh" --apply
fi

if ! command -v python3 >/dev/null; then
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y python3
fi
command -v visudo >/dev/null || {
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y sudo
}

if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin "$APP_USER"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -n "${GSA_PASSWORD_HASH:-}" ]]; then
    HASH="$GSA_PASSWORD_HASH"
  elif [[ $YES -eq 1 ]]; then
    echo "GSA_PASSWORD_HASH must be set when using --yes for a first install." >&2
    exit 1
  else
    HASH="$(make_password_hash)"
  fi
  [[ "$HASH" =~ ^pbkdf2_sha256:[0-9]+:[a-f0-9]{32}:[a-f0-9]{64}$ ]] || {
    echo "GSA_PASSWORD_HASH must be a valid PBKDF2-SHA256 hash." >&2; exit 1;
  }
  PORT="${GSA_PORT:-28100}"
  HOST="${GSA_HOST:-127.0.0.1}"
  [[ "$PORT" =~ ^[0-9]{1,5}$ ]] && (( PORT >= 1 && PORT <= 65535 )) || {
    echo "GSA_PORT must be between 1 and 65535." >&2; exit 1;
  }
  [[ "$HOST" =~ ^[A-Za-z0-9.:_-]+$ ]] || { echo "Invalid listen address." >&2; exit 1; }
  {
    echo "GSA_HOST=$HOST"
    echo "GSA_PORT=$PORT"
    echo "GSA_COOKIE_SECURE=1"
    echo "GSA_PASSWORD_HASH=$HASH"
  } > "$ENV_FILE"
  chown root:"$APP_USER" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
else
  HASH="$(read_setting GSA_PASSWORD_HASH)"
  [[ "$HASH" =~ ^pbkdf2_sha256:[0-9]+:[a-f0-9]{32}:[a-f0-9]{64}$ ]] || {
    echo "The configured GSA_PASSWORD_HASH is missing or invalid." >&2; exit 1;
  }
  HOST="$(read_setting GSA_HOST)"
  PORT="$(read_setting GSA_PORT)"
  HOST="${HOST:-127.0.0.1}"
  PORT="${PORT:-28100}"
  chown root:"$APP_USER" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
fi

install -d -o root -g root -m 755 /usr/local/libexec
install -o root -g root -m 755 "$APP_DIR/admin_helper.py" "$HELPER"
SUDOERS_TEMP="$(mktemp)"
printf '%s ALL=(root) NOPASSWD: %s *\n' "$APP_USER" "$HELPER" > "$SUDOERS_TEMP"
visudo -cf "$SUDOERS_TEMP"
install -o root -g root -m 440 "$SUDOERS_TEMP" "$SUDOERS"
rm -f "$SUDOERS_TEMP"

cat > "$UNIT" <<EOF
[Unit]
Description=Gabo Ubuntu Server Admin
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
EnvironmentFile=$ENV_FILE
Environment=PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/python3 $APP_DIR/server.py
Restart=on-failure
RestartSec=3
PrivateTmp=true
ProtectHome=true
LockPersonality=true
MemoryDenyWriteExecute=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX

[Install]
WantedBy=multi-user.target
EOF

cat > /usr/local/bin/gabo-server-admin <<EOF
#!/bin/sh
exec bash $APP_DIR/gabo-server-admin.sh "\$@"
EOF
chmod 755 /usr/local/bin/gabo-server-admin
chown -R root:root "$APP_DIR"
chmod -R go-w "$APP_DIR"
systemctl daemon-reload
systemctl enable --now gabo-server-admin.service
echo "Installed Gabo Ubuntu Server Admin."
echo "Listening on ${HOST}:${PORT}; use an HTTPS reverse proxy for browser access."
echo "Management command: sudo gabo-server-admin status"
