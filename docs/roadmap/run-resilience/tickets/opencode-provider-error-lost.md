# opencode's provider error is dropped: crashes carry no reason and quota stops are not waited out

## Question

Live evidence from a consumer run (two runs, `8eff551c` and `391ba127`,
2026-12-02). A 5-hour provider quota ran out at scope 8 of 11 in a 3 h 40 min
build. The `refactor` node crashed with
`{"kind":"runner-error","error":"opencode exited 1: "}`. The error text was
empty and `worker.log` was empty. The resume crashed the same way in 2.5 s. The
supervisor found the cause only by running the model by hand:

    opencode run -m zai-coding-plan/glm-5.3-flash "say ok"
    Error: Usage limit reached for 5 hour. Your limit will reset at 2026-12-02 09:06:19

The quota cleared about 10 minutes later and nothing was lost (clean tree,
resume restarted at the right scope). A supervisor probing the provider by
hand in a 20-line shell loop is the only reason the run continued. An
unattended run would have stayed dead.

Two symptoms, one defect:

1. **The crash reason is empty.** The runner reports opencode's stderr only.
2. **A quota stop is not waited out.** `usage-limit-backoff` already waits a
   fixed interval and resumes, but it never ran.

## Root cause

With `--format json`, opencode reports a provider error as a JSON `error`
event on **stdout**. It exits 1 and writes nothing to stderr.

Captured 2026-12-02 with opencode 2.3.0:

    # opencode run -m <unknown model> --format json "say ok"        (exit 1, stderr empty)
    {"type":"error","sessionID":"ses_…","error":{"type":"provider.no-route","message":"Model unavailable: …"}}

    # opencode run -m opencode-go/qwen4-max --format json "say ok"  (exit 1, stderr empty)
    {"type":"step_start", …}
    {"type":"error","sessionID":"ses_…","error":{"type":"provider.auth","status":401,"message":"This API key has expired. …","response":{"body":"…"}}}

The runner (`darkf/src/kit/agents/opencode.ts`) handles a non-zero exit like
this:

- It builds the crash message from stderr alone, so the message is empty.
- It calls `matchUsageLimit(stderr, stdout)`, which skips every JSON line on
  purpose, so an agent-authored line can never match. The `error` event is
  JSON, so it is skipped too. No usage-limit classification happens, and the
  engine throws a plain `runner-error` instead of starting the wait.

The hand-run in the evidence printed a plain `Error: …` line because it had no
`--format json`. The plain-text matcher was built and tested against that
form, which is why the tests pass and the bug survived.

An `error` event comes from opencode, not from the agent. Agent text lives in
other event types (`text`, `tool`, `step-*`), so reading `error` events does
not reopen the false-positive hazard the JSON skip guards against.

### The quota event, from opencode's source

No live quota capture is needed: opencode's source (checkout of 2026-11-19;
`packages/core/src/session/to-session-error.ts`, `packages/ai/src/provider-error.ts`)
defines the `error.type` values. Both captures above match it, and the
Z.ai limit in the evidence is covered by name. In `provider-error.ts`, a
`Z.ai` plan limit arrives as HTTP 429, and a 429 whose text matches "usage
limit" classifies as a quota error, not a rate limit. It becomes
`provider.quota` and is not retried by opencode itself.

| `error.type` | Meaning | Wait? |
|---|---|---|
| `provider.quota` | Account cap: Z.ai plan limit, balance, plan expiry, HTTP 402 | yes |
| `provider.rate-limit` | Throttle. opencode retries it for about 84 s first, then gives up | yes |
| `provider.go-limit` | OpenCode Go 5-hour, weekly or monthly limit | yes, bounded by the 24 h cap |
| `provider.chatgpt-limit`, `provider.chatgpt-workspace-limit` | ChatGPT token-sharing limits | yes |
| `provider.budget-limit` | Workspace budget; "paused until the limit resets" | yes, same cap |
| `provider.free-limit` | Free tier used up; message says connect a provider | no |
| `provider.model-budget-limit` | Spend cap for one model; message says switch models | no |
| `provider.auth`, `provider.no-route`, others | Not a limit | no |

Every `error` event carries `type` and `message`. `status`, `response.body`
and `retryAfterMs` are optional. Re-check the table against opencode's source
when upgrading the runner's supported version.

## Fix

In `opencodeRunner`, on a non-zero exit only:

1. **Parse `error` events** from stdout: top-level `type: "error"`, reading
   `error.type`, `error.message` and `error.status`. Ignore every other event.
2. **Put the provider message in the crash.** Build the reason from stderr and
   the last `error` event, for example
   `opencode exited 1: provider.auth (401): This API key has expired. …`.
   Truncate as today.
3. **Classify a usage limit** when the `error` event's type is one of the
   waiting types in the table (`provider.quota`, `provider.rate-limit`,
   `provider.go-limit`, `provider.chatgpt-limit`,
   `provider.chatgpt-workspace-limit`, `provider.budget-limit`), or when it
   carries no known type but its message holds a marker from the existing set.
   Plain-text stderr and stdout matching stays as is. The existing backoff
   then waits and resumes unchanged, and its 24 h cap bounds the long Go limits.
4. **Do not wait on anything else.** `provider.auth`, `provider.no-route`,
   `provider.free-limit`, `provider.model-budget-limit` and unknown types stay
   `runner-error`, now with a readable message. Waiting on
   an expired key would burn hours of retries on something that never clears.
5. **Leave the wait as it is.** The reset time stays unparsed, because the
   provider prints it in its own time zone (the stamp in the evidence was
   Beijing time: the limit cleared at 02:10 CET, not 09:06). Fixed-interval
   polling is the honest response.

Tests, in `opencode.test.ts`:

- The two captured events above produce a message holding the provider's text
  and `runner-error` (no wait).
- One event per waiting type produces `usage-limit`, with the existing wait
  and resume path. `provider.free-limit` and `provider.model-budget-limit` do not.
- A non-error JSON event whose text mentions a limit still never matches.
- Plain stderr and stdout limit lines still match, as today.

Ships as a patch release. Update `CHANGELOG.md`.

## Out of scope

Decided against for this ticket, each a separate call if the need returns:

- A `paused` terminal state and a `--resume-on-quota` option. The existing
  wait covers the unattended case once detection works.
- A named `provider-quota` crash kind. `usage-limit` already is one; `status`,
  `monitor` and `report` can show its detail line.
- Sharing the probe with `docs/specs/provider-hang/spec.md` (slice 2).
- `docs/specs/failure-metadata/spec.md`, which adds structured crash fields
  more generally.
- `claudeCodeRunner`, which has no usage-limit classification at all.

## Type

bug (small; the data is already on opencode's stdout)

## Blocked by

nothing

## Status

Built in 0.8.2 (dev-loop run `cb944d27`). The wait, reset-time handling and
out-of-scope items are unchanged. Re-capture a live `provider.quota` event
when one is next seen and add it to the tests.
