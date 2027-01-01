-- Down for 0044: drop quiz_question.point_id. Nothing else changed in 0044, so nothing else is restored.

ALTER TABLE quiz_question
  DROP COLUMN point_id;
