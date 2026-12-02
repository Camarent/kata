"""The [oidc], [learn_api], [worker] and [term] client keys in config/kata.example.toml."""

from __future__ import annotations

from kata_core.config import EXAMPLE_PATH, load_config

OIDC_DEFAULTS = {
    "issuer": "",
    "extension_client_id": "",
    "audience": "",
    "audiences": [],
    "jwks_cache_seconds": 3600,
    "jwks_unknown_kid_refresh_seconds": 300,
    "token_typ": "at+jwt",
    "name_claim": "name",
    "username_claim": "preferred_username",
    "machine_sub_prefix": "client-",
    "machine_routes": [
        "jobs.pull",
        "jobs.result",
        "jobs.output",
        "jobs.fail",
        "events.ingest",
        "exam.analysis.next",
        "exam.analysis.output",
        "exam.analysis.fail",
    ],
    "http_timeout_seconds": 10,
}

LEARN_API_DEFAULTS = {
    "base_url": "",
    "token_endpoint": "",
    "client_id": "",
    "client_secret_env": "KATA_LEARN_API_CLIENT_SECRET",
    "client_secret_file": "",
    "resource": "",
    "audience": "",
    "topic_stats_scope": "",
    "publish_scope": "",
    "publish_client_id": "",
    "token_leeway_seconds": 60,
    "http_timeout_seconds": 10,
    "course_prefix": "",
    "open_url_template": "https://learn.invalid/courses/{learn_course_id}/",
    "poll_delay_seconds": 2,
    "poll_max_attempts": 30,
    "topic_stats_path": "/api/v1/courses/{course}/topic-stats",
    "source_path": "/api/v1/courses/{course}/source",
    "build_path": "/api/v1/courses/{course}/build",
    "course_path": "/api/v1/courses/{course}",
    "bundle_max_files": 200,
    "bundle_max_file_bytes": 1048576,
    "bundle_max_total_bytes": 8388608,
}

CLIENT_DEFAULTS = {
    "client_id": "",
    "scope": "",
    "resource": "",
    "client_secret_file": "",
}


def test_oidc_section_has_every_key_with_default() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    assert dict(cfg.sections["oidc"]) == OIDC_DEFAULTS


def test_learn_api_section_has_every_key_with_default() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    assert dict(cfg.sections["learn_api"]) == LEARN_API_DEFAULTS


def test_worker_and_term_have_client_keys() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    for section, env_name in (
        ("worker", "KATA_WORKER_CLIENT_SECRET"),
        ("term", "KATA_TERM_CLIENT_SECRET"),
    ):
        values = cfg.sections[section]
        for key, default in CLIENT_DEFAULTS.items():
            assert values[key] == default, f"{section}.{key}"
        assert values["client_secret_env"] == env_name, f"{section}.client_secret_env"


def test_oidc_audiences_default_empty_list() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    assert cfg.sections["oidc"]["audiences"] == []


def test_learn_api_base_url_env_override() -> None:
    url = "https://learn.example.test"
    cfg = load_config(EXAMPLE_PATH, env={"KATA_LEARN_API_BASE_URL": url})
    assert cfg.sections["learn_api"]["base_url"] == url
