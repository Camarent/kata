-- 0026: OIDC subject on users and publish state on course. Additive only: no existing
-- column is altered or dropped, existing rows take the defaults (oidc_sub NULL, state 'draft').
-- users.oidc_sub: the Pocket ID subject claim of a user; one user per subject.
-- course.learn_course_id: the id of the course on the learn-platform side, NULL until published.
-- course.publish_state: draft (not published), queued, building, ready or failed.
--
-- Rollback (reverse SQL, no other table changes):
--   ALTER TABLE course DROP COLUMN publish_state;
--   ALTER TABLE course DROP COLUMN learn_course_id;
--   ALTER TABLE users DROP COLUMN oidc_sub;

ALTER TABLE users
    ADD COLUMN oidc_sub text NULL UNIQUE;

ALTER TABLE course
    ADD COLUMN learn_course_id text NULL,
    ADD COLUMN publish_state text NOT NULL DEFAULT 'draft'
        CHECK (publish_state IN ('draft', 'queued', 'building', 'ready', 'failed'));
