-- 0031: automatic concept merges (D53). Tables only: no row moves, so an undo restores every mark.

-- A merge points merged_id at canonical_id for one user. Undo sets undone_at; the row stays.
CREATE TABLE concept_merges (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    canonical_id bigint NOT NULL REFERENCES concepts (id) ON DELETE CASCADE,
    merged_id bigint NOT NULL REFERENCES concepts (id) ON DELETE CASCADE,
    score real NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    undone_at timestamptz NULL,
    CHECK (canonical_id <> merged_id)
);

-- A concept merged into another is merged at most once per user while the merge is active.
CREATE UNIQUE INDEX concept_merges_active_merged
    ON concept_merges (user_id, merged_id)
    WHERE undone_at IS NULL;

-- Pairs the user undid. The scan never proposes them again. low_id < high_id keeps one row per pair.
CREATE TABLE concept_merge_rejected (
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    low_id bigint NOT NULL REFERENCES concepts (id) ON DELETE CASCADE,
    high_id bigint NOT NULL REFERENCES concepts (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, low_id, high_id),
    CHECK (low_id < high_id)
);
