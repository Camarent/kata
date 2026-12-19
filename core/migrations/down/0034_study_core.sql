-- Down script for 0034_study_core.sql: drops every study_ table created there, children first.
-- study_attempts goes last: the history, quiz item and misconception tables reference it.

DROP TABLE study_turns;
DROP TABLE study_conversations;
DROP TABLE study_misconceptions;
DROP TABLE study_quiz_items;
DROP TABLE study_quizzes;
DROP TABLE study_question_cache;
DROP TABLE study_reports;
DROP TABLE study_profile;
DROP TABLE study_point_state;
DROP TABLE study_known_history;
DROP TABLE study_known;
DROP TABLE study_attempts;
