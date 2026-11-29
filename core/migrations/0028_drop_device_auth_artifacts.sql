-- 0028: drop the device-auth and course-artifact tables. Destructive: the rows are gone and are not restorable.
-- Dropped: enrolment_codes (0001), devices (0001, scope 0007), course_artifact (0009).
-- Kept: event.device_id (0006) stays as a nullable column with no foreign key.
-- Idempotent: IF EXISTS, so a rerun does nothing.
--
-- Rollback (reverse SQL; recreates empty tables only, the dropped row data is not restored).
-- The CREATE statements are copied from 0001 and 0009; 0007 added devices.scope:
--   CREATE TABLE enrolment_codes (
--       id bigserial PRIMARY KEY,
--       code_hash text NOT NULL UNIQUE,
--       user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
--       expires_at timestamptz NOT NULL,
--       used_at timestamptz
--   );
--   CREATE TABLE devices (
--       id bigserial PRIMARY KEY,
--       user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
--       label text NOT NULL,
--       token_hash text NOT NULL UNIQUE,
--       created_at timestamptz NOT NULL DEFAULT now(),
--       revoked_at timestamptz,
--       scope text NOT NULL DEFAULT 'api' CHECK (scope IN ('api', 'mcp'))
--   );
--   CREATE TABLE course_artifact (
--       course_id bigint NOT NULL REFERENCES course (id) ON DELETE CASCADE,
--       path text NOT NULL,
--       media_type text NOT NULL,
--       content bytea NOT NULL,
--       PRIMARY KEY (course_id, path)
--   );

DROP TABLE IF EXISTS course_artifact;
DROP TABLE IF EXISTS devices;
DROP TABLE IF EXISTS enrolment_codes;
