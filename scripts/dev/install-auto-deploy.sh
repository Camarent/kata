#!/usr/bin/env bash
# Install the systemd user timer that runs scripts/dev/deploy-web.sh --auto on this dev machine.
#
#   scripts/dev/install-auto-deploy.sh               copy units, daemon-reload, enable --now the timer
#   scripts/dev/install-auto-deploy.sh --uninstall   disable --now the timer, remove the units
#
# Units: deploy/local/kata-auto-deploy.{service,timer}. The service holds @REPO_DIR@, replaced
# here with this checkout's path. Unit dir: $KATA_SYSTEMD_USER_DIR, default
# $HOME/.config/systemd/user. systemctl is found on PATH (--user is always passed).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
UNITS_SRC="$REPO_ROOT/deploy/local"
UNIT_NAMES=(kata-auto-deploy.service kata-auto-deploy.timer)
TIMER_NAME="kata-auto-deploy.timer"

die() { echo "install-auto-deploy: $*" >&2; exit 1; }

unit_dir() { echo "${KATA_SYSTEMD_USER_DIR:-$HOME/.config/systemd/user}"; }

# escaped_repo_root: the repo path escaped for use as a sed replacement (\, / and & are special).
escaped_repo_root() {
  local value="$REPO_ROOT"
  value="${value//\\/\\\\}"
  value="${value//\//\\/}"
  value="${value//&/\\&}"
  echo "$value"
}

install_units() {
  local dest repo_value name
  dest="$(unit_dir)"
  repo_value="$(escaped_repo_root)"
  mkdir -p "$dest"
  for name in "${UNIT_NAMES[@]}"; do
    [ -f "$UNITS_SRC/$name" ] || die "unit file missing: $UNITS_SRC/$name"
    sed "s/@REPO_DIR@/$repo_value/g" "$UNITS_SRC/$name" >"$dest/$name"
  done
  systemctl --user daemon-reload
  systemctl --user enable --now "$TIMER_NAME"
  echo "install-auto-deploy: installed units in $dest"
}

uninstall_units() {
  local dest name
  dest="$(unit_dir)"
  systemctl --user disable --now "$TIMER_NAME"
  for name in "${UNIT_NAMES[@]}"; do
    rm -f "$dest/$name"
  done
  systemctl --user daemon-reload
  echo "install-auto-deploy: removed units from $dest"
}

case "${1:-}" in
  "") install_units ;;
  --uninstall) uninstall_units ;;
  *) die "unknown argument $1 (use --uninstall or no argument)" ;;
esac
