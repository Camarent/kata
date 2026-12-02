# Secret files for the container deployment

Real secrets live in `deploy/secrets/` on the VM. That directory is git-ignored; never commit
its files or any copy of their values. This folder documents the layout only and holds no secrets.

## Files

Each file holds one value, with no trailing newline needed. Compose mounts them read-only and the
entrypoint exports each one into the env var named below (core reads no `*_FILE` variables).

| File in `deploy/secrets/`  | Env var it feeds           | Used by                                  |
|----------------------------|----------------------------|------------------------------------------|
| `postgres_password`        | `KATA_DATABASE_PASSWORD`   | core, postgres (`database.password_env`) |
| `worker_token`             | `KATA_WORKER_CLIENT_SECRET` | worker (`worker.client_secret_env`); the OAuth client secret of `worker.client_id`; same value as `learn_api_client_secret` (see below) |
| `anthropic_api_key`        | `KATA_ANTHROPIC_API_KEY`   | worker, only when cloud providers are on (`provider_anthropic.api_key_env`) |
| `openai_api_key`           | `KATA_OPENAI_API_KEY`      | core, only when the OpenAI-compatible provider is on (`provider_openai.api_key_env`); the token lives only in that env var, never in config, logs or the usage ledger |
| `open_link_key`            | none: mounted at `/run/secrets/open_link_key` | core, read from `trainer.open_link_key_file` (signs open links) |
| `learn_api_client_secret`  | none: mounted at `/run/secrets/learn_api_client_secret` | core, read from `learn_api.client_secret_file` (learn client secret, mode 600, one line, trailing newline trimmed) |

`worker_token` holds the same secret as `learn_api_client_secret`: the worker reuses the learn client, so both files carry one value.

## Create the files

Run on the VM, from the repo root. `umask 077` makes every new file mode 0600 (owner read/write only):

```sh
umask 077
mkdir -p deploy/secrets
openssl rand -base64 32 > deploy/secrets/postgres_password
openssl rand -base64 32 > deploy/secrets/worker_token
cp deploy/secrets/worker_token deploy/secrets/learn_api_client_secret
openssl rand -hex 32 > deploy/secrets/open_link_key
chmod 0600 deploy/secrets/*
```

The compose file mounts `anthropic_api_key` for the worker, so the file must exist: leave it empty (`: > deploy/secrets/anthropic_api_key`) when there is no cloud key, or paste the key (do not generate it) when cloud providers are enabled. An empty file keeps the cloud provider off. Add `openai_api_key` the same way only if the OpenAI-compatible provider is enabled. Check the mode with `stat -c '%a %n' deploy/secrets/*`: every line must show `600`.

## Owner of the files on the VM

Compose mounts each secret file as it is, with its owner and mode. The containers run as the user
`kata` (uid 10001), so a `0600` file owned by your login user is unreadable there (`Permission
denied` on `/run/secrets/...`). Give the files to uid 10001 and keep the mode:

```sh
sudo chown 10001:10001 deploy/secrets/*
```

Without sudo, a user who can run Docker can do the same with the shipped image (use the tag in the VM env file):

```sh
docker run --rm --user root --entrypoint chown -v "$PWD/deploy/secrets:/s" kata:<tag> 10001:10001 /s/postgres_password /s/worker_token /s/open_link_key /s/learn_api_client_secret
```

Do this once after creating or rotating a file. The directory stays `0700` and owned by your user.

## Rules

- Mode 0600 on every file and 0700 on `deploy/secrets/`. Never widen them.
- Never commit `deploy/secrets/`, never paste values into logs, tickets or chat.
- Rotate by overwriting the file and restarting the stack.
