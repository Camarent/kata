-- 0038: drop the planning_budget table (weekly study budget per user, created by 0013).
-- Destructive: the rows are gone and are not restorable.
-- Idempotent: IF EXISTS, so a rerun does nothing.
--
-- Rollback: core/migrations/down/0038_drop_planning_budget.sql recreates the empty table.

DROP TABLE IF EXISTS planning_budget;
