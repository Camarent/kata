-- 0041: one concept store. The kg_ identity tables (kg_concepts, kg_topics, kg_concept_topics,
-- kg_aliases, kg_merges) are dropped; concept and topic identity lives in concepts, topics, categories,
-- concept_aliases and concept_merges. Every learning row is emptied (no data is copied), the kept
-- kg_ and study_ tables point their concept and topic keys at concepts and topics, concepts gains
-- the trust column kg_concepts had, and concept_merges gains the answer columns kg_merges had.
-- Id sequences are not reset. Rollback: core/migrations/down/0041_one_concept_store.sql restores the
-- old empty tables and keys.

-- 1. Drop the foreign keys that point at the dropped kg_ identity tables, so the tables can go.
ALTER TABLE kg_points DROP CONSTRAINT kg_points_concept_id_fkey;
ALTER TABLE kg_contexts DROP CONSTRAINT kg_contexts_concept_id_fkey;
ALTER TABLE kg_contexts DROP CONSTRAINT kg_contexts_topic_id_fkey;
ALTER TABLE kg_mentions DROP CONSTRAINT kg_mentions_concept_id_fkey;
ALTER TABLE kg_edges DROP CONSTRAINT kg_edges_from_concept_id_fkey;
ALTER TABLE kg_edges DROP CONSTRAINT kg_edges_to_concept_id_fkey;
ALTER TABLE kg_concept_vectors DROP CONSTRAINT kg_concept_vectors_concept_id_fkey;
ALTER TABLE kg_match_questions DROP CONSTRAINT kg_match_questions_from_concept_id_fkey;
ALTER TABLE kg_match_questions DROP CONSTRAINT kg_match_questions_to_concept_id_fkey;
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_concept_id_fkey;
ALTER TABLE study_attempts DROP CONSTRAINT study_attempts_confused_concept_id_fkey;
ALTER TABLE study_known DROP CONSTRAINT study_known_concept_id_fkey;
ALTER TABLE study_known_history DROP CONSTRAINT study_known_history_concept_id_fkey;
ALTER TABLE study_misconceptions DROP CONSTRAINT study_misconceptions_concept_id_fkey;
ALTER TABLE study_goal_concepts DROP CONSTRAINT study_goal_concepts_concept_id_fkey;
ALTER TABLE study_cold_tests DROP CONSTRAINT study_cold_tests_concept_id_fkey;
ALTER TABLE study_offers DROP CONSTRAINT study_offers_concept_id_fkey;

-- 2. Drop the old identity tables. Their own keys go with them.
DROP TABLE kg_concept_topics;
DROP TABLE kg_aliases;
DROP TABLE kg_merges;
DROP TABLE kg_concepts;
DROP TABLE kg_topics;

-- 3. Empty every learning table. The kept tables (users, study_profile, quiz_allowed_source,
-- quiz_source, quiz_question, usage_daily, usage_addon_daily, page_summary, reader_document,
-- retrieval_entries, joke_cache, event, message) keep their rows. Sequences are not restarted.
TRUNCATE TABLE
    categories,
    concept_aliases,
    concept_choices,
    concept_ignored,
    concept_list,
    concept_list_item,
    concept_marks,
    concept_mastery,
    concept_merges,
    concept_merge_rejected,
    concept_views,
    concepts,
    course,
    course_file,
    course_item_map,
    decision_point,
    exam_mode_proposal_decision,
    exam_mode_session,
    exam_mode_signal,
    exam_result,
    exam_result_concept,
    journal_entry,
    jobs,
    kg_contexts,
    kg_concept_vectors,
    kg_edges,
    kg_match_questions,
    kg_mentions,
    kg_point_sources,
    kg_points,
    kg_sources,
    kg_versions,
    marks,
    page_classifications,
    scan_block_concepts,
    study_attempts,
    study_cold_tests,
    study_conversations,
    study_goal_concepts,
    study_goals,
    study_known,
    study_known_history,
    study_misconceptions,
    study_offers,
    study_point_state,
    study_question_cache,
    study_quiz_items,
    study_quizzes,
    study_reports,
    study_transcripts,
    study_turns,
    syllabus,
    syllabus_module,
    syllabus_module_concept,
    topic_aliases,
    topics,
    track,
    track_goal,
    track_goal_source,
    track_item,
    track_goal_concept,
    trainer_evidence,
    trainer_progress,
    trainer_progress_doc;

-- 4. Point every kept concept and topic key at concepts and topics. Table names stay.
ALTER TABLE kg_points ADD CONSTRAINT kg_points_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE kg_contexts ADD CONSTRAINT kg_contexts_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE kg_contexts ADD CONSTRAINT kg_contexts_topic_id_fkey FOREIGN KEY (topic_id) REFERENCES topics (id);
ALTER TABLE kg_mentions ADD CONSTRAINT kg_mentions_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE kg_edges ADD CONSTRAINT kg_edges_from_concept_id_fkey FOREIGN KEY (from_concept_id) REFERENCES concepts (id);
ALTER TABLE kg_edges ADD CONSTRAINT kg_edges_to_concept_id_fkey FOREIGN KEY (to_concept_id) REFERENCES concepts (id);
ALTER TABLE kg_concept_vectors ADD CONSTRAINT kg_concept_vectors_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE kg_match_questions ADD CONSTRAINT kg_match_questions_from_concept_id_fkey FOREIGN KEY (from_concept_id) REFERENCES concepts (id);
ALTER TABLE kg_match_questions ADD CONSTRAINT kg_match_questions_to_concept_id_fkey FOREIGN KEY (to_concept_id) REFERENCES concepts (id);
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_attempts ADD CONSTRAINT study_attempts_confused_concept_id_fkey FOREIGN KEY (confused_concept_id) REFERENCES concepts (id);
ALTER TABLE study_known ADD CONSTRAINT study_known_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_known_history ADD CONSTRAINT study_known_history_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_misconceptions ADD CONSTRAINT study_misconceptions_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_goal_concepts ADD CONSTRAINT study_goal_concepts_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_cold_tests ADD CONSTRAINT study_cold_tests_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);
ALTER TABLE study_offers ADD CONSTRAINT study_offers_concept_id_fkey FOREIGN KEY (concept_id) REFERENCES concepts (id);

-- 5. concepts.trust carries the values and default kg_concepts.trust had.
ALTER TABLE concepts
    ADD COLUMN trust text NOT NULL DEFAULT 'provisional' CHECK (trust IN ('provisional', 'solid'));

-- 6. concept_merges records the answer that made the merge, as kg_merges did.
ALTER TABLE concept_merges
    ADD COLUMN quote text,
    ADD COLUMN model text,
    ADD COLUMN prompt_version text;
