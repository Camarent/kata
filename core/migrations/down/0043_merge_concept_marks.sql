-- Down for 0043: restore concept_marks from the study_known rows a user or the trainer wrote,
-- and remove the history rows 0043 carried (reason 'carried_0043').
-- A state that 0043 raised, or a lost mark, is not restored: study_known keeps the winning state only.

-- 1. Rebuild concept_marks with the 0002 and 0010 shape.
CREATE TABLE concept_marks (
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    concept_id bigint NOT NULL REFERENCES concepts (id) ON DELETE CASCADE,
    state text NOT NULL CHECK (state IN ('known', 'learning', 'new')),
    evidence text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    source text NOT NULL DEFAULT 'user' CHECK (source IN ('user', 'trainer')),
    PRIMARY KEY (user_id, concept_id)
);
INSERT INTO concept_marks (user_id, concept_id, state, evidence, created_at, updated_at, source)
SELECT user_id, concept_id, state, evidence, created_at, updated_at, source
FROM study_known
WHERE source IN ('user', 'trainer');

-- 2. Remove the history rows 0043 carried.
DELETE FROM study_known_history WHERE reason = 'carried_0043';
