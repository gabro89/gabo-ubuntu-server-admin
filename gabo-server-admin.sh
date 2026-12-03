#!/usr/bin/env bash
set -euo pipefail

DIR="/opt/gabo-ubuntu-server-admin"
SERVICE="gabo-server-admin.service"
CMD="${1:-help}"
shift || true

need_root() {
  if [[ $EUID -ne 0 ]]; then
    echo "Run this command as root: sudo gabo-server-admin $CMD" >&2
    exit 1
  fi
}

case "$CMD" in
  status)
    systemctl --no-pager status "$SERVICE"
    ;;
  version)
    cat "$DIR/VERSION"
    ;;
  restart)
    need_root
    systemctl restart "$SERVICE"
    ;;
  logs|log)
    need_root
    exec journalctl -u "$SERVICE" -n 100 -f --no-pager
    ;;
  password)
    need_root
    exec bash "$DIR/install.sh" --password-only
    ;;
  update|upgrade)
    need_root
    if [[ -n "$(git -C "$DIR" status --porcelain)" ]]; then
      echo "Application directory has local changes; refusing to overwrite them." >&2
      exit 1
    fi
    git -C "$DIR" fetch --quiet origin main
    if [[ "$(git -C "$DIR" rev-parse HEAD)" == "$(git -C "$DIR" rev-parse origin/main)" ]]; then
      echo "Already up to date ($(cat "$DIR/VERSION"))."
      exit 0
    fi
    git -C "$DIR" merge --ff-only origin/main
    exec bash "$DIR/install.sh" --apply
    ;;
  uninstall)
    need_root
    read -r -p "Remove Gabo Ubuntu Server Admin and its configuration? [y/N] " answer
    [[ "$answer" == [yY] ]] || exit 0
    systemctl disable --now "$SERVICE" || true
    rm -f /etc/systemd/system/"$SERVICE" /etc/sudoers.d/gabo-server-admin
    rm -f /usr/local/libexec/gabo-server-admin-helper /usr/local/bin/gabo-server-admin
    rm -f /etc/gabo-server-admin.env
    systemctl daemon-reload
    userdel gabo-server-admin 2>/dev/null || true
    rm -rf "$DIR"
    echo "Uninstalled."
    ;;
  help|--help|-h)
    cat <<'HELP'
Gabo Ubuntu Server Admin

Usage: gabo-server-admin COMMAND
  status      Show service status
  version     Show installed application version
  update      Update the app from GitHub and restart it
  restart     Restart the web application
  password    Change the web admin password
  logs        Follow the application log
  uninstall   Remove the application and its settings
HELP
    ;;
  *)
    echo "Unknown command: $CMD" >&2
    exit 2
    ;;
esac
