-- Down script for 0035_study_goals.sql: drops every table created there, children first.
-- study_offers goes before study_transcripts (it references it); study_goal_concepts before study_goals.

DROP TABLE study_offers;
DROP TABLE study_transcripts;
DROP TABLE study_cold_tests;
DROP TABLE study_goal_concepts;
DROP TABLE study_goals;
