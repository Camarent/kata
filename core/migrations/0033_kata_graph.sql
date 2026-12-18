-- 0033: kata graph tables (D4): sources, topics, concepts, points, contexts, mentions, edges,
-- merges and the version log. Additive only: no existing table is altered.
-- Rollback: core/migrations/down/0033_kata_graph.sql drops every kg_ table.

CREATE TABLE kg_sources (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  page_key text NOT NULL,
  url text NOT NULL,
  title text NOT NULL DEFAULT '',
  trust text NOT NULL DEFAULT 'normal' CHECK (trust IN ('low', 'normal', 'high')),
  UNIQUE (user_id, page_key)
);

CREATE TABLE kg_topics (
  id bigserial PRIMARY KEY,
  parent_id bigint REFERENCES kg_topics (id),
  name text NOT NULL,
  norm_name text NOT NULL,
  merged_into bigint REFERENCES kg_topics (id),
  CHECK (merged_into IS NULL OR merged_into <> id),
  UNIQUE NULLS NOT DISTINCT (parent_id, norm_name)
);

CREATE TABLE kg_concepts (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  norm_name text NOT NULL,
  merged_into bigint REFERENCES kg_concepts (id),
  trust text NOT NULL DEFAULT 'provisional' CHECK (trust IN ('provisional', 'solid')),
  model text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT '',
  CHECK (merged_into IS NULL OR merged_into <> id)
);
CREATE INDEX kg_concepts_norm_idx ON kg_concepts (norm_name);

CREATE TABLE kg_concept_topics (
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  topic_id bigint NOT NULL REFERENCES kg_topics (id),
  PRIMARY KEY (concept_id, topic_id)
);
CREATE INDEX kg_concept_topics_topic_idx ON kg_concept_topics (topic_id);

CREATE TABLE kg_aliases (
  id bigserial PRIMARY KEY,
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  alias text NOT NULL,
  norm_alias text NOT NULL,
  UNIQUE (concept_id, norm_alias)
);

CREATE TABLE kg_points (
  id bigserial PRIMARY KEY,
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  question text NOT NULL,
  answer text NOT NULL,
  quote text NOT NULL DEFAULT '',
  priority text NOT NULL CHECK (priority IN ('core', 'detail')),
  qtype text NOT NULL CHECK (qtype IN ('recall', 'why', 'apply', 'compare')),
  claim_source text,
  owner_user_id bigint,
  identity_key text NOT NULL,
  trust text NOT NULL DEFAULT 'provisional' CHECK (trust IN ('provisional', 'solid')),
  merged_into bigint REFERENCES kg_points (id),
  model text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT '',
  CHECK (merged_into IS NULL OR merged_into <> id)
);
CREATE INDEX kg_points_concept_idx ON kg_points (concept_id);

CREATE TABLE kg_point_sources (
  point_id bigint NOT NULL REFERENCES kg_points (id),
  source_id bigint NOT NULL REFERENCES kg_sources (id),
  quote text NOT NULL DEFAULT '',
  PRIMARY KEY (point_id, source_id)
);

CREATE TABLE kg_contexts (
  id bigserial PRIMARY KEY,
  concept_id bigint REFERENCES kg_concepts (id),
  topic_id bigint REFERENCES kg_topics (id),
  source_id bigint NOT NULL REFERENCES kg_sources (id),
  text text NOT NULL,
  owner_user_id bigint,
  CHECK ((concept_id IS NULL) <> (topic_id IS NULL))
);

CREATE TABLE kg_mentions (
  id bigserial PRIMARY KEY,
  source_id bigint NOT NULL REFERENCES kg_sources (id),
  name text NOT NULL,
  norm_name text NOT NULL,
  concept_id bigint REFERENCES kg_concepts (id)
);

CREATE TABLE kg_edges (
  id bigserial PRIMARY KEY,
  from_concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  to_concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  kind text NOT NULL CHECK (kind IN ('part_of', 'requires', 'example_of', 'related')),
  source_id bigint REFERENCES kg_sources (id),
  UNIQUE (from_concept_id, to_concept_id, kind),
  CHECK (from_concept_id <> to_concept_id)
);
CREATE INDEX kg_edges_requires_idx ON kg_edges (from_concept_id) WHERE kind = 'requires';

CREATE TABLE kg_merges (
  id bigserial PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('concept', 'point', 'topic')),
  canonical_id bigint NOT NULL,
  merged_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  CHECK (canonical_id <> merged_id)
);
CREATE UNIQUE INDEX kg_merges_active_idx ON kg_merges (entity, merged_id) WHERE undone_at IS NULL;

CREATE TABLE kg_versions (
  id bigserial PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('concept', 'point', 'topic')),
  entity_id bigint NOT NULL,
  op text NOT NULL CHECK (op IN ('create', 'update', 'merge', 'undo')),
  before jsonb,
  after jsonb,
  job_id bigint,
  actor_user_id bigint,
  at timestamptz NOT NULL DEFAULT now()
);
