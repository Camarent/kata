-- 0043: carry concept marks and past evidence into the one learning record, then drop concept_marks.
-- A carried row is tagged reason 'carried_0043' so the down script removes exactly these rows.
-- Marks: a mark with no study_known row is copied as it is. When both rows exist, the higher state
-- wins, so no Known is lowered; source is user only when the user mark holds the winning state.
-- Every mark also becomes one study_known_history row (kind mark, or course for trainer), so a value
-- that lost can still be read. Evidence (attempts, trainer evidence, confirmed exam results) becomes
-- one history row each, with kind, outcome and time, and changes no state.
-- Rollback: core/migrations/down/0043_merge_concept_marks.sql.

-- 1. History rows that existed before this file (0042 set their kind to the reason). A row with an
-- attempt takes the kind of the attempt mode and the verdict as outcome. A row without one takes its
-- kind from the reason; a reason outside the learning record kinds becomes mark. Its outcome becomes
-- wrong for failed_answer, and for cold_test when to_state is below from_state; correct for
-- calibration and transcript_offer (the outcome today's writers use); otherwise set.
UPDATE study_known_history h
SET kind = CASE a.mode WHEN 'quiz' THEN 'study_quiz' WHEN 'daily' THEN 'study_quiz'
                       WHEN 'build' THEN 'project' ELSE a.mode END,
    outcome = a.verdict
FROM study_attempts a
WHERE a.id = h.attempt_id;

UPDATE study_known_history h
SET kind = CASE WHEN h.reason = 'project_check' THEN 'project'
                WHEN h.reason = 'transcript_offer' THEN 'transcript'
                WHEN h.reason = 'failed_answer' THEN 'study_quiz'
                WHEN h.reason IN ('mark', 'source_quiz', 'study_quiz', 'explain_back', 'course', 'exam',
                                  'project', 'cold_test', 'calibration', 'transcript', 'lower_answer')
                     THEN h.reason
                ELSE 'mark' END,
    outcome = CASE WHEN h.reason = 'failed_answer' THEN 'wrong'
                   WHEN h.reason = 'cold_test'
                        AND array_position(ARRAY['new', 'learning', 'known'], h.to_state)
                            < array_position(ARRAY['new', 'learning', 'known'], h.from_state) THEN 'wrong'
                   WHEN h.reason IN ('calibration', 'transcript_offer') THEN 'correct'
                   ELSE 'set' END
WHERE h.attempt_id IS NULL;

-- 2. A mark with no study_known row: same state, source, evidence and times, under the same concept.
INSERT INTO study_known (user_id, concept_id, state, confidence, basis, source, evidence, created_at, updated_at)
SELECT cm.user_id, cm.concept_id, cm.state, 'provisional',
       CASE WHEN cm.source = 'user' THEN 'user' ELSE 'course' END,
       cm.source, cm.evidence, cm.created_at, cm.updated_at
FROM concept_marks cm
WHERE NOT EXISTS (
    SELECT 1 FROM study_known k WHERE k.user_id = cm.user_id AND k.concept_id = cm.concept_id
);

-- 3. Both rows exist: the mark takes over only when it holds a higher state. On a tie a user mark
-- agrees with the row: its source, basis and note take over, its time does not.
WITH pairs AS (
    SELECT k.user_id, k.concept_id, cm.state AS mark_state, cm.source AS mark_source,
           cm.evidence AS mark_evidence, cm.updated_at AS mark_updated,
           array_position(ARRAY['new', 'learning', 'known'], cm.state)
               > array_position(ARRAY['new', 'learning', 'known'], k.state) AS mark_wins,
           array_position(ARRAY['new', 'learning', 'known'], cm.state)
               = array_position(ARRAY['new', 'learning', 'known'], k.state) AND cm.source = 'user' AS user_ties
    FROM study_known k
    JOIN concept_marks cm ON cm.user_id = k.user_id AND cm.concept_id = k.concept_id
)
UPDATE study_known k
SET state = CASE WHEN p.mark_wins THEN p.mark_state ELSE k.state END,
    source = CASE WHEN p.mark_wins THEN p.mark_source
                  WHEN p.user_ties THEN 'user'
                  ELSE k.source END,
    basis = CASE WHEN p.mark_wins THEN CASE WHEN p.mark_source = 'user' THEN 'user' ELSE 'course' END
                 WHEN p.user_ties THEN 'user'
                 ELSE k.basis END,
    evidence = CASE WHEN p.mark_wins OR p.user_ties THEN p.mark_evidence ELSE k.evidence END,
    updated_at = CASE WHEN p.mark_wins THEN p.mark_updated ELSE k.updated_at END
FROM pairs p
WHERE p.user_id = k.user_id AND p.concept_id = k.concept_id;

-- 4. Every mark keeps one history row with its state, note and time, even when it lost in step 3.
INSERT INTO study_known_history (user_id, concept_id, to_state, to_confidence, kind, outcome, detail, reason, at)
SELECT cm.user_id, cm.concept_id, cm.state, 'provisional',
       CASE WHEN cm.source = 'trainer' THEN 'course' ELSE 'mark' END,
       'set', cm.evidence, 'carried_0043', cm.updated_at
FROM concept_marks cm;

-- 5. Past attempts on a concept or on a point of a concept, unless a history row already names them.
-- The kind is the attempt mode with the same mapping as step 1.
INSERT INTO study_known_history (user_id, concept_id, kind, outcome, reason, attempt_id, at)
SELECT a.user_id, COALESCE(a.concept_id, p.concept_id),
       CASE a.mode WHEN 'quiz' THEN 'study_quiz' WHEN 'daily' THEN 'study_quiz'
                   WHEN 'build' THEN 'project' ELSE a.mode END,
       a.verdict, 'carried_0043', a.id, a.created_at
FROM study_attempts a
LEFT JOIN kg_points p ON p.id = a.point_id
WHERE COALESCE(a.concept_id, p.concept_id) IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM study_known_history h WHERE h.attempt_id = a.id);

-- 6. Trainer evidence whose item maps to a concept. Evidence of a deleted course has no map row and stays.
INSERT INTO study_known_history (user_id, concept_id, kind, outcome, reason, at)
SELECT te.user_id, m.concept_id, 'course',
       CASE WHEN te.ok > 0 AND te.bad = 0 THEN 'correct'
            WHEN te.bad > 0 AND te.ok = 0 THEN 'wrong'
            ELSE 'partial' END,
       'carried_0043', te.created_at
FROM trainer_evidence te
JOIN course_item_map m ON m.course_id = te.course_id AND m.item_id = te.item_id;

-- 7. Confirmed exam answers per concept.
INSERT INTO study_known_history (user_id, concept_id, kind, outcome, reason, at)
SELECT r.user_id, erc.concept_id, 'exam',
       CASE WHEN erc.correct THEN 'correct' ELSE 'wrong' END,
       'carried_0043', r.taken_at
FROM exam_result_concept erc
JOIN exam_result r ON r.id = erc.result_id
WHERE erc.confirmed;

-- 8. The copy is done: the table goes.
DROP TABLE concept_marks;
