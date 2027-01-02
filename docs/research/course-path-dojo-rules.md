# Dojo validate rules for lesson items and exam sections

Read only, from the repo `dojo-kit`. Files read: `crates/dojo-core/src/validate/` (`codes.rs` for the codes and severities; `items.rs`, `files.rs`, `course.rs`, `exam.rs`, `speech.rs`, `quality.rs`, `audio.rs`, `groups.rs`, `topics.rs`, `mod.rs`, `checks.rs` for the conditions), `schema/` (`course.schema.json`, `item.schema.json`, `exam-result.schema.json`, `topic-stats.schema.json`; a keyword search for `minItems`, `maxItems`, `minimum`, `maximum`, `required`, `minLength`, `maxLength`), and `docs/AUTHORING.md`.

Scope: error-severity rules that reject a choice, gap or card item; every item (prompt, topic, id, unit, type, speak, stimulus); a stimulus and its speech voices and audio clips; a unit, plus the group and topic entries that list units; an exam section and the timing and scoring groups that hold sections. Warnings do not reject, so they are left out. Also left out: rules for multi, match, order, cloze and numeric items; id-lock rules (`id_removed`, `retired_id_reused`, `bad_supersedes`); the course-level srs ladder (`bad_ladder`); exam-level rules that reject no section (duplicate exam id, legacy exam id, `passPoints`, `bad_pass_mark`, `bad_pass_rule`, `bad_breakdown`); course-level settings that reject no item, stimulus, unit or section (`bad_course_id`, `unknown_input_script`, `bad_placement`, `bad_learned_stage`, `srs_by_type_unknown`, `scope_by_type`, `mode_by_type`, `bad_plugin_path`, `topics_aspect_duplicate`, `topics_aspect_empty`, `topics_cap_range`, `topics_pool_unknown`, and the course-level cases of `bad_fold`, `bad_drop`, `bad_drill` and `bad_timer`); intro rules (`bad_intro`, `duplicate_intro`); the output format of a course check (`check_bad_output`); the audio manifest and pack files (`audio_bad_manifest`, `audio_manifest_missing`, `audio_pack_missing`, `audio_pack_mismatch`, `audio_path_escape` reject those files, not an item, stimulus, unit or exam section); parser rules (see Not found).

## Rules

| Code | Applies to | Condition | Source (dojo-kit) | Met by task-5 rules |
| --- | --- | --- | --- | --- |
| `choice_few_options` | choice item | the options list has fewer than 2 entries | `crates/dojo-core/src/validate/items.rs` `check_choice` | not met |
| `choice_answer_out_of_range` | choice item | the answer index is not below the number of options | `crates/dojo-core/src/validate/items.rs` `check_choice` | not met |
| `choice_duplicate_options` | choice item | two options are equal after normalization | `crates/dojo-core/src/validate/items.rs` `check_choice` | not met |
| `gap_no_answers` | gap item | the answers list is empty | `crates/dojo-core/src/validate/items.rs` `check_gap` | not met |
| `gap_empty_answer` | gap item | an answer or a retry reading is empty after normalization | `crates/dojo-core/src/validate/items.rs` `check_gap` | not met |
| `bad_retry` | gap item | a retry reading equals an answer after normalization | `crates/dojo-core/src/validate/items.rs` `check_gap` | not met |
| `bad_fold` | gap item with a normalize fold | a fold entry has an empty from, or is neither one character nor two ranges of equal length | `crates/dojo-core/src/validate/mod.rs` `validate_fold` | not met |
| `fold_too_large` | gap item with a normalize fold | the fold has more entries than the limit, or a single-character entry has a target longer than the limit | `crates/dojo-core/src/validate/mod.rs` `validate_fold` | not met |
| `hint_contains_answer` | gap item | a parenthesised prompt hint or `meta.hint_ru` contains an accepted answer or retry reading after normalization | `crates/dojo-core/src/validate/quality.rs` `check_hint_contains_answer` | not met |
| `card_empty_back` | card item | the back is blank after trimming | `crates/dojo-core/src/validate/items.rs` `check_card` | not met |
| `empty_prompt` | every item, so choice, gap and card | the prompt is blank after trimming | `crates/dojo-core/src/validate/items.rs` `check_item_body` | not met |
| `bad_topic` | every item with a topic | the topic field is present but empty | `crates/dojo-core/src/validate/items.rs` `check_topic` | not met |
| `bad_id` | every item | the id does not match `^[a-z][a-z0-9]*-[0-9]+$` | `crates/dojo-core/src/validate/files.rs` `check_one_item` | not met |
| `duplicate_id` | every item | the id is already used by an earlier item | `crates/dojo-core/src/validate/files.rs` `check_one_item` | not met |
| `parse_error` | every item | an item line does not match the item format | `crates/dojo-core/src/validate/files.rs` `check_item_files` | not met |
| `unknown_unit` | every item | the item unit is not in course units | `crates/dojo-core/src/validate/files.rs` `check_one_item` | not met |
| `type_not_enabled` | every item | the item type is not in course types | `crates/dojo-core/src/validate/files.rs` `check_one_item` | not met |
| `check_failed` | any item a course check names | a course check script reports a finding with error severity | `crates/dojo-core/src/validate/checks.rs` `parse_findings` | not met |
| `bad_speech` | every item with a speak field | the item speak field is an empty string | `crates/dojo-core/src/validate/files.rs` `check_one_item` | not met |
| `unknown_stimulus` | every item with a stimulus | the stimulus id is not in the stimuli file | `crates/dojo-core/src/validate/files.rs` `check_one_item` | not met |
| `parse_error` | stimulus | a line of the stimuli file does not match the format | `crates/dojo-core/src/validate/files.rs` `check_stimuli_file` | not met |
| `duplicate_stimulus` | stimulus | two stimuli share an id | `crates/dojo-core/src/validate/files.rs` `check_stimuli_file` | not met |
| `bad_speech` | stimulus with speak | speak has no lines, a line has empty text, or a line has an empty voice label | `crates/dojo-core/src/validate/speech.rs` `validate_speak` | not met |
| `unknown_voice` | stimulus with speak | a speak line names a voice label that speech.voices does not define | `crates/dojo-core/src/validate/speech.rs` `validate_speak` | not met |
| `bad_speech` | speech voices used by a stimulus | speech.rate outside 0.1 to 10, a voice rate outside 0.1 to 10, a voice pitch outside 0 to 2, an empty voice label, or an empty voice match | `crates/dojo-core/src/validate/speech.rs` `validate_speech_config` | not met |
| `bad_voice_pattern` | speech voices prefer entry | a `speech.voices` prefer entry is empty or not a valid regular expression | `crates/dojo-core/src/validate/speech.rs` `validate_speech_config` | not met |
| `audio_bad_stimulus` | stimulus with audio | the clip list has 0 or more than 32 clips, or lists a clip twice | `crates/dojo-core/src/validate/audio.rs` `check_clip_list` | not met |
| `audio_unknown_clip` | stimulus with audio, when the manifest loaded | a clip id is not in the audio manifest | `crates/dojo-core/src/validate/audio.rs` `unknown_clips` | not met |
| `audio_without_manifest` | stimulus with audio | course.json has no audio config | `crates/dojo-core/src/validate/audio.rs` `check_stimuli_audio` | not met |
| `duplicate_unit` | unit | two units share an id | `crates/dojo-core/src/validate/course.rs` `check_units` | not met |
| `bad_unit_id` | unit | the unit id does not match the id pattern | `crates/dojo-core/src/validate/course.rs` `check_units` | not met |
| `bad_unit_settings` | unit | newPerDay is negative, or the unit srs ladder has a problem (`ladder_problem`) | `crates/dojo-core/src/validate/course.rs` `check_units` | not met |
| `no_units` | course | the course has no units | `crates/dojo-core/src/validate/course.rs` `check_units` | not met |
| `bad_jump` | unit | jumpTo is outside 2 to the top ladder stage | `crates/dojo-core/src/validate/course.rs` `check_jump_and_floor` | not met |
| `bad_floor` | unit | wrongFloor is outside 1 to the top ladder stage | `crates/dojo-core/src/validate/course.rs` `check_jump_and_floor` | not met |
| `bad_drop` | unit with srs | srs.dropOnWrong is outside 0 to 10 | `crates/dojo-core/src/validate/course.rs` `check_srs` | not met |
| `bad_drill` | unit with srs | srs.drill is outside 1 to 5 | `crates/dojo-core/src/validate/course.rs` `check_srs` | not met |
| `bad_timer` | unit with a timer | timer.baseMs is outside 2000 to 30000, or timer.replays is above 3 | `crates/dojo-core/src/validate/audio.rs` `check_timer_config` | not met |
| `unknown_detail_type` | unit with detail fields | a detail field type is not text, list, objects, table or pairs | `crates/dojo-core/src/validate/mod.rs` `check_detail_fields` | not met |
| `bad_detail_keys` | unit with detail fields | a field has keys but is not type pairs, or its keys are not two non-empty strings | `crates/dojo-core/src/validate/mod.rs` `check_detail_fields` | not met |
| `empty_detail_key` | unit with detail fields | a detail field key is empty | `crates/dojo-core/src/validate/mod.rs` `check_detail_fields` | not met |
| `empty_detail_glyph` | unit with a detail glyph path | the glyph path is empty | `crates/dojo-core/src/validate/mod.rs` `check_detail_config` | not met |
| `unknown_unit_in_group` | course group | a unit listed in a group is not a course unit | `crates/dojo-core/src/validate/groups.rs` `check_groups` | not met |
| `unit_in_two_groups` | unit | a unit is listed in two groups | `crates/dojo-core/src/validate/groups.rs` `check_groups` | not met |
| `two_extra_new_groups` | course group | more than one group has extraNew true | `crates/dojo-core/src/validate/groups.rs` `check_groups` | not met |
| `unit_scope_no_topics` | unit with a topic scope | the scoped unit is listed under no topic | `crates/dojo-core/src/validate/topics.rs` `check_topics` | not met |
| `topics_unit_unknown` | topic unit entry | a unit listed under a topic is not a course unit | `crates/dojo-core/src/validate/topics.rs` `check_topics` | not met |
| `topics_unit_scoped` | topic unit entry | the unit's scope does not include the topic that lists it | `crates/dojo-core/src/validate/topics.rs` `check_topics` | not met |
| `bad_exam_section` | exam section | count is 0 | `crates/dojo-core/src/validate/exam.rs` `check_exam_sections` | not met |
| `bad_exam_section` | exam section | a listed unit is not in course units | `crates/dojo-core/src/validate/exam.rs` `check_exam_sections` | not met |
| `bad_exam_section` | exam section | a listed type is not an item type | `crates/dojo-core/src/validate/exam.rs` `check_exam_sections` | not met |
| `bad_exam_section` | exam section | a listed type is self-rated (card) | `crates/dojo-core/src/validate/exam.rs` `check_exam_sections` | not met |
| `bad_exam_section` | exam section | a listed type is not in course types | `crates/dojo-core/src/validate/exam.rs` `check_exam_sections` | not met |
| `unknown_section` | exam timing or scoring group | a section title listed by the group is not a title of the exam's sections | `crates/dojo-core/src/validate/exam.rs` `check_exams` | not met |
| `bad_exam` | exam section | a section title listed by a timing or scoring group is a title of two or more exam sections | `crates/dojo-core/src/validate/exam.rs` `check_exams` | not met |
| `bad_exam` | exam timing group | the groups list is empty, the group has 0 minutes, or the group has an empty sections list | `crates/dojo-core/src/validate/exam.rs` `check_exam_timing` | not met |
| `bad_exam` | exam section | a section title is in two timing groups | `crates/dojo-core/src/validate/exam.rs` `check_exam_timing` | not met |
| `bad_exam` | exam timing group | its sections are not consecutive in exam section order | `crates/dojo-core/src/validate/exam.rs` `check_exam_timing` | not met |
| `bad_exam` | exam timing groups | two timing groups have overlapping section ranges | `crates/dojo-core/src/validate/exam.rs` `check_exam_timing` | not met |
| `bad_exam` | exam scoring part | points is 0, minPoints is above points, or the sections list is empty | `crates/dojo-core/src/validate/exam.rs` `check_exam_scoring` | not met |
| `bad_exam` | exam section | a section title is in two scoring parts | `crates/dojo-core/src/validate/exam.rs` `check_exam_scoring` | not met |

Met by task-5 rules: the task-5 rule list is not in the tree, so every row is marked not met. Check: `grep -rnE '<the 48 code names joined by |>' core tests docs tools scripts worker reader config --exclude=course-path-dojo-rules.md --exclude-dir=node_modules` over the kata worktree. Hits read: 46 of the 48 code names have zero hits; `parse_error` hits only as the job failure code in `core/kata_core/jobs/failure.py`; `bad_id` hits only as a test parameter name (`tests/core/test_scan_extract_rows.py`, `tests/worker/test_reader_spool.py`). No hit implements a dojo rule.

## Not covered

- `choice_few_options`
- `choice_answer_out_of_range`
- `choice_duplicate_options`
- `gap_no_answers`
- `gap_empty_answer`
- `bad_retry`
- `bad_fold`
- `fold_too_large`
- `hint_contains_answer`
- `card_empty_back`
- `empty_prompt`
- `bad_topic`
- `bad_id`
- `duplicate_id`
- `parse_error`
- `unknown_unit`
- `type_not_enabled`
- `check_failed`
- `bad_speech`
- `unknown_stimulus`
- `duplicate_stimulus`
- `unknown_voice`
- `bad_voice_pattern`
- `audio_bad_stimulus`
- `audio_unknown_clip`
- `audio_without_manifest`
- `duplicate_unit`
- `bad_unit_id`
- `bad_unit_settings`
- `no_units`
- `bad_jump`
- `bad_floor`
- `bad_drop`
- `bad_drill`
- `bad_timer`
- `unknown_detail_type`
- `bad_detail_keys`
- `empty_detail_key`
- `empty_detail_glyph`
- `unknown_unit_in_group`
- `unit_in_two_groups`
- `two_extra_new_groups`
- `unit_scope_no_topics`
- `topics_unit_unknown`
- `topics_unit_scoped`
- `bad_exam_section`
- `unknown_section`
- `bad_exam`

## Not found

The source does not settle these. The files read are listed in the first section.

- An upper limit on the number of choice options. `docs/AUTHORING.md` advises 3 to 5 options as guidance; no error code in `codes.rs` rejects more.
- An upper limit on the number of gap answers or retry readings. No code in `codes.rs` or `items.rs` sets one; the keyword search in `course.schema.json` and the other files under `schema/` did not map a hit to this rule.
- An upper limit on an exam section count. `exam_too_big` in `codes.rs` is a warning, not a rejection, and no error code there sets a maximum.
- Schema-only limits. The keyword search found 70 hits in `course.schema.json`, `item.schema.json`, `exam-result.schema.json`, `topic-stats.schema.json` under `schema/`; they were counted, not mapped to rules, so any schema-only limit is not in the table.
- Parser rules. Unknown fields are rejected by serde `deny_unknown_fields` in `crates/dojo-core/src/content/`, and `docs/AUTHORING.md` says an unknown `inputMode` is a parse error. These sit outside `validate/`; their exact conditions were not mapped, so they are not in the table.
- Rules with no emit site in `validate/`. `codes.rs` lists `module_missing`, `module_key_unlisted` and `check_missing`, but no file in `validate/` emits them, so their conditions are not in the table. `codes.rs` also says modules add codes of their own; these were not read.
