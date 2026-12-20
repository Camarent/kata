-- Down script for 0037_concept_matching.sql: reverses every change of the up script.
-- Dropped, with their values: table kg_match_questions (every open, accepted and rejected question);
-- kg_aliases.source_id (with its foreign key) and kg_aliases.kind;
-- kg_edges.quote, kg_edges.model, kg_edges.prompt_version and kg_edges.status;
-- kg_merges.quote, kg_merges.model and kg_merges.prompt_version.
-- The older rows of kg_aliases, kg_edges and kg_merges stay; only the columns above go.

DROP TABLE kg_match_questions;

ALTER TABLE kg_merges
  DROP COLUMN prompt_version,
  DROP COLUMN model,
  DROP COLUMN quote;

ALTER TABLE kg_edges
  DROP COLUMN status,
  DROP COLUMN prompt_version,
  DROP COLUMN model,
  DROP COLUMN quote;

ALTER TABLE kg_aliases
  DROP COLUMN kind,
  DROP COLUMN source_id;
