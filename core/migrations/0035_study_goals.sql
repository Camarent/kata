-- 0035: study goals, cold tests, transcripts and offers (learning loop, rules L18 L19 L21).
-- Additive only: no kg_ table and no 0034 study_ table is altered. Concepts are referenced, never created here.
-- Rollback: core/migrations/down/0035_study_goals.sql drops every table created here.

CREATE TABLE study_goals (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  text text NOT NULL,
  track_id bigint REFERENCES track (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX study_goals_user_idx ON study_goals (user_id, created_at);

CREATE TABLE study_goal_concepts (
  goal_id bigint NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  PRIMARY KEY (goal_id, concept_id)
);

CREATE TABLE study_cold_tests (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  due_on date NOT NULL,
  attempt_id bigint REFERENCES study_attempts (id),
  outcome text CHECK (outcome IN ('pass', 'fail')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX study_cold_tests_user_idx ON study_cold_tests (user_id, concept_id, due_on);

CREATE TABLE study_transcripts (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'extracted', 'failed')),
  chars integer NOT NULL DEFAULT 0 CHECK (chars >= 0),
  body text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX study_transcripts_user_idx ON study_transcripts (user_id, created_at);

CREATE TABLE study_offers (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  transcript_id bigint NOT NULL REFERENCES study_transcripts (id) ON DELETE CASCADE,
  concept_id bigint REFERENCES kg_concepts (id),
  concept_name text NOT NULL,
  why text NOT NULL DEFAULT '' CHECK (char_length(why) <= 300),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'dismissed'))
);
CREATE INDEX study_offers_transcript_idx ON study_offers (transcript_id);
