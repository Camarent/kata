# Local capability audit

Results of the local capability audit (`scripts/smoke/local_audit.py`, opt-in with
`KATA_SMOKE_LOCAL=1`). One row per model and task class. The lead fills the rows after a run on
the PC and then sets `[local_capability]` in `config/kata.example.toml` from the verdicts. M26 changed the example file's `[models]`, `[provider_openai]` and `vision` keys, not `[local_capability]`. The removed `[trainer]` open-link keys in `config/kata.example.toml` do not touch it either. The `exam_analyse` class has a `[local_capability]` entry waiting for its audit verdict. The new `[oidc]`, `[learn_api]` and `[term]` sections do not touch `[local_capability]`; nor does the later `[oidc]` comment edit. The `[auth]` TTL keys that task 10 removed from `config/kata.example.toml` were not in `[local_capability]` either.

Not run yet: every row below is a placeholder.

| model | class | pass rate | seconds | memory | notes | verdict |
|---|---|---|---|---|---|---|
| Strata | (per class) | - | - | - | placeholder, not measured | - |

Note (2026-11-30): the `[learn_api]` keys of `config/kata.example.toml` and `deploy/kata.host.toml` changed (path templates, bundle caps); line numbers of that file quoted in this document are from the run date, so look keys up by name. Since then the `[learn_api]` scopes, audience and resource default to empty, and `open_url_template` is `https://learn.invalid/courses/{learn_course_id}/`. The new `[oidc] audiences` list is empty in both files.