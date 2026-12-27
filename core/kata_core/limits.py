"""Startup check: refuse a config whose size and time limits contradict each other.

Each process calls check_limits once, right after its config loads. A contradiction would
only show at run time (a relay request too big to send, a reply that times out after its
lease ran out), so the process refuses to start and names every pair it found.
"""

from __future__ import annotations

from kata_core.config import Config, ConfigError

# Bytes the relay adds around a request body (headers and the JSON envelope), per request.
REQUEST_OVERHEAD_BYTES = 2048

# Text limits that travel inside one relay request. Each is counted as one byte per character,
# the smallest possible size of its text, so the check never refuses a config that fits.
TEXT_LIMITS: tuple[tuple[str, str], ...] = (
    ("exam_mode", "max_question_chars"),
    ("study", "transcript_max_chars"),
    ("study", "selection_max_chars"),
)


def _base64_length(raw_bytes: int) -> int:
    """Length in characters of the base64 text of `raw_bytes` bytes (4 characters per 3 bytes, padded)."""
    return 4 * ((raw_bytes + 2) // 3)


def check_limits(cfg: Config) -> None:
    """Raise ConfigError naming every limit pair that contradicts another.

    Checked: a relay chunk plus the overhead must fit one relay request; each text limit plus
    the overhead must fit one relay request; an enabled reader's page image in base64 must fit
    one relay request; the relay timeout must be below the relay lease.
    """
    request_max = cfg.get("relay", "max_request_bytes")
    problems: list[str] = []

    chunk_max = cfg.get("relay", "max_chunk_bytes")
    if chunk_max + REQUEST_OVERHEAD_BYTES > request_max:
        problems.append(
            f"relay.max_chunk_bytes ({chunk_max}) plus the request overhead "
            f"({REQUEST_OVERHEAD_BYTES}) is over relay.max_request_bytes ({request_max})"
        )

    for section, key in TEXT_LIMITS:
        text_max = cfg.get(section, key)
        if text_max + REQUEST_OVERHEAD_BYTES > request_max:
            problems.append(
                f"{section}.{key} ({text_max}) plus the request overhead "
                f"({REQUEST_OVERHEAD_BYTES}) is over relay.max_request_bytes ({request_max})"
            )

    if cfg.get("reader", "enabled"):
        image_max = cfg.get("reader", "max_image_bytes")
        image_base64 = _base64_length(image_max)
        if image_base64 > request_max:
            problems.append(
                f"reader.max_image_bytes ({image_max}) in base64 ({image_base64}) "
                f"is over relay.max_request_bytes ({request_max})"
            )

    timeout = cfg.get("relay", "timeout_seconds")
    lease = cfg.get("relay", "lease_seconds")
    if timeout >= lease:
        problems.append(
            f"relay.timeout_seconds ({timeout}) is not below relay.lease_seconds ({lease})"
        )

    if problems:
        raise ConfigError("config limits contradict each other: " + "; ".join(problems))
