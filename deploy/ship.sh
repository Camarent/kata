#!/usr/bin/env bash
# Build the kata image on dev, ship it to the VM, and start the stack there (design: the VM runs no builds).
#
#   deploy/ship.sh [--dry-run]         build kata:<git short sha>, check, ship, start
#   deploy/ship.sh --rollback <tag>    ship kata:<tag>, already built here; no build
#   deploy/ship.sh --reset-host-config also overwrite kata.host.toml on the VM (default: keep it)
#
# Steps: refuse a dirty git tree; build with deploy/compose.yaml + deploy/compose.build.yaml and
# deploy/versions.env; run scripts/deploy/validate_stack.py and scripts/deploy/check_image_rules.py;
# docker save | ssh docker load; copy the deploy files (never secrets/ or the Dockerfile); write
# KATA_IMAGE_TAG into the VM env file; dump the database into the VM backup folder when postgres runs;
# docker compose up -d; deep health check over ssh; prune old kata images (keeps the shipped and the previous tag).
# kata.host.toml is the VM's own host config: when it already exists on the VM it is not copied,
# unless --reset-host-config is given. The first ship (no file on the VM) copies it.
# --dry-run prints every step and runs none.
#
# Env read by this script:
#   KATA_SHIP_TARGET        ssh target of the VM, e.g. user@host (required)
#   KATA_SHIP_DIR           deploy directory on the VM (required; letters, digits and ._/- only)
#   KATA_SHIP_ENV_FILE      VM env file, relative to KATA_SHIP_DIR (default env/small.env)
#   KATA_SHIP_BUILD_ENV_FILE  profile for the build on dev, relative to deploy/ (default env/small.env);
#                           the VM env file may exist only on the VM, so the build never reads it
#   KATA_SHIP_HEALTH_TRIES  deep health attempts (default 10)
#   KATA_SHIP_HEALTH_WAIT   seconds between health attempts (default 3)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="${KATA_SHIP_TARGET:?KATA_SHIP_TARGET is required}"
remote_dir="${KATA_SHIP_DIR:?KATA_SHIP_DIR is required}"
env_file="${KATA_SHIP_ENV_FILE:-env/small.env}"
build_env_file="${KATA_SHIP_BUILD_ENV_FILE:-env/small.env}"
health_tries="${KATA_SHIP_HEALTH_TRIES:-10}"
health_wait="${KATA_SHIP_HEALTH_WAIT:-3}"
# Compose needs a node name to read the file even for a build; the image never contains it. The real
# name lives in the VM env file.
build_tailnet_name="build.invalid"
# Files copied to the VM, relative to deploy/. Secrets and the Dockerfile are never listed.
ship_files=(compose.yaml Caddyfile kata.host.toml env versions.env systemd)
# The VM's own host config: copied only when missing on the VM, or when --reset-host-config is given.
host_config="kata.host.toml"
# Private dir for the VM host config copy (it holds token values): removed on every exit, signals included.
VM_CONFIG_DIR=""

cleanup() {
  if [ -n "$VM_CONFIG_DIR" ]; then
    rm -rf "$VM_CONFIG_DIR"
  fi
}
trap cleanup EXIT

dry_run=0
rollback_tag=""
reset_host_config=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry_run=1; shift ;;
    --reset-host-config) reset_host_config=1; shift ;;
    --rollback)
      if [ $# -lt 2 ]; then echo "ship: --rollback needs a tag" >&2; exit 2; fi
      rollback_tag="$2"; shift 2 ;;
    *) echo "ship: unknown argument: $1" >&2; exit 2 ;;
  esac
done

# Values that go into remote shell commands: plain characters only.
safe_re='^[A-Za-z0-9._/-]+$'
if [[ ! "$remote_dir" =~ $safe_re || ! "$env_file" =~ $safe_re ]]; then
  echo "ship: KATA_SHIP_DIR and KATA_SHIP_ENV_FILE may hold letters, digits and ._/- only" >&2
  exit 2
fi
# The target goes to ssh after "--": a leading dash would read as an ssh option, so the first char is alphanumeric.
target_re='^[A-Za-z0-9][A-Za-z0-9._@:-]*$'
if [[ ! "$target" =~ $target_re ]]; then
  echo "ship: KATA_SHIP_TARGET must look like user@host (no leading dash, no spaces)" >&2
  exit 2
fi
if [ -n "$rollback_tag" ] && [[ ! "$rollback_tag" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "ship: --rollback tag may hold letters, digits and ._- only" >&2
  exit 2
fi

if [ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]; then
  echo "ship: git tree is dirty; commit or stash before shipping" >&2
  exit 1
fi
tag="${rollback_tag:-$(git -C "$REPO_ROOT" rev-parse --short HEAD)}"
image="kata:$tag"
# Shell-quoted copies for the remote command strings: the regex above already limits the characters,
# quoting keeps the remote shell from reading them as syntax if a value ever changes shape.
q_dir="$(printf '%q' "$remote_dir")"
q_env="$(printf '%q' "$env_file")"
q_env_new="$(printf '%q' "$env_file.new")"
q_tag="$(printf '%q' "$tag")"

# run <label> <function>: print the step; run it unless --dry-run.
run() {
  local label="$1"
  shift
  if [ "$dry_run" = 1 ]; then
    echo "dry-run: $label"
    return 0
  fi
  echo "ship: $label"
  "$@"
}

check_image() {
  docker image inspect "$image" >/dev/null
}

build_image() {
  (cd "$REPO_ROOT" && set -a && . deploy/versions.env && set +a \
    && KATA_IMAGE_TAG="$tag" KATA_TAILNET_NAME="$build_tailnet_name" docker compose --env-file "deploy/$build_env_file" \
      -f deploy/compose.yaml -f deploy/compose.build.yaml build)
}

check_stack() {
  (cd "$REPO_ROOT" && set -a && . deploy/versions.env && set +a \
    && KATA_IMAGE_TAG="$tag" python3 -I scripts/deploy/validate_stack.py \
    && python3 -I scripts/deploy/check_image_rules.py)
}

load_image() {
  docker save "$image" | ssh -- "$target" docker load
}

# Exit 0 when kata.host.toml is on the VM, 1 when it is not; any other ssh result stops the ship, so an
# unreachable VM never reads as "missing" and gets its host config overwritten.
host_config_on_vm() {
  local rc=0
  ssh -- "$target" "test -e $q_dir/$host_config" || rc=$?
  case "$rc" in
    0) return 0 ;;
    1) return 1 ;;
    *) echo "ship: could not check $remote_dir/$host_config on $target (ssh exit $rc)" >&2; exit 1 ;;
  esac
}

# Refuse to ship when the kept VM host config lacks a key the template has. Only key names are printed
# (by host_config_keys.py); no host name or value reaches the output. An unreadable VM copy refuses too:
# the VM state is then unknown.
check_vm_host_config_keys() {
  local vm_copy rc=0
  VM_CONFIG_DIR="$(mktemp -d)"
  vm_copy="$VM_CONFIG_DIR/$host_config"
  if ! ssh -- "$target" "cat $q_dir/$host_config" >"$vm_copy" 2>/dev/null; then
    echo "ship: cannot read $remote_dir/$host_config on $target; refusing to ship" >&2
    exit 1
  fi
  python3 -I "$REPO_ROOT/scripts/deploy/host_config_keys.py" "$REPO_ROOT/deploy/$host_config" "$vm_copy" || rc=$?
  rm -rf "$VM_CONFIG_DIR"
  VM_CONFIG_DIR=""
  case "$rc" in
    0) ;;
    1) echo "ship: $host_config on $target lacks template keys without a default (names above); refusing to ship" >&2; exit 1 ;;
    *) echo "ship: host config key check failed (exit $rc); refusing to ship" >&2; exit 1 ;;
  esac
}

# Warn when the kept VM host config differs from deploy/kata.host.toml. A failed read prints nothing and
# never stops the ship: the warning is advice only.
warn_if_vm_host_config_differs() {
  local vm_copy
  vm_copy="$(ssh -- "$target" "cat $q_dir/$host_config" 2>/dev/null)" || return 0
  if [ "$vm_copy" != "$(cat "$REPO_ROOT/deploy/$host_config")" ]; then
    echo "ship: WARNING $host_config on $target differs from deploy/$host_config (use --reset-host-config to overwrite it)"
  fi
}

copy_files() {
  local files=() f
  for f in "${ship_files[@]}"; do
    if [ "$f" = "$host_config" ] && [ "$reset_host_config" = 0 ] && host_config_on_vm; then
      echo "ship: $host_config exists on $target; keeping the VM copy (use --reset-host-config to overwrite)"
      check_vm_host_config_keys
      warn_if_vm_host_config_differs
      continue
    fi
    files+=("$f")
  done
  tar -C "$REPO_ROOT/deploy" -cf - "${files[@]}" \
    | ssh -- "$target" "mkdir -p $q_dir && tar -C $q_dir -xf -"
}

write_tag() {
  ssh -- "$target" "cd $q_dir && { grep -v '^KATA_IMAGE_TAG=' $q_env || true; echo KATA_IMAGE_TAG=$q_tag; } > $q_env_new && mv $q_env_new $q_env"
}

start_stack() {
  ssh -- "$target" "cd $q_dir && set -a && . ./versions.env && set +a && docker compose --env-file $q_env -f compose.yaml up -d"
}

deep_health() {
  local attempts=0
  until ssh -- "$target" "cd $q_dir && set -a && . ./versions.env && set +a && docker compose --env-file $q_env -f compose.yaml exec -T core python -c \"import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/v1/health/deep', timeout=4)\""; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge "$health_tries" ]; then
      echo "ship: deep health check failed after $attempts attempts" >&2
      return 1
    fi
    sleep "$health_wait"
  done
}

# Dump the database (custom format) into backup/ on the VM before compose up. Skipped on the first ship,
# when postgres is not running yet. A failed or empty dump stops the ship before anything starts.
backup_database() {
  local running_services stamp dump_path q_dump
  if ! running_services="$(ssh -- "$target" "cd $q_dir && set -a && . ./versions.env && set +a && docker compose --env-file $q_env -f compose.yaml ps --status running --services")"; then
    echo "ship: could not list running services on $target; refusing to ship" >&2
    return 1
  fi
  if ! grep -qx postgres <<<"$running_services"; then
    echo "ship: postgres is not running on $target (first ship?); skipping the database backup"
    return 0
  fi
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  dump_path="backup/kata-$stamp.dump"
  q_dump="$(printf '%q' "$dump_path")"
  if ! { ssh -- "$target" "cd $q_dir && mkdir -p backup && set -a && . ./versions.env && set +a && docker compose --env-file $q_env -f compose.yaml exec -T postgres sh -c 'pg_dump -Fc -U \"\$POSTGRES_USER\" \"\$POSTGRES_DB\"' > $q_dump" \
    && ssh -- "$target" "cd $q_dir && test -s $q_dump"; }; then
    # Best effort: a partial dump must not sit in backup/ looking like a good one.
    ssh -- "$target" "cd $q_dir && rm -f $q_dump" || true
    echo "ship: database dump $remote_dir/$dump_path failed or is empty; stopping before compose up" >&2
    return 1
  fi
  echo "ship: database dumped to $remote_dir/$dump_path"
}

# Keep the shipped tag and the newest other kata tag (the previous ship); remove the rest on the VM.
# A failed prune only warns: the stack is already healthy.
prune_old_images() {
  local listed ref previous="" old_refs=()
  if ! listed="$(ssh -- "$target" "docker image ls --format '{{.Repository}}:{{.Tag}}' kata")"; then
    echo "ship: could not list kata images on $target; skipping the prune" >&2
    return 0
  fi
  while IFS= read -r ref; do
    if [ -z "$ref" ] || [ "$ref" = "$image" ]; then continue; fi
    if [ -z "$previous" ]; then previous="$ref"; continue; fi
    old_refs+=("$ref")
  done <<<"$listed"
  if [ "${#old_refs[@]}" -eq 0 ]; then
    echo "ship: no old kata images to remove on $target"
    return 0
  fi
  if ! ssh -- "$target" "docker image rm $(printf '%q ' "${old_refs[@]}")"; then
    echo "ship: could not remove old kata images on $target; the stack is running" >&2
  fi
}

echo "ship: image $image to $target:$remote_dir"
if [ -n "$rollback_tag" ]; then
  run "check $image was built here" check_image
else
  run "build $image" build_image
fi
run "validate the stack and image rules" check_stack
run "save $image and load it on the VM" load_image
if [ "$dry_run" = 1 ]; then
  if [ "$reset_host_config" = 1 ]; then
    echo "dry-run: $host_config is overwritten on the VM (--reset-host-config)"
  else
    echo "dry-run: $host_config is kept if it exists on the VM, copied when missing"
  fi
fi
run "copy deploy files to $remote_dir" copy_files
run "write KATA_IMAGE_TAG=$tag to $env_file" write_tag
run "back up the database on the VM" backup_database
run "start the stack" start_stack
run "deep health check" deep_health
run "prune old kata images on the VM" prune_old_images
if [ "$dry_run" = 1 ]; then
  echo "dry-run: no step ran"
else
  echo "ship: $image is running on $target"
fi
