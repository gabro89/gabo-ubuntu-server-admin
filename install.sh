#!/usr/bin/env bash
# Gabo Ubuntu Server Admin – install / setup wizard
#
#   One-liner:
#     curl -fsSL https://raw.githubusercontent.com/gabro89/gabo-ubuntu-server-admin/main/install.sh | sudo bash
#
#   From a clone:
#     git clone https://github.com/gabro89/gabo-ubuntu-server-admin.git && sudo bash gabo-ubuntu-server-admin/install.sh
#
#   Non-interactive (the first install needs GSA_PASSWORD or GSA_PASSWORD_HASH in the environment):
#     sudo GSA_PASSWORD='a long password' bash install.sh --yes --lang en --port 28100
#
#   Options: --yes  --lang en|hu|de|es|fr|it  --port N  --no-update-check
#            --auto-update / --no-auto-update   (install new app versions by itself every night, 4–5 am)
#            --apply      (rewrite the service from the saved settings, no questions – used by "gabo-server-admin update")
#            --password   (only change the password)
#            --demo       (walk through the wizard without changing anything; no root or systemd needed,
#                          also runs in Git Bash on Windows)
#   Advanced: --host 127.0.0.1 --https   (only behind an HTTPS reverse proxy, instead of the home network)
#
# The program lives in /opt/gabo-ubuntu-server-admin as a git clone, so "sudo gabo-server-admin update" can pull
# new versions. The web process runs as the unprivileged "gabo-server-admin" user; a root-owned helper accepts
# only a fixed list of operations.

main() {
set -euo pipefail
umask 022

REPO_URL_DEFAULT="https://github.com/gabro89/gabo-ubuntu-server-admin.git"
BRANCH="${GSA_BRANCH:-main}"
DEST=/opt/gabo-ubuntu-server-admin
APP_USER=gabo-server-admin
ENV_FILE=/etc/gabo-server-admin.env
HELPER=/usr/local/libexec/gabo-server-admin-helper
SUDOERS=/etc/sudoers.d/gabo-server-admin
SIGNERS=/etc/gabo-server-admin.signers   # the keys that sign the releases (copied from release-signers)
UNIT=/etc/systemd/system/gabo-server-admin.service
UPD_UNIT=/etc/systemd/system/gabo-server-admin-update.service
UPD_PATH=/etc/systemd/system/gabo-server-admin-update.path
UPD_LOG=/var/log/gabo-server-admin-update.log
STATE_DIR=/var/lib/gabo-server-admin
AUTO_UNIT=/etc/systemd/system/gabo-server-admin-autoupdate.service
AUTO_TIMER=/etc/systemd/system/gabo-server-admin-autoupdate.timer
BIN=/usr/local/bin/gabo-server-admin
SERVICE=gabo-server-admin
DEFAULT_PORT=28100
MIN_PW=8

ORIG_ARGS=("$@")
MODE=wizard
ASSUME_YES=0
DEMO=0
OPT_PORT="" OPT_HOST="" OPT_LANG="" OPT_UPD="" OPT_AUTO="" OPT_HTTPS=""
while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) ASSUME_YES=1 ;;
    --apply) MODE=apply; ASSUME_YES=1 ;;
    --password|--password-only) MODE=password ;;
    --port) OPT_PORT="${2:-}"; shift ;;
    --host) OPT_HOST="${2:-}"; shift ;;
    --lang) OPT_LANG="${2:-}"; shift ;;
    --https) OPT_HTTPS=1 ;;
    --no-https) OPT_HTTPS=0 ;;
    --no-update-check) OPT_UPD=0 ;;
    --auto-update) OPT_AUTO=1 ;;
    --no-auto-update) OPT_AUTO=0 ;;
    --demo) DEMO=1 ;;
    -h|--help) sed -n '2,24p' "${BASH_SOURCE[0]:-/dev/null}" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option / ismeretlen kapcsoló: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ "$DEMO" = 1 ] && [ "$MODE" != wizard ]; then
  echo "--demo only works with the wizard (not with --apply / --password) · a --demo csak a varázslóval megy" >&2; exit 2
fi

# ------------------------------------------------------------------ output
if [ -t 1 ]; then
  B=$'\e[1m'; D=$'\e[2m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; C=$'\e[36m'; N=$'\e[0m'
else
  B="" D="" G="" Y="" R="" C="" N=""
fi
L=en
# the wizard speaks Hungarian and English; the page (GSA_LANG) more languages
[ "${OPT_LANG:-}" = hu ] && L=hu
if [ -z "${OPT_LANG:-}" ]; then
  if [ -r "$ENV_FILE" ] && grep -q '^GSA_LANG=hu' "$ENV_FILE" 2>/dev/null; then L=hu
  elif [ -r "$ENV_FILE" ] && grep -q '^GSA_LANG=.' "$ENV_FILE" 2>/dev/null; then L=en
  else case "${LANG:-}${LC_ALL:-}" in hu*|*hu_HU*) L=hu ;; esac
  fi
fi

m()     { if [ "$L" = hu ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
say()   { printf '%s\n' "$(m "$1" "$2")"; }
info()  { printf '%s→%s %s\n' "$C" "$N" "$(m "$1" "$2")"; }
ok()    { printf '%s✓%s %s\n' "$G" "$N" "$(m "$1" "$2")"; }
warn()  { printf '%s!%s %s\n' "$Y" "$N" "$(m "$1" "$2")" >&2; }
die()   { printf '%s✗ %s%s\n' "$R" "$(m "$1" "$2")" "$N" >&2; exit 1; }
title() { printf '\n%s%s%s\n' "$B" "$(m "$1" "$2")" "$N"; }

# visible width in characters: without colour codes and UTF-8 continuation bytes (accents don't shift the frame)
vlen() { local n; n=$(printf '%s' "$1" | sed $'s/\e\\[[0-9;]*m//g' | LC_ALL=C tr -d '\200-\277' | wc -c); echo $((n)); }
pad()  { local n; n=$(vlen "$1"); printf '%s%*s' "$1" $(($2 > n ? $2 - n : 0)) ''; }
rule() { [ "$1" -gt 0 ] && printf '%*s' "$1" '' | sed 's/ /─/g'; return 0; }
# box COLOUR "title" "line" ...   – framed box; lines may be empty, the title may be left out
box() {
  local col=$1 t=$2 w=30 n l; shift 2
  n=$(vlen "$t"); [ $((n + 2)) -le $w ] || w=$((n + 2))
  for l in "$@"; do n=$(vlen "$l"); [ "$n" -le "$w" ] || w=$n; done
  if [ -n "$t" ]; then
    printf '%s╭─ %s%s%s %s╮%s\n' "$col" "$B" "$t" "$N$col" "$(rule $((w - $(vlen "$t") - 1)))" "$N"
  else
    printf '%s╭%s╮%s\n' "$col" "$(rule $((w + 2)))" "$N"
  fi
  for l in "$@"; do printf '%s│%s %s %s│%s\n' "$col" "$N" "$(pad "$l" "$w")" "$col" "$N"; done
  printf '%s╰%s╯%s\n' "$col" "$(rule $((w + 2)))" "$N"
}
row() { printf '%s %s' "$(pad "$1" 22)" "$2"; }   # summary line: key + value
STEPS=3
step() {   # step N "cím" "title"   → ●●○○○  2/5  Access
  local d="" k
  for ((k = 1; k <= STEPS; k++)); do if [ "$k" -le "$1" ]; then d+="●"; else d+="○"; fi; done
  printf '\n%s%s%s  %s%d/%d  %s%s\n' "$C" "$d" "$N" "$B" "$1" "$STEPS" "$(m "$2" "$3")" "$N"
}
demo()  { printf '%s[demo]%s %s\n' "$Y" "$N" "$(m "$1" "$2")"; }   # what the real installer would do

HAVE_TTY=0
if [ "$ASSUME_YES" = 0 ] && { : </dev/tty; } 2>/dev/null; then HAVE_TTY=1; fi
if [ "$ASSUME_YES" = 0 ] && [ "$HAVE_TTY" = 0 ]; then
  die "Nincs terminál a kérdésekhez. Futtasd terminálból, vagy add meg: --yes" \
      "No terminal for the questions. Run it from a terminal, or pass --yes"
fi

# ask VAR "kérdés" "question" default
ask() {
  local __v=$1 __def=${4:-} __a=""
  if [ "$ASSUME_YES" = 1 ]; then printf -v "$__v" '%s' "$__def"; return; fi
  printf '%s%s%s [%s]: ' "$B" "$(m "$2" "$3")" "$N" "$__def" >/dev/tty
  IFS= read -r __a </dev/tty || __a=""
  printf -v "$__v" '%s' "${__a:-$__def}"
}
# yesno "kérdés" "question" y|n   → 0 = yes
yesno() {
  local def=$3 a=""
  if [ "$ASSUME_YES" = 1 ]; then [ "$def" = y ]; return; fi
  while :; do
    printf '%s%s%s [%s]: ' "$B" "$(m "$1" "$2")" "$N" "$(m "$([ "$def" = y ] && echo I/n || echo i/N)" "$([ "$def" = y ] && echo Y/n || echo y/N)")" >/dev/tty
    IFS= read -r a </dev/tty || a=""
    a="$(printf '%s' "${a:-$def}" | tr '[:upper:]' '[:lower:]')"
    case "$a" in y|yes|i|igen) return 0 ;; n|no|nem) return 1 ;; esac
  done
}
# choose VAR default "opt1" "opt2" ...   (options already translated) → VAR = 1..n
choose() {
  local __v=$1 __def=$2 __a="" i o; shift 2
  if [ "$ASSUME_YES" = 1 ]; then printf -v "$__v" '%s' "$__def"; return; fi
  i=1; for o in "$@"; do printf '   %s%d)%s %s\n' "$B" "$i" "$N" "$o" >/dev/tty; i=$((i + 1)); done
  while :; do
    printf '%s%s%s [%s]: ' "$B" "$(m 'Választás' 'Choice')" "$N" "$__def" >/dev/tty
    IFS= read -r __a </dev/tty || __a=""
    __a=${__a:-$__def}
    if [[ "$__a" =~ ^[0-9]+$ ]] && [ "$__a" -ge 1 ] && [ "$__a" -le $# ]; then printf -v "$__v" '%s' "$__a"; return; fi
  done
}
ask_secret() {   # ask_secret VAR "kérdés" "question"
  local __v=$1 __a=""
  printf '%s%s%s: ' "$B" "$(m "$2" "$3")" "$N" >/dev/tty
  stty -echo </dev/tty 2>/dev/null || true
  IFS= read -r __a </dev/tty || __a=""
  stty echo </dev/tty 2>/dev/null || true
  printf '\n' >/dev/tty
  printf -v "$__v" '%s' "$__a"
}

# ------------------------------------------------------------------ basic checks
SELF="${BASH_SOURCE[0]:-}"
SRC=""
if [ -n "$SELF" ] && [ -f "$SELF" ] && [ -f "$(dirname "$SELF")/server.py" ]; then
  SRC="$(cd "$(dirname "$SELF")" && pwd -P)"
fi

if [ "$DEMO" = 1 ]; then
  :   # demo: no root or systemd needed, nothing is changed
elif [ "$(id -u)" -ne 0 ]; then
  if [ -n "$SRC" ] && command -v sudo >/dev/null 2>&1; then
    exec sudo bash "$SRC/install.sh" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}
  fi
  die "Rendszergazdaként kell futtatni:  ... | sudo bash" "Must be run as root:  ... | sudo bash"
fi
if [ "$DEMO" = 0 ] && { ! command -v systemctl >/dev/null 2>&1 || [ ! -d /run/systemd/system ]; }; then
  die "Ehhez systemd-t használó Ubuntu vagy Debian szerver kell." "A systemd-based Ubuntu or Debian server is required."
fi
if [ "$DEMO" = 0 ] && ! command -v apt-get >/dev/null 2>&1; then
  die "Ez a program Ubuntu/Debian szerverre készült (apt-get kell hozzá)." "This program is made for Ubuntu/Debian servers (it needs apt-get)."
fi

# git must not refuse a source folder owned by someone else (e.g. /home/gabor/gabo-ubuntu-server-admin)
GITCFG="$(mktemp)"
printf '[safe]\n\tdirectory = *\n' >"$GITCFG"
export GIT_CONFIG_GLOBAL="$GITCFG"
trap 'rm -f "$GITCFG"; { stty echo </dev/tty; } 2>/dev/null || true' EXIT

# ------------------------------------------------------------------ existing settings
env_get() {   # the saved value without quotes
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed 's/^"\(.*\)"$/\1/'
}

CUR_PORT="$(env_get GSA_PORT)"
CUR_HOST="$(env_get GSA_HOST)"
CUR_LANG="$(env_get GSA_LANG)"
CUR_HTTPS="$(env_get GSA_COOKIE_SECURE)"
CUR_UPD="$(env_get GSA_UPDATE_CHECK)"
CUR_AUTO="$(env_get GSA_AUTO_UPDATE)"
CUR_HASH="$(env_get GSA_PASSWORD_HASH)"
INSTALLED=0; [ -f "$UNIT" ] && INSTALLED=1
HASH_RE='^pbkdf2_sha256:[0-9]+:[a-f0-9]{32}:[a-f0-9]{64}$'

if [ "$MODE" = apply ] && [ "$INSTALLED" = 0 ]; then
  die "Még nincs telepítve. Futtasd: sudo bash $DEST/install.sh" "Not installed yet. Run: sudo bash $DEST/install.sh"
fi

# ------------------------------------------------------------------ language
PAGE_LANGS=(hu en de es fr it)
PAGE_LANG=""   # the one chosen below
if [ "$MODE" = wizard ]; then
  hv="$(cat "${SRC:-$DEST}/VERSION" 2>/dev/null || true)"
  hdr=("${B}Gabo Ubuntu Server Admin${N}${hv:+  ${D}v$hv${N}}" "Telepítő varázsló · Setup wizard")
  [ "$DEMO" = 0 ] || hdr+=("" "${Y}${B}DEMO${N}${Y} – semmi nem változik · nothing is changed${N}")
  echo
  box "$C" "" "${hdr[@]}"
  echo
  if [ -z "$OPT_LANG" ] && [ "$ASSUME_YES" = 0 ]; then
    printf '%sNyelv / Language%s\n' "$B" "$N" >/dev/tty
    def=2
    for i in "${!PAGE_LANGS[@]}"; do if [ "${PAGE_LANGS[$i]}" = "${CUR_LANG:-$L}" ]; then def=$((i + 1)); fi; done
    choose li "$def" "Magyar" "English" "Deutsch (page only)" "Español (page only)" "Français (page only)" "Italiano (page only)"
    PAGE_LANG="${PAGE_LANGS[$((li - 1))]}"
    [ "$PAGE_LANG" = hu ] && L=hu || L=en
  fi
  say "Enterrel elfogadod a [zárójelben] lévő alapértéket." \
      "Press Enter to accept the default shown in [brackets]."
fi

# ------------------------------------------------------------------ packages
need=()
if [ "$DEMO" = 1 ]; then
  # demo: no packages; on Windows "python3" may be the Microsoft Store stub
  PYTHON=""
  for c in python3 python py; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys' >/dev/null 2>&1; then PYTHON="$(command -v "$c")"; break; fi
  done
else
  command -v python3 >/dev/null 2>&1 || need+=(python3)
  command -v git >/dev/null 2>&1 || need+=(git)
  command -v visudo >/dev/null 2>&1 || need+=(sudo)
fi
if [ ${#need[@]} -gt 0 ]; then
  info "Hiányzó csomagok telepítése: ${need[*]}" "Installing missing packages: ${need[*]}"
  # on a fresh server the first automatic update often holds the apt lock: wait for it instead of failing
  { DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 update -qq &&
    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 install -y -qq "${need[@]}"; } ||
    die "Nem sikerült telepíteni: ${need[*]} – telepítsd kézzel, majd futtasd újra." \
        "Could not install: ${need[*]} – install them manually, then run this again."
fi
if [ "$DEMO" = 0 ]; then
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' ||
    die "Python 3.8 vagy újabb kell (most: $(python3 -V 2>&1))." "Python 3.8 or newer is required (found: $(python3 -V 2>&1))."
  PYTHON=/usr/bin/python3
  [ -x "$PYTHON" ] || PYTHON="$(command -v python3)"
fi

# ------------------------------------------------------------------ program into /opt (git clone)
prepare_source() {
  [ "$SRC" = "$DEST" ] && return 0
  local origin="" tmp="$DEST.new.$$" src_git=0
  if [ -n "$SRC" ] && [ "$(cd "$(git -C "$SRC" rev-parse --show-toplevel 2>/dev/null || echo /nonexistent)" 2>/dev/null && pwd -P)" = "$SRC" ] &&
     git -C "$SRC" rev-parse HEAD >/dev/null 2>&1; then
    src_git=1
    origin="$(git -C "$SRC" remote get-url origin 2>/dev/null || true)"
  fi
  [ -n "$origin" ] || origin="$REPO_URL_DEFAULT"
  rm -rf "$tmp"
  if [ "$src_git" = 1 ]; then
    info "Program másolása ide: $DEST" "Copying the program to $DEST"
    git clone -q --no-hardlinks "$SRC" "$tmp"
    git -C "$tmp" remote set-url origin "$origin"
    git -C "$tmp" fetch -q origin 2>/dev/null ||
      warn "A GitHub most nem érhető el – a frissítés később működni fog." "GitHub is not reachable right now – updates will work later."
    local br; br="$(git -C "$tmp" rev-parse --abbrev-ref HEAD)"
    git -C "$tmp" branch -q --set-upstream-to="origin/$br" 2>/dev/null || true
  else
    info "Letöltés: $origin" "Downloading: $origin"
    git clone -q --branch "$BRANCH" "$origin" "$tmp" || die "Nem sikerült letölteni: $origin" "Download failed: $origin"
    # the newest release, like "gabo-server-admin update", unless a branch was asked for (GSA_BRANCH)
    if [ -z "${GSA_BRANCH:-}" ]; then
      local tag; tag="$(git -C "$tmp" tag -l 'v[0-9]*' --sort=-v:refname | grep -v -- '-' | head -n 1 || true)"
      [ -z "$tag" ] || git -C "$tmp" reset -q --hard "$tag"
      # installed before: the new download must be signed by a key this server already trusts
      if [ -n "$tag" ] && [ -s "$SIGNERS" ] && [ "$(env_get GSA_VERIFY_RELEASES)" != 0 ] &&
         ! git -C "$tmp" -c gpg.program=false -c gpg.x509.program=false \
           -c gpg.ssh.allowedSignersFile="$SIGNERS" verify-tag "$tag" >/dev/null 2>&1; then
        rm -rf "$tmp"
        die "A letöltött $tag kiadást nem írta alá a $SIGNERS kulcsai közül egyik sem (vagy a git 2.34-nél régebbi)." \
            "The downloaded release $tag is not signed by any key in $SIGNERS (or git is older than 2.34)."
      fi
    fi
  fi
  if [ -e "$DEST" ]; then
    if [ -d "$DEST/.git" ]; then
      rm -rf "$DEST"
    else   # a folder that isn't ours: don't delete it, move it aside
      local bak; bak="$DEST.bak-$(date +%Y%m%d-%H%M%S)"
      mv "$DEST" "$bak"
      info "A már létező $DEST mappa ide került: $bak" "The existing $DEST folder was moved to: $bak"
    fi
  fi
  mv "$tmp" "$DEST"
}
if [ "$DEMO" = 1 ]; then
  VERSION="$(cat "${SRC:-$DEST}/VERSION" 2>/dev/null || echo '?')"
elif [ "$MODE" = wizard ]; then
  prepare_source
fi
if [ "$DEMO" = 0 ]; then
  [ -f "$DEST/server.py" ] || die "Nem található: $DEST/server.py" "Not found: $DEST/server.py"
  VERSION="$(cat "$DEST/VERSION" 2>/dev/null || echo '?')"
fi

ORIGIN_URL="$(git -C "${SRC:-$DEST}" remote get-url origin 2>/dev/null || true)"
REPO_SLUG="$(printf '%s' "$ORIGIN_URL" | sed -nE 's#^(https?://|ssh://git@|git@)github\.com[:/]([^/]+/[^/]+)$#\2#p' | sed 's/\.git$//')"
[ -n "$REPO_SLUG" ] || REPO_SLUG="$(env_get GSA_REPO)"

# ------------------------------------------------------------------ helpers
port_in_use() {   # 0 = another program uses the port
  local p=$1
  [ -n "$PYTHON" ] || return 1   # demo without Python: can't tell, assume it's free
  "$PYTHON" - "$p" <<'PY' && return 1
import socket, sys
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
try:
    s.bind(('0.0.0.0', int(sys.argv[1])))
except OSError:
    sys.exit(1)
finally:
    s.close()
PY
  # taken – but maybe by us
  if [ "$p" = "${CUR_PORT:-}" ] && systemctl is-active --quiet "$SERVICE" 2>/dev/null; then return 1; fi
  return 0
}
valid_port() { [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
free_port_from() { local p=$1; while port_in_use "$p"; do p=$((p + 1)); done; echo "$p"; }

make_hash() {   # stdin: password → stdout: hash
  "$PYTHON" "$DEST/server.py" --hash-password
}

ask_password() {   # sets NEW_HASH
  local choice pw pw2
  if [[ "$CUR_HASH" =~ $HASH_RE ]]; then
    say "Jelenleg van jelszó beállítva." "A password is currently set."
    choose choice 1 "$(m 'Megtartom' 'Keep it')" "$(m 'Új jelszót adok meg' 'Set a new password')"
    [ "$choice" = 1 ] && return 0
  else
    say "A belépéshez jelszó kell, legalább $MIN_PW karakter." \
        "Signing in needs a password of at least $MIN_PW characters."
  fi
  while :; do
    ask_secret pw "Jelszó" "Password"
    if [ "${#pw}" -lt "$MIN_PW" ]; then warn "Legalább $MIN_PW karakter kell." "Use at least $MIN_PW characters."; continue; fi
    ask_secret pw2 "Jelszó még egyszer" "Password again"
    [ "$pw" = "$pw2" ] && break
    warn "A két jelszó nem egyezik, próbáld újra." "The passwords do not match, try again."
  done
  if [ "$DEMO" = 1 ]; then NEW_HASH="(demo)"; return 0; fi
  NEW_HASH="$(printf '%s\n' "$pw" | make_hash)"
}

write_env() {
  local tmp; tmp="$(mktemp)"
  {
    echo "# Gabo Ubuntu Server Admin – $(m 'beállítások (módosítás: sudo gabo-server-admin config)' 'settings (change with: sudo gabo-server-admin config)')"
    echo "GSA_LANG=$NEW_LANG"
    echo "GSA_HOST=$NEW_HOST"
    echo "GSA_PORT=$NEW_PORT"
    echo "GSA_COOKIE_SECURE=$NEW_HTTPS"
    echo "GSA_UPDATE_CHECK=$NEW_UPD"
    echo "GSA_AUTO_UPDATE=$NEW_AUTO"
    echo "GSA_REPO=$REPO_SLUG"
    echo "GSA_PASSWORD_HASH=$NEW_HASH"
    if [ -f "$ENV_FILE" ]; then   # other lines added by hand are kept
      grep -vE '^(GSA_LANG|GSA_HOST|GSA_PORT|GSA_COOKIE_SECURE|GSA_UPDATE_CHECK|GSA_AUTO_UPDATE|GSA_REPO|GSA_PASSWORD_HASH)=|^# Gabo Ubuntu Server Admin' "$ENV_FILE" || true
    fi
  } >"$tmp"
  install -m 600 -o root -g root "$tmp" "$ENV_FILE"
  rm -f "$tmp"
}

# Extra sandboxing for the web process. Older systemd (e.g. 249 on Ubuntu 22.04) turns on "no new privileges" for
# these options when User= is set, and then sudo, so the root helper, cannot run at all. A short probe with the same
# options shows whether this systemd does that; if it does, or the probe cannot run, the options are left out.
# No MemoryDenyWriteExecute: apt runs under this process, and package scripts (e.g. Java's) would fail with it.
sandbox_options() {
  local options=(-p LockPersonality=yes -p "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK")
  local probe
  probe="$(timeout 60 systemd-run --quiet --wait --pipe --collect -p User="$APP_USER" "${options[@]}" \
    /bin/grep '^NoNewPrivs:' /proc/self/status 2>/dev/null)" || probe=""
  if [[ "$probe" =~ ^NoNewPrivs:[[:space:]]*0 ]]; then
    printf '%s\n' "LockPersonality=true" "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK"
  fi
}

write_service() {
  id "$APP_USER" >/dev/null 2>&1 ||
    useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin "$APP_USER"

  # the root-owned helper: the only way the web process gets root rights, and only for fixed operations
  install -d -o root -g root -m 755 /usr/local/libexec
  install -o root -g root -m 755 "$DEST/admin_helper.py" "$HELPER"
  local sudo_tmp; sudo_tmp="$(mktemp)"
  printf '%s ALL=(root) NOPASSWD: %s *\n' "$APP_USER" "$HELPER" >"$sudo_tmp"
  visudo -qcf "$sudo_tmp" || die "Hibás sudoers szabály." "Invalid sudoers rule."
  install -o root -g root -m 440 "$sudo_tmp" "$SUDOERS"
  rm -f "$sudo_tmp"
  # "gabo-server-admin update" installs only a release signed by one of these keys. They come from the code being
  # installed now, which an update has already checked, so a new key can arrive in a release signed by the old one.
  if [ -s "$DEST/release-signers" ]; then install -o root -g root -m 644 "$DEST/release-signers" "$SIGNERS"; fi

  cat >"$UNIT" <<EOF
[Unit]
Description=Gabo Ubuntu Server Admin
Documentation=https://github.com/${REPO_SLUG:-gabro89/gabo-ubuntu-server-admin}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
EnvironmentFile=$ENV_FILE
Environment=PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WorkingDirectory=$DEST
StateDirectory=gabo-server-admin
StateDirectoryMode=0700
ExecStart=$PYTHON $DEST/server.py
Restart=on-failure
RestartSec=3
# a restart (nightly update, needrestart) must not kill an apt that a task started: that leaves dpkg half configured
KillMode=process
PrivateTmp=true
ProtectHome=read-only
$(sandbox_options)

[Install]
WantedBy=multi-user.target
EOF
  cat >"$BIN" <<EOF
#!/bin/sh
# Gabo Ubuntu Server Admin – management command
exec bash $DEST/gabo-server-admin.sh "\$@"
EOF
  chmod 755 "$BIN"
  chown -R root:root "$DEST"
  chmod -R go-w "$DEST"
  write_updater
  write_autoupdate
}

# Automatic update: every night between 4 and 5 am (random time, so not every server asks at once)
# "gabo-server-admin update" runs; if there is no new version it does nothing. A missed run (machine was off)
# is made up at the next boot. Log: journalctl -u gabo-server-admin-autoupdate
write_autoupdate() {
  if [ "$NEW_AUTO" != 1 ]; then
    systemctl disable --now gabo-server-admin-autoupdate.timer >/dev/null 2>&1 || true
    rm -f "$AUTO_UNIT" "$AUTO_TIMER"
    return 0
  fi
  cat >"$AUTO_UNIT" <<EOF
[Unit]
Description=Gabo Ubuntu Server Admin automatic update
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=/bin/bash $DEST/gabo-server-admin.sh update
EOF
  cat >"$AUTO_TIMER" <<EOF
[Unit]
Description=Gabo Ubuntu Server Admin – nightly automatic update

[Timer]
OnCalendar=*-*-* 04:00:00
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
EOF
}

# In-app update: the web process only drops a request file into its StateDirectory; the .path unit then starts
# the root updater, which can do just this one thing. It runs outside the web service, so restarting the web
# service at the end of the update does not kill it. The log goes to a root-owned place.
write_updater() {
  if [ "$NEW_UPD" != 1 ]; then
    systemctl disable --now gabo-server-admin-update.path >/dev/null 2>&1 || true
    rm -f "$UPD_UNIT" "$UPD_PATH"
    return 0
  fi
  cat >"$UPD_UNIT" <<EOF
[Unit]
Description=Gabo Ubuntu Server Admin update (requested from the web UI)

[Service]
Type=oneshot
Environment=HOME=/root
ExecStartPre=-/bin/rm -f $STATE_DIR/update-request
ExecStart=/bin/sh -c '{ date; bash $DEST/gabo-server-admin.sh update; echo "== exit \$\$?"; } >$UPD_LOG 2>&1'
EOF
  cat >"$UPD_PATH" <<EOF
[Unit]
Description=Gabo Ubuntu Server Admin – waits for an update request from the web UI

[Path]
PathExists=$STATE_DIR/update-request
Unit=gabo-server-admin-update.service

[Install]
WantedBy=multi-user.target
EOF
}

start_service() {
  systemctl daemon-reload
  systemctl enable "$SERVICE" >/dev/null 2>&1
  systemctl reset-failed "$SERVICE" 2>/dev/null || true   # several setups in a row must not hit the start limit
  systemctl restart "$SERVICE"
  if [ -f "$UPD_PATH" ]; then systemctl enable --now gabo-server-admin-update.path >/dev/null 2>&1 || true; fi
  if [ -f "$AUTO_TIMER" ]; then systemctl enable --now gabo-server-admin-autoupdate.timer >/dev/null 2>&1 || true; fi
  # a new port: HTTPS through Tailscale (if it was on) follows it
  if [ -n "${CUR_PORT:-}" ] && [ "$CUR_PORT" != "$NEW_PORT" ] && [ -x "$HELPER" ]; then
    "$HELPER" tailscale-https move "$CUR_PORT" >/dev/null 2>&1 || true
  fi
  local h=127.0.0.1 i
  case "$NEW_HOST" in 0.0.0.0|127.0.0.1|::|"") ;; *) h="$NEW_HOST" ;; esac
  for i in $(seq 1 20); do
    if "$PYTHON" -c 'import socket,sys; socket.create_connection((sys.argv[1], int(sys.argv[2])), 1).close()' "$h" "$NEW_PORT" 2>/dev/null; then
      return 0
    fi
    sleep 0.5
  done
  warn "A szolgáltatás nem indult el. Napló:" "The service did not start. Log:"
  journalctl -u "$SERVICE" -n 25 --no-pager >&2 || true
  exit 1
}

url_list() {   # the addresses to open, one per line
  local ips ip any=0
  if [ "$NEW_HOST" = 0.0.0.0 ] || [ "$NEW_HOST" = "::" ]; then
    ips="$(hostname -I 2>/dev/null || true)"
    for ip in $ips; do
      case "$ip" in *:*) ;; *) echo "http://$ip:$NEW_PORT/"; any=1 ;; esac
    done
    [ "$any" = 1 ] || echo "http://$(hostname):$NEW_PORT/"
  else
    echo "http://$NEW_HOST:$NEW_PORT/"
  fi
}

# ------------------------------------------------------------------ password only
if [ "$MODE" = password ]; then
  [ "$INSTALLED" = 1 ] || die "Még nincs telepítve." "Not installed yet."
  NEW_PORT="${CUR_PORT:-$DEFAULT_PORT}"; NEW_HOST="${CUR_HOST:-127.0.0.1}"; NEW_LANG="${CUR_LANG:-$L}"
  NEW_HTTPS="${CUR_HTTPS:-1}"; NEW_UPD="${CUR_UPD:-1}"; NEW_AUTO="${CUR_AUTO:-0}"
  NEW_HASH="$CUR_HASH"; CUR_HASH=""   # always ask for a new one
  ask_password
  write_env
  systemctl reset-failed "$SERVICE" 2>/dev/null || true   # several setups in a row must not hit the start limit
  systemctl restart "$SERVICE"
  ok "Jelszó módosítva." "Password changed."
  exit 0
fi

# ------------------------------------------------------------------ questions
NEW_LANG="${OPT_LANG:-${PAGE_LANG:-${CUR_LANG:-$L}}}"
NEW_PORT="${OPT_PORT:-${CUR_PORT:-$DEFAULT_PORT}}"
# a first install is for the home network: every address, plain HTTP in the browser (--host 127.0.0.1 --https for an
# HTTPS reverse proxy instead); run again, the wizard keeps what was set
NEW_HOST="${OPT_HOST:-${CUR_HOST:-0.0.0.0}}"
NEW_HTTPS="${OPT_HTTPS:-${CUR_HTTPS:-0}}"
NEW_UPD="${OPT_UPD:-${CUR_UPD:-1}}"
NEW_AUTO="${OPT_AUTO:-${CUR_AUTO:-0}}"
NEW_HASH="$CUR_HASH"

access_text() {
  if [ "$NEW_HOST" = 0.0.0.0 ] && [ "$NEW_HTTPS" = 0 ]; then m 'otthoni hálózat, böngészőből (HTTP)' 'home network, from a browser (HTTP)'
  else printf '%s, %s' "$NEW_HOST" "$([ "$NEW_HTTPS" = 1 ] && echo HTTPS || echo HTTP)"; fi
}
if [ "$MODE" = wizard ]; then
  # 1. port
  step 1 "Port" "Port"
  say "Egyedi portot javaslok, hogy ne ütközzön más programmal ($DEFAULT_PORT)." \
      "A distinctive port is suggested so it won't clash with other programs ($DEFAULT_PORT)."
  if [ -z "$OPT_PORT" ] && port_in_use "$NEW_PORT"; then
    sug="$(free_port_from "$NEW_PORT")"
    warn "A(z) $NEW_PORT port foglalt, javaslat: $sug" "Port $NEW_PORT is in use, suggestion: $sug"
    NEW_PORT="$sug"
  fi
  while :; do
    ask NEW_PORT "Port" "Port" "$NEW_PORT"
    if ! valid_port "$NEW_PORT"; then warn "Érvénytelen port." "Invalid port."; [ "$ASSUME_YES" = 1 ] && exit 1; continue; fi
    if [ "$NEW_PORT" -lt 1024 ]; then
      warn "1024 alatti portot csak root használhat. Válassz nagyobbat." "Ports below 1024 need root. Choose a higher one."
      [ "$ASSUME_YES" = 1 ] && exit 1; continue
    fi
    if port_in_use "$NEW_PORT"; then
      warn "A(z) $NEW_PORT portot már használja valami." "Port $NEW_PORT is already in use."
      [ "$ASSUME_YES" = 1 ] && exit 1; NEW_PORT="$(free_port_from "$NEW_PORT")"; continue
    fi
    break
  done
  if [ "$NEW_HOST" = 0.0.0.0 ] && [ "$NEW_HTTPS" = 0 ]; then
    say "A böngészőből az otthoni hálózatról éred el: http://SZERVER_IP:$NEW_PORT/" \
        "You reach it from a browser on your home network: http://SERVER_IP:$NEW_PORT/"
  else
    say "Elérés: $(access_text). Vissza az otthoni hálózatra: sudo gabo-server-admin config --host 0.0.0.0 --no-https" \
        "Access: $(access_text). Back to the home network: sudo gabo-server-admin config --host 0.0.0.0 --no-https"
  fi

  # 2. password
  step 2 "Jelszó" "Password"
  if [ "$ASSUME_YES" = 0 ]; then ask_password; fi

  # 3. updates
  step 3 "Frissítések" "Updates"
  say "Naponta egyszer megnézi a GitHubon, van-e új verzió, és jelzi (csak a verziószámot tölti le)." \
      "It checks GitHub once a day for a new version and shows a notice (it only downloads the version number)."
  say "Ilyenkor a felületről egy kattintással frissíthető is (ugyanaz, mint a sudo gabo-server-admin update)." \
      "It can then also be updated from the UI with one click (same as sudo gabo-server-admin update)."
  if [ -z "$OPT_UPD" ]; then
    if yesno "Jelezze, ha van új verzió, és lehessen a felületről frissíteni?" "Notify about new versions and allow updating from the UI?" "$([ "$NEW_UPD" = 0 ] && echo n || echo y)"; then NEW_UPD=1; else NEW_UPD=0; fi
  fi
  echo
  say "Automatikus frissítésnél éjjel 4 és 5 óra között magától felteszi az app új verzióját, és újraindítja (az Ubuntu csomagokat nem)." \
      "With automatic updates it installs new app versions by itself between 4 and 5 am, then restarts it (not the Ubuntu packages)."
  if [ -z "$OPT_AUTO" ]; then
    if yesno "Frissítsen magától éjszakánként?" "Update automatically every night?" "$([ "$NEW_AUTO" = 1 ] && echo y || echo n)"; then NEW_AUTO=1; else NEW_AUTO=0; fi
  fi
fi

# the password for --yes / --apply, and checks that hold for every mode
if ! [[ "$NEW_HASH" =~ $HASH_RE ]] && [ "$DEMO" = 0 ]; then
  if [ -n "${GSA_PASSWORD_HASH:-}" ]; then
    NEW_HASH="$GSA_PASSWORD_HASH"
  elif [ -n "${GSA_PASSWORD:-}" ]; then
    [ "${#GSA_PASSWORD}" -ge "$MIN_PW" ] || die "A GSA_PASSWORD legalább $MIN_PW karakter legyen." "GSA_PASSWORD must be at least $MIN_PW characters."
    NEW_HASH="$(printf '%s\n' "$GSA_PASSWORD" | make_hash)"
  else
    die "Nincs jelszó. Kérdések nélkül add meg: sudo GSA_PASSWORD='…' bash install.sh --yes" \
        "No password. Without questions pass it as: sudo GSA_PASSWORD='…' bash install.sh --yes"
  fi
  [[ "$NEW_HASH" =~ $HASH_RE ]] || die "A GSA_PASSWORD_HASH nem érvényes PBKDF2-SHA256 hash." "GSA_PASSWORD_HASH is not a valid PBKDF2-SHA256 hash."
fi
valid_port "$NEW_PORT" || die "Érvénytelen port: $NEW_PORT" "Invalid port: $NEW_PORT"
[[ "$NEW_HOST" =~ ^[A-Za-z0-9.:_-]+$ ]] || die "Érvénytelen cím: $NEW_HOST" "Invalid address: $NEW_HOST"
case "$NEW_HTTPS" in 0|1) ;; *) NEW_HTTPS=1 ;; esac
case "$NEW_UPD" in 0|1) ;; *) NEW_UPD=1 ;; esac
case "$NEW_AUTO" in 0|1) ;; *) NEW_AUTO=0 ;; esac
case " ${PAGE_LANGS[*]} " in *" $NEW_LANG "*) ;; *) NEW_LANG=en ;; esac
L="$NEW_LANG"

if [ "$MODE" = wizard ]; then
  onoff() { if [ "$1" = 1 ]; then m 'be' 'on'; else m 'ki' 'off'; fi; }
  echo
  box "$C" "$(m 'Összegzés' 'Summary')" \
    "$(row "$(m 'Verzió' 'Version')" "$VERSION")" \
    "$(row "$(m 'Mappa' 'Folder')" "$DEST")" \
    "$(row "$(m 'Felhasználó' 'User')" "$APP_USER")" \
    "$(row Port "$NEW_PORT")" \
    "$(row "$(m 'Elérés' 'Access')" "$(access_text)")" \
    "$(row "$(m 'Nyelv' 'Language')" "$NEW_LANG")" \
    "$(row "$(m 'Frissítésjelzés' 'Update notice')" "$(onoff "$NEW_UPD")")" \
    "$(row "$(m 'Automatikus frissítés' 'Automatic update')" "$(onoff "$NEW_AUTO")")"
  echo
  yesno "Mehet a telepítés?" "Proceed with the installation?" y || die "Megszakítva." "Cancelled."
fi

# ------------------------------------------------------------------ install
[ "$MODE" = apply ] || info "Szolgáltatás beállítása…" "Setting up the service…"
if [ "$DEMO" = 1 ]; then
  demo "A program a $DEST mappába kerülne (git-klón)." "The program would go to $DEST (a git clone)."
  demo "Felhasználó: $APP_USER (rendszerfelhasználó, shell nélkül)" "User: $APP_USER (system user, no shell)"
  demo "Root segéd: $HELPER, sudo szabály: $SUDOERS" "Root helper: $HELPER, sudo rule: $SUDOERS"
  demo "A kiadások aláíró kulcsai: $SIGNERS" "The release signing keys: $SIGNERS"
  demo "Beállítások: $ENV_FILE" "Settings: $ENV_FILE"
  demo "Szolgáltatás: $UNIT, kezelő parancs: $BIN" "Service: $UNIT, management command: $BIN"
  [ "$NEW_UPD" = 1 ] && demo "Frissítés a felületről: $UPD_PATH" "Updating from the UI: $UPD_PATH"
  [ "$NEW_AUTO" = 1 ] && demo "Automatikus frissítés: $AUTO_TIMER (éjjel 4–5)" "Automatic update: $AUTO_TIMER (4–5 am)"
  demo "systemctl enable + restart $SERVICE" "systemctl enable + restart $SERVICE"
else
  write_env
  write_service
  start_service
fi

if [ "$MODE" = apply ]; then
  ok "Gabo Ubuntu Server Admin v$VERSION fut (port $NEW_PORT)." "Gabo Ubuntu Server Admin v$VERSION is running (port $NEW_PORT)."
  exit 0
fi

# ------------------------------------------------------------------ firewall
# no question: if a firewall is on, the port is opened for the local network only (192.168.x, 10.x, 172.16-31.x)
fw_run() { if [ "$DEMO" = 1 ]; then demo "$*" "$*" >&2; else "$@"; fi; }   # demo: only prints it
LAN_NETS="192.168.0.0/16 10.0.0.0/8 172.16.0.0/12"
if [ "$NEW_HOST" != 127.0.0.1 ]; then
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    for net in $LAN_NETS; do
      fw_run ufw allow from "$net" to any port "$NEW_PORT" proto tcp comment 'Gabo Server Admin' >/dev/null
    done
    ok "Tűzfal (ufw): a $NEW_PORT port nyitva a helyi hálózatról." "Firewall (ufw): port $NEW_PORT is open from the local network."
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    for net in $LAN_NETS; do
      fw_run firewall-cmd --permanent --add-rich-rule="rule family=ipv4 source address=$net port port=$NEW_PORT protocol=tcp accept" >/dev/null
    done
    fw_run firewall-cmd --reload >/dev/null
    ok "Tűzfal (firewalld): a $NEW_PORT port nyitva a helyi hálózatról." "Firewall (firewalld): port $NEW_PORT is open from the local network."
  fi
fi

# ------------------------------------------------------------------ done
done_lines=("$(m "Gabo Ubuntu Server Admin v$VERSION fut." "Gabo Ubuntu Server Admin v$VERSION is running.")" "")
if [ "$NEW_HTTPS" = 1 ]; then
  done_lines+=("$(m 'Állíts be elé egy HTTPS proxyt, pl. Caddy:' 'Put an HTTPS proxy in front of it, e.g. Caddy:')"
               "  ${B}admin.example.com { reverse_proxy 127.0.0.1:$NEW_PORT }${N}"
               "$(m 'majd nyisd meg: https://admin.example.com' 'then open: https://admin.example.com')")
else
  done_lines+=("$(m 'Nyisd meg a böngészőben:' 'Open it in your browser:')")
  while IFS= read -r u; do done_lines+=("  $B$u$N"); done < <(url_list)
fi
echo
box "$G" "$(m 'Kész!' 'Done!')" "${done_lines[@]}"
if [ "$NEW_HTTPS" = 0 ] && [ "$NEW_HOST" != 127.0.0.1 ]; then
  say "   Csak az otthoni hálózaton használd: ne nyisd meg a portot a routeren az internet felé." \
      "   Use it only on your home network: don't forward the port to the internet on your router."
fi
if [ "$NEW_HOST" = 127.0.0.1 ] && [ "$NEW_HTTPS" = 0 ]; then
  say "   Távolról SSH-alagúttal:  ssh -L $NEW_PORT:127.0.0.1:$NEW_PORT $(hostname)  → http://localhost:$NEW_PORT/" \
      "   Remotely via SSH tunnel: ssh -L $NEW_PORT:127.0.0.1:$NEW_PORT $(hostname)  → http://localhost:$NEW_PORT/"
fi
echo
say "   A szerver újraindítása után magától elindul. Hasznos parancsok:" \
    "   It starts automatically after a reboot. Useful commands:"
printf '     %-36s %s\n' \
  "sudo gabo-server-admin update" "$(m 'frissítés a legújabb verzióra' 'update to the latest version')" \
  "sudo gabo-server-admin status" "$(m 'fut-e, verzió, cím' 'running?, version, address')" \
  "sudo gabo-server-admin config" "$(m 'ez a varázsló újra (port, jelszó, frissítések)' 'this wizard again (port, password, updates)')" \
  "sudo gabo-server-admin password" "$(m 'jelszó módosítása' 'change the password')" \
  "sudo gabo-server-admin logs" "$(m 'napló' 'log')" \
  "gabo-server-admin help" "$(m 'az összes parancs' 'all commands')"
if [ "$DEMO" = 1 ]; then
  echo
  demo "Vége a demónak – semmi nem változott. Valódi telepítés: sudo bash install.sh" \
       "End of the demo – nothing was changed. Real install: sudo bash install.sh"
fi
}

main "$@"; exit $?
