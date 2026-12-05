-- 0029: concepts extracted from one scanned block (per user, page and block hash).
-- A block's set is replaced as a whole on each scan. Deleting a user or a concept removes the rows that depend on it.

CREATE TABLE IF NOT EXISTS scan_block_concepts (
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    page_key text NOT NULL,
    block_hash text NOT NULL,
    concept_id bigint NOT NULL REFERENCES concepts (id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, page_key, block_hash, concept_id)
);
