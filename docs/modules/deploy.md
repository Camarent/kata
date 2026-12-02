---
paths: [deploy/]
summary: Container stack for the VM (one image, compose with postgres, migrate, core and caddy), pins, env profiles, host config, backup, restore and relocation scripts, VM provisioning
---
# deploy

## Purpose
Runs kata on one Ubuntu VM with Docker compose. The VM runs no builds: one image (`kata:<git short sha>`, `deploy/Dockerfile`, built with `deploy/compose.build.yaml` on dev) serves `core`, `worker` and `migrate`; `deploy/ship.sh` ships it and the deploy files over SSH. postgres and caddy are stock images. Runbook: `docs/deployment.md`. Checks for these files: `scripts/deploy/` (see `docs/modules/scripts.md`; browser test fixtures there use `install-browsers.sh --print-dir`).

## Target VM
- Host: Ubuntu Server LTS, 2 cores, 3 GB memory, 32 GB disk; Docker installed by `deploy/provision-vm.sh`; the private network client is a prerequisite installed by hand (ufw allows its interface, `provision-vm.sh:159`).
- No public access: the reverse proxy (caddy) serves TLS over the private network only, with cert files written by `deploy/systemd/kata-cert.service`.
- `deploy/ship.sh` runs a deep health check after each start (`deploy/ship.sh:150` `deep_health`).
- The restore drill (`deploy/restore.sh`, design 4.3 steps 3 to 5) runs against a temporary Postgres; its tests are in `tests/scripts/test_restore.py`. Those tests seed `jobs` rows (the `devices` table is gone after migration 0028), and a device entry in the tombstone is skipped on replay.
- Nightly encrypted dump: `deploy/systemd/kata-backup.timer` runs `deploy/backup.sh` at 02:30.
- The first run on a real VM is tracked in [`docs/backlog.md`](../backlog.md).

## Public surface
- `deploy/Dockerfile:11` `FROM ${PY_BASE_IMAGE}@${PY_BASE_DIGEST}` (base stage); `:47` runtime stage; `:70` `USER kata`; `:75` `CMD ["python", "-m", "kata_core"]`.
- `deploy/Dockerfile:19` `RUN test -n` guard: build stops when `GITLEAKS_*` or `TRAINER_*` is empty.
- `deploy/compose.build.yaml:5` build override (`services` with `build:` for `migrate`, `core`, `worker`; the tag is `KATA_IMAGE_TAG`); run on dev only.
- `deploy/compose.yaml:18` service `postgres`; `:40` service `migrate` (command runs `python -m kata_core.migrate`); `:61` service `core`; `:100` service `worker` (command runs `python -m kata_worker`); `:154` service `caddy`.
- `deploy/compose.yaml:41`, `:62`, `:101` `image: kata:${KATA_IMAGE_TAG:?...}`: compose pulls the shipped tag, never builds.
- `deploy/compose.yaml:83` `core` waits on `migrate` with `condition: service_completed_successfully` (`:85`).
- `deploy/compose.yaml:163` only published port: `${KATA_BIND_ADDR:-127.0.0.1}:${KATA_PUBLIC_PORT:-9443}:443` (caddy; host port 9443 by default, container port 443). `deploy/env/small.env:13` and `large.env:12` set `KATA_PUBLIC_PORT=9443`.
- `deploy/compose.yaml:185` network `data` is `internal: true` (postgres, core and worker); `egress` is the worker's outbound network.
- `deploy/compose.yaml:31`, `:58`, `:86`, `:123`, `:151`, `:171` `mem_limit` from `KATA_MEM_*`; compose fails without them.
- `deploy/compose.yaml:127` service `reader` (document sandbox, command `python -m kata_reader`): `network_mode: none`, `read_only`, no secrets; `:193`, `:194` volumes `reader-in` (worker read-write, reader read-only) and `reader-out`; `:151` `mem_limit: ${KATA_MEM_READER:-512m}`, `:152` `cpus: ${KATA_CPU_READER:-1.0}`: the defaults apply when the env file sets neither (the `deploy/env/*.env` files do not set them). Hardening list and the `reader-hardened` rule: [reader](reader.md).
- `deploy/compose.yaml:168` mounts `${KATA_CERT_DIR:-/var/lib/kata/certs}` read-only at the Caddy cert directory.
- `deploy/Caddyfile:24` site on the node name variable; `:25` `tls` with host-written cert files under the Caddy cert directory.
- `deploy/ship.sh:37` `ship_files` (the only files copied to the VM; never `secrets/` or the Dockerfile); `:48` `--rollback <tag>`; `:46` `--dry-run`; `:101` `build_image`; `:114` `docker save | ssh docker load`; `:142` `write_tag` (`KATA_IMAGE_TAG` into the VM env file); `:150` `deep_health`.
- `deploy/systemd/kata-cert.timer:6` `OnUnitActiveSec=30d`; `deploy/systemd/kata-cert.service:10` `EnvironmentFile=/etc/kata/cert.env`; `:13` the network client's cert command into `KATA_CERT_DIR`; `:14` caddy reload.
- `deploy/versions.env:10` `PY_BASE_IMAGE`; `:11` `PY_BASE_DIGEST`; `:21` `GITLEAKS_VERSION`; `:25` `TRAINER_URL`; `:30` `EMBED_MODEL_ID`. Empty values are filled by hand. The trainer is pinned to the dojo-kit v0.5.1 tarball; repin it after each dojo-kit release. No job runs the trainer since `course.publish` replaced `course.build`.
- `deploy/compose.yaml:19` and `:155` pin the postgres and caddy images by tag and manifest digest (`POSTGRES_DIGEST`, `CADDY_DIGEST` in `deploy/versions.env`); compose stops while a digest is empty.
- `deploy/env/small.env:4` (`KATA_MEM_CORE=768m`, default for the 3 GB VM); `deploy/env/large.env:3`.
- `deploy/kata.host.toml:12` `[core]`: host config template, same keys as `config/kata.example.toml`. Includes the M26 `[models]`, `[provider_openai]` and `vision` keys, and the `[exam_mode]` section, and the `[oidc]`, `[learn_api]` and `[term]` sections with the worker OAuth client keys. The `[auth]` token keys and the worker `token_env` key are gone.
- `deploy/backup.sh:25` needs `KATA_BACKUP_DIR`; `:68` `pg_dump -Fc`; `:73` `openssl enc -aes-256-cbc -pbkdf2`; `:80` writes the `.dump.enc.hmac` sidecar.
- `deploy/restore.sh:4` usage `[--dry-run] <dump.enc> <target-database> [counts.json]`; `:28` `--dry-run`; `:74` `verify_sidecar` (refuses a dump without a matching `.hmac`).
- `deploy/relocate.sh:4` usage; `:39` `--dry-run`; `:40` `--confirm-maintenance` (real run needs it).
- `deploy/provision-vm.sh:171` `main`; `:174` `--dry-run` (any user); without it, needs root.
- `deploy/systemd/kata-backup.timer:5` `OnCalendar=*-*-* 02:30:00`; `deploy/systemd/kata-backup.service:11` `ExecStart=/opt/kata/deploy/backup.sh`.

## Key files
- `deploy/Dockerfile` - multi-stage build: fetch (gitleaks, trainer, sha256-checked), deps, runtime as non-root.
- `deploy/compose.yaml` - the stack; header comment at `:6`-`:7` states the port and network rules.
- `deploy/Caddyfile` - single site on the node name, TLS from the network's cert files (D19 in `docs/decisions.md`).
- `deploy/versions.env` - image and binary pins; sourced before `docker compose`.
- `deploy/secrets.example/README.md` - secret file layout; real files go in `deploy/secrets/` (git-ignored).
- `deploy/ship.sh` - dev side: build `kata:<sha>`, check, ship image and deploy files to the VM, start, deep health check (`--dry-run`, `--rollback <tag>`).
- `deploy/compose.build.yaml` - build override, used only by `ship.sh` on dev.
- `deploy/backup.sh`, `deploy/restore.sh`, `deploy/relocate.sh`, `deploy/systemd/` - nightly encrypted dump, drill, host move, certificate renewal (`kata-cert.*`).
- `deploy/provision-vm.sh` - fresh VM setup (Docker, swap, ufw, unattended upgrades).

## Invariants and gotchas
- Only caddy publishes a port; postgres, core and worker sit on the `internal` `data` network. Keep it that way.
- The reader is on no network at all (`network_mode: none`), not even `data`; it gets its files and writes its results only through the `reader-in` and `reader-out` volumes. The worker reaches it through those volumes, never over a port.
- The VM runs no builds: no `build:` key in `compose.yaml`; the image comes only from `ship.sh`. `ship.sh` copies only the `ship_files` list (`ship.sh:37`); the Dockerfile, `secrets/` and `compose.build.yaml` never reach the VM.
- The node name variable and `KATA_BIND_ADDR` must be in the env file compose reads on the VM (`KATA_SHIP_ENV_FILE`, e.g. `env/vm.env`): `ship.sh` exports neither.
- Secrets are mounted under `/run/secrets/`; core reads env vars only, so each service command exports them with `$$(cat ...)`. Never write a secret value into a file in the repo.
- `deploy/Caddyfile` has one catch-all `reverse_proxy core:8080` with no path matcher. A path matcher added there must still cover `/c/*`; `tests/scripts/test_caddyfile_rules.py` checks it (core no longer serves `/c/*`).
- `open_link_key` is a secret (`deploy/compose.yaml:76`, file `deploy/secrets/open_link_key`, made with `openssl rand -hex 32`, listed in `deploy/secrets.example/README.md`). Core no longer reads it: the open link is removed and `[trainer] open_link_key_file` is gone from `deploy/kata.host.toml`. The secret stays in the compose file until the stack check drops it.
- `KATA_CORE_PUBLIC_URL` (host env, never a tracked file) sets `[core] public_url` for the open link (`deploy/compose.yaml:64-67`). Unset, the link uses the URL the request came in on.
- `deploy/Dockerfile:1` comment names `kata-migrate`; no such entry point exists. Migrate runs as the compose command above.
- Pins: `GITLEAKS_SHA256` and `TRAINER_SHA256` are checked at build; `PY_BASE_DIGEST`, `EMBED_MODEL_*` are not checked by the Dockerfile.
- Backup passphrase file path comes from `KATA_BACKUP_PASSPHRASE_FILE`; never printed.
- `provision-vm.sh` ends with ufw allowing SSH only from the private network: join the network before logging out.
- Memory limits are required by compose (`:?` syntax): an env file must be passed.
- The VM worker keeps `[modelhost] control_enabled = false` (`deploy/kata.host.toml:280`), so it never claims the `modelhost.*` control jobs (`worker/kata_worker/loop.py:37-39`). The VM worker also polls the exam-mode analysis lane (`worker/kata_worker/loop.py` `run_once`, before jobs); a 404 from the lane route counts as an empty lane.
- The GPU-PC worker is not part of this stack. It runs as the user that owns the model-host folder and its `data/`, in the docker group, never as root, with the learn client-credentials token (`[worker] client_id` is the learn client id set in the host config; device tokens are removed; `docs/decisions.md:580` is historical). Its settings are the `[modelhost]` keys (`config/kata.example.toml:294`).

## Depends on / used by
- Depends on: `core/` (image contents, `kata_core` entry points), `config/kata.example.toml` (template keys must match, checked by `scripts/deploy/validate_stack.py`; `[exam_mode]` included), the `PyJWT[crypto]==2.13.0` dependency of `pyproject.toml` (OIDC token checks; installed in the image), Docker compose, the network client on the host.
- Used by: `docs/deployment.md` (operator steps); `tests/scripts/test_backup.py`, `test_restore.py`, `test_relocate.py`, `test_provision_vm.py`, `test_validate_stack.py`, `test_check_image_rules.py`, `test_caddyfile_rules.py`, `test_ship.py`, `test_cert_units.py`, `test_compose_pins.py`.

- Worker auth: `deploy/compose.yaml` exports the `worker_token` secret as `KATA_WORKER_CLIENT_SECRET` (the OAuth client secret of the worker's Pocket ID client), and `deploy/kata.host.toml` has `[worker] client_id`, which the owner sets to the learn client id (the template value is an empty placeholder); no device token is issued any more.
