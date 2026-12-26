#!/usr/bin/env bash
# Gabo Ubuntu Server Admin – management command
# Installed as /usr/local/bin/gabo-server-admin by install.sh.   Usage: gabo-server-admin help

main() {
set -euo pipefail

DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
ENV_FILE=/etc/gabo-server-admin.env
UNIT=/etc/systemd/system/gabo-server-admin.service
BIN=/usr/local/bin/gabo-server-admin
SERVICE=gabo-server-admin
APP_USER=gabo-server-admin
SELF="$DIR/gabo-server-admin.sh"
SIGNERS=/etc/gabo-server-admin.signers   # the release keys; install.sh copies them from release-signers

if [ -t 1 ]; then B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; C=$'\e[36m'; N=$'\e[0m'; else B="" G="" Y="" R="" C="" N=""; fi

L=""
[ -r "$ENV_FILE" ] && L="$(sed -n 's/^GSA_LANG=//p' "$ENV_FILE" 2>/dev/null | tail -n 1)"
if [ -z "$L" ]; then case "${LANG:-}${LC_ALL:-}" in hu*|*hu_HU*) L=hu ;; *) L=en ;; esac; fi
m()    { if [ "$L" = hu ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
say()  { printf '%s\n' "$(m "$1" "$2")"; }
ok()   { printf '%s✓%s %s\n' "$G" "$N" "$(m "$1" "$2")"; }
warn() { printf '%s!%s %s\n' "$Y" "$N" "$(m "$1" "$2")" >&2; }
die()  { printf '%s✗ %s%s\n' "$R" "$(m "$1" "$2")" "$N" >&2; exit 1; }

CMD="${1:-help}"
[ $# -gt 0 ] && shift

need_root() {
  if [ "$(id -u)" -ne 0 ]; then
    command -v sudo >/dev/null 2>&1 || die "Rendszergazdaként futtasd." "Run it as root."
    exec sudo bash "$SELF" "$CMD" "$@"
  fi
}

version() { cat "$DIR/VERSION" 2>/dev/null || echo '?'; }
setting() { [ -r "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }

branch() {
  local b; b="$(git -C "$DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  [ -n "$b" ] && [ "$b" != HEAD ] && echo "$b" || echo main
}

# Updates go to the newest release (a vX.Y.Z tag that release.sh made after the tests), not to whatever is on the
# branch: a commit pushed to GitHub reaches the servers only once it is released.
fetch_origin() {
  git -C "$DIR" fetch -q --tags --force origin || die "Nem érhető el a GitHub." "GitHub is not reachable."
}
latest_tag() {
  git -C "$DIR" tag -l 'v[0-9]*' --sort=-v:refname | grep -v -- '-' | head -n 1 || true
}
# The release tag must be signed by a key in $SIGNERS: the copy already on this server, never the one in the new
# download. Someone who can push to the GitHub repository (or tamper with the download) cannot make servers install
# their code without the signing key. Prints why not and returns 1.
signature_ok() {
  local tag=$1 version out
  if [ "$(setting GSA_VERIFY_RELEASES || true)" = 0 ]; then
    warn "A kiadás aláírását nem ellenőrzi (GSA_VERIFY_RELEASES=0 a $ENV_FILE fájlban)." \
         "The release signature is not checked (GSA_VERIFY_RELEASES=0 in $ENV_FILE)."
    return 0
  fi
  if [ ! -s "$SIGNERS" ]; then
    warn "Hiányzik a kiadások kulcsa: $SIGNERS (pótlás: sudo bash $DIR/install.sh --apply)." \
         "The release keys are missing: $SIGNERS (to restore: sudo bash $DIR/install.sh --apply)."
    return 1
  fi
  version="$(git --version | awk '{print $3}')"
  if [ "$(printf '2.34\n%s\n' "$version" | sort -V | head -n 1)" != 2.34 ]; then
    warn "Az aláírás ellenőrzéséhez git 2.34 vagy újabb kell (most: $version)." \
         "Checking the signature needs git 2.34 or newer (found: $version)."
    return 1
  fi
  # gpg.program=false: a tag with an OpenPGP or X.509 signature is never accepted, only the SSH keys in $SIGNERS
  if ! out="$(git -C "$DIR" -c gpg.program=false -c gpg.x509.program=false -c gpg.ssh.allowedSignersFile="$SIGNERS" \
    verify-tag "$tag" 2>&1)"; then
    warn "A(z) $tag kiadást nem írta alá a $SIGNERS kulcsai közül egyik sem." \
         "The release $tag is not signed by any key in $SIGNERS."
    printf '%s\n' "$out" | sed 's/^/   /' >&2
    return 1
  fi
  return 0
}

# "same", "older" (the target is newer: update) or "newer" (the installed code is ahead of the target, e.g. a
# development checkout: never go back)
compare_to() {
  local head target; head="$(git -C "$DIR" rev-parse HEAD)"; target="$(git -C "$DIR" rev-parse "$1^{commit}")"
  if [ "$head" = "$target" ]; then echo same
  elif git -C "$DIR" merge-base --is-ancestor "$head" "$target"; then echo older
  else echo newer
  fi
}

case "$CMD" in
  version|-v|--version)
    printf 'Gabo Ubuntu Server Admin v%s\n' "$(version)"
    git -C "$DIR" log -1 --format="%h  %cd" --date=short 2>/dev/null || true
    ;;

  status)
    [ -r "$ENV_FILE" ] || [ ! -e "$ENV_FILE" ] || need_root "$@"   # the settings file is readable only by root
    printf '%sGabo Ubuntu Server Admin v%s%s  (%s)\n' "$B" "$(version)" "$N" "$DIR"
    if systemctl is-active --quiet "$SERVICE"; then
      ok "Fut." "Running."
    else
      warn "Nem fut. Napló: sudo gabo-server-admin logs" "Not running. Log: sudo gabo-server-admin logs"
    fi
    if [ -r "$ENV_FILE" ]; then
      h="$(setting GSA_HOST)"; p="$(setting GSA_PORT)"; p="${p:-28100}"
      if [ "${h:-127.0.0.1}" = 0.0.0.0 ]; then
        for ip in $(hostname -I 2>/dev/null || hostname); do case "$ip" in *:*) ;; *) echo "   http://$ip:$p/" ;; esac; done
      else
        echo "   http://${h:-127.0.0.1}:$p/"
      fi
      if [ "$(setting GSA_COOKIE_SECURE)" != 0 ]; then
        say "   Csak HTTPS proxyn át lehet belépni (Secure süti)." "   Signing in works only through an HTTPS proxy (Secure cookie)."
      fi
    fi
    if systemctl is-enabled --quiet gabo-server-admin-autoupdate.timer 2>/dev/null; then
      say "   Automatikus frissítés: be (éjjel 4–5, napló: sudo journalctl -u gabo-server-admin-autoupdate)" \
          "   Automatic update: on (4–5 am, log: sudo journalctl -u gabo-server-admin-autoupdate)"
    fi
    systemctl --no-pager --lines=0 status "$SERVICE" 2>/dev/null | sed -n '1,4p' || true
    ;;

  check)
    need_root "$@"
    fetch_origin
    tag="$(latest_tag)"; cur="$(version)"
    [ -n "$tag" ] || die "Nem található kiadás a GitHubon." "No release was found on GitHub."
    case "$(compare_to "$tag")" in
      same)  ok "Naprakész (v$cur)." "Up to date (v$cur)." ;;
      newer) ok "Naprakész (v$cur, újabb a legutóbbi kiadásnál: $tag)." "Up to date (v$cur, newer than the latest release, $tag)." ;;
      older)
        say "Telepítve: v$cur   Elérhető: ${tag#v}" "Installed: v$cur   Available: ${tag#v}"
        if signature_ok "$tag"; then ok "Aláírás rendben." "Signature OK."; fi
        git -C "$DIR" log --oneline --no-decorate "HEAD..$tag" | head -n 20
        say "Frissítés: sudo gabo-server-admin update" "Update with: sudo gabo-server-admin update" ;;
    esac
    ;;

  update|upgrade)
    need_root "$@"
    force=0 follow_branch=0
    for arg in "$@"; do
      case "$arg" in
        --force) force=1 ;;
        --main|--branch) follow_branch=1 ;;   # the newest commit of the branch, released or not (for testing)
        *) die "Ismeretlen kapcsoló: $arg" "Unknown option: $arg" ;;
      esac
    done
    cur="$(version)"; old_rev="$(git -C "$DIR" rev-parse HEAD)"
    say "Frissítések keresése…" "Checking for updates…"
    fetch_origin
    if [ "$follow_branch" = 1 ]; then
      target="origin/$(branch)"
    else
      target="$(latest_tag)"
      [ -n "$target" ] || die "Nem található kiadás a GitHubon." "No release was found on GitHub."
    fi
    new_rev="$(git -C "$DIR" rev-parse "$target^{commit}")"
    relation="$(compare_to "$target")"
    [ "$follow_branch" = 1 ] && [ "$relation" = newer ] && relation=older   # asked for the branch: take it as it is
    if [ "$relation" != older ]; then
      if [ "$force" = 0 ]; then
        if [ "$relation" = newer ]; then
          ok "Már a legújabb verzió fut (v$cur, újabb a legutóbbi kiadásnál: $target)." \
             "Already on the latest version (v$cur, newer than the latest release, $target)."
        else
          ok "Már a legújabb verzió fut (v$cur)." "Already on the latest version (v$cur)."
        fi
        exit 0
      fi
      new_rev="$old_rev"   # --force: install the current code again, never an older release
    fi
    if [ "$old_rev" != "$new_rev" ]; then
      if [ "$follow_branch" = 1 ]; then
        warn "A még ki nem adott kód nincs aláírva: ellenőrzés nélkül települ." \
             "Unreleased code is not signed: it is installed without a check."
      elif signature_ok "$target"; then
        ok "Aláírás rendben: $target" "Signature OK: $target"
      else
        die "A frissítés nem települt." "The update was not installed."
      fi
      if [ -n "$(git -C "$DIR" status --porcelain)" ]; then
        git -C "$DIR" -c user.name=gabo-server-admin -c user.email=root@localhost \
          stash push -q --include-untracked -m "gabo-server-admin update $(date '+%F %T')" || true
        warn "Helyi módosítások félretéve (git stash list)." "Local changes were stashed (git stash list)."
      fi
      git -C "$DIR" reset -q --hard "$new_rev"
      say "Változások:" "Changes:"
      git -C "$DIR" log --oneline --no-decorate "$old_rev..$new_rev" 2>/dev/null | head -n 30 | sed 's/^/   /' || true
    fi
    new="$(version)"
    if ! bash "$DIR/install.sh" --apply; then
      [ "$old_rev" != "$new_rev" ] || die "A telepítés nem sikerült." "The installation failed."
      warn "A telepítés nem sikerült, visszaállítás: v$cur" "The installation failed, going back to v$cur"
      git -C "$DIR" reset -q --hard "$old_rev"
      bash "$DIR/install.sh" --apply || die "A visszaállítás sem sikerült." "Going back failed too."
      die "A frissítés nem sikerült, a v$cur fut tovább." "The update failed; v$cur keeps running."
    fi
    ok "Frissítve: v$cur → v$new" "Updated: v$cur → v$new"
    ;;

  restart)
    need_root "$@"
    systemctl restart "$SERVICE" && ok "Újraindítva." "Restarted."
    ;;

  start|stop)
    need_root "$@"
    systemctl "$CMD" "$SERVICE"
    ;;

  logs|log)
    need_root "$@"
    exec journalctl -u "$SERVICE" -n 100 -f
    ;;

  config|setup)
    need_root "$@"
    exec bash "$DIR/install.sh" "$@"
    ;;

  password|passwd)
    need_root "$@"
    exec bash "$DIR/install.sh" --password
    ;;

  2fa-off)
    need_root "$@"
    rm -f /var/lib/gabo-server-admin/totp.json
    ok "A kétlépcsős belépés ki van kapcsolva, elég a jelszó." "Two-step sign-in is off, the password is enough."
    ;;

  uninstall)
    need_root "$@"
    printf '%s' "$(m 'Biztosan eltávolítod a Gabo Ubuntu Server Admint? [i/N]: ' 'Really uninstall Gabo Ubuntu Server Admin? [y/N]: ')"
    IFS= read -r a </dev/tty || a=""
    case "$(printf '%s' "$a" | tr '[:upper:]' '[:lower:]')" in y|yes|i|igen) ;; *) die "Megszakítva." "Cancelled." ;; esac
    # HTTPS through Tailscale would point at nothing (it is turned off only if it passes on to this panel)
    /usr/local/libexec/gabo-server-admin-helper tailscale-https disable >/dev/null 2>&1 || true
    systemctl disable --now "$SERVICE" gabo-server-admin-update.path gabo-server-admin-autoupdate.timer \
      gabo-server-admin-backup.timer >/dev/null 2>&1 || true
    systemctl disable gabo-server-admin-wol.service >/dev/null 2>&1 || true
    rm -f "$UNIT" "$BIN" /etc/systemd/system/gabo-server-admin-update.service /etc/systemd/system/gabo-server-admin-update.path \
          /etc/systemd/system/gabo-server-admin-autoupdate.service /etc/systemd/system/gabo-server-admin-autoupdate.timer \
          /etc/systemd/system/gabo-server-admin-wol.service \
          /etc/systemd/system/gabo-server-admin-backup.service /etc/systemd/system/gabo-server-admin-backup.timer \
          /etc/sudoers.d/gabo-server-admin /usr/local/libexec/gabo-server-admin-helper /var/log/gabo-server-admin-update.log \
          "$SIGNERS"
    rm -rf /var/lib/gabo-server-admin /var/lib/gabo-server-admin-backup   # the backups themselves stay
    systemctl daemon-reload
    userdel "$APP_USER" 2>/dev/null || true
    ok "Szolgáltatás eltávolítva." "Service removed."
    printf '%s' "$(m "A beállítások ($ENV_FILE) és a program ($DIR) is törlődjön? [i/N]: " "Also delete the settings ($ENV_FILE) and the program ($DIR)? [y/N]: ")"
    IFS= read -r a </dev/tty || a=""
    case "$(printf '%s' "$a" | tr '[:upper:]' '[:lower:]')" in
      y|yes|i|igen)
        rm -f "$ENV_FILE"
        [ "$DIR" = /opt/gabo-ubuntu-server-admin ] && rm -rf "$DIR"
        ok "Minden törölve." "Everything removed." ;;
      *) say "Megmaradt: $ENV_FILE és $DIR" "Kept: $ENV_FILE and $DIR" ;;
    esac
    say "A tűzfalszabályokat (ha voltak) kézzel töröld: sudo ufw status numbered" \
        "Remove firewall rules (if any) by hand: sudo ufw status numbered"
    ;;

  help|-h|--help|*)
    [ "$CMD" = help ] || [ "$CMD" = -h ] || [ "$CMD" = --help ] || warn "Ismeretlen parancs: $CMD" "Unknown command: $CMD"
    printf '%sGabo Ubuntu Server Admin v%s%s\n\n' "$B" "$(version)" "$N"
    say "Használat: gabo-server-admin <parancs>" "Usage: gabo-server-admin <command>"
    echo
    printf '  %s%-22s%s %s\n' \
      "$C" "status" "$N" "$(m 'fut-e, verzió, elérési cím' 'running?, version, address')" \
      "$C" "version" "$N" "$(m 'telepített verzió' 'installed version')" \
      "$C" "check" "$N" "$(m 'van-e új kiadás a GitHubon' 'is there a new release on GitHub')" \
      "$C" "update [--force]" "$N" "$(m 'frissítés a legújabb kiadásra és újraindítás' 'update to the latest release and restart')" \
      "$C" "update --main" "$N" "$(m 'a még ki nem adott legújabb kód (teszteléshez)' 'the newest unreleased code (for testing)')" \
      "$C" "config" "$N" "$(m 'a telepítő varázsló újra (port, jelszó, frissítések)' 'run the setup wizard again (port, password, updates)')" \
      "$C" "password" "$N" "$(m 'jelszó módosítása' 'change the password')" \
      "$C" "2fa-off" "$N" "$(m 'kétlépcsős belépés kikapcsolása (elveszett telefon)' 'switch off two-step sign-in (lost phone)')" \
      "$C" "restart | start | stop" "$N" "$(m 'szolgáltatás kezelése' 'control the service')" \
      "$C" "logs" "$N" "$(m 'napló (Ctrl+C: kilépés)' 'log (Ctrl+C to quit)')" \
      "$C" "uninstall" "$N" "$(m 'eltávolítás' 'uninstall')"
    echo
    say "A root jogot igénylő parancsok maguktól sudo-t kérnek." "Commands that need root ask for sudo automatically."
    ;;
esac
}

main "$@"; exit $?
