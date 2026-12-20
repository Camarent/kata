"""Job kind to task class map and the core copy of the task class list, kept for tests only.

The cloud guard that read them is gone; the config (`[local_capability]`) and the worker's
TASK_CLASSES are the live sources. These readers check the map and the list stay in step.
"""

from __future__ import annotations

from kata_core.planning.job_kinds import SYLLABUS_EXTRACT_KIND
from kata_core.quiz.job_kinds import QUIZ_GENERATE_KIND
from kata_core.trainer.job_kinds import COURSE_GENERATE_KIND

# Mirrors TASK_CLASSES in worker/kata_worker/providers/base.py, the canonical list.
TASK_CLASSES = frozenset(
    {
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
    }
)

# Job kind -> task class. A kind missing here has no task class.
JOB_KIND_CLASS: dict[str, str] = {
    COURSE_GENERATE_KIND: "generate_course",
    SYLLABUS_EXTRACT_KIND: "extract_syllabus",
    QUIZ_GENERATE_KIND: "quiz_generate",
    # Owned by core/kata_core/summary/job_kinds.py (page.summary) and
    # core/kata_core/reader/job_kinds.py (reader.extract); those modules are made by later tasks.
    "page.summary": "summary",
    "reader.extract": "vision",
}
