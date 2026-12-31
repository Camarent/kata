-- Down for 0042: restore the 0041 shape of the learning record.
-- Evidence rows deleted, because the old shape cannot hold them:
--   study_attempts rows with mode source_quiz or course, or qtype choice or course_item
--   (and the study_known_history rows that point at them, by the attempt cascade);
--   study_known_history rows with to_state NULL (evidence that changed no state);
--   study_known rows with basis course, exam or transcript.
-- study_lower_questions is dropped with all its rows. The concept_state view goes away.
-- Source, evidence, created_at, kind, outcome and detail go away. Id sequences are not reset.

-- 1. Drop the view and the table 0042 added.
DROP VIEW concept_state;
DROP TABLE study_lower_questions;

-- 2. Delete the evidence rows the old shape cannot hold.
DELETE FROM study_attempts WHERE mode IN ('source_quiz', 'course') OR qtype IN ('choice', 'course_item');
DELETE FROM study_known_history WHERE to_state IS NULL;
DELETE FROM study_known WHERE basis IN ('course', 'exam', 'transcript');

-- 3. Restore the 0041 keys: no cascade, and the narrower CHECKs.
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_concept_id_fkey;
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_concept_id_fkey
    FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_mode_check;
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_mode_check
    CHECK (mode IN ('quiz', 'explain_back', 'calibration', 'daily', 'cold_test', 'build', 'transcript'));
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_qtype_check;
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_qtype_check
    CHECK (qtype IN ('recall', 'why', 'apply', 'compare', 'explain', 'project'));

ALTER TABLE study_known_history DROP CONSTRAINT study_known_history_attempt_id_fkey;
ALTER TABLE study_known_history ADD CONSTRAINT study_known_history_attempt_id_fkey
    FOREIGN KEY (attempt_id) REFERENCES study_attempts (id);
ALTER TABLE study_known_history DROP CONSTRAINT study_known_history_concept_id_fkey;
ALTER TABLE study_known_history ADD CONSTRAINT study_known_history_concept_id_fkey
    FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_known_history ALTER COLUMN to_state SET NOT NULL;
ALTER TABLE study_known_history ALTER COLUMN to_confidence SET NOT NULL;

ALTER TABLE study_known DROP CONSTRAINT study_known_concept_id_fkey;
ALTER TABLE study_known ADD CONSTRAINT study_known_concept_id_fkey
    FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_known DROP CONSTRAINT study_known_basis_check;
ALTER TABLE study_known ADD CONSTRAINT study_known_basis_check
    CHECK (basis IN ('user', 'quiz', 'explain_back', 'calibration', 'cold_test', 'build'));

-- 4. The columns 0042 added go away.
ALTER TABLE study_known
    DROP COLUMN source,
    DROP COLUMN evidence,
    DROP COLUMN created_at;
ALTER TABLE study_known_history
    DROP COLUMN kind,
    DROP COLUMN outcome,
    DROP COLUMN detail;
