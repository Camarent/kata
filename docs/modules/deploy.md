---
paths: [deploy/]
summary: Container stack for the VM (one image, compose with postgres, migrate, core and caddy), pins, env profiles, host config, backup, restore and relocation scripts, VM provisioning
---
# deploy

## Purpose
Runs kata on one Ubuntu VM with Docker compose. The VM runs no builds: one image (`kata:<git short sha>`, `deploy/Dockerfile`, built with [deploy/compose.build.yaml](../../deploy/compose.build.yaml) on dev) serves `core`, `worker` and `migrate`; [deploy/ship.sh](../../deploy/ship.sh) ships it and the deploy files over SSH. postgres and caddy are stock images. Runbook: [docs/deployment.md](../deployment.md). Checks for these files: `scripts/deploy/` (see [docs/modules/scripts.md](scripts.md); browser test fixtures there use `install-browsers.sh --print-dir`).

## Target VM
- Host: Ubuntu Server LTS, 2 cores, 3 GB memory, 32 GB disk; Docker installed by [deploy/provision-vm.sh](../../deploy/provision-vm.sh); the private network client is a prerequisite installed by hand (ufw allows its interface, [provision-vm.sh](../../deploy/provision-vm.sh)).
- No public access: the reverse proxy (caddy) serves TLS over the private network only, with cert files written by `deploy/systemd/kata-cert.service`.
- [deploy/ship.sh](../../deploy/ship.sh) runs a deep health check after each start ([deploy/ship.sh](../../deploy/ship.sh) `deep_health`).
- The restore drill ([deploy/restore.sh](../../deploy/restore.sh), design 4.3 steps 3 to 5) runs against a temporary Postgres; its tests are in [tests/scripts/test_restore.py](../../tests/scripts/test_restore.py). Those tests seed `jobs` rows (the `devices` table is gone after migration 0028), and a device entry in the tombstone is skipped on replay.
- Nightly encrypted dump: `deploy/systemd/kata-backup.timer` runs [deploy/backup.sh](../../deploy/backup.sh) at 02:30.

## Public surface
- `deploy/Dockerfile` base stage `FROM ${PY_BASE_IMAGE}@${PY_BASE_DIGEST}` (base stage); runtime stage; `USER kata`; `CMD ["python", "-m", "kata_core"]`.
- `deploy/Dockerfile` `RUN test -n` guard: build stops when `GITLEAKS_*` or `TRAINER_*` is empty.
- [deploy/compose.build.yaml](../../deploy/compose.build.yaml) build override (`services` with `build:` for `migrate`, `core`, `worker`; the tag is `KATA_IMAGE_TAG`); run on dev only.
- [deploy/compose.yaml](../../deploy/compose.yaml) service `postgres`; service `migrate` (command runs `python -m kata_core.migrate`); service `core`; service `worker` (command runs `python -m kata_worker`); service `caddy`.
- [deploy/compose.yaml](../../deploy/compose.yaml), `image: kata:${KATA_IMAGE_TAG:?...}`: compose pulls the shipped tag, never builds.
- [deploy/compose.yaml](../../deploy/compose.yaml) `core` waits on `migrate` with `condition: service_completed_successfully`.
- [deploy/compose.yaml](../../deploy/compose.yaml) only published port: `${KATA_BIND_ADDR:-127.0.0.1}:${KATA_PUBLIC_PORT:-9443}:443` (caddy; host port 9443 by default, container port 443). `deploy/env/small.env` and `large.env` set `KATA_PUBLIC_PORT=9443`.
- [deploy/compose.yaml](../../deploy/compose.yaml) network `data` is `internal: true` (postgres, core and worker); `egress` is the worker's outbound network.
- [deploy/compose.yaml](../../deploy/compose.yaml), `mem_limit` from `KATA_MEM_*`; compose fails without them.
- [deploy/compose.yaml](../../deploy/compose.yaml) service `reader` (document sandbox, command `python -m kata_reader`): `network_mode: none`, `read_only`, no secrets; volumes `reader-in` (worker read-write, reader read-only) and `reader-out`; `mem_limit: ${KATA_MEM_READER:-512m}`, `cpus: ${KATA_CPU_READER:-1.0}`: the defaults apply when the env file sets neither (the `deploy/env/*.env` files do not set them). Hardening list and the `reader-hardened` rule: [reader](reader.md).
- [deploy/compose.yaml](../../deploy/compose.yaml) mounts `${KATA_CERT_DIR:-/var/lib/kata/certs}` read-only at the Caddy cert directory.
- `deploy/Caddyfile` site on the node name variable; `tls` with host-written cert files under the Caddy cert directory.
- [deploy/ship.sh](../../deploy/ship.sh) `ship_files` (the only files copied to the VM; never `secrets/` or the Dockerfile); `--rollback <tag>`; `--dry-run`; `build_image`; `docker save | ssh docker load`; `write_tag` (`KATA_IMAGE_TAG` into the VM env file); `deep_health`.
- `deploy/systemd/kata-cert.timer` `OnUnitActiveSec=30d`; `deploy/systemd/kata-cert.service` `EnvironmentFile=/etc/kata/cert.env`; the network client's cert command into `KATA_CERT_DIR`; caddy reload.
- `deploy/versions.env` `PY_BASE_IMAGE`; `PY_BASE_DIGEST`; `GITLEAKS_VERSION`; `TRAINER_URL`; `EMBED_MODEL_ID`. Empty values are filled by hand. The trainer is pinned to the dojo-kit v0.5.1 tarball; repin it after each dojo-kit release. No job runs the trainer since `course.publish` replaced `course.build`.
- [deploy/compose.yaml](../../deploy/compose.yaml) and pin the postgres and caddy images by tag and manifest digest (`POSTGRES_DIGEST`, `CADDY_DIGEST` in `deploy/versions.env`); compose stops while a digest is empty.
- `deploy/env/small.env` (`KATA_MEM_CORE=768m`, default for the 3 GB VM); `deploy/env/large.env`.
- [deploy/kata.host.toml](../../deploy/kata.host.toml) `[core]`: host config template, same keys as [config/kata.example.toml](../../config/kata.example.toml). Includes the `[models]`, `[provider_openai]` and `vision` keys, and the `[exam_mode]` section, and the `[oidc]`, `[learn_api]` and `[term]` sections with the worker OAuth client keys. The `[auth]` token keys and the worker `token_env` key are gone.
- [deploy/backup.sh](../../deploy/backup.sh) needs `KATA_BACKUP_DIR`; `pg_dump -Fc`; `openssl enc -aes-256-cbc -pbkdf2`; writes the `.dump.enc.hmac` sidecar.
- [deploy/restore.sh](../../deploy/restore.sh) usage `[--dry-run] <dump.enc> <target-database> [counts.json]`; `--dry-run`; `verify_sidecar` (refuses a dump without a matching `.hmac`).
- [deploy/relocate.sh](../../deploy/relocate.sh) usage; `--dry-run`; `--confirm-maintenance` (real run needs it).
- [deploy/provision-vm.sh](../../deploy/provision-vm.sh) `main`; `--dry-run` (any user); without it, needs root.
- `deploy/systemd/kata-backup.timer` `OnCalendar=*-*-* 02:30:00`; `deploy/systemd/kata-backup.service` `ExecStart=/opt/kata/deploy/backup.sh`.

## Key files
- `deploy/Dockerfile` - multi-stage build: fetch (gitleaks, trainer, sha256-checked), deps, runtime as non-root.
- [deploy/compose.yaml](../../deploy/compose.yaml) - the stack; header comment at - states the port and network rules.
- `deploy/Caddyfile` - single site on the node name, TLS from the network's cert files (see [docs/decisions.md](../decisions.md)).
- `deploy/versions.env` - image and binary pins; sourced before `docker compose`.
- [deploy/secrets.example/README.md](../../deploy/secrets.example/README.md) - secret file layout; real files go in `deploy/secrets/` (git-ignored).
- [deploy/ship.sh](../../deploy/ship.sh) - dev side: build `kata:<sha>`, check, ship image and deploy files to the VM, start, deep health check (`--dry-run`, `--rollback <tag>`).
- [deploy/compose.build.yaml](../../deploy/compose.build.yaml) - build override, used only by [ship.sh](../../deploy/ship.sh) on dev.
- [deploy/backup.sh](../../deploy/backup.sh), [deploy/restore.sh](../../deploy/restore.sh), [deploy/relocate.sh](../../deploy/relocate.sh), `deploy/systemd/` - nightly encrypted dump, drill, host move, certificate renewal (`kata-cert.*`).
- [deploy/provision-vm.sh](../../deploy/provision-vm.sh) - fresh VM setup (Docker, swap, ufw, unattended upgrades).

## Invariants and gotchas
- Only caddy publishes a port; postgres, core and worker sit on the `internal` `data` network. Keep it that way.
- The reader is on no network at all (`network_mode: none`), not even `data`; it gets its files and writes its results only through the `reader-in` and `reader-out` volumes. The worker reaches it through those volumes, never over a port.
- The VM runs no builds: no `build:` key in [compose.yaml](../../deploy/compose.yaml); the image comes only from [ship.sh](../../deploy/ship.sh). [ship.sh](../../deploy/ship.sh) copies only the `ship_files` list ([ship.sh](../../deploy/ship.sh)); the Dockerfile, `secrets/` and [compose.build.yaml](../../deploy/compose.build.yaml) never reach the VM.
- The node name variable and `KATA_BIND_ADDR` must be in the env file compose reads on the VM (`KATA_SHIP_ENV_FILE`, e.g. `env/vm.env`): [ship.sh](../../deploy/ship.sh) exports neither.
- Secrets are mounted under `/run/secrets/`; core reads env vars only, so each service command exports them with `$$(cat ...)`. Never write a secret value into a file in the repo.
- `deploy/Caddyfile` has one catch-all `reverse_proxy core:8080` with no path matcher. A path matcher added there must still cover `/c/*`; [tests/scripts/test_caddyfile_rules.py](../../tests/scripts/test_caddyfile_rules.py) checks it (core no longer serves `/c/*`).
- `open_link_key` is a secret ([deploy/compose.yaml](../../deploy/compose.yaml), file `deploy/secrets/open_link_key`, made with `openssl rand -hex 32`, listed in [deploy/secrets.example/README.md](../../deploy/secrets.example/README.md)). Core no longer reads it: the open link is removed and `[trainer] open_link_key_file` is gone from [deploy/kata.host.toml](../../deploy/kata.host.toml). The secret stays in the compose file until the stack check drops it.
- `KATA_CORE_PUBLIC_URL` (host env, never a tracked file) sets `[core] public_url` for the open link ([deploy/compose.yaml](../../deploy/compose.yaml)). Unset, the link uses the URL the request came in on.
- `deploy/Dockerfile` header comment names `kata-migrate`; no such entry point exists. Migrate runs as the compose command above.
- Pins: `GITLEAKS_SHA256` and `TRAINER_SHA256` are checked at build; `PY_BASE_DIGEST`, `EMBED_MODEL_*` are not checked by the Dockerfile.
- Backup passphrase file path comes from `KATA_BACKUP_PASSPHRASE_FILE`; never printed.
- [provision-vm.sh](../../deploy/provision-vm.sh) ends with ufw allowing SSH only from the private network: join the network before logging out.
- Memory limits are required by compose (`:?` syntax): an env file must be passed.
- The VM worker keeps `[modelhost] control_enabled = false` ([deploy/kata.host.toml](../../deploy/kata.host.toml)), so it never claims the `modelhost.*` control jobs ([worker/kata_worker/loop.py](../../worker/kata_worker/loop.py)). The VM worker also polls the exam-mode analysis lane ([worker/kata_worker/loop.py](../../worker/kata_worker/loop.py) `run_once`, before jobs); a 404 from the lane route counts as an empty lane.
- The GPU-PC worker is not part of this stack. It runs as the user that owns the model-host folder and its `data/`, in the docker group, never as root, with the learn client-credentials token (`[worker] client_id` is the learn client id set in the host config; device tokens are removed; [docs/decisions.md](../decisions.md) is historical). Its settings are the `[modelhost]` keys ([config/kata.example.toml](../../config/kata.example.toml)).

## Depends on / used by
- Depends on: `core/` (image contents, `kata_core` entry points), [config/kata.example.toml](../../config/kata.example.toml) (template keys must match, checked by [scripts/deploy/validate_stack.py](../../scripts/deploy/validate_stack.py); `[exam_mode]` included), the `PyJWT[crypto]==2.13.0` dependency of [pyproject.toml](../../pyproject.toml) (OIDC token checks; installed in the image), Docker compose, the network client on the host.
- Used by: [docs/deployment.md](../deployment.md) (operator steps); [tests/scripts/test_backup.py](../../tests/scripts/test_backup.py), [test_restore.py](../../tests/scripts/test_restore.py), [test_relocate.py](../../tests/scripts/test_relocate.py), [test_provision_vm.py](../../tests/scripts/test_provision_vm.py), [test_validate_stack.py](../../tests/scripts/test_validate_stack.py), [test_check_image_rules.py](../../tests/scripts/test_check_image_rules.py), [test_caddyfile_rules.py](../../tests/scripts/test_caddyfile_rules.py), [test_ship.py](../../tests/scripts/test_ship.py), [test_cert_units.py](../../tests/scripts/test_cert_units.py), [test_compose_pins.py](../../tests/scripts/test_compose_pins.py).

- Worker auth: [deploy/compose.yaml](../../deploy/compose.yaml) exports the `worker_token` secret as `KATA_WORKER_CLIENT_SECRET` (the OAuth client secret of the worker's Pocket ID client), and [deploy/kata.host.toml](../../deploy/kata.host.toml) has `[worker] client_id`, which the owner sets to the learn client id (the template value is an empty placeholder); no device token is issued any more.
