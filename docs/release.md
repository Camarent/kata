# Releases

Every change after the first release ships as a release made by the pipeline. This page covers the order of steps, how a tag becomes a GitHub release, and how the VM gets the new code.

## Version

The version lives in five files: [pyproject.toml](../pyproject.toml), [extension/package.json](../extension/package.json), the root entry of [extension/package-lock.json](../extension/package-lock.json), [extension/manifest.base.json](../extension/manifest.base.json), and the `__version__` line of [core/kata_core/__init__.py](../core/kata_core/__init__.py). The code is MIT licensed (`LICENSE`). [pyproject.toml](../pyproject.toml) and [extension/package.json](../extension/package.json) both carry `"MIT"` as their licence field. A release does not change the licence. The `PyJWT[crypto]==2.13.0` dependency in [pyproject.toml](../pyproject.toml) is MIT licensed and pinned.

The repo started at `0.0.0` on purpose: the first release was a minor bump from it. The current version is the `version` in [pyproject.toml](../pyproject.toml), the version source; the other four files must match it. Audits and fix tasks must not change the version.

## Release steps

The bump, the tag and the GitHub release come from the generic release step. A stage releases only when its `pr-title` line in the task list has a `feat`, `fix` or `perf` type; `chore` and `docs` stages do not release.

The tag triggers [.github/workflows/release-extension.yml](../.github/workflows/release-extension.yml) (see below). The VM takes the new code (see "VM" below).

## Tag triggers the release workflow

A push of a `v*` tag runs [.github/workflows/release-extension.yml](../.github/workflows/release-extension.yml):

1. Runs the extension tests (`npm --prefix extension test`).
2. Sets `KATA_EXTENSION_VERSION` from the tag (a tag `vX.Y.Z` gives `X.Y.Z`). The build uses it in place of the manifest version.
3. Builds both browsers (`npm --prefix extension run build`).
4. Checks both bundles with [scripts/release/check_bundle.py](../scripts/release/check_bundle.py): the manifest version equals the tag, and no file holds `pocket-id.invalid` or a tailnet host name. A failing check stops the release before the zips exist.
5. Zips each build with [scripts/release/make_zip.py](../scripts/release/make_zip.py): `kata-extension-<version>-firefox.zip` and `kata-extension-<version>-chrome.zip`.
6. Writes `SHA256SUMS` for the two zips.
7. Attaches both zips and `SHA256SUMS` to the GitHub release for the tag (`gh release upload`, `--clobber`). The pipeline creates that release after the squash merge.

A manual run (`workflow_dispatch`) runs the tests only. It builds nothing and touches no release.

## Unsigned builds of every master commit

The `extension-package` job in [.github/workflows/ci.yml](../.github/workflows/ci.yml) runs after the checks on every push to `master` and on a manual run. It builds both browsers, runs [check_bundle.py](../scripts/release/check_bundle.py), and uploads the artifact `kata-extension` (30 days): `kata-extension-<version>-<sha7>-firefox.zip`, the Chrome zip and `SHA256SUMS`. Open the run on the Actions page and download the artifact, or run `gh run download <run-id> -n kata-extension`. The zips are generic and unsigned: Firefox loads them only as a temporary add-on (`about:debugging`). Signing and store upload are not set up.

To check a download, compare the zip with its line in `SHA256SUMS`:

```
sha256sum -c SHA256SUMS
```

## Install from a release

The extension build has no server address in it. Download the zip for your browser from the [Releases page](https://github.com/Camarent/kata/releases), check it against `SHA256SUMS`, and follow "Install the extension" in `README.md`.

## VM

The VM runs the core from a container image built on dev. It does not use the extension zips.

1. Check out the new tag on the dev machine with a clean tree.
2. Take a hypervisor backup of the VM first (see [docs/deployment.md](deployment.md), Backup).
3. Ship from dev: `KATA_SHIP_TARGET=<user>@<host> KATA_SHIP_DIR=/opt/kata/deploy KATA_SHIP_ENV_FILE=env/vm.env deploy/ship.sh`. The ship rebuilds the image, restarts the stack and runs the deep health check.
4. Reload the extension and check that it connects to the new core.

The full steps, rollback and the variables are in [docs/deployment.md](deployment.md). Deploys are local: [scripts/dev/deploy-web.sh](../scripts/dev/deploy-web.sh) ships `origin/master` from the dev machine and is not tied to releases, so a tag does not start a deploy.

## Checks before a tag

- [scripts/dev/check-all.sh](../scripts/dev/check-all.sh) is green on `master`. Its full mode runs the pytest, extension, editor and browser jobs concurrently; a red job fails the run. Its browser job runs the cases under xdist workers (`-n auto`, at most 4). Its `--setup` also installs [requirements-browser.txt](../requirements-browser.txt) into a fresh `.venv` when that file exists.
- [CHANGELOG.md](../CHANGELOG.md) has the entry for the version under `## [X.Y.Z]`, with `## [Unreleased]` above it.
- The five version fields agree ([tests/scripts/test_version_consistency.py](../tests/scripts/test_version_consistency.py) checks this).
- The release steps are unchanged (config note in [docs/deployment.md](deployment.md)).
