---
title: Run detached and monitor it
description: Start a long-running workflow in the background, then watch it.
---

`darkf run` blocks until the workflow finishes — fine for a quick demo,
not for a workflow that runs longer than you want to keep a terminal open.
`darkf start` launches the same workflow as a detached worker that
survives the launching process exiting, and returns immediately.

```sh
bunx darkf start my-workflow "optional seed message"
```

```json
{"runId":"7e1c9b2a-...","pid":48213}
```

If the worker dies during its own startup (bad import, missing workflow
export), `start` catches that and reports failure instead of leaving a
stale "running" entry behind.

### Checking in

```sh
bunx darkf status
```

Reads the journal directly — no connection to the worker process is
needed. Exit code doubles as the answer: `0` succeeded, `1` crashed, `2`
orphaned (worker PID is gone, journal has no terminal record), `3`
running. Pass `--run <runId>` when more than one run is live.

While a node is waiting out a provider usage limit, the digest prints a
wait line — `warn: usage limit — probe 3/48, next attempt in 22m` — so
an overnight quota wall reads as a wait, not silence. The run is alive;
the exit code stays `3` ("running") until the limit lifts or the wait
budget runs out.

### Reporting

With a saved login, `darkf run`, `darkf start`, `darkf login`, and
`darkf status` start the reporting daemon in the background. Save a login
with `darkf login <address>`, where `<address>` is a trusted HTTPS URL
(HTTP is allowed only for localhost), and remove it with `darkf logout`.

`status` appends a reporting block after the local digest:

```text
login: active at https://example.test
daemon: running pid 4242
7e1c9b2a-...: reporting: waiting (3 of 5 entries)
```

A run that ended shows `<id>: reporting: complete`. With no login, the
block shows `login: none`, `daemon: not running (no login)`, and
`reporting: unknown (no login)`. When the daemon does not answer within
2 seconds, the block shows `daemon: starting` and
`reporting: unknown (starting)`. The block shows no token and keeps the
local exit code.

### Watching live

```sh
bunx darkf monitor --window 60
```

Tails the journal and prints each record as it's written — a dispatch
opening, closing, or re-entering; a heartbeat or a wait-marker as a
one-line pulse — for up to `--window` seconds (default 30) before
returning `6` ("still running") so a calling script can decide whether
to keep waiting. `--once` checks and returns immediately instead of
polling. Exit codes match `status`'s. During a usage-limit wait, the
wait line re-prints each time the probe count advances.

### After it's done

```sh
bunx darkf report
```

Prints a timeline of every dispatch (state, duration, outcome), visit
counts, any crash reasons, a token/cost summary summed from the run's
`agent-usage` records, and the workflow's diagram from the
`workflow-start` record. Useful after the fact, whether the run
succeeded or crashed.

### Before any of this

```sh
bunx darkf validate my-workflow
```

Checks that the workflow resolves, that `workflow.ts` loads and exports
`workflow`, that the state graph is sound, and that every agent state
resolves to a runner and a model and declares an `outputType` for its
handoff output. For the machine side, run `bunx darkf doctor`: the `claude` and `opencode` binaries on
`PATH`, and that you're not accidentally running from inside the darkf
checkout itself (a workflow's agent runner uses the invocation `cwd` as
its working directory — a common mistake when first wiring a workflow
against another repo).
