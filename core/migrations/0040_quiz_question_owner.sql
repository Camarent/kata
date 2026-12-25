-- 0040: the user whose request made a quiz question. Nullable, so no existing row is deleted.
-- The unique key moves from (source_id, question) to (source_id, owner_user_id, question), so two
-- users asking for one source each get their own rows.
-- Backfill: an old row gets an owner only when exactly one user has a quiz.generate job that names
-- its source_id. Every other old row keeps NULL. The source_id is read from the head of the payload
-- text only, never parsed as JSON: a payload can hold \u0000 or be not JSON, and a jsonb cast would
-- abort the whole migration. A payload whose head does not match is skipped. The id is at most 18
-- digits, so the bigint cast cannot overflow.
-- Rollback: core/migrations/down/0040_quiz_question_owner.sql restores the old key.

ALTER TABLE quiz_question
  ADD COLUMN owner_user_id bigint REFERENCES users (id) ON DELETE CASCADE;

WITH generate_jobs AS (
  SELECT user_id,
         CASE WHEN kind = 'quiz.generate'
              THEN substring(payload FROM '^\{"source_id": ([0-9]{1,18})[,}]')::bigint
         END AS source_id
  FROM jobs
),
single_owner AS (
  SELECT source_id, min(user_id) AS user_id
  FROM generate_jobs
  WHERE source_id IS NOT NULL
  GROUP BY source_id
  HAVING count(DISTINCT user_id) = 1
)
UPDATE quiz_question AS q
SET owner_user_id = single_owner.user_id
FROM single_owner
WHERE single_owner.source_id = q.source_id;

ALTER TABLE quiz_question
  DROP CONSTRAINT quiz_question_source_id_question_key;

-- NULLS NOT DISTINCT: a row with no owner still conflicts with an equal row with no owner.
ALTER TABLE quiz_question
  ADD CONSTRAINT quiz_question_source_owner_question_key
  UNIQUE NULLS NOT DISTINCT (source_id, owner_user_id, question);
