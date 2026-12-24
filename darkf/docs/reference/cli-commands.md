---
title: CLI commands
description: Every darkf subcommand, its arguments, and its exit codes.
---

All commands take a workflow reference as their directory argument: a
filesystem path, or a bare name resolved against
`<cwd>/darkf/<name>` first, then `<darkf>/workflows/<name>`.

`darkf/` (no dot) is where your own workflow config lives — commit it.
`.darkf/` (dot-prefixed) is a different directory entirely: darkf's own
runtime/run-storage, gitignore it wholesale. It sits at the main repository
root next to `.git`, even when darkf runs from a linked worktree.

`darkf run` is the only way to run a workflow. A word that is not a command,
as in `darkf my-workflow`, prints an error that names `darkf run my-workflow`
and exits `2`. An option that starts with `-` and that darkf does not know
also exits `2`.

### `darkf help [command]`

`darkf --help`, `darkf -h`, and `darkf help` list every command with one line
of purpose. `darkf help <command>` and `darkf <command> --help` print the
usage of one command and do not run it. Help runs offline and writes no state.
Exits `0`. `darkf help <name>` for a name that is not a command exits `1`.

### `darkf render <dir>`

Prints the workflow's mermaid `stateDiagram-v2` to stdout. Never executes
anything.

### `darkf run <dir> [message]`

Runs the workflow in-process, blocking until it finishes. Agent states
dispatch to the module's `agentRunner` export, or to the `agentRunners`
entry their `runner` field names. `start` does the same. `message`
overrides the workflow module's own `input` export, becoming
`{ output: { message } }` for the first dispatch. Prints each dispatch's
event, the final status, and the journal path. When a login exists, it
also starts the reporting daemon in a detached process.

### `darkf start <dir> [message]`

Launches the workflow as a detached worker (survives the launching
process exiting) and returns immediately. Prints `{"runId", "pid"}` as
JSON. Exits `1` if the worker dies during its own startup. When a login
exists, it also starts the reporting daemon in a detached process.

### `darkf status [--run <runId>]`

Reads the journal for the given run and prints a digest: current node,
visit counts, any crash reason, elapsed/runtime. While a node is
waiting out a provider usage limit, the digest also carries a
`warn: usage limit — probe N/48, next attempt in Xm` line. Without
`--run`, resolves to whichever run is currently cached as `running` —
once a run has finished, pass its id explicitly (exit `7`, "nothing to
monitor", names the most recent finished run as a hint if omitted).

`status` then prints a reporting block. A login shows as
`login: active at <address>`, or `login: none` when no login exists.
The daemon line is `daemon: running pid <pid>`, `daemon: starting`, or
`daemon: not running (<reason>)`. Each known run gets one line:
`<id>: reporting: not started`,
`<id>: reporting: waiting (<acked> of <total> entries)`,
`<id>: reporting: complete`, or
`<id>: reporting: stopped (<reason>)`. When the daemon gives no reply,
the block prints one line instead: `reporting: unknown (<reason>)`.

With a login, `status` starts the daemon and waits at most 2 seconds for
the reply. Other commands never wait on reporting. With no login, it
starts nothing and prints `login: none`,
`daemon: not running (no login)`, and `reporting: unknown (no login)`.
The block adds to the local output, keeps the exit code unchanged, and
shows no token. A login exists when the stored login file is present or
when both `DARKF_BACKPLANE_ADDRESS` and `DARKF_BACKPLANE_TOKEN` are set
in the environment.

The CLI runs the latest `darkf-daemon` from the login address's `/npm`
registry. The daemon owns compatibility checks and reports its own issues.

| Exit code | Meaning |
|---|---|
| `0` | succeeded |
| `1` | crashed |
| `2` | orphaned — worker PID gone, journal has no terminal record |
| `3` | running |
| `4` | no such run for the given `--run` |
| `5` | ambiguous — multiple runs cached as running; pass `--run` |
| `7` | nothing to monitor |

### `darkf login <address>`

Saves a backplane login for the daemon. The address must be a trusted
HTTPS URL; HTTP is allowed only for localhost. Credentials, query strings,
and fragments are rejected, and trailing slashes are removed. `darkf login`
without a stored login needs the address argument. An invalid address
prints an error and exits `2`.

A valid login forwards to `darkf-daemon@latest` from the address's `/npm`
registry. After a successful login, it starts the daemon in the background.
If the daemon call fails, it prints the daemon's error and returns its exit
code.

### `darkf logout`

Forwards to `darkf-daemon logout`, which removes the backplane login and
stops the daemon on its next control tick. If the daemon call fails,
prints the daemon's error and returns its exit code.

### `darkf monitor [--run <runId>] [--window <seconds>] [--once]`

Tails the journal, printing each new lifecycle record as it's written
(dispatches opening, closing, and re-entering), until the
run finishes, `--window` elapses (default 30s), or `--once` is set. While
a node waits out a provider usage limit, the wait line re-prints each
time the probe count advances.
Returns `6` ("still running") if the window elapses or `--once` is passed
without the run finishing; otherwise the same exit codes as `status`.

### `darkf report [--run <runId>]`

Prints a full dispatch timeline (state, duration, outcome per step, and
for an agent dispatch `runner=<name>` and `kind=<runnerKind>`), visit
counts, crash reasons, a token/cost summary summed from the run's
`agent-usage` records (no usage file — see
[Journal](../../concepts/journal/)), and the workflow's diagram, drawn
from the `WorkflowShape` the run's own journal carries — no
`workflow.ts` needed. `runner=` is absent for the default runner, and
`kind=` for a runner that declares no `kind`. Works on any resolvable
run, finished or not — but,
like `status`, needs `--run <runId>` once that run is no longer cached as
`running`.

### `darkf doctor`

Environment checks, no target argument: the `claude`/`opencode` binaries
are on `PATH`, the current working directory isn't inside the darkf
checkout itself, and it's inside a git repo (every run's artifacts live
under `.darkf/` at the main repository root — this catches running from
somewhere that isn't actually a project). Also reports the
state of the bundled `darkf-*` skills for every known harness (claude,
opencode, codex, gemini, cursor): `ok`, `missing`, or `differs` for a
present harness, `harness not present` for an absent one. Writes
nothing — fixing skill drift is always `darkf setup`. Exits `0` if every
check passes, `1` otherwise.

### `darkf validate <ref>`

Workflow checks, no environment: the workflow resolves, `workflow.ts`
loads, it exports `workflow`, every `agentRunner` or `agentRunners` entry
it exports has a `run` function (the `agent runners` check), and the state
graph structure validates. Structure includes, for each agent state:

- its `runner` is a key of `agentRunners`
- without a `runner`, the module exports `agentRunner`
- its effective `agent` bag has a non-empty string `model`
- it declares a usable `outputType` — an object with a `safeParse`
  method — naming the schema of its handoff output (`missing-output-type`)

A runner can also report models it does not recognize, as `warn agent models`
lines. Warnings never change the exit code. `opencodeRunner` compares against
`opencode models`; `claudeCodeRunner` only checks that the id is an alias or
starts with `claude-`.

See [Pick an agent runner](../../guides/pick-an-agent-runner/). Exits `0`
if every check passes, `1` otherwise.

### `darkf setup`

Installs the bundled `darkf-*` skills (`darkf-usage`,
`darkf-writing-workflows`) into every detected skill host's skills dir
(claude, opencode, codex, gemini, cursor — detected by its skills dir
existing or its binary being on `PATH`, creating the dir when needed).
Writes only inside the `darkf-*` namespace: a missing copy is installed,
a stale one is replaced, so the installed dir always mirrors what the
package ships — local edits to a `darkf-*` skill do not survive a setup.
Foreign skill dirs are never touched. Re-running a converged setup is a
no-op. Takes no flags. Exits `0` on success, `1` if a copy failed.

### `darkf workflows`

Lists every workflow darkf can resolve by bare name, from both
`<cwd>/darkf/` and the darkf package's own `workflows/`,
tagged `workspace` or `built-in`.

### `darkf changelog`

Prints the newest section of the installed release's changelog. The update
notice points here. A missing changelog prints one line and does not fail.
