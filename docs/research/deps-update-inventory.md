# Dependency inventory (deps-update, 2026-12-06)

Inventory only, no code changed. Latest versions come from `uv tree --outdated`, `npm outdated` and `npm view`, and `gh api` release lookups on 2026-12-06. Items marked "unchecked" could not be queried from this environment.

Postgres (`POSTGRES_IMAGE`, `POSTGRES_DIGEST`) is excluded: own later stage `deps-postgres`.

## Python (uv.lock, pyproject.toml)

| Item | Current | Latest | Major or not | Risk |
|---|---|---|---|---|
| fastapi | 0.165.0 | 0.165.2 | not | patch release, low |
| httpx | 0.28.1 | 0.29.0 | major (0.x minor bump) | client API may change, test HTTP callers |
| uvicorn | 0.54.0 | 0.55.0 | not (0.x minor) | server behaviour, run the e2e tests |
| coverage | 7.17.5 | 7.18.0 | not | dev tool only, low |
| cryptography (transitive via PyJWT[crypto]) | 50.0.2 | 51.0.1 | major | JWT signing path, check key loading and tests |
| selenium (requirements-browser.txt) | 4.54.0 | 4.54.0 | not | current, no action |
| psycopg[binary], pyjwt, pillow, pypdfium2, pytest, pytest-cov, pytest-xdist, pyyaml, ruff, mypy | as locked | as locked | n/a | `uv tree --outdated` shows no newer release |

## Extension npm (extension/package.json)

| Item | Current | Latest | Major or not | Risk |
|---|---|---|---|---|
| preact (dependency) | 11.2.0 | 11.3.0 | not | UI runtime, minor, low |
| @types/chrome | 0.3.9 | 0.3.10 | not | types only, low |
| typescript (extension) | ^7.0.2 | 7.0.2 | n/a | current |
| esbuild, vitest, @vitest/coverage-v8, jsdom, jscpd, @awesome.me/webawesome | as locked | as locked | n/a | `npm outdated` shows no newer release |

## Editor npm (editor/package.json)

| Item | Current | Latest | Major or not | Risk |
|---|---|---|---|---|
| @types/node (dev) | 22.20.5 | 26.6.11 | major | type definitions for Node, check editor build and tests |
| typescript (dev) | 5.9.3 | 7.0.2 | major | compiler, not used by madge; test editor build before bumping |
| vitest (dev) | 5.1.0 | 5.1.2 | not (patch) | test runner, low |
| @vitest/coverage-v8 (dev) | 5.1.0 | 5.1.2 | not (patch) | coverage, low; keep in step with vitest |

## extension/tools-js (own tree)

| Item | Current | Latest | Major or not | Risk |
|---|---|---|---|---|
| knip | 6.48.0 | 6.53.0 | not | audit tool, low |
| madge | 8.0.0 | 8.0.0 | n/a | current |
| typescript (tools-js, 5 line) | 5.9.3 | 5.9.3 (5 line); 7.0.2 overall | major if bumped to 7 | madge loading TS 7 is untested, task 2 decides |

## GitHub Actions (.github/workflows)

| Item | Current | Latest | Major or not | Risk |
|---|---|---|---|---|
| actions/checkout | sha 3d3c42e…, comment v7 | v7.0.1 | not | same major, low |
| actions/setup-node | sha 949feb…, pinned in ci.yml and release-extension.yml | v7.2.0 | not | same major, low; tag of the pinned sha not verified |
| actions/upload-artifact | sha cf430e0…, v7.0.2 | v7.0.2 | n/a | current |
| astral-sh/setup-uv | sha 1db35dd…, v10.4.0 | v10.4.2 | not | patch, low |

## deploy/versions.env and image bases

| Item | Current | Latest | Major or not | Risk |
|---|---|---|---|---|
| gitleaks | 8.21.2 | 8.30.1 | not (8.x minor) | scanner output may change; sha256 must be recomputed |
| dojo-kit trainer | v0.5.1 | v0.6.1 | not (0.x minor) | trainer tarball; sha256 must be recomputed |
| caddy image (`CADDY_IMAGE`) | caddy:2.8-alpine | 2.11.9 release (tag 2.11-alpine) | not (2.x minor) | reverse proxy config, check Caddyfile; digest unchecked |
| python base (`PY_BASE_IMAGE`) | python:3.11-slim | unchecked (3.14 is the newest supported line expected) | major (minor line) | `requires-python` is >=3.11 and CI uses the uv matrix; tag and digest unchecked, registry not reachable |
| .nvmrc | 26 | 26.14.0 | n/a (same major) | none, pin is the major only |
| deploy/Dockerfile bases | `PY_BASE_IMAGE` only | see python base | see python base | the Dockerfile has one external base |

## Docker compose images (deploy/compose*.yaml)

| Item | Current | Latest | Major or not | Risk |
|---|---|---|---|---|
| caddy (compose.yaml) | via `CADDY_IMAGE` above | see above | see above | see above |
| kata (compose.yaml, compose.build.yaml) | built locally, `KATA_IMAGE_TAG` | n/a | n/a | no registry image to bump |
| postgres | 17 | excluded | excluded | own stage `deps-postgres` |
