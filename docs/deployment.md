# Deployment on a VM

This runbook takes a fresh Ubuntu Server VM to a running kata: core, worker, migrate, Postgres and a Caddy reverse proxy with a certificate for the node name. The owner built the VM; the first ship follows this runbook. Decisions behind the stack are in [docs/decisions.md](decisions.md).

The VM builds nothing. The image is built on the dev machine, shipped over SSH, and started on the VM. The VM holds only finished images and the small deploy files. The image runs Python 3.14, from the `PY_BASE_IMAGE` pin in `deploy/versions.env`.

## Where things run

| Where | What |
|---|---|
| Dev machine | Builds `kata:<git short sha>` ([deploy/compose.build.yaml](../deploy/compose.build.yaml)), runs the checks, ships with [deploy/ship.sh](../deploy/ship.sh), builds the extension. |
| VM, `/opt/kata/deploy` | The deploy files ([compose.yaml](../deploy/compose.yaml), `Caddyfile`, [kata.host.toml](../deploy/kata.host.toml), `env/`, `versions.env`, scripts, `systemd/`), the secrets under `secrets/`, and the loaded images. No git checkout and no compiler on the VM. |

Dev-side variables read by [deploy/ship.sh](../deploy/ship.sh):

| Variable | Meaning |
|---|---|
| `KATA_SHIP_TARGET` | SSH target of the VM, `user@host` (required). Set it to the private network address of the VM. |
| `KATA_SHIP_DIR` | Deploy directory on the VM: `/opt/kata/deploy` (required). |
| `KATA_SHIP_ENV_FILE` | VM env file, relative to `KATA_SHIP_DIR` (default `env/small.env`). Use `env/vm.env`, see step 6. |
| `KATA_SHIP_BUILD_ENV_FILE` | Profile for the build on dev, relative to `deploy/` (default `env/small.env`). The build never reads the VM env file, which exists only on the VM. |
| `KATA_SHIP_HEALTH_TRIES` | Deep health attempts (default 10). |
| `KATA_SHIP_HEALTH_WAIT` | Seconds between health attempts (default 3). |

[deploy/ship.sh](../deploy/ship.sh) refuses a dirty git tree, so commit or stash first.

## VM spec

| Setting | Value |
|---|---|
| Guest agent | on |
| OS | Ubuntu Server 26.04 LTS, OpenSSH server on |
| CPU | 2 cores, type `host` |
| Memory | 3072 MB (4096 MB is better); ballooning off |
| Disk | 32 GB, VirtIO SCSI |
| Start at boot | on |
| Public access | none; reach it over the private network only |
| Host backup | on, so a broken update can be rolled back |

## Fresh VM to deep health check

Run the VM steps on the VM as a user with sudo. Run the dev steps on the dev machine.

1. Create the VM with the table above and install Ubuntu Server. Create the deploy directory and give the SSH user write access to it: `sudo mkdir -p /opt/kata/deploy && sudo chown <user> /opt/kata/deploy`. [deploy/ship.sh](../deploy/ship.sh) copies the files in there over SSH.
2. Provision the host. [deploy/provision-vm.sh](../deploy/provision-vm.sh) is not part of the shipped set: copy it from the dev checkout (`scp deploy/provision-vm.sh <user>@<host>:`), then on the VM run `./provision-vm.sh --dry-run` and `sudo ./provision-vm.sh`. It installs Docker and the compose plugin, the guest agent, unattended upgrades, a 2 GB swapfile and `ufw` (SSH only from the private network). It does not join the private network. Join before you log out of a public-IP SSH session, or new logins fail. The SSH user needs Docker access to load images.
3. Join the private network by hand on the VM with the network client's login command. The script holds no auth key. Note the node name (the client's status command) and the private address (the client's IP command).
4. Create the secret files on the VM (layout and modes in [deploy/secrets.example/README.md](../deploy/secrets.example/README.md)). The ship never copies `secrets/`: `umask 077; mkdir -p /opt/kata/deploy/secrets; openssl rand -base64 32 > /opt/kata/deploy/secrets/postgres_password; openssl rand -base64 32 > /opt/kata/deploy/secrets/worker_token; cp /opt/kata/deploy/secrets/worker_token /opt/kata/deploy/secrets/learn_api_client_secret`. The learn client secret is the one from the learn platform section below, so replace both copies with it there. Then give the files to the container user (uid 10001, mode stays 0600): see the "Owner of the files on the VM" section of [deploy/secrets.example/README.md](../deploy/secrets.example/README.md).
5. Get the TLS certificate for the node name. Caddy cannot use the network client's socket, so the host writes the files into `KATA_CERT_DIR` (default `/var/lib/kata/certs`), which compose mounts read-only into Caddy:
   `sudo mkdir -p /var/lib/kata/certs`, then run the network client's certificate command for the node name, writing `/var/lib/kata/certs/<name>.crt` and `/var/lib/kata/certs/<name>.key`.
   Then install the renewal timer. Write `/etc/kata/cert.env` with the node name variable set to `<name>` and `KATA_CERT_DIR=/var/lib/kata/certs`, copy `deploy/systemd/kata-cert.service` and `deploy/systemd/kata-cert.timer` to `/etc/systemd/system/` (from `/opt/kata/deploy/systemd/` after the first ship, or from the dev checkout), then `sudo systemctl daemon-reload && sudo systemctl enable --now kata-cert.timer`. The timer renews every 30 days and reloads Caddy.
6. Create the VM env file `/opt/kata/deploy/env/vm.env`: the limits from `deploy/env/small.env` plus the node name variable set to `<name>` and `KATA_BIND_ADDR=<private IP>`. Compose needs both: the node name variable is required by the Caddy service, and `KATA_BIND_ADDR` (default loopback) makes Caddy listen on the private IP only. The ship does not export them. The file is not in the repo, so a ship never overwrites it. `KATA_IMAGE_TAG` is written into it by the ship.
7. On dev, fill the pins in `deploy/versions.env`: `PY_BASE_DIGEST`, `GITLEAKS_SHA256`, `TRAINER_URL`, `TRAINER_SHA256`. The Dockerfile stops with an error when a `GITLEAKS_*` or `TRAINER_*` value is empty (the `RUN test -n` guard in `deploy/Dockerfile`). `PY_BASE_DIGEST` and the `EMBED_MODEL_*` values are not guarded by that check: fill the digest, and fill `EMBED_MODEL_*` only when `retrieval.embedder = "model"`.
8. On dev, review [deploy/kata.host.toml](../deploy/kata.host.toml) (the config the core and worker containers read; same keys as [config/kata.example.toml](../config/kata.example.toml), including the `[targets]` section, and the `[exam_mode]` section with the `exam_analyse` routing). `core_hosts = ["core"]` lets the worker reach the in-network core.
9. On dev, ship. Dry run first, then the real run:
   ```
   export KATA_SHIP_TARGET=<user>@<private network IP or name> KATA_SHIP_DIR=/opt/kata/deploy KATA_SHIP_ENV_FILE=env/vm.env
   deploy/ship.sh --dry-run
   deploy/ship.sh
   ```
   The ship builds `kata:<sha>`, runs [scripts/deploy/validate_stack.py](../scripts/deploy/validate_stack.py) and [scripts/deploy/check_image_rules.py](../scripts/deploy/check_image_rules.py), streams the image with `docker save | ssh docker load`, copies the deploy files, writes `KATA_IMAGE_TAG` into the VM env file, runs `docker compose up -d` (migrate, then core, worker and Caddy) and ends with the deep health check.
   The VM's [kata.host.toml](../deploy/kata.host.toml) is the host config for that VM. The ship copies it only when it is missing on the VM: an existing file is kept, so edits made on the VM survive later ships. To overwrite it from dev, add `--reset-host-config` (`deploy/ship.sh --reset-host-config`). The dry run prints which choice applies. When the kept VM copy differs from [deploy/kata.host.toml](../deploy/kata.host.toml), the ship prints a warning that says so and names `--reset-host-config` as the way to overwrite it. The worker `machine_routes` change (`exam.analysis.next`, `exam.analysis.output`, `exam.analysis.fail` in `[oidc] machine_routes`) reaches an existing VM only in one of two ways: merge that key into the VM's [kata.host.toml](../deploy/kata.host.toml) by hand, or run one ship with `--reset-host-config`, which drops the VM-local edits in that file.
10. Deep health check from a device on the private network: `curl -fsS https://<name>/v1/health/deep`. It checks the database and the migration state. The core container runs the same check as its healthcheck: on the VM, in `/opt/kata/deploy`, `docker compose --env-file env/vm.env -f compose.yaml ps` must show `core` as `healthy`.
11. Give the worker its token. `secrets/worker_token` holds the learn client secret (the same value as `learn_api_client_secret`, see the learn platform steps below); no other client is created. `[worker] client_id` in the host config is the learn client id (see the learn platform steps below). The random value from step 4 only lets the stack start; the worker fails to fetch its token until `worker_token` holds the learn secret. The worker takes no device token: it fetches its own bearer token from Pocket ID with that client secret. In `/opt/kata/deploy`, run `dc="docker compose --env-file env/vm.env -f compose.yaml"`, then `$dc restart worker`. Check the worker log: it must show the token fetch succeeding, not a 401. The learn client's subject must start with `[oidc] machine_sub_prefix`. Extension users sign in with Pocket ID; no per-device code exists. The worker has no health check: the image check probes the core port, so compose disables it.
12. Install the nightly dump (see Backup below).

## Local auto-deploy from the dev machine

[scripts/dev/deploy-web.sh](../scripts/dev/deploy-web.sh) deploys `origin/master` to the VM from the dev machine. A run does this: it fetches `origin/master` and skips when that commit is already the recorded deployed one. Otherwise it requires the latest `master` CI run to be green, checks the VM host config, ships from a temporary worktree of that commit with [deploy/ship.sh](../deploy/ship.sh), checks that the core answers on `/v1/oidc/extension-settings`, and records the commit. Run it by hand with `scripts/dev/deploy-web.sh`. Flags: `--force` deploys even when the commit is already recorded, `--skip-ci-check` skips the CI gate, `--auto` exits quietly while a `cs-wave` run is active.

A systemd user timer runs `deploy-web.sh --auto` every few minutes. Install it with `scripts/dev/install-auto-deploy.sh`, which copies the units, reloads the user systemd and enables the timer. Stop it with `scripts/dev/install-auto-deploy.sh --uninstall`, which disables the timer and removes the units.

Image changes (`deploy/Dockerfile`, `deploy/versions.env`, `deploy/compose.yaml`) need a manual deploy on the web VM: run `scripts/dev/deploy-web.sh` on dev once the change is on `origin/master`, so the new images ship to the VM. The auto-deploy timer also does it once the `master` CI run is green, so the manual run only saves the wait.

Settings live in an env file outside the repo, `~/.config/kata/deploy.env` by default; `KATA_DEPLOY_ENV_FILE` picks another path. The file holds `KEY=VALUE` lines and is parsed, never sourced. Keys:

| Key | Meaning |
|---|---|
| `KATA_SHIP_TARGET` | SSH target of the VM (required). |
| `KATA_SHIP_DIR` | Deploy directory on the VM (required). |
| `KATA_CORE_URL` | Core origin for the answer check (required). |
| `KATA_SHIP_ENV_FILE` | VM env file, relative to `KATA_SHIP_DIR` (optional; ship's default applies when unset). |
| `KATA_DEPLOY_STATE_FILE` | File that records the deployed commit (optional). |
| `KATA_DEPLOY_LOCK_FILE` | Lock file that stops two runs at once (optional). |

If the VM's `kata.host.toml` lacks a key that the template [deploy/kata.host.toml](../deploy/kata.host.toml) has, the run refuses to deploy and prints only the missing key names. Fix: add those keys to the VM's `kata.host.toml` by hand, with the values from the template, then run again. Ship keeps an existing VM copy, so the keys must be added there; a missing VM file passes, because ship copies the template.

The owner can also install a release or a CI zip of the extension by hand. The VM does not use these zips (see Extension for the VM). Check the zip against its line in `SHA256SUMS` with `sha256sum -c SHA256SUMS`. A zip without a matching line is not installed. Then follow "Install the extension" in the README.

## Profiles

Two env files set the container limits, read by compose as `${KATA_MEM_*}` and `${KATA_CPU_*}`:

| Profile | File | Memory (core + worker + Postgres + proxy) | Use |
|---|---|---|---|
| small | `deploy/env/small.env` | 768m + 256m + 1024m + 128m | the 3 GB VM (default) |
| large | `deploy/env/large.env` | 2048m + 512m + 4096m + 256m | a real server |

On the VM, copy the chosen profile into `env/vm.env` (step 6) and keep the node name variable and `KATA_BIND_ADDR` in it. Any variable in the file can also be overridden from the environment.

## Update

To change the Caddy or Postgres tag, edit `image:` in [deploy/compose.yaml](../deploy/compose.yaml) on dev, then ship (step 4 below).

1. Take a dump first (see Backup, "run now").
2. On dev, check out the new code (`git pull`, or the new tag) with a clean tree.
3. On dev, bump the pins in `deploy/versions.env` if the release changes them. The build fails on empty values.
4. Ship: `KATA_SHIP_TARGET=<user>@<host> KATA_SHIP_DIR=/opt/kata/deploy KATA_SHIP_ENV_FILE=env/vm.env deploy/ship.sh`. The ship rebuilds, reloads the image, restarts the stack and runs the deep health check. Compose runs the `migrate` one-shot before `core` starts; `core` does not start if migrate fails.
5. Clients: the extension and the phone page talk to the core API. Reload the extension and check it connects to the new core before you leave (see Extension below).

Rollback: an image that was built on dev and is still there can be shipped again without a build:

1. On dev: `KATA_SHIP_TARGET=<user>@<host> KATA_SHIP_DIR=/opt/kata/deploy KATA_SHIP_ENV_FILE=env/vm.env deploy/ship.sh --rollback <previous short sha>`. The ship checks that `kata:<previous sha>` exists locally, then runs the same steps as an update.
2. If the new migration changed the schema, the old code may not run on it: restore the pre-update dump into an empty database instead (Restore drill below), or restore the backup of the VM taken by its host.

To stop the stack on the VM: `cd /opt/kata/deploy && docker compose --env-file env/vm.env -f compose.yaml down` (keeps the volumes).

## Migration: the server stops calling models

The core and worker no longer call model providers from the host config. Each task class names its target in `[targets]`. The old model sections are read by nothing.

An old host file still starts, so the host file edit can follow the deploy. The core loader logs one warning per old section it finds and ignores that section. Check the warnings in the logs after the deploy: `docker compose --env-file env/vm.env -f compose.yaml logs core worker | grep "no longer used"`. Relay calls in flight at deploy time fail once; the caller sends a new call.

Edit the VM host file `/opt/kata/deploy/kata.host.toml` by hand, in this order:

1. Remove the `[routing]` section, which holds the `relay` and `anthropic` chains. Each task class now follows `[targets]`.
2. Drop the sections that `OLD_SECTIONS` lists: `[model]`, `[models]`, `[local_capability]`, `[provider_local]`, `[provider_anthropic]`, `[provider_anthropic_addon]`, `[provider_openai]`, `[provider_relay]`, `[provider_breaker]`, `[model_vision]` and `[cost]`.
3. In `[modelhost]`, drop the dead keys `schedule` and `capabilities_ttl_seconds`. No reader in the worker uses them. Keep the other `[modelhost]` keys: the worker reads `control_enabled`, `info_url`, `capabilities_timeout_seconds`, `modelctl_path`, `modelhost_dir`, `control_timeout_seconds` and `max_text_bytes`.
4. Add a `[targets]` section with the target of each task class, or leave it out. The section is optional, and a key it does not set takes its value from [config/kata.example.toml](../config/kata.example.toml).
5. Restart core and worker: in `/opt/kata/deploy`, run `docker compose --env-file env/vm.env -f compose.yaml restart core worker`.

Keep every data volume and the database. Do not run `down -v` and do not remove volumes: a restart keeps them.

## Local model for the add-on

The add-on can answer relay calls with a model on the same machine as the browser. Start the model host on that machine, then point the add-on's local model settings at its loopback port.

1. Start model-host. Its compose file publishes the model server on `127.0.0.1` by default (`OLLAMA_BIND` and `STRATA_BIND` override the bind).
2. Allow the add-on's origin on the model server. The spike did not test this on a real server: from the Ollama documentation, requests with an `Origin` header are checked against `OLLAMA_ORIGINS`. If the add-on's calls get a 403, set `OLLAMA_ORIGINS=chrome-extension://*,moz-extension://*` on the Ollama service and restart it. No file in this repo sets `OLLAMA_ORIGINS`: the value is the operator's to set on the model host.
3. In the add-on's local model settings, enter a loopback host (`127.0.0.1`), the port, and the model name. A non-loopback host is refused.
4. Allow the loopback host permission when the add-on panel asks. The add-on then polls the core for relay calls while it runs.

Strata needs an `API_KEY` bearer token and an `OPTIONS` answer for the preflight; the spike did not test that case, so use Ollama for the add-on until it is tested. The spike details are in [docs/research/addon-local-model-spike.md](research/addon-local-model-spike.md).

## Extension for the VM

The extension has no core URL in its build. One build serves the laptop and the VM, so nothing about the VM goes into the extension. Install the extension from the release zips or from a local build (README, "Install the extension"). In the side panel, type the server URL `https://<name>` (origin only) in the sign-in form and click Connect. The browser asks for permission to reach that origin; accept it. The browser must be on the private network to reach the core. Real-browser checks of this step are not automated (see [docs/decisions.md](decisions.md), "Extension has no build-time server config").

## Postgres major upgrade

The `POSTGRES_IMAGE` value in [deploy/versions.env](../deploy/versions.env) pins the major version (19), and [deploy/compose.yaml](../deploy/compose.yaml) reads it. A data directory from one major version does not start under another.

kata's database is rebuilt in this upgrade: its data directory is replaced by an empty one on the new major and restored from the dump. The learn platform database (its own container on the same VM) is not touched.

The `pgdata` volume must be mounted at `/var/lib/postgresql`, not at `/var/lib/postgresql/data`: the official image from 18 onward keeps the cluster in `/var/lib/postgresql/<major>/docker`, so a mount at `/var/lib/postgresql/data` leaves the cluster outside the volume.

1. Dump: run the backup (Backup below). Keep the dump and its `.tombstone` copy.
2. Stop the stack: `docker compose --env-file env/vm.env -f compose.yaml down` in `/opt/kata/deploy`.
3. Remove the old data volume: `docker volume rm kata_pgdata`. Only do this after you check the dump decrypts and lists (`openssl enc -d ... | pg_restore -l`).
4. On dev, change `POSTGRES_IMAGE` and `POSTGRES_DIGEST` in [deploy/versions.env](../deploy/versions.env) and ship the new file set. Start only Postgres on the VM (`docker compose --env-file env/vm.env -f compose.yaml up -d postgres`), and wait until it is healthy.
5. Restore into the empty database with [restore.sh](../deploy/restore.sh) (Restore drill), then start the whole stack and run the deep health check.

## VM full (disk)

1. Find the cause: `df -h`, `docker system df`, `du -sh /var/lib/docker/* /var/backups/kata 2>/dev/null`.
2. Remove unused Docker data: `docker image prune -f`. Do not prune volumes: `pgdata` holds the database. Keep the images you may roll back to.
3. Lower `KATA_BACKUP_RETENTION_DAYS` in `/etc/kata/backup.env` (default 14) and delete the oldest dumps, each `.dump.enc` with its `.dump.enc.hmac` and `.tombstone`.
4. If Postgres stopped on a full disk, free space first, then `docker compose --env-file env/vm.env -f compose.yaml up -d` in `/opt/kata/deploy`.
5. Still full: grow the VM's disk in its host, then extend the partition and filesystem inside the VM.

## Backup

Nightly dump: a host systemd timer runs [backup.sh](../deploy/backup.sh) (`/opt/kata/deploy/backup.sh` on the VM). It writes `kata-<UTC stamp>.dump.enc` (pg_dump, encrypted with openssl and a passphrase file), a `kata-<UTC stamp>.dump.enc.hmac` sidecar (HMAC-SHA256 of the dump, keyed from the passphrase file), and a `.tombstone` copy beside it, and deletes dumps older than the retention with their sidecar and tombstone.

1. Write `/etc/kata/backup.env` with `KATA_BACKUP_DIR`, `KATA_BACKUP_PASSPHRASE_FILE`, `KATA_DATABASE_HOST`, `KATA_DATABASE_PORT`, `KATA_DATABASE_USER`, `KATA_DATABASE_NAME`, and optionally `KATA_BACKUP_TOMBSTONE_FILE` and `KATA_BACKUP_RETENTION_DAYS`. The Postgres container publishes no port: point the host at it by its address on the compose `data` network, or run the script inside a container that reaches it. `pg_dump` reads the password from `PGPASSWORD`: add `PGPASSWORD=<postgres password>` to `/etc/kata/backup.env` and make the file root-only (mode 0600), because the unit loads only that file.
2. Create the passphrase file with mode 0600 outside the deploy directory. Keep a copy elsewhere: a dump is useless without it.
3. Install the units: `sudo cp /opt/kata/deploy/systemd/kata-backup.service /opt/kata/deploy/systemd/kata-backup.timer /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now kata-backup.timer`.
4. Run now: `sudo systemctl start kata-backup.service`; check with `journalctl -u kata-backup.service`.

A backup to a second location is out of scope.

## Restore drill and relocation

Restore (design 4.3 steps 3 to 5) into an empty database:

```
restore.sh --dry-run
restore.sh <dump.enc> <target-database> [counts.json]
```

It refuses a dump whose `<dump.enc>.hmac` sidecar is missing or does not match (an unauthenticated dump is never decrypted), refuses a non-empty target, decrypts and runs `pg_restore`, replays the tombstone file kept beside the dump (design 12.2), runs `python -m kata_core.migrate --check`, and with `counts.json` (from `scripts/deploy/verify_counts.py --write`) compares row counts. Run the drill on a scratch database, never on the live one.

Relocation (design 4.3) to a new host:

```
relocate.sh --dry-run
relocate.sh --confirm-maintenance <source-database> <target-database>
```

The script copies config and secret files by path, takes row counts, dumps through [backup.sh](../deploy/backup.sh), and restores through [restore.sh](../deploy/restore.sh). It needs `KATA_RELOCATE_TOMBSTONE`; without the tombstone, revoked tokens and deleted data would come back. You do these steps by hand, and the script prints them as reminders: switch the old core to maintenance mode (the core has no maintenance command yet), start the new core and run the deep health check, switch the address, and keep the stopped old database for the set days before you wipe it.

## Learn platform: operator steps (Pocket ID)

Done by hand by the owner, once per environment. Kata cannot create these clients.

The learn client is one client-credentials client in Pocket ID. The worker reuses it: there is no `kata-worker` client, and `[worker] client_id` is set to the same learn client id in the host config (step 4 below). The term tool keeps its own client-credentials client (`[term] client_id`).

1. In Pocket ID, register a public PKCE client for the browser extension. Its redirect URL is the one `chrome.identity.getRedirectURL()` returns in the extension's background console. On Firefox that URL is `https://<sha1 hex of the add-on id>.extensions.allizom.org/`, where the add-on id is `kata@kata.invalid` (the gecko id in the built manifest); you can compute it or read it from the background console. On Chrome the URL is `https://hjbjaogmeinpgcojhonmapjeebchmcbk.chromiumapp.org/`: the Chrome build pins its extension id through the `key` in the manifest (the public key in `extension/chrome-key.pub`), so the id does not change with the folder the extension is loaded from. Register this Chrome URL on the same Pocket ID extension client, next to the Firefox URL. The key in the repo is a throwaway: the owner may replace it with `scripts/dev/gen-chrome-key.sh`, which keeps the private key out of the repo; a new key gives a new id, so the Chrome URL changes and must be registered again. Set the same client id as `[oidc] extension_client_id` in the host config ([deploy/kata.host.toml](../deploy/kata.host.toml)), with `[oidc] issuer` set to the Pocket ID address. The core serves both values at `GET /v1/oidc/extension-settings`, so the add-on needs no build-time values: the user types only the core URL at sign-in. Until both are set that endpoint answers 503 and sign-in stops there.
2. In Pocket ID, register one client-credentials client for the learn calls (topic-stats, publish and the worker). Note its client id and secret. Never paste the secret into chat, the config file or git.
3. Write the secret on the VM with a silent prompt. Both files get the same value, because `worker_token` holds the learn client secret. The secret paths are relative to `/opt/kata/deploy`, so run this from that directory (`cd /opt/kata/deploy`):
   ```sh
   umask 077
   read -rs -p "learn client secret: " secret && echo
   printf '%s\n' "$secret" > secrets/learn_api_client_secret
   printf '%s\n' "$secret" > secrets/worker_token
   unset secret
   ```
   `read -s` keeps the value off the screen and out of the shell history.
   The files are written under umask 077, so they are owned by your login user with mode 0600. Core and worker run as uid 10001 and cannot read them yet: then chown 10001:10001 both files (see deploy/secrets.example/README.md, Owner of the files on the VM).
4. In the host config ([deploy/kata.host.toml](../deploy/kata.host.toml)), set `[learn_api] base_url` to the public HTTPS address of learn-platform, with no port. Set `client_id` to the learn client id, and `[worker] client_id` to the same learn client id. Set `token_endpoint` to the Pocket ID token URL: the deployed Pocket ID discovery document lists an internal URL, and a set `token_endpoint` wins over discovery.
5. In the host config `[oidc]` section, list the client ids of the browser extension and the machine clients in `audiences`. A token whose `aud` is not in the list gets 401.
6. On learn-platform, list the kata learn client id in `COURSE_WRITE_CLIENT_IDS` (publish, `[learn_api] publish_client_id`, empty = `client_id`) and in `TOPIC_STATS_CLIENT_IDS` (topic-stats). Without them the calls are refused.
7. Restart the core service after the secret file changes; the core reads the file at start. Restart the worker too, because it reads `worker_token` at start.
8. Check the core log: the first topic-stats call must not return 401.
9. The term tool has its own client: in Pocket ID register a client-credentials client for it, set its id as `[term] client_id` and its secret through `[term] client_secret_env` or `[term] client_secret_file` on the host (never in the config file or git).

`grep -nF TOPIC_STATS_CLIENT_IDS docs/deployment.md` finds step 6 (and the public port step 4).

Network scope: the core VM needs outgoing access only to the learn-platform and Pocket ID hosts named in the host config (plus the model providers it uses). Core takes those URLs from the config only, never from a request. Limit the VM's outgoing traffic to them in the firewall or the tailnet ACL, so a bad config value cannot reach other internal systems.

## Public port 9443: manual host steps

The kata proxy now publishes on host port 9443 (`KATA_PUBLIC_PORT`, container port 443; [deploy/compose.yaml](../deploy/compose.yaml)). The live kata on web already runs on 9443. The repo files only catch up, so there is no proxy restart step here. Do these by hand, once, on the host:

1. Check the deep health check on 9443: `curl -fsS https://web.CHANGE_ME.example.ts.net:9443/v1/health/deep` must succeed.
2. In Pocket ID, update the redirect URIs of the browser extension client to the new kata address, if they still name the old port or URL.
3. Tell learn-platform that its port 443 is free now and that kata is at `https://web.CHANGE_ME.example.ts.net:9443`. Its kata address setting must point there.
4. Set `COURSE_WRITE_CLIENT_IDS` on learn-platform to the client id that publishes courses (`[learn_api] publish_client_id`), and `TOPIC_STATS_CLIENT_IDS` to the client id of `[learn_api] client_id`. Without them the publish and topic-stats calls are refused.

Replace `CHANGE_ME` with the node name of the VM.

## Manual lint

shellcheck and hadolint are not in the gate image. Run them by hand where installed:

```
shellcheck deploy/provision-vm.sh deploy/backup.sh deploy/restore.sh deploy/relocate.sh deploy/ship.sh scripts/dev/*.sh
hadolint deploy/Dockerfile
```

The script [scripts/deploy/check_image_rules.py](../scripts/deploy/check_image_rules.py) covers the image rules (pinned base, non-root user, healthcheck, `.dockerignore`) without them.
