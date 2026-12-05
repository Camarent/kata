-- 0030: per-user daily add-on token usage, per model. Advisory only: it never feeds the server-key cap.
-- Additive only: usage_daily is untouched. Every row carries user_id ON DELETE CASCADE.
-- Rollback: DROP TABLE usage_addon_daily.

CREATE TABLE IF NOT EXISTS usage_addon_daily (
    user_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    day date NOT NULL,
    model text NOT NULL,
    input_tokens bigint NOT NULL CHECK (input_tokens >= 0),
    output_tokens bigint NOT NULL CHECK (output_tokens >= 0),
    cache_creation_input_tokens bigint NOT NULL CHECK (cache_creation_input_tokens >= 0),
    cache_read_input_tokens bigint NOT NULL CHECK (cache_read_input_tokens >= 0),
    calls integer NOT NULL,
    PRIMARY KEY (user_id, day, model)
);
