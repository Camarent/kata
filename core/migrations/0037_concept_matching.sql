-- 0037: concept matching. kg_aliases is the name table (scan or match names, with their source).
-- kg_edges and kg_merges keep the quote, model and prompt version of the answer that made them.
-- kg_match_questions holds the unsure answers that wait for the owner. Additive only: no table is renamed.
-- Rollback: core/migrations/down/0037_concept_matching.sql drops every column and table added here.

ALTER TABLE kg_aliases
  ADD COLUMN source_id bigint REFERENCES kg_sources (id),
  ADD COLUMN kind text NOT NULL DEFAULT 'scan' CHECK (kind IN ('scan', 'match'));

ALTER TABLE kg_edges
  ADD COLUMN quote text,
  ADD COLUMN model text,
  ADD COLUMN prompt_version text,
  ADD COLUMN status text NOT NULL DEFAULT 'auto' CHECK (status IN ('auto', 'confirmed'));

ALTER TABLE kg_merges
  ADD COLUMN quote text,
  ADD COLUMN model text,
  ADD COLUMN prompt_version text;

CREATE TABLE kg_match_questions (
  id bigserial PRIMARY KEY,
  from_concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  to_concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  answer text NOT NULL CHECK (answer IN ('same', 'example_of', 'part_of', 'requires', 'related')),
  quote text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (from_concept_id, to_concept_id),
  CHECK (from_concept_id <> to_concept_id)
);
