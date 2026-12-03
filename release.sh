#!/usr/bin/env bash
set -euo pipefail

VERSION_FILE="VERSION"
CHANGELOG="CHANGELOG.md"
CURRENT="$(tr -d '[:space:]' < "$VERSION_FILE")"
MODE="${1:-patch}"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Commit or stash all changes before releasing." >&2
  exit 1
fi

if [[ "$MODE" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  NEXT="$MODE"
else
  IFS=. read -r MAJOR MINOR PATCH <<< "$CURRENT"
  case "$MODE" in
    patch) PATCH=$((PATCH + 1)) ;;
    minor) MINOR=$((MINOR + 1)); PATCH=0 ;;
    major) MAJOR=$((MAJOR + 1)); MINOR=0; PATCH=0 ;;
    --help|-h) echo "Usage: ./release.sh [patch|minor|major|X.Y.Z] [--dry-run]"; exit 0 ;;
    *) echo "Invalid release version: $MODE" >&2; exit 2 ;;
  esac
  NEXT="$MAJOR.$MINOR.$PATCH"
fi

if [[ "${2:-}" == "--dry-run" ]]; then
  echo "Would release $CURRENT as $NEXT"
  exit 0
fi

if git rev-parse -q --verify "refs/tags/v$NEXT" >/dev/null; then
  echo "Tag v$NEXT already exists." >&2
  exit 1
fi

TEMP="$(mktemp)"
awk -v version="$NEXT" '
  BEGIN { print "# Changelog"; print ""; print "## " version " - " strftime("%Y-%m-%d"); print "" }
  /^# Changelog/ { next }
  { print }
' "$CHANGELOG" > "$TEMP"
mv "$TEMP" "$CHANGELOG"
printf '%s\n' "$NEXT" > "$VERSION_FILE"
git add "$VERSION_FILE" "$CHANGELOG"
git commit -m "chore: release v$NEXT"
git tag "v$NEXT"
git push origin HEAD
git push origin "v$NEXT"
echo "Pushed v$NEXT. GitHub Actions will publish the release."
