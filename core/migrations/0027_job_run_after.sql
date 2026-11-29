-- 0027: delayed jobs. A job with run_after set is not claimed before that time; NULL means run as soon as queued.
-- Additive only: existing rows take NULL and keep running as before.

ALTER TABLE jobs
    ADD COLUMN run_after timestamptz;
