-- 0039: the word a scanned block's concept came from. Nullable, so no existing row changes.
-- Rollback: core/migrations/down/0039_scan_block_word.sql drops the column.

ALTER TABLE scan_block_concepts
  ADD COLUMN word text;
