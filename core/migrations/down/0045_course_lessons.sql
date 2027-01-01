-- Down for 0045: drop the lesson tables and the course columns and index 0045 added.
-- Nothing else changed in 0045, so nothing else is restored. Existing course rows keep their other columns.

DROP TABLE course_lesson_answer;
DROP TABLE course_lesson;

DROP INDEX course_path_goal_uidx;

ALTER TABLE course
  DROP COLUMN outline_accepted_at,
  DROP COLUMN goal_id,
  DROP COLUMN kind;
