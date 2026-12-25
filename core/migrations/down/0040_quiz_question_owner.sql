-- Down script for 0040_quiz_question_owner.sql: restores the (source_id, question) key and drops owner_user_id.
-- The old key cannot hold two rows with one (source_id, question), so the first step keeps only the
-- lowest id of each such group and deletes the rest. Re-applying 0040 after this is covered by
-- tests/core/test_migration_0040.py.

DELETE FROM quiz_question AS later
USING quiz_question AS earlier
WHERE later.source_id = earlier.source_id
  AND later.question = earlier.question
  AND later.id > earlier.id;

ALTER TABLE quiz_question
  DROP CONSTRAINT quiz_question_source_owner_question_key;

ALTER TABLE quiz_question
  DROP COLUMN owner_user_id;

ALTER TABLE quiz_question
  ADD CONSTRAINT quiz_question_source_id_question_key UNIQUE (source_id, question);
