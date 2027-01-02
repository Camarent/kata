-- 0045: a course can be a path, an outline of lessons for one track goal. Existing courses read kind 'drill'.
-- A path is one per goal (partial unique index); drill courses are not limited by goal_id.
-- Deleting a goal keeps its path course with goal_id NULL. Deleting a course removes its lessons and their answers.
-- position is DEFERRABLE so two lessons can swap positions inside one transaction.
-- Rollback: core/migrations/down/0045_course_lessons.sql drops only what 0045 added.

ALTER TABLE course
  ADD COLUMN kind text NOT NULL DEFAULT 'drill' CHECK (kind IN ('drill', 'path')),
  ADD COLUMN goal_id bigint NULL REFERENCES track_goal (id) ON DELETE SET NULL,
  ADD COLUMN outline_accepted_at timestamptz NULL;

CREATE UNIQUE INDEX course_path_goal_uidx ON course (goal_id)
  WHERE kind = 'path' AND goal_id IS NOT NULL;

-- One lesson of a path course, in order by position.
CREATE TABLE course_lesson (
    id bigserial PRIMARY KEY,
    course_id bigint NOT NULL REFERENCES course (id) ON DELETE CASCADE,
    position int NOT NULL CHECK (position >= 0),
    title text NOT NULL,
    concept_ids bigint[] NOT NULL DEFAULT '{}',
    job_id bigint NULL REFERENCES jobs (id) ON DELETE SET NULL,
    reached_at timestamptz NULL,
    content jsonb NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (course_id, position) DEFERRABLE INITIALLY DEFERRED
);

-- The answer the learner gave to one question of a lesson. One answer per question.
CREATE TABLE course_lesson_answer (
    lesson_id bigint NOT NULL REFERENCES course_lesson (id) ON DELETE CASCADE,
    question_index int NOT NULL CHECK (question_index >= 0),
    choice int NOT NULL CHECK (choice >= 0),
    correct boolean NOT NULL,
    answered_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (lesson_id, question_index)
);
