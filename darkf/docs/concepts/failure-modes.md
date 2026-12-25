---
title: Failure modes
description: A mechanism failure is never confused with a workflow outcome.
---

Every node's execution goes through one lifecycle. It's used recursively
at every depth: a single leaf dispatch, a composite's currently-active
descendant, and the whole run's terminal outcome are all "a node
executing."

```ts
export type NodeStatus =
  | { phase: "pending" }
  | { phase: "running"; attempt: number; startedAt: number; lastHeartbeat: number; agentSessionId?: string;
      runner?: string; runnerKind?: AgentRunnerKind;
      agentStepCount?: number; agentIdleMs?: number;
      nudgeAttempt?: number; nudgeReason?: CrashReason["kind"];
      limitBackoff?: { probe: number; nextAttemptAt: number; waitedMs: number; detail?: string } }
  | { phase: "succeeded"; result: NodeResult }
  | { phase: "failed"; result: NodeResult }
  | { phase: "crashed"; reason: CrashReason; attempt: number };
```

`pending` carries nothing. `succeeded` and `failed` each carry one
required field, `result`. The other two phases carry more than one field
each, and not all of them are required:

| Phase | Field | Required | What it is |
|---|---|---|---|
| `running` | `attempt` | Yes | Which attempt number is in flight — `1` for the first try. |
| `running` | `startedAt` | Yes | Timestamp this attempt began. |
| `running` | `lastHeartbeat` | Yes | Timestamp of the latest heartbeat, updated every 30s. |
| `running` | `agentSessionId` | No | Only present once some earlier attempt's runner returned one. |
| `running` | `runner` | No | The runner name an agent state selected. Absent for the default runner and for script dispatches. |
| `running` | `runnerKind` | No | The resolved agent runner's `kind`. Absent when it declares none, and for script dispatches. |
| `running` | `agentStepCount` | No | Latest step count from the agent's event stream, when the runner reports progress. |
| `running` | `agentIdleMs` | No | Milliseconds since the agent's last reported progress. |
| `running` | `nudgeAttempt` | No | Set only while the engine is nudging this attempt (1..3). |
| `running` | `nudgeReason` | No | The nudgeable `CrashReason` kind that triggered this nudge. |
| `running` | `limitBackoff` | No | Present only while the engine is waiting out a provider usage limit — which probe this is, when the next one fires, the total waited so far, and the harness detail when one exists. |
| `crashed` | `reason` | Yes | A `CrashReason` — which of the thirteen shapes below. |
| `crashed` | `attempt` | Yes | Which attempt number crashed. |

A **crash** means the mechanism itself failed. It doesn't mean the
workflow reached a bad outcome on purpose.

```ts
export type CrashReason =
  | { kind: "runner-error"; error: string }
  | { kind: "usage-limit"; detail: string }
  | { kind: "timeout"; elapsedMs: number }
  | { kind: "handoff-missing" }
  | { kind: "handoff-unparseable"; parseError: string }
  | { kind: "malformed-result" }
  | { kind: "validation-failed"; message: string }
  | { kind: "no-transition"; state: string; event?: string }
  | { kind: "unresolved-target"; from: string; target: string }
  | { kind: "duplicate-id"; id: string }
  | { kind: "max-steps"; steps: number; state: string }
  | { kind: "cycle-limit"; composite: string; cycles: number }
  | { kind: "invalid-workflow"; errors: WorkflowValidationError[] };
```

Every variant's `kind` is required — it's the discriminant. The rest
of each variant's payload is required too, with one exception:

| Kind | Payload | What it means |
|---|---|---|
| `runner-error` | `error` (required) | A runner itself threw. |
| `usage-limit` | `detail` (required) | The provider's usage limit stayed exhausted until the leaf's wait budget ran out — `detail` is the provider line that matched. |
| `timeout` | `elapsedMs` (required) | The dispatch outran its `timeoutMs`. |
| `handoff-missing` | none | The dispatch succeeded without writing its handoff file. |
| `handoff-unparseable` | `parseError` (required) | The handoff file was unreadable or not valid JSON. |
| `malformed-result` | none | The reply didn't parse as a well-formed `NodeResult`. |
| `validation-failed` | `message` (required) | An agent leaf's `outputType` failed its shape check, or the state's `validate` returned a rejection string. |
| `no-transition` | `state` (required), `event` (optional) | Nothing in `on`/`next` matched the returned event — `event` is absent if the result didn't carry one either. |
| `unresolved-target` | `from` (required), `target` (required) | An edge named a state id that doesn't exist anywhere in the workflow. |
| `duplicate-id` | `id` (required) | `buildRegistry` found two states sharing an id. |
| `max-steps` | `steps` (required), `state` (required) | The engine-wide `maxSteps` backstop tripped. |
| `cycle-limit` | `composite` (required), `cycles` (required) | A composite's own `maxCycles` tripped. |
| `invalid-workflow` | `errors` (required) | `validateWorkflow` rejected the workflow before the first dispatch — the run crashes on the initial state at attempt 0, and no leaf ever runs. `errors` holds one entry per problem, each naming a state — e.g. `missing-output-type` for an agent leaf whose `outputType` is absent or has no `safeParse` function. |

`validation-failed` nudges before it retries. When a result fails one
of these checks, the engine keeps the same session alive and sends a
short corrective prompt quoting `message` — up to three times per leaf
visit, none costing a retry — and only then falls back to a fresh
attempt.

A runner that throws, times out, returns something malformed, or fails
its state's `validate` hook produces a crash. It never produces a
routed transition.

Crashes never reach the routing layer. They're never confused with a
workflow-modeled outcome, like `{ event: "rejected" }`. Both are real
answers a node can produce — only one of them means the mechanism
itself failed.

This separation is why a workflow author can model "the reviewer
rejected the change" as a normal `on: { rejected: "Write" }` edge.
"The reviewer's CLI process hung for an hour," meanwhile, surfaces as a
`timeout` crash — not a silent-looking rejection.

## How failures propagate

Three independent bounds catch three different failure shapes. Each
one escalates to the next when it doesn't apply.

**`retries`** (default 0, per leaf) bounds reattempts of *one
dispatch*. A crash consumes an attempt — `maxAttempts = retries + 1`.
Once attempts run out, the leaf's crash becomes the run's crash.

One exception: a `usage-limit` crash consumes no attempt. When a
dispatch dies on the provider's usage limit, the engine waits
(`usageLimitRetryMs`, default 30 minutes) and re-probes the same
attempt — retry count untouched — for up to `usageLimitMaxWaitMs`
(default 24 hours) per node visit. The wait also runs outside
`timeoutMs`: each re-probe starts with a fresh per-attempt budget. At
the cap the run ends in a terminal `usage-limit` crash.

A second exception: the `validation-failed` nudges above consume no
attempt either. Each nudge resumes the live session with a corrective
prompt; only when the three-nudge budget runs out does the crash fall
back to a fresh attempt — the attempt that finally counts against
`retries`.

**`maxCycles`** (per composite, opt-in) bounds a *multi-leaf loop*: two
nodes handing back and forth indefinitely, never tripping any single
dispatch's timeout or retry count. Each full pass through the composite
counts as one cycle. Exceeding it is a `cycle-limit` crash, naming the
composite.

**`maxSteps`** (engine-wide, default 1000) is the unconditional
backstop. Any run, any shape — dispatching past this many steps total
crashes with `max-steps`, naming the state it was on.

A crash never retries itself into a transition. Either a bound is
exhausted and the run ends with a terminal `crashed` status, or a
bound still has budget and the *same* leaf is dispatched again from
scratch — not resumed. The next attempt's `DispatchInfo.previousFailure`
carries what went wrong, so an agent runner can tell the model what to
fix. Two exceptions to "from scratch", both resuming session evidence
instead of replaying the full fresh prompt: the usage-limit wait's
post-wait re-dispatch sends a short continuation prompt, and a
`validation-failed` nudge sends a short corrective one quoting
`message` — so work already done is kept.

## What you observe

None of this requires watching a live process. `darkf status`,
`monitor`, and `report` all read the journal. A crash looks the same
whether you're watching live or looking at a finished run's history.

**A terminal crash.** `darkf status` exits `1` and prints `crash:
attempt=<n> reason=<CrashReason>` directly — the same tagged object
shown above, not a prose guess at what went wrong.

**A stall, not yet a crash.** A dispatch still `running`, whose
heartbeat (written every 30s by a live worker) has gone quiet for more
than 90 seconds, prints a `warn: stall suspected ...` line. This is
deliberately warn-only: darkf doesn't kill or restart anything itself,
since "gone quiet" and "about to finish" look identical from the
journal alone. Deciding what to do about it is the job of whatever is
watching — see [Plan with a task queue](../../guides/plan-with-a-task-queue/)'s
supervisor section.

**A usage-limit wait, not a crash.** When a dispatch exits non-zero
because the provider's usage limit is exhausted, the engine waits and
re-probes instead of burning a retry (see above). While it waits,
`status` and `monitor` print the same one-line warn style as a stall:

```text
warn: usage limit — probe 3/48, next attempt in 22m
```

The probe denominator assumes the defaults (24 h budget, 30 min
interval); `next attempt in` counts down to the re-probe. The run is
alive the whole time — the supervisor can kill it at any moment, and
the journal says exactly where the wait stopped. Classification is
runner-side: the opencode runner recognizes limit-shaped errors
(`usage limit`, `rate limit`, `limit exceeded`, `429`) on a non-zero
exit, and it reads the provider's `error` event that opencode prints on
stdout. Quota and throttle types (`provider.quota`, `provider.rate-limit`,
`provider.go-limit`, `provider.chatgpt-limit`,
`provider.chatgpt-workspace-limit`, `provider.budget-limit`) start the wait.
Other provider errors (`provider.auth`, `provider.no-route`,
`provider.free-limit`, `provider.model-budget-limit`) are not waited on: the
dispatch crashes as `runner-error` with the provider's message in `error`,
for example `opencode exited 1: provider.auth (401): This API key has
expired.` A script that calls an LLM itself owns its error handling.

**A thrash, not (yet) a `cycle-limit` crash.** If one state's visit
count is the run's highest and reaches 4 or more, `status` prints a
`warn:` suggesting a review/thrash loop, and points at wrapping it in a
composite with `maxCycles`. A run can still be healthy at 6 visits — a
legitimate back-and-forth. Nothing stops it short of `maxCycles` or
`maxSteps` if it isn't.

**The full history.** `darkf report` lists every crash reason that
occurred across the whole run, not just the terminal one. Useful once
retries are involved — an attempt that eventually succeeded still
crashed once on the way.
