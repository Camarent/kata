# Exam mode: what exists, what is missing

Inventory of exam mode and exam import against the goal list. Status is BUILT or MISSING.
Symbols are named, not cited by line. Checked by name search and reads of the named symbols; not a full run.

## Goal bullets

| Goal | Status | Where (file and symbol) |
| --- | --- | --- |
| Silent capture | BUILT | extension `examModeContent.ts` (`contentExamMode`, `toggleExamMode`), `examModeQueue.ts` (`createExamModeQueue`), `content.ts` reads through `readExamQuestion`; core `api/routes/exam_mode.py` signals and session routes |
| Background analysis | BUILT | worker `handlers/exam_mode_analyse.py` (`parse_reply`, `handle_item`); core `api/routes/exam_mode_analysis.py` (lease, post, give-back routes); `exam_mode/matching.py` (`parse_analysis`, `match_analysis`) |
| Result page | BUILT | core `api/routes/exam_mode.py` result route (`POST /sessions/{session_id}/result`, score cap); extension result UI, covered by `uiExamModeResult.test.ts` |
| Concept ladder update | MISSING | Exam mode writes signals (`storage/exam_mode` `mark_signal`) and topic or concept proposals (`exam_mode/proposals.py`). No exam code moves a concept on the trainer ladder. The trainer ladder (`trainer/rungs.py`) is not called from exam mode. |
| Rule-list detection | MISSING | No symbol or text in exam code detects a rule list. `readExamQuestion` only reads radio, checkbox or listbox groups. |
| Model fallback | MISSING | No fallback path in `exam_mode_analyse.py`, `exam_mode/`, `exams/` or `examMode*.ts`. |
| File import with model parse | MISSING | Model parse step MISSING; built part is deterministic import in `exams/service.py` (`import_result`), `exams/parse.py` (JSON parse, no model). |
| Confirm screen | BUILT | backend confirm `exams/service.py` (`confirm`, `dismiss`), `api/routes/exams.py` (`confirm_exam`). The extension path is `sidepanelHandlers.ts` (`panel:confirmExamResult`) and `backgroundPanel.ts`. Screen component not read. |
| Untrusted-input caps | BUILT | `exam_mode.py`: `MAX_CHOICES`, `MAX_CHOICE_CHARS`, `MAX_PICKED_TOPICS`, `MAX_SITE_HOST_CHARS`, `max_question_chars` config, score cap. `exams/parse.py`: `MAX_CONCEPTS`, `MAX_LABEL`. `api/routes/exams.py`: `max_import_bytes` config, `concept_ids` max length. |

## C2: content script and likely_right

- `readExamQuestion` reads only the first question. It returns on the first group with at least two choices (`findGroups(doc).find(...)`). A page with more questions is read for the first one only. This is a gap for multi-question pages.
- Exam-mode proposals handle `likely_right` outcomes by skipping them. `exam_mode/proposals.py` keeps only `WEAK_OUTCOMES` (`likely_wrong`, `unsure`) when it builds proposals. `likely_right` is a valid outcome in `matching.py` (`OUTCOMES`) and produces no proposal.

## C3: test files named for built parts

Named by file-name match. Coverage was not read per file.

- Core: `tests/core/test_api_exam_mode.py`, `test_api_exam_mode_analysis.py`, `test_api_exam_mode_proposals.py`, `test_api_exam_analysis_machine.py`, `test_exam_mode_config.py`, `test_exam_mode_lane.py`, `test_exam_mode_leak.py`, `test_exam_mode_matching.py`, `test_exam_mode_proposals.py`, `test_exam_mode_schema.py`, `test_exam_mode_storage.py`, `test_api_exams.py`, `test_exam_parse.py`, `test_exam_placement.py`, `test_exam_results_store.py`, `test_quiz_exam_schema.py`
- Worker: `tests/worker/test_handler_exam_mode_analyse.py`
- Extension: `extension/tests/examMode.test.ts`, `examModeContent.test.ts`, `examModeContentGate.test.ts`, `examModeFlow.test.ts`, `examModeGate.test.ts`, `examModeLeak.test.ts`, `examModeLocalDate.test.ts`, `examModeQueue.test.ts`, `examModeReader.test.ts`, `examModeWiring.test.ts`, `backgroundExamMode.test.ts`, `coreClientExamMode.test.ts`, `uiExam.test.ts`, `uiExamModeProposals.test.ts`, `uiExamModeResult.test.ts`, `uiExamModeSwitch.test.ts`
- Browser: `tests/browser/test_exam_mode_recorder.py`, `test_panel_exam.py`, `test_shots_proto_exam_mode.py`

No test file for the MISSING items exists by name.
