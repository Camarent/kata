"""Provider protocol: the task class list and the FakeProvider scripted replies. LocalProvider is gone."""

from __future__ import annotations

import pytest
from fakes.fake_provider import EXHAUSTED_MESSAGE, FakeProvider
from kata_worker.providers import TASK_CLASSES, Provider, ProviderError

SYSTEM = "You are a tutor."
USER = "Explain TCP in one line."


def test_task_classes_are_fixed() -> None:
    assert TASK_CLASSES == (
        "tag",
        "explain",
        "summary",
        "batch",
        "generate_course",
        "extract_syllabus",
        "scan_classify",
        "scan_extract",
        "scan_match",
        "quiz_generate",
        "vision",
        "exam_analyse",
        "study_quick",
        "tutor",
    )


def test_fake_provider_returns_script_in_order_and_records_calls() -> None:
    fake = FakeProvider(script=["first", "second"])

    assert fake.complete(SYSTEM, USER) == "first"
    assert fake.complete("s2", "u2") == "second"
    assert fake.calls == [(SYSTEM, USER), ("s2", "u2")]


def test_fake_provider_raises_scripted_error() -> None:
    fake = FakeProvider(script=[ProviderError("boom")])

    with pytest.raises(ProviderError, match="boom"):
        fake.complete(SYSTEM, USER)
    assert fake.calls == [(SYSTEM, USER)]


def test_fake_provider_exhausted_raises() -> None:
    fake = FakeProvider()

    with pytest.raises(ProviderError, match=EXHAUSTED_MESSAGE):
        fake.complete(SYSTEM, USER)


def test_fake_provider_satisfies_protocol() -> None:
    assert isinstance(FakeProvider(name="fake", is_cloud=True), Provider)
