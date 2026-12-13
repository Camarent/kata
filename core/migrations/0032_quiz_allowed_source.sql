-- 0032: add quiz_allowed_source, the per-user list of hosts a quiz may draw sources from.
-- Additive only: no existing table is altered.
-- tier: 1 or 2. status: trusted, pending or removed. One row per user and host.
-- Rollback: DROP TABLE quiz_allowed_source; (the rows are then gone).

CREATE TABLE IF NOT EXISTS quiz_allowed_source (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    host text NOT NULL,
    tier smallint NOT NULL CHECK (tier IN (1, 2)),
    status text NOT NULL CHECK (status IN ('trusted', 'pending', 'removed')),
    licence_name text,
    licence_url text,
    UNIQUE (user_id, host)
);
