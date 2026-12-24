-- Down script for 0039_scan_block_word.sql: reverses the up script.
-- Dropped, with their values: scan_block_concepts.word. The rows of scan_block_concepts stay.

ALTER TABLE scan_block_concepts
  DROP COLUMN word;
