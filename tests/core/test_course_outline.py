"""Unit tests for the pure lesson outline (F14): no database, no clock, no model."""

from __future__ import annotations

from kata_core.trainer.outline import (
    LESSON_MAX_CONCEPTS,
    OutlineConcept,
    OutlineLesson,
    build_outline,
)


def _concept(
    cid: str, topic: str = "T1", state: str = "new", label: str | None = None
) -> OutlineConcept:
    return OutlineConcept(id=cid, label=label or cid.upper(), topic_id=topic, state=state)


def _flat(lessons: list[OutlineLesson]) -> tuple[str, ...]:
    return tuple(cid for lesson in lessons for cid in lesson.concept_ids)


def test_known_concept_is_left_out():
    concepts = [_concept("a", state="known"), _concept("b", state="new")]

    lessons = build_outline(concepts, [])

    assert _flat(lessons) == ("b",)


def test_concept_comes_after_every_outline_concept_it_requires_through_a_chain():
    concepts = [_concept("a"), _concept("b"), _concept("c")]

    lessons = build_outline(concepts, [("a", "b"), ("b", "c")])

    assert _flat(lessons) == ("c", "b", "a")


def test_requires_pair_naming_a_concept_outside_the_outline_is_ignored():
    concepts = [_concept("a"), _concept("b"), _concept("k", state="known")]

    lessons = build_outline(concepts, [("a", "zz"), ("zz", "b"), ("a", "k")])

    assert _flat(lessons) == ("a", "b")


def test_requires_cycle_ends_keeps_every_concept_once_and_same_order_each_run():
    concepts = [_concept("a"), _concept("b"), _concept("c")]
    requires = [("a", "b"), ("b", "a")]

    first = build_outline(concepts, requires)
    second = build_outline(concepts, requires)

    assert first == second
    assert sorted(_flat(first)) == ["a", "b", "c"]
    assert _flat(first) == ("c", "a", "b")


def test_free_concept_of_last_topic_goes_first_then_lower_id():
    concepts = [
        _concept("a", topic="T1"),
        _concept("b", topic="T2"),
        _concept("c", topic="T1"),
        _concept("d", topic="T2"),
    ]

    lessons = build_outline(concepts, [])

    assert _flat(lessons) == ("a", "c", "b", "d")


def test_lesson_holds_one_topic_and_at_most_max_concepts_in_outline_order():
    concepts = [_concept(f"p{i}", topic="T1") for i in range(1, 5)]
    concepts += [_concept(f"q{i}", topic="T2") for i in range(1, 4)]

    lessons = build_outline(concepts, [])

    assert LESSON_MAX_CONCEPTS == 3
    assert [lesson.concept_ids for lesson in lessons] == [
        ("p1", "p2", "p3"),
        ("p4",),
        ("q1", "q2", "q3"),
    ]


def test_lesson_title_joins_labels_with_comma_and_space():
    concepts = [_concept("a", label="Alpha"), _concept("b", label="Beta")]

    lessons = build_outline(concepts, [])

    assert lessons == [OutlineLesson(title="Alpha, Beta", concept_ids=("a", "b"))]


def test_lesson_title_is_cut_to_120_characters():
    concepts = [
        _concept("a", label="x" * 60),
        _concept("b", label="y" * 60),
        _concept("c", label="z" * 60),
    ]

    lessons = build_outline(concepts, [])

    joined = ", ".join(["x" * 60, "y" * 60, "z" * 60])
    assert len(lessons[0].title) == 120
    assert lessons[0].title == joined[:120]


def test_no_concept_left_gives_empty_list():
    assert build_outline([], []) == []
    assert build_outline([_concept("a", state="known")], []) == []
