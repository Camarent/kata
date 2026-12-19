#!/usr/bin/env bash
# Deploy origin/master to the VM from this dev machine (local auto-deploy).
#
#   scripts/dev/deploy-web.sh [--force] [--auto] [--skip-ci-check]
#
#   (none)            fetch origin/master; skip when it is the commit already recorded as deployed;
#                     otherwise require the master CI run for that commit green, refuse when the VM's
#                     kata.host.toml lacks a template key without a default, run deploy/ship.sh from a
#                     temporary detached worktree of that commit, check the core answers 200 on
#                     /v1/oidc/extension-settings, and record the commit
#   --force           deploy even when origin/master is the recorded commit
#   --auto            exit 0 quietly while a pipeline run is active (for the systemd timer)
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
KATA_DEPLOY_CI_WORKFLOW="${KATA_DEPLOY_CI_WORKFLOW:-ci}"
WORKTREE=""
VM_CONFIG_DIR=""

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
  # The VM config copy holds token values: remove its directory on every exit, signals included.
  if [ -n "$VM_CONFIG_DIR" ]; then
    rm -rf "$VM_CONFIG_DIR"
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

# Refuse to deploy when the VM's kata.host.toml lacks a template key without a default. A missing VM file passes:
# ship copies the template. An ssh failure refuses, because the VM state is then unknown. Only key
# names are printed (by host_config_keys.py); no host name or value reaches the output.
check_host_config() {
  local template="$WORKTREE/deploy/kata.host.toml"
  local comparer="$WORKTREE/scripts/deploy/host_config_keys.py"
  local remote vm_copy rc=0
  remote="$(printf '%q' "$KATA_SHIP_DIR/kata.host.toml")"
  ssh -- "$KATA_SHIP_TARGET" "test -e $remote" 2>/dev/null || rc=$?
  case "$rc" in
    0) ;;
    1) return 0 ;;
    *) die "cannot check the VM host config over ssh (exit $rc); refusing to deploy" ;;
  esac
  # The copy lives in a private dir that cleanup() removes, so a signal cannot leave it behind.
  VM_CONFIG_DIR="$(mktemp -d)"
  vm_copy="$VM_CONFIG_DIR/kata.host.toml"
  if ! ssh -- "$KATA_SHIP_TARGET" "cat $remote" >"$vm_copy" 2>/dev/null; then
    die "cannot read the VM host config over ssh; refusing to deploy"
  fi
  rc=0
  python3 -I "$comparer" "$template" "$vm_copy" || rc=$?
  rm -rf "$VM_CONFIG_DIR"
  VM_CONFIG_DIR=""
  case "$rc" in
    0) ;;
    1) die "the VM host config lacks template keys without a default (names above); refusing to deploy" ;;
    *) die "host config key check failed (exit $rc); refusing to deploy" ;;
  esac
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
  # --commit and --workflow filter the list; headSha is checked again so a gh that ignores --commit cannot pass an older run.
  ci_line="$(gh run list --branch master --commit "$new_sha" --limit 1 --workflow "$KATA_DEPLOY_CI_WORKFLOW" --json headSha,status,conclusion --jq 'if length == 0 then "no run" else "\(.[0].headSha) \(.[0].status) \(.[0].conclusion)" end')" \
    || die "cannot read the master CI run with gh"
  if [ "$ci_line" = "no run" ]; then
    die "no master CI run for ${new_sha:0:12}; refusing to deploy"
  fi
  read -r run_sha run_status run_conclusion <<< "$ci_line"
  [ "$run_sha" = "$new_sha" ] || die "master CI run is for ${run_sha:0:12}, not ${new_sha:0:12}; refusing to deploy"
  case "$run_status $run_conclusion" in
    "completed success") ;;
    *) die "master CI run for ${new_sha:0:12} is not green ($run_status $run_conclusion); refusing to deploy" ;;
  esac
fi

WORKTREE="$(mktemp -d)/deploy"
git -C "$REPO_ROOT" worktree add --detach "$WORKTREE" "$new_sha" >/dev/null \
  || die "git worktree add failed for ${new_sha:0:12}"

check_host_config

export KATA_SHIP_TARGET KATA_SHIP_DIR
if [ -n "${KATA_SHIP_ENV_FILE:-}" ]; then export KATA_SHIP_ENV_FILE; fi
SHIP="${KATA_DEPLOY_SHIP:-$WORKTREE/deploy/ship.sh}"
(cd "$WORKTREE" && "$SHIP")

code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$KATA_CORE_URL/v1/oidc/extension-settings")" || code="000"
[ "$code" = 200 ] || die "core check $KATA_CORE_URL/v1/oidc/extension-settings returned $code, expected 200"

mkdir -p "$(dirname "$KATA_DEPLOY_STATE_FILE")"
printf '%s\n' "$new_sha" > "$KATA_DEPLOY_STATE_FILE"
echo "deploy-web: deployed origin/master ${new_sha:0:12}"
