-- Throwaway test server only: skip durability work. scripts/dev/pg.sh start applies this file.
-- Run with psql -f, not in one transaction: ALTER SYSTEM cannot run inside a transaction block.
ALTER SYSTEM SET fsync = off;
ALTER SYSTEM SET synchronous_commit = off;
ALTER SYSTEM SET full_page_writes = off;
SELECT pg_reload_conf();
