-- Down for 0041: restore the old empty kg_ identity tables and point the kept concept and topic
-- keys back at them. The emptied learning rows stay empty; concepts.trust and the answer columns
-- on concept_merges go away. Id sequences are not reset.

-- 1. Drop the keys that point at concepts and topics.
ALTER TABLE kg_points DROP CONSTRAINT kg_points_concept_id_fkey;
ALTER TABLE kg_contexts DROP CONSTRAINT kg_contexts_concept_id_fkey;
ALTER TABLE kg_contexts DROP CONSTRAINT kg_contexts_topic_id_fkey;
ALTER TABLE kg_mentions DROP CONSTRAINT kg_mentions_concept_id_fkey;
ALTER TABLE kg_edges DROP CONSTRAINT kg_edges_from_concept_id_fkey;
ALTER TABLE kg_edges DROP CONSTRAINT kg_edges_to_concept_id_fkey;
ALTER TABLE kg_concept_vectors DROP CONSTRAINT kg_concept_vectors_concept_id_fkey;
ALTER TABLE kg_match_questions DROP CONSTRAINT kg_match_questions_from_concept_id_fkey;
ALTER TABLE kg_match_questions DROP CONSTRAINT kg_match_questions_to_concept_id_fkey;
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_concept_id_fkey;
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_confused_concept_id_fkey;
ALTER TABLE study_known DROP CONSTRAINT study_known_concept_id_fkey;
ALTER TABLE study_known_history DROP CONSTRAINT study_known_history_concept_id_fkey;
ALTER TABLE study_misconceptions DROP CONSTRAINT study_misconceptions_concept_id_fkey;
ALTER TABLE study_goal_concepts DROP CONSTRAINT study_goal_concepts_concept_id_fkey;
ALTER TABLE study_cold_tests DROP CONSTRAINT study_cold_tests_concept_id_fkey;
ALTER TABLE study_offers DROP CONSTRAINT study_offers_concept_id_fkey;

-- 2. The columns 0041 added go away.
ALTER TABLE concepts DROP COLUMN trust;
ALTER TABLE concept_merges DROP COLUMN quote;
ALTER TABLE concept_merges DROP COLUMN model;
ALTER TABLE concept_merges DROP COLUMN prompt_version;

-- 3. Recreate the old identity tables, empty, as 0033 and 0037 left them.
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
  source_id bigint REFERENCES kg_sources (id),
  kind text NOT NULL DEFAULT 'scan' CHECK (kind IN ('scan', 'match')),
  UNIQUE (concept_id, norm_alias)
);

CREATE TABLE kg_merges (
  id bigserial PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('concept', 'point', 'topic')),
  canonical_id bigint NOT NULL,
  merged_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  quote text,
  model text,
  prompt_version text,
  CHECK (canonical_id <> merged_id)
);
CREATE UNIQUE INDEX kg_merges_active_idx ON kg_merges (entity, merged_id) WHERE undone_at IS NULL;

-- 4. Point the kept concept and topic keys back at the kg_ tables.
ALTER TABLE kg_points ADD CONSTRAINT kg_points_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE kg_contexts ADD CONSTRAINT kg_contexts_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE kg_contexts ADD CONSTRAINT kg_contexts_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES kg_topics (id);
ALTER TABLE kg_mentions ADD CONSTRAINT kg_mentions_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE kg_edges ADD CONSTRAINT kg_edges_from_concept_id_fkey FOREIGN KEY (from_concept_id) REFERENCES kg_concepts (id);
ALTER TABLE kg_edges ADD CONSTRAINT kg_edges_to_concept_id_fkey FOREIGN KEY (to_concept_id) REFERENCES kg_concepts (id);
ALTER TABLE kg_concept_vectors ADD CONSTRAINT kg_concept_vectors_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE kg_match_questions ADD CONSTRAINT kg_match_questions_from_concept_id_fkey FOREIGN KEY (from_concept_id) REFERENCES kg_concepts (id);
ALTER TABLE kg_match_questions ADD CONSTRAINT kg_match_questions_to_concept_id_fkey FOREIGN KEY (to_concept_id) REFERENCES kg_concepts (id);
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_confused_concept_id_fkey FOREIGN KEY (confused_concept_id) REFERENCES kg_concepts (id);
ALTER TABLE study_known ADD CONSTRAINT study_known_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE study_known_history ADD CONSTRAINT study_known_history_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE study_misconceptions ADD CONSTRAINT study_misconceptions_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE study_goal_concepts ADD CONSTRAINT study_goal_concepts_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE study_cold_tests ADD CONSTRAINT study_cold_tests_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
ALTER TABLE study_offers ADD CONSTRAINT study_offers_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES kg_concepts (id);
