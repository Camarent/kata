-- Down script for 0036_concept_vectors.sql: drops kg_concept_vectors and its index.
-- The vector extension stays: other objects may use it, and dropping it needs superuser rights.

DROP TABLE kg_concept_vectors;
