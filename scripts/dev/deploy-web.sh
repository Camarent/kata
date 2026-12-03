#!/usr/bin/env bash
# Deploy origin/master to the VM from this dev machine (local auto-deploy).
#
#   scripts/dev/deploy-web.sh [--force] [--auto] [--skip-ci-check]
#
#   (none)            fetch origin/master; skip when it is the commit already recorded as deployed;
#                     otherwise require the latest master CI run green, run deploy/ship.sh from a
#                     temporary detached worktree of that commit, check the core answers 200 on
#                     /v1/oidc/extension-settings, and record the commit
#   --force           deploy even when origin/master is the recorded commit
#   --auto            exit 0 quietly while a cs-wave run is active (for the systemd timer)
#   --skip-ci-check   do not require a green master CI run
#
# Settings: the env file (KATA_DEPLOY_ENV_FILE overrides its path, default ~/.config/kata/deploy.env)
# holds KEY=VALUE lines. Required: KATA_SHIP_TARGET, KATA_SHIP_DIR, KATA_CORE_URL. Optional:
# KATA_SHIP_ENV_FILE (ship's default applies when unset), KATA_DEPLOY_STATE_FILE and
# KATA_DEPLOY_LOCK_FILE. The file lives outside the repo and is parsed, never sourced.
# KATA_DEPLOY_SHIP replaces the ship script path: a test seam only.
set -euo pipefail

# Defaults, in one place. The env file overrides the three KATA_DEPLOY_* paths and the KATA_SHIP_* keys.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${KATA_DEPLOY_ENV_FILE:-$HOME/.config/kata/deploy.env}"
KATA_DEPLOY_STATE_FILE="${KATA_DEPLOY_STATE_FILE:-$HOME/.local/state/kata/deploy-web.sha}"
KATA_DEPLOY_LOCK_FILE="${KATA_DEPLOY_LOCK_FILE:-$HOME/.local/state/kata/deploy-web.lock}"
WORKTREE=""

die() {
  echo "deploy-web: $*" >&2
  exit 1
}

# Remove the temporary worktree on every exit, success or failure.
cleanup() {
  if [ -n "$WORKTREE" ]; then
    git -C "$REPO_ROOT" worktree remove --force "$WORKTREE" >/dev/null 2>&1 || true
    rm -rf "$(dirname "$WORKTREE")"
  fi
}
trap cleanup EXIT

# Read only the known keys from the env file; any other line is ignored.
load_env_file() {
  [ -f "$ENV_FILE" ] || die "env file $ENV_FILE is missing; create it with KATA_SHIP_TARGET, KATA_SHIP_DIR and KATA_CORE_URL"
  local line key
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    key="${line%%=*}"
    case "$key" in
      KATA_SHIP_TARGET|KATA_SHIP_DIR|KATA_SHIP_ENV_FILE|KATA_CORE_URL|KATA_DEPLOY_STATE_FILE|KATA_DEPLOY_LOCK_FILE)
        printf -v "$key" '%s' "${line#*=}" ;;
    esac
  done < "$ENV_FILE"
}

require_settings() {
  local name
  for name in KATA_SHIP_TARGET KATA_SHIP_DIR KATA_CORE_URL; do
    [ -n "${!name:-}" ] || die "$name is empty in $ENV_FILE"
  done
}

force=0
auto=0
skip_ci=0
for arg in "$@"; do
  case "$arg" in
    --force) force=1 ;;
    --auto) auto=1 ;;
    --skip-ci-check) skip_ci=1 ;;
    *) die "unknown argument $arg (use --force, --auto or --skip-ci-check)" ;;
  esac
done

if [ "$auto" -eq 1 ] && pgrep -x cs-wave >/dev/null 2>&1; then
  exit 0
fi

load_env_file
require_settings

mkdir -p "$(dirname "$KATA_DEPLOY_LOCK_FILE")"
exec 9>"$KATA_DEPLOY_LOCK_FILE"
# A second run while one holds the lock exits quietly.
flock -n 9 || exit 0

git -C "$REPO_ROOT" fetch --quiet origin master || die "git fetch origin master failed"
new_sha="$(git -C "$REPO_ROOT" rev-parse origin/master)" || die "cannot resolve origin/master"

last_sha=""
if [ -f "$KATA_DEPLOY_STATE_FILE" ]; then last_sha="$(<"$KATA_DEPLOY_STATE_FILE")"; fi
if [ "$new_sha" = "$last_sha" ] && [ "$force" -eq 0 ]; then
  echo "deploy-web: origin/master ${new_sha:0:12} already deployed; skipping"
  exit 0
fi

if [ "$skip_ci" -eq 0 ]; then
  ci_state="$(gh run list --branch master --limit 1 --json status,conclusion --jq '.[0] | "\(.status) \(.conclusion)"')" \
    || die "cannot read the master CI run with gh"
  [ "$ci_state" = "completed success" ] || die "latest master CI run is not green ($ci_state); refusing to deploy"
fi

WORKTREE="$(mktemp -d)/deploy"
git -C "$REPO_ROOT" worktree add --detach "$WORKTREE" "$new_sha" >/dev/null \
  || die "git worktree add failed for ${new_sha:0:12}"

export KATA_SHIP_TARGET KATA_SHIP_DIR
if [ -n "${KATA_SHIP_ENV_FILE:-}" ]; then export KATA_SHIP_ENV_FILE; fi
SHIP="${KATA_DEPLOY_SHIP:-$WORKTREE/deploy/ship.sh}"
(cd "$WORKTREE" && "$SHIP")

code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$KATA_CORE_URL/v1/oidc/extension-settings")" || code="000"
[ "$code" = 200 ] || die "core check $KATA_CORE_URL/v1/oidc/extension-settings returned $code, expected 200"

mkdir -p "$(dirname "$KATA_DEPLOY_STATE_FILE")"
printf '%s\n' "$new_sha" > "$KATA_DEPLOY_STATE_FILE"
echo "deploy-web: deployed origin/master ${new_sha:0:12}"
