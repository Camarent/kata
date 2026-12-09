Chosen major: 19 (checked on Docker Hub 2026-12-09)

# Postgres major for kata: research

## Status

- Registry check done by the lead on 2026-12-09 through the Docker Hub API (the dev sandbox cannot reach the registry).
- Official `postgres` image majors with a plain tag: 14, 15, 16, 17, 18, 19. The tag `19.0` exists (alpine, bookworm and trixie variants), so 19 is a general release, not a candidate.
- Chosen major: 19. Index digest of `postgres:19` on 2026-12-09: `sha256:4ea94de574c17f0372722806c949757050fbb1cd7648410fe45d6bba275cc00e` (last updated 2026-11-26). The current pin is `postgres:17` with `sha256:223efeb196329b55b3b9a13db144956411dbc18e727e59f681c3e0aede6475cf`. Source of the digest: the `digest` field of the tag `19` in `https://hub.docker.com/v2/repositories/library/postgres/tags?page_size=100&name=1` (the registry index digest), read on 2026-12-09.
- Dev host: Docker is installed, but `scripts/dev/pg.sh` prefers the local binaries, and only Postgres 17 binaries are installed (`/usr/lib/postgresql/17`). Check the new major with `KATA_PG_MODE=docker KATA_PG_IMAGE=postgres:19 scripts/dev/pg.sh`.
- Driver: the psycopg install page (`https://www.psycopg.org/psycopg3/docs/basic/install.html`) lists "PostgreSQL: from version 10 to 19", and the psycopg news page lists a loader for the PostgreSQL 19 `oid8` type. Both read on 2026-12-09. The migration run on the 19 image in the bump task is the final proof.

## Driver check (psycopg)

- `pyproject.toml` pins `psycopg[binary]==3.3.9`; `uv.lock` pins the same version.
- Support for PostgreSQL 19 is confirmed by the psycopg docs: install page "PostgreSQL: from version 10 to 19" (read 2026-12-09), and the news page mentions PostgreSQL 19 oid8 loaders. PyPI shows psycopg-binary 3.3.10 as newest; this repo stays on 3.3.9 (the stage deps-update owns that bump).
- The migration run on the `postgres:19` image in the bump task repeats the check on the real server; if it fails, the major falls back to 18 per the stage rule.

## Repo features (core/migrations)

- 30 migration files, `0001_init.sql` to `0030_usage_addon.sql`.
- No `CREATE EXTENSION` statement in core.
- Only Postgres-specific feature found: a `GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED` column in `0003_retrieval.sql`. Generated columns exist since Postgres 12 and are not documented as removed in later majors; the migration run on the `postgres:19` image checks it.
- No `pg_catalog` or `information_schema` reads in `core/`. No catalog column use found.

## scripts/dev/pg.sh

- Default image `KATA_PG_IMAGE`, falls back to `postgres:17`.
- Local mode uses system `initdb`/`pg_ctl`; the local host has Postgres 17 binaries only (`/usr/lib/postgresql/17`).
- Docker mode uses `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_HOST_AUTH_METHOD=trust`. Stable across majors.

## Every file naming postgres:17 (to bump)

- `deploy/versions.env`: `POSTGRES_IMAGE=postgres:17` and `POSTGRES_DIGEST` (sha256, repin from registry).
- `.github/workflows/ci.yml`: CI service `image: postgres:17`.
- `scripts/dev/pg.sh`: default `KATA_PG_IMAGE`.
- `scripts/deploy/validate_stack.py`: expected `POSTGRES_IMAGE` value.
- `tests/scripts/test_ship.py`: stack fixture `postgres` image.
- `tests/scripts/test_validate_stack.py`: stack fixture `postgres` image.
- `tests/scripts/test_compose_pins.py`: mutation strings `postgres:17`.
- `docs/development.md`: `KATA_PG_IMAGE` table row `postgres:17`.
- `docs/deployment.md`: no `postgres:17` mention found; the bump task adds the "Postgres major upgrade" section.
- `deploy/compose.yaml`: no literal tag; reads `POSTGRES_IMAGE` and `POSTGRES_DIGEST` from `versions.env`.
- `docs/modules/deploy.md`: names the digest variables only, no tag.

## Open items

- None. The GENERATED column on 19 is checked by the migration run in the bump task.
