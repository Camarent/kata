-- 0034: study core tables (learning loop, rules L2 L3 L5 L6 L11 L12 L13 L15 L22).
-- Additive only: no kg_ table is altered. Points and concepts are referenced, never copied.
-- Rollback: core/migrations/down/0034_study_core.sql drops every study_ table created here.

CREATE TABLE study_attempts (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  point_id bigint REFERENCES kg_points (id),
  concept_id bigint REFERENCES kg_concepts (id),
  mode text NOT NULL CHECK (mode IN ('quiz', 'explain_back', 'calibration', 'daily', 'cold_test', 'build', 'transcript')),
  qtype text NOT NULL CHECK (qtype IN ('recall', 'why', 'apply', 'compare', 'explain', 'project')),
  asked text NOT NULL DEFAULT '',
  answer text NOT NULL DEFAULT '',
  verdict text NOT NULL CHECK (verdict IN ('correct', 'partial', 'wrong', 'skipped')),
  wrong_kind text CHECK (wrong_kind IN ('missing', 'confused_with', 'wrong_fact', 'other')),
  wrong_detail text NOT NULL DEFAULT '',
  confused_concept_id bigint REFERENCES kg_concepts (id),
  grader text NOT NULL CHECK (grader IN ('exact', 'model', 'check', 'self')),
  model text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT '',
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (point_id IS NOT NULL OR concept_id IS NOT NULL)
);
CREATE INDEX study_attempts_user_idx ON study_attempts (user_id, created_at);

CREATE TABLE study_known (
  user_id bigint NOT NULL,
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  state text NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'learning', 'known')),
  confidence text NOT NULL DEFAULT 'provisional' CHECK (confidence IN ('provisional', 'confirmed', 'built')),
  basis text CHECK (basis IN ('user', 'quiz', 'explain_back', 'calibration', 'cold_test', 'build')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, concept_id)
);

CREATE TABLE study_known_history (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  from_state text CHECK (from_state IN ('new', 'learning', 'known')),
  to_state text NOT NULL CHECK (to_state IN ('new', 'learning', 'known')),
  from_confidence text CHECK (from_confidence IN ('provisional', 'confirmed', 'built')),
  to_confidence text NOT NULL CHECK (to_confidence IN ('provisional', 'confirmed', 'built')),
  reason text NOT NULL DEFAULT '',
  attempt_id bigint REFERENCES study_attempts (id),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX study_known_history_concept_idx ON study_known_history (user_id, concept_id, at);

CREATE TABLE study_point_state (
  user_id bigint NOT NULL,
  point_id bigint NOT NULL REFERENCES kg_points (id),
  stability double precision NOT NULL,
  difficulty double precision NOT NULL,
  reps integer NOT NULL DEFAULT 0,
  lapses integer NOT NULL DEFAULT 0,
  last_seen timestamptz NOT NULL,
  next_review timestamptz NOT NULL,
  PRIMARY KEY (user_id, point_id)
);

CREATE TABLE study_profile (
  user_id bigint PRIMARY KEY,
  target_retention double precision NOT NULL DEFAULT 0.80,
  daily_minutes integer NOT NULL DEFAULT 5,
  daily_cap integer NOT NULL DEFAULT 20,
  seconds_per_item integer NOT NULL DEFAULT 20,
  interval_bias double precision NOT NULL DEFAULT 1.0,
  notify boolean NOT NULL DEFAULT false
);

CREATE TABLE study_reports (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  entity text NOT NULL CHECK (entity IN ('concept', 'point')),
  entity_id bigint NOT NULL,
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'rejected')),
  prior_trust text CHECK (prior_trust IN ('provisional', 'solid')),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz
);

CREATE TABLE study_question_cache (
  id bigserial PRIMARY KEY,
  point_id bigint NOT NULL REFERENCES kg_points (id),
  qtype text NOT NULL CHECK (qtype IN ('recall', 'why', 'apply', 'compare', 'explain', 'project')),
  owner_user_id bigint,
  text text NOT NULL,
  prompt_version text NOT NULL DEFAULT ''
);

CREATE TABLE study_quizzes (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE study_quiz_items (
  quiz_id bigint NOT NULL REFERENCES study_quizzes (id),
  pos integer NOT NULL,
  point_id bigint NOT NULL REFERENCES kg_points (id),
  qtype text NOT NULL CHECK (qtype IN ('recall', 'why', 'apply', 'compare', 'explain', 'project')),
  question_text text NOT NULL,
  attempt_id bigint REFERENCES study_attempts (id),
  PRIMARY KEY (quiz_id, pos)
);

CREATE TABLE study_misconceptions (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  point_id bigint NOT NULL REFERENCES kg_points (id),
  concept_id bigint NOT NULL REFERENCES kg_concepts (id),
  wrong_kind text NOT NULL CHECK (wrong_kind IN ('confused_with', 'wrong_fact')),
  detail text NOT NULL DEFAULT '',
  from_attempt_id bigint REFERENCES study_attempts (id),
  failed_qtype text NOT NULL CHECK (failed_qtype IN ('recall', 'why', 'apply', 'compare', 'explain', 'project')),
  retest_after timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed', 'again')),
  retest_attempt_id bigint REFERENCES study_attempts (id)
);

CREATE TABLE study_conversations (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL,
  mode text NOT NULL CHECK (mode IN ('assistant', 'explain_back', 'quiz', 'calibrate', 'daily', 'offer')),
  state text NOT NULL DEFAULT '',
  page_url text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE TABLE study_turns (
  id bigserial PRIMARY KEY,
  conversation_id bigint NOT NULL REFERENCES study_conversations (id),
  role text NOT NULL CHECK (role IN ('user', 'kata')),
  text text NOT NULL DEFAULT '',
  selection text NOT NULL DEFAULT '',
  ask_id bigint,
  ref_kind text,
  ref_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
