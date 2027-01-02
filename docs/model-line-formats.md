# Model line formats

Most model tasks reply in tagged lines, not JSON. The model writes one `TAG: body` line per item. The worker reads the lines with the helpers in `worker/kata_worker/reply_lines.py` (`tagged_lines`, `split_fields`, `require_fields`, `single_value`, `optional_text`, `strip_label`) and posts the parsed values as the job output or the exam ticket report. The core never sees the lines, except the study job, which parses its own line replies (see [study](modules/core.md)).

## Shared rules

- A tagged line is `TAG: body`. The tag is the text before the first colon, the body the text after it, both stripped. Blank lines, code fences and lines without a colon are skipped.
- A line with a known tag and a bad body is malformed. The parser drops it and counts it in one log line that holds no reply text.
- Fields in a body are separated by `|`. Each field is stripped. An empty field makes a required-field line malformed.
- The tag, scan classify, scan extract, source read and course jobs ask through `ask_lines` (`worker/kata_worker/model_retry.py`). When the reply is empty or the parser finds no usable line, the worker asks once more with `LINE_RETRY_HINT` added to the system prompt. It makes `[worker] model_attempts` calls at most. After the last failed attempt the job fails with `parse_error` and the short message `reply has the wrong shape` (or `model reply is empty`). No reply text goes into the failure.
- The quiz job and the exam items (analyse, page, import) make one model call and do not retry. A failed exam item gives its ticket back to the core.
- Where a job uses `ask_lines` with a shrink, a retry sends fewer blocks. The blocks cut off by a retry get one more request, so none is lost.

## Per task

### tag (`tag`)

- Reply: `TAG: <category> | <topic>`, one line. The first well-formed TAG line counts.
- Parser: `tag_fields` in `worker/kata_worker/model.py`. It raises `ModelError` when no well-formed TAG line is left, so the retry runs.
- Dropped: other lines and malformed TAG lines.
- Job fails when: no well-formed TAG line after the retries (`parse_error`), or the route fails.
- Output: `category` and `topic` posted through `client.report`.

### scan classify (`scan.classify`, `handle` in `scan_classify.py`)

- Reply: `CLASS: <area> | <topic>` once, then `CANDIDATE: <area> | <topic>` for each candidate. For a page sent as chunks, one `PICKS: <id>, <id>` line follows.
- Parser: `parse_classification` takes the first well-formed CLASS line. `parse_picks` reads the ids of the first PICKS line.
- Dropped: a malformed CANDIDATE line, counted in a log line. A PICKS token that is not an integer. A pick that is a boolean, is not a chunk id of the page, or repeats an earlier pick.
- If no valid pick is left, every chunk id of the page is the answer.
- Job fails when: no well-formed CLASS line after the retries (`parse_error`), or the route fails.
- Built output: `{"area", "topic", "candidates": [{"area", "topic"}]}`. For a chunked page it also holds `picks` (the chunk ids that teach) and `unseen` (the chunk ids cut from the request, which the classifier did not see).

### scan extract (`scan.extract`, `handle` in `scan_extract.py`)

- Reply: `BLOCK: <block id>` for each block, then `CONCEPT: <word> | <name> | <one sentence>` for each concept of that block. Optional fields after the sentence: `candidate: <name>` (repeatable), `same_as: <known name>` and `confidence: <0 to 1>`.
- Parser: `parse_extraction`. A repeated BLOCK id goes on with the same block. Blocks keep the order of their first BLOCK line.
- Dropped: a CONCEPT line before any valid BLOCK line or with too few fields, and a BLOCK line whose id is not an integer. Each is counted in one log line.
- Job fails when: no valid BLOCK line after the retries (`parse_error`), or one request fails. A block too long for one request on its own fails the job, as the request size cap does.
- On a retry the blocks are cut to the first half. The cut blocks go in a further request, and the blocks are joined back in input order.
- Built output: `{"blocks": [{"id", "concepts": [...]}], "engine"}`.

### source read (`track.source_read`, `handle` in `handlers/source_read.py`)

- Reply: `CONCEPT: <area> | <topic> | <name>` for each concept, or the single line `NONE` when the text teaches no concept. The system prompt asks for this shape.
- Parser: `parse_concepts`. Area and topic may be empty. A CONCEPT line with a wrong field count is dropped and counted. A CONCEPT line with a blank name is dropped and the rest kept.
- Job fails when: the reply has neither a usable CONCEPT line nor the NONE line after the retries, with `parse_error`. A reply whose CONCEPT lines are all dropped, by a wrong field count or a blank name, and has no NONE line is retried the same way. A failed piece fails the whole job.
- Built output: `{"concepts": [{"area", "topic", "name"}]}`, joined from all pieces, de-duplicated by the triple and cut to 200. The core output hook checks the length and control characters of each field.
- See [source read](source-read.md).

### quiz generate (`quiz.generate`, `handle` in `quiz.py`)

- Reply: one block per question: `Q: <question>`, then 3 or 4 choice lines in any order, `CHOICE: <wrong choice>` or `RIGHT: <the one right choice>`, then `QUOTE: <text copied verbatim>`.
- The worker makes one route call, with no line retry. It converts the reply with `lines_to_quiz_json` and posts `{"raw": <json text>}`.
- Dropped: a block with a malformed line, with a choice count outside 3 to 4, without exactly one RIGHT line, or without a QUOTE line. The drop is counted in one log line.
- A reply with no `Q:` line is posted unchanged. The core then reads it as the strict JSON shape (`parse_questions`).
- Built JSON: `{"questions": [{"question", "choices", "answer_index", "quote"}]}`. `answer_index` is the position of the RIGHT choice in `choices`.
- Job fails when: the route or the prompt read fails (the reason code of the failure).

### course generate (`course.generate`, `handle` in `course.py`)

- Reply: `ITEM: <concept id> | <prompt> | <answer>`, one line per item. The concept id is a decimal number from the request.
- Request: the job payload `{"course_id", "concepts": [{"id", "label", "start_rung", "description"}]}`. `description` is the concept's definition, cut to 200 characters, and is left out when the concept has none. It says which sense of the label is meant.
- Parser: `parse_drafts`.
- A pipe inside a prompt or answer must have no spaces around it. A line with a spaced pipe there has a wrong field count, so it is dropped; an unspaced pipe (`a|b`) stays in its field.
- Dropped: a line with a non-integer concept id, a wrong field count or an empty field. Counted in one log line.
- Job fails when: no usable ITEM line after the retries (`parse_error`), or the route fails. A reply with no other usable ITEM line is retried and then fails with `parse_error`.
- Built output: `{"items": [{"concept_id", "prompt", "answer"}]}`. The core output hook checks that each concept id belongs to the job, and the text lengths.

### course lesson (`course.lesson`, `handle` in `course_lesson.py`)

- Reply: tagged lines, one item per line, no code fence:
  - `EXPLAIN: <explanation>` and `EXAMPLE: <example>`: a long field. Lines after it, blank ones too, belong to it until the next known tag.
  - `QUOTE: <source id> | <words copied from that source>`: the source id is a decimal number from the request.
  - `PRACTICE: <prompt> | <right answer> | <wrong answer> | ...`, `GAP: <sentence with ___> | <answer>` and `CARD: <prompt> | <back>`: one practice item per line.
  - `CHECK: <concept id> | <question> | <right answer> | <wrong answer> | ...`: the concept id is a decimal number from the request.
- Request: the job payload `{course_title, lesson_title, concepts: [{id, label, state, description}], sources: [{id, label, text}]}`.
- Parser: `parse_lesson`. It keeps the first `EXPLAIN` and the first `EXAMPLE` line, every `QUOTE` line, and every `PRACTICE`, `GAP`, `CARD` and `CHECK` line. The reply needs an `EXPLAIN`, an `EXAMPLE`, one practice item and a `CHECK` line, or it is asked again.
- A pipe inside a field must have no spaces around it, as for `course generate`. A line with a bad field count, an empty field or a non-number id is dropped and counted in one log line.
- Output: `{explanation, example, quotes, practice, check}`. `quotes` is a list of `{source_id, text}`, `practice` a list of `{type, prompt, choices | answers | back, answer_index}` items (`type` `choice`, `gap` or `card`) and `check` a list of `{concept_id, question, choices, answer_index}` questions; ids stay the decimal strings of the request. This is the shape core's `check_lesson` reads.

### exam analyse (`exam_mode_analyse.py`, one ticket per question)

- The user message is JSON: `question`, `choices` and `picked` (the picked index, or null).
- Reply: `TOPIC: <text or null>`, then one `CONCEPT: <text>` line per idea, then `OUTCOME: <likely_right, likely_wrong or unsure>`.
- Parser: `parse_reply`. A missing TOPIC line or `null` gives a null topic. An empty CONCEPT line is dropped. The first non-empty OUTCOME line gives the outcome, in lower case.
- The ticket is given back when there is no non-empty OUTCOME line, or when the route fails.
- Reported: `topic`, `concepts` and `outcome` on the ticket.

### exam page (`exam_mode_extract.py`, one ticket per page)

- Reply: `Q: <question>` for each question in order, then `CHOICE: <text>` or `PICKED: <text>` for each choice, the student's pick marked as `PICKED`. A page with no question: `NONE`.
- Parser: `parse_page_reply`. A question with no text, with an empty choice or with two PICKED lines is dropped and counted in one log line.
- The ticket is given back when the reply has neither a Q line nor the NONE line, or when the route fails.
- Reported: `[{"question", "choices", "picked"}]`, where `picked` is the position of the PICKED choice, or null. A NONE reply reports an empty list.

### exam import (`exam_mode_import.py`, one ticket per file)

- The file text is untrusted data. Reply: the first line `TITLE: <text or null>`, then for each question `Q: <question>`, one `CHOICE: <text>` line per choice, and one `ANSWER: <text of the marked choice>` line, or `ANSWER: null` when the file marks none.
- Parser: `parse_import_reply`. A question with no text, with an empty choice, or with other than one ANSWER line is dropped and counted in one log line. A stray CHOICE or ANSWER line before any Q line is counted and dropped.
- Relaxed answer rule: a question whose file marks no answer is kept. Its `answer` is the empty text and `correct` is false.
- The ticket is given back when no complete question is left, or when the route fails.
- Reported: `{"title", "questions": [{"question", "choices", "answer", "correct"}]}`.

### tutor reply (`study.ask`, purpose `assistant`)

- Reply: `REPLY|<gap, answer, page or general knowledge, quoted page line>` once, then optionally `CHECK|<concept number>|<check question>`. The concept numbers are the labels in the prompt's data block.
- Field counts: `LINE_FIELDS` in `core/kata_core/study/prompts.py` (`ASSISTANT`: REPLY and CHECK).
- Stored: the first REPLY line is one kata turn of the conversation, linked to the ask. No REPLY line stores nothing. The first CHECK line whose label the ask lists and whose question is not blank stores one `tutor_check` turn on that concept, after the reply turn.

### check grade (`study.ask`, purpose `check_grade`)

- Reply: `GRADE|<correct, partial or wrong>|<short reason>`.
- Prompt: the check question, the tutor reply of the same ask as reference, and the learner answer.
- Applied: the first GRADE line with a known verdict is recorded on the check concept through `record_answer` (evidence kind of the study quiz answer, basis `quiz`), and one kata turn linked to the grade ask states the verdict and reason. A reply with no GRADE line, or with an unlisted verdict, writes nothing.

## Where the parsers live

- `worker/kata_worker/reply_lines.py`: the line helpers.
- `worker/kata_worker/model_retry.py`: `ask_lines`, `AskResult`, the retry messages.
- `worker/kata_worker/model.py`: `tag_fields`.
- `worker/kata_worker/handlers/`: `scan_classify.py`, `scan_extract.py`, `source_read.py`, `quiz.py`, `course.py`, `exam_mode_analyse.py`, `exam_mode_extract.py`, `exam_mode_import.py`.
- `worker/kata_worker/scan_lines.py`: the row parsers of the scan extract line format, described in [scan line format](scan-line-format.md).
