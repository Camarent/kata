"""deploy/compose.yaml: every third-party image is pinned by digest through deploy/versions.env.

Reads the files as text (no docker): each image line that is not the shipped kata image must be
`${<NAME>_IMAGE:?...}@${<NAME>_DIGEST:?...}`, and deploy/versions.env must define both variables.
The shipped kata image is `kata:${KATA_IMAGE_TAG:?...}`; compose.yaml has no build: key (the build
lives in deploy/compose.build.yaml, which the VM never runs).
"""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
COMPOSE = REPO_ROOT / "deploy" / "compose.yaml"
COMPOSE_BUILD = REPO_ROOT / "deploy" / "compose.build.yaml"
VERSIONS = REPO_ROOT / "deploy" / "versions.env"
PG_SCRIPT = REPO_ROOT / "scripts" / "dev" / "pg.sh"
CI_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "ci.yml"
LOCAL_IMAGE = re.compile(r"kata:\$\{KATA_IMAGE_TAG:\?[^}]*\}")
BUILT_SERVICES = ("migrate", "core", "worker")
PINNED_IMAGE = re.compile(
    r"\$\{(?P<image>[A-Z_]+)_IMAGE:\?[^}]*\}@\$\{(?P<digest>[A-Z_]+)_DIGEST:\?[^}]*\}"
)


def _image_values(compose_text: str) -> list[str]:
    values = []
    for line in compose_text.splitlines():
        stripped = line.strip()
        if stripped.startswith("image:"):
            values.append(stripped.removeprefix("image:").strip())
    return values


def _unpinned_images(compose_text: str) -> list[str]:
    """Image values that are neither the local kata build nor a versions.env digest reference."""
    bad = []
    for value in _image_values(compose_text):
        if LOCAL_IMAGE.fullmatch(value):
            continue
        match = PINNED_IMAGE.fullmatch(value)
        if match is None or match.group("image") != match.group("digest"):
            bad.append(value)
    return bad


def _defined_variables(versions_text: str) -> set[str]:
    names = set()
    for line in versions_text.splitlines():
        if line.strip().startswith("#") or "=" not in line:
            continue
        names.add(line.split("=", 1)[0].strip())
    return names


def _referenced_variables(compose_text: str) -> set[str]:
    names = set()
    for value in _image_values(compose_text):
        match = PINNED_IMAGE.fullmatch(value)
        if match is not None:
            names.add(match.group("image") + "_IMAGE")
            names.add(match.group("digest") + "_DIGEST")
    return names


def test_every_third_party_image_is_pinned_by_digest():
    assert _unpinned_images(COMPOSE.read_text()) == []


def test_pinned_images_are_present_in_compose():
    assert _referenced_variables(COMPOSE.read_text()), "no digest-pinned image found in compose"


def test_versions_env_defines_every_compose_image_variable():
    defined = _defined_variables(VERSIONS.read_text())
    missing = _referenced_variables(COMPOSE.read_text()) - defined
    assert missing == set()


def test_compose_has_no_build_key():
    build_lines = [
        line for line in COMPOSE.read_text().splitlines() if line.strip().startswith("build:")
    ]
    assert build_lines == []


def test_build_override_builds_every_stack_image():
    text = COMPOSE_BUILD.read_text()
    for service in BUILT_SERVICES:
        assert f"  {service}:\n    build:\n" in text, (
            f"{service} has no build in compose.build.yaml"
        )
    assert "PY_BASE_DIGEST: ${PY_BASE_DIGEST}" in text


def test_bare_tag_mutation_is_reported():
    text = COMPOSE.read_text()
    old = "    image: ${POSTGRES_IMAGE:?fill in deploy/versions.env}@${POSTGRES_DIGEST:?fill in deploy/versions.env}\n"
    assert text.count(old) == 1, "expected exactly one postgres digest line"
    mutated = text.replace(old, "    image: postgres:17\n")
    assert _unpinned_images(mutated) == ["postgres:17"]


def test_core_mounts_learn_api_client_secret_from_a_file():
    """core reads the learn client secret from /run/secrets; the secret must be a file, mounted into core."""
    text = COMPOSE.read_text()
    core_block = text.split("\n  core:\n", 1)[1].split("\n  worker:\n", 1)[0]
    assert "      - learn_api_client_secret\n" in core_block, (
        "core does not mount learn_api_client_secret"
    )
    top_secrets = text.split("\nsecrets:\n", 1)[1].split("\nnetworks:\n", 1)[0]
    assert (
        "  learn_api_client_secret:\n    file: ./secrets/learn_api_client_secret\n" in top_secrets
    )


def test_worker_disables_the_image_healthcheck():
    """The image HEALTHCHECK probes the core HTTP port; the worker serves none, so it must opt out."""
    text = COMPOSE.read_text()
    block = text.split("\n  worker:\n", 1)[1].split("\n  caddy:\n", 1)[0]
    assert "healthcheck:\n      disable: true" in block


def test_dev_pg_ci_and_compose_use_the_same_postgres_image():
    """The dev pg.sh docker default, the CI postgres service and the compose postgres image must match."""
    versions = dict(
        line.split("=", 1)
        for line in VERSIONS.read_text().splitlines()
        if "=" in line and not line.startswith("#")
    )
    compose_image = versions["POSTGRES_IMAGE"].strip()
    pg_default = re.search(r'image="\$\{KATA_PG_IMAGE:-([^}]+)\}"', PG_SCRIPT.read_text())
    assert pg_default is not None, "pg.sh has no KATA_PG_IMAGE default"
    ci_service = re.search(
        r"\n    services:\n      postgres:\n        image: (\S+)\n", CI_WORKFLOW.read_text()
    )
    assert ci_service is not None, "ci.yml has no postgres service image"
    assert pg_default.group(1) == compose_image == ci_service.group(1)


def test_postgres_mounts_pgdata_at_var_lib_postgresql():
    """Postgres 18+ keeps data in a major-version subdirectory of /var/lib/postgresql: mount the parent."""
    text = COMPOSE.read_text()
    block = re.split(r"\n  [a-z]\w*:\n", text.split("\n  postgres:\n", 1)[1], maxsplit=1)[0]
    assert "      - pgdata:/var/lib/postgresql\n" in block, (
        "postgres does not mount pgdata at /var/lib/postgresql"
    )
    assert "pgdata:/var/lib/postgresql/data" not in block


DOCKERFILE = REPO_ROOT / "deploy" / "Dockerfile"


def _dockerfile_instructions(text: str) -> list[str]:
    """Join continuation lines (trailing backslash or leading `&&`) into one string per instruction."""
    instructions: list[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("&&") and instructions:
            instructions[-1] += " " + stripped
        elif instructions and instructions[-1].endswith("\\"):
            instructions[-1] = instructions[-1][:-1].rstrip() + " " + stripped
        else:
            instructions.append(stripped)
    return instructions


def test_dockerfile_creates_spool_dirs_owned_by_kata_before_user_switch():
    """The reader volumes copy the image's owner on first mount; the kata user must own /spool/in and /spool/out."""
    instructions = _dockerfile_instructions(DOCKERFILE.read_text())
    user_index = instructions.index("USER kata")
    spool_runs = [
        index
        for index, instruction in enumerate(instructions[:user_index])
        if instruction.startswith("RUN ")
        and "mkdir -p" in instruction
        and "/spool/in" in instruction
        and "/spool/out" in instruction
        and "chown 10001:10001" in instruction
        and "/spool/in" in instruction.split("chown", 1)[1]
        and "/spool/out" in instruction.split("chown", 1)[1]
    ]
    assert spool_runs, "no RUN before USER kata creates and chowns /spool/in and /spool/out"
