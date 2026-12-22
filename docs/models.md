# Models: tiers, chains and fallback

A model call names a task class. `[model_chains]` maps each task class to its tiers, and `[model_tiers]` defines each tier. Both live in the config; no code change is needed to add a tier. The settings and env names are in [docs/configuration.md](configuration.md), section "Model routing: tiers, chains and deadlines".

## Tier table (default config)

| Tier | Engine | Model | Deadline | Chains that use it |
|---|---|---|---|---|
| `kata-l` | local | the client's own model | 45 s | `tag`, `summary`, `batch`, `scan_classify`, `scan_match`, `quiz_generate`, `explain`, `generate_course` (first), `study_quick` |
| `kata-m` | local | the client's own model | 90 s | `scan_extract`, `exam_analyse` (first), `tutor` |
| `low` | cloud | `claude-haiku-5-5` | 60 s | last tier of the `kata-l` chains |
| `mid` | cloud | `claude-sonnet-5-5` | 90 s | last tier of the `kata-m` chains |

## Adding a tier or a local tier such as kata-b

1. Add an entry to `[model_tiers]`: `kata-b = { engine = "local", model = "", deadline_seconds = 60, soft_limit_tokens = 0, soft_limit_calls = 0 }`. The name is lowercase letters, digits and `-`, at most 40 characters. The env name is `KATA_MODEL_TIERS_KATA-B`.
2. Put the name in the chains that should use it in `[model_chains]`, before the cloud tier.
3. Check the chain: local tiers come first, the last tier is cloud, and the deadlines of the chain add to no more than 195 s.

A new cloud tier follows the same steps with `engine = "cloud"` and a named `model`. A table that breaks a rule is refused: the core leases the call without a route, and the worker's router build raises `RoutingError`.

## Fallback rules

- A chain's tiers run in order. A failed call moves to the next tier.
- `local_enabled = false` drops every local tier, so a chain runs its cloud tier alone.
- A cloud call that fails with 429 or 5xx is retried once after `cloud_retry_backoff_seconds`.
- Each deadline is per call. The chain's deadlines add to no more than the answer budget.
- The result reason comes from the tiers that ran: no tier ran gives `no_engine`; one tier ran gives its own reason; two or more tried and all failed give `all_failed`. The tiers tried are stored with the job as `attempts`.
- Cloud usage over a `soft_limit_tokens` or `soft_limit_calls` value is reported as a warning in deep health (`cloud_usage`). A limit of 0 means no limit.

## Reason codes

The codes a worker may report for a failed relay call are the members of `FailureReason`:

`model_error`, `timeout`, `refused`, `no_key`, `auth`, `model_rejected`, `no_engine`, `secret_blocked`, `local_unreachable`, `local_timeout`, `local_busy`, `cloud_error`, `all_failed`.

For a local call: a refused connection gives `local_unreachable`, a deadline abort gives `local_timeout`, and a busy local server (HTTP 503) gives `local_busy`.
