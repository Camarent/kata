-- Down script for 0038_drop_planning_budget.sql: recreates planning_budget as 0013_tracks defined it.
-- The dropped rows are not restored; the table comes back empty.

CREATE TABLE planning_budget (
    user_id bigint PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    minutes_per_week integer NOT NULL CHECK (minutes_per_week >= 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);
