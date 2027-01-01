-- 0044: the kg point a quiz question came from. Nullable, so every existing row keeps NULL and none is
-- deleted. A point that is deleted sets the column to NULL, so the question stays.
-- Rollback: core/migrations/down/0044_quiz_question_point.sql drops the column.

ALTER TABLE quiz_question
  ADD COLUMN point_id bigint REFERENCES kg_points (id) ON DELETE SET NULL;
