-- Down script for 0033_kata_graph.sql: drops every kg_ table, dependants first.
-- Indexes and the self-referencing FKs of kg_topics and kg_points go with their tables.

DROP TABLE kg_versions;
DROP TABLE kg_merges;
DROP TABLE kg_edges;
DROP TABLE kg_mentions;
DROP TABLE kg_contexts;
DROP TABLE kg_point_sources;
DROP TABLE kg_points;
DROP TABLE kg_aliases;
DROP TABLE kg_concept_topics;
DROP TABLE kg_concepts;
DROP TABLE kg_topics;
DROP TABLE kg_sources;
