-- 0042: shape of the one learning record. Additive for the study tables: no row is removed.
-- study_known gains the source of its state, the evidence text and a creation time.
-- study_known_history records every evidence event, with a kind and outcome; an event that
-- changed no state keeps to_state and to_confidence NULL.
-- study_attempts takes the source_quiz and course modes and the choice and course_item types.
-- study_lower_questions holds the one open lower-the-level question per user and concept.
-- concept_state is the view of the state each concept shows after concept merges.
-- Deleting a concept, an attempt or a history row removes the learning rows that point at it.
-- Rollback: core/migrations/down/0042_learning_record.sql.

-- 1. study_known: source, evidence and creation time. Existing rows: created_at is the last
-- update, and a row with basis user has source user.
ALTER TABLE study_known
    ADD COLUMN source text NOT NULL DEFAULT 'evidence' CHECK (source IN ('user', 'trainer', 'evidence')),
    ADD COLUMN evidence text NOT NULL DEFAULT '',
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
UPDATE study_known SET created_at = updated_at;
UPDATE study_known SET source = 'user' WHERE basis = 'user';
ALTER TABLE study_known DROP CONSTRAINT study_known_basis_check;
ALTER TABLE study_known ADD CONSTRAINT study_known_basis_check
    CHECK (basis IN ('user', 'quiz', 'explain_back', 'calibration', 'cold_test', 'build', 'course', 'exam', 'transcript'));
ALTER TABLE study_known DROP CONSTRAINT study_known_concept_id_fkey;
ALTER TABLE study_known ADD CONSTRAINT study_known_concept_id_fkey
    FOREIGN KEY (concept_id) REFERENCES concepts (id) ON DELETE CASCADE;

-- 2. study_known_history: kind, outcome and detail. Existing rows take their kind from reason.
-- An evidence event that changed no state leaves to_state and to_confidence NULL.
ALTER TABLE study_known_history
    ADD COLUMN kind text NOT NULL DEFAULT '',
    ADD COLUMN outcome text NOT NULL DEFAULT '',
    ADD COLUMN detail text NOT NULL DEFAULT '';
UPDATE study_known_history SET kind = reason;
ALTER TABLE study_known_history ALTER COLUMN to_state DROP NOT NULL;
ALTER TABLE study_known_history ALTER COLUMN to_confidence DROP NOT NULL;
ALTER TABLE study_known_history DROP CONSTRAINT study_known_history_concept_id_fkey;
ALTER TABLE study_known_history ADD CONSTRAINT study_known_history_concept_id_fkey
    FOREIGN KEY (concept_id) REFERENCES concepts (id) ON DELETE CASCADE;
ALTER TABLE study_known_history DROP CONSTRAINT study_known_history_attempt_id_fkey;
ALTER TABLE study_known_history ADD CONSTRAINT study_known_history_attempt_id_fkey
    FOREIGN KEY (attempt_id) REFERENCES study_attempts (id) ON DELETE CASCADE;

-- 3. study_attempts: two more modes and two more question types, and the concept cascade.
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_mode_check;
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_mode_check
    CHECK (mode IN ('quiz', 'explain_back', 'calibration', 'daily', 'cold_test', 'build', 'transcript', 'source_quiz', 'course'));
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_qtype_check;
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_qtype_check
    CHECK (qtype IN ('recall', 'why', 'apply', 'compare', 'explain', 'project', 'choice', 'course_item'));
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_concept_id_fkey;
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_concept_id_fkey
    FOREIGN KEY (concept_id) REFERENCES concepts (id) ON DELETE CASCADE;

-- 4. study_lower_questions: at most one open question per user and concept.
CREATE TABLE study_lower_questions (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  concept_id bigint NOT NULL REFERENCES concepts (id) ON DELETE CASCADE,
  history_id bigint NOT NULL REFERENCES study_known_history (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'kept', 'lowered', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz
);
CREATE UNIQUE INDEX study_lower_questions_open_idx
    ON study_lower_questions (user_id, concept_id)
    WHERE status = 'open';

-- 5. concept_state: one row per user and concept that has a state. A merged concept shows the
-- state of its canonical concept. The group winner is the user row of the canonical concept, else
-- the strongest state, then the strongest confidence. Undone merges are ignored (undone_at IS NULL).
CREATE VIEW concept_state AS
WITH active_merges AS NOT MATERIALIZED (
    SELECT user_id, canonical_id, merged_id
    FROM concept_merges
    WHERE undone_at IS NULL
),
holder AS NOT MATERIALIZED (
    -- The concept that holds the state of each concept: itself, or its canonical concept when merged.
    SELECT k.user_id, k.concept_id, COALESCE(m.canonical_id, k.concept_id) AS live_id
    FROM study_known k
    LEFT JOIN active_merges m ON m.user_id = k.user_id AND m.merged_id = k.concept_id
    UNION
    SELECT user_id, merged_id, canonical_id FROM active_merges
    UNION
    SELECT user_id, canonical_id, canonical_id FROM active_merges
),
ranked AS (
    SELECT h.user_id, h.live_id, k.concept_id, k.state, k.confidence, k.basis, k.source,
           k.evidence, k.created_at, k.updated_at,
           row_number() OVER (
               PARTITION BY h.user_id, h.live_id
               ORDER BY (k.concept_id = h.live_id AND k.source = 'user') DESC,
                        array_position(ARRAY['new', 'learning', 'known'], k.state) DESC,
                        array_position(ARRAY['provisional', 'confirmed', 'built'], k.confidence) DESC,
                        k.concept_id
           ) AS rank_in_group
    FROM holder h
    JOIN study_known k ON k.user_id = h.user_id AND k.concept_id = h.concept_id
)
SELECT h.user_id, h.concept_id, h.live_id, r.state, r.confidence, r.basis, r.source,
       r.evidence, r.created_at, r.updated_at
FROM holder h
JOIN ranked r ON r.user_id = h.user_id AND r.live_id = h.live_id AND r.rank_in_group = 1;
