"""Secret scanner: find likely secrets in text before it leaves the machine.

`scan` returns where each finding starts and which rule matched. It never returns the matched
text, so a finding cannot leak the secret it reports. The rules are fixed in this module.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Finding:
    kind: str
    offset: int


@dataclass(frozen=True)
class _Rule:
    kind: str
    pattern: re.Pattern[str]
    min_entropy: float = 0.0
    # True: a match that lies wholly inside a URL span is not a finding (see `_URL_SPAN`).
    skip_in_urls: bool = False


_ENTROPY_TOKEN = re.compile(r"[A-Za-z0-9+/_=-]{20,}")

# A URL's scheme and authority (host) only: from the scheme up to the first `/`, `?` or `#`, or
# the first space or delimiter (quote, angle bracket, comma, semicolon, parenthesis, bracket,
# brace). The path, query and fragment are not part of the span, so a token there is scanned.
# Delimiters stop the span so JSON text after a URL is still scanned.
_URL_SPAN = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://[^\s/?#\"'<>,;()\[\]{}]*")

# The whole URL: from the scheme to the first space or delimiter. A match inside it but after the
# host span is in the path, query or fragment and needs `URL_PATH_MIN_ENTROPY` to be a finding.
_URL = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://[^\s\"'<>,;()\[\]{}]*")

# Entropy floor (bits per character) for a high_entropy match inside a URL path, query or fragment.
# Readable slugs such as Wikipedia titles sit between 4.0 and 4.5; random tokens sit above 4.5.
URL_PATH_MIN_ENTROPY = 4.5

RULES: tuple[_Rule, ...] = (
    _Rule("aws_access_key", re.compile(r"AKIA[0-9A-Z]{16}")),
    _Rule("github_token", re.compile(r"gh[pousr]_[A-Za-z0-9]{36}")),
    _Rule("private_key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----")),
    _Rule("password_assignment", re.compile(r"(?i)password\s*[:=]\s*\S+")),
    _Rule("high_entropy", _ENTROPY_TOKEN, min_entropy=4.0, skip_in_urls=True),
)


def _entropy(token: str) -> float:
    """Shannon entropy of `token` in bits per character."""
    total = len(token)
    counts = (token.count(ch) for ch in set(token))
    return -sum((n / total) * math.log2(n / total) for n in counts)


def _min_entropy_for(
    rule: _Rule,
    start: int,
    end: int,
    url_spans: list[tuple[int, int]],
    url_extents: list[tuple[int, int]],
) -> float | None:
    """Entropy floor for a match at `start`..`end`, or None when the match is skipped.

    A rule with `skip_in_urls` returns None for a match wholly inside a URL scheme and host
    span, and `URL_PATH_MIN_ENTROPY` for a match wholly inside a URL path, query or fragment.
    Other rules return their own `min_entropy`.
    """
    if not rule.skip_in_urls:
        return rule.min_entropy
    if any(lo <= start and end <= hi for lo, hi in url_spans):
        return None
    if any(lo <= start and end <= hi for lo, hi in url_extents):
        return max(rule.min_entropy, URL_PATH_MIN_ENTROPY)
    return rule.min_entropy


def scan(text: str) -> list[Finding]:
    """Findings in `text`, ordered by offset. Each finding holds only the rule kind and offset.

    Rules run in RULES order. A match that overlaps an earlier finding is dropped, so one
    secret reports once under the most specific rule.
    """
    findings: list[Finding] = []
    claimed: list[tuple[int, int]] = []
    url_spans = [m.span() for m in _URL_SPAN.finditer(text)]
    url_extents = [m.span() for m in _URL.finditer(text)]
    for rule in RULES:
        for match in rule.pattern.finditer(text):
            start, end = match.span()
            min_entropy = _min_entropy_for(rule, start, end, url_spans, url_extents)
            if min_entropy is None:
                continue
            if any(start < hi and lo < end for lo, hi in claimed):
                continue
            if min_entropy and _entropy(match.group(0)) < min_entropy:
                continue
            claimed.append((start, end))
            findings.append(Finding(kind=rule.kind, offset=start))
    return sorted(findings, key=lambda f: (f.offset, f.kind))
