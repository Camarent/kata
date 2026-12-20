-- 0036: concept embeddings for retrieval (kg_concept_vectors), one row per concept and embedder.
-- The embedding width is the retrieval dimensions default (384). The extension stays on rollback.
-- Rollback: core/migrations/down/0036_concept_vectors.sql drops the table.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE kg_concept_vectors (
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  embedder text NOT NULL,
  text_hash text NOT NULL,
  embedding vector(384) NOT NULL,
  PRIMARY KEY (concept_id, embedder)
);
CREATE INDEX kg_concept_vectors_hnsw_idx ON kg_concept_vectors
  USING hnsw (embedding vector_cosine_ops);
