---
status: approved
---

# Daemon hook Design Document

## Need

`darkf status` shows only the local run state. Nothing starts the daemon, and no reporting state reaches the user (REQ-1, REQ-4). The `darkf-daemon` package is private, so the CLI half needs a mock daemon process to build and test the hook (REQ-5). The users are people who run workflows with `darkf run`, `darkf start`, `darkf login`, and `darkf status`.

## Success Criteria

- With a login, `darkf run`, `darkf start`, `darkf login`, and `darkf status` spawn the daemon detached and leave its process group (REQ-1).
- The second `darkf status` shows `daemon: running pid <pid>` with the pid of that daemon (REQ-1).
- The spawn carries `--root <project root>` and names the newest known `1.x` version from the version cache. It never names `@latest` (REQ-2).
- One `darkf status` leaves one daemon process, and its pid matches the pid in the block (REQ-2).
- With the daemon stopped, `darkf status` adds at most 2 seconds and prints `reporting: unknown (starting)` (REQ-3, NFR-1).
- `darkf status` prints the block with a login line, a daemon line, and one line for each run. A run that ended shows `<id>: reporting: complete`. A project with no login shows `login: none` (REQ-4).
- The block adds to the output. It keeps the local output and the exit code the same (REQ-4).
- The block shows no token (REQ-4).
- The test suite passes offline against a mock daemon process and loads no `darkf-daemon` package from the network (REQ-5).

## Non-Functional Requirements

| NFR ID | Requirement Summary | Design Response | Verification Approach |
|---|---|---|---|
| NFR-1 | The status query shall end within 2 seconds, so `darkf status` adds at most 2 seconds when the daemon does not answer. | The status client sets a 2000 ms limit on the socket request and returns the `starting` reason when it expires. The other commands never send a status query. | A CLI test uses a mock daemon that never answers. The test asserts `reporting: unknown (starting)` and a total added time below 2.5 seconds. |

## Components and Composition

| Component | Phrase | In | Out |
|---|---|---|---|
| Daemon start helper | Spawns the daemon detached, once for each host command (REQ-1, REQ-2) | project root, spawn function | a `StartResult` |
| Login source | Tells whether a login exists and gives its address (REQ-1, REQ-4) | stored login, environment | a `LoginState` |
| Version step | Gives the newest known `1.x` from the cache, and refreshes it in the background (REQ-2) | cache file, registry answer, clock | one version string |
| Status client | Sends one status query on the daemon socket (REQ-3) | socket path, run ids, clock | a `StatusReply`, or the `starting` reason |
| Block renderer | Turns the login state, the start result, and the reply into lines (REQ-4) | `LoginState`, `StartResult`, `StatusReply` | the block text |
| Host command hooks | Call the helper from `darkf run`, `darkf start`, `darkf login`, and `darkf status`. Forward `login` and `logout` to the daemon (REQ-1) | command name | none |
| Mock daemon | Binds a socket and answers `status` in the line protocol of `tracking` (REQ-5) | request line | reply line |

Connections:

- A host command hook asks the login source. With a login, it passes the project root to the start helper.
- `darkf status` then reads the run ids from `listEntries`. It passes the run ids to the status client. It passes the login state, the start result, and the client output to the block renderer.
- The mock daemon replaces the production daemon on the socket in tests. The spawn function that the test gives starts the mock.

```mermaid
flowchart TD
    subgraph cli["module darkf-cli (darkf/src/cli)"]
        subgraph cli_in["adapter.inbound"]
            HOOK["Host command hooks: runCmd, startCmd, statusCmd (new hooks)"]
            LOGINOUT["darkf login and logout hooks (new)"]
            LOCAL["Local status output: resolveRun, classifyTerminal, printDigest (existing)"]
        end
        subgraph cli_svc["domain.service"]
            HELP["Daemon start helper (new)"]
            LOGSRC["Login source (new)"]
            VER["Version step (new)"]
            CLIENT["Status client (new)"]
            BLOCK["Block renderer (new)"]
        end
        subgraph cli_out["adapter.outbound"]
            WRITE["writeJsonState (existing)"]
            SPAWN["Detached Bun.spawn with unref (new use)"]
            REGFETCH["Package registry fetch (new use)"]
        end
        subgraph cli_model["domain.model"]
            TYPES["DaemonReason, StartResult, RunReporting, StatusReply, VersionCache, LoginState (new)"]
            UPD["UpdateDeps (existing)"]
        end
    end
    subgraph kit["module darkf-kit (darkf/src/kit)"]
        PROOT["projectRoot (existing)"]
        LIST["listEntries (existing)"]
    end
    subgraph daemon["module darkf-daemon (outside this repo)"]
        BIN["darkf-daemon binary: login, logout (new use)"]
        LOCK["daemon lock (tracking)"]
        SOCK["status socket and line protocol (tracking)"]
        LOGINFILE["stored login login.json (backplane-connection)"]
    end
    subgraph files["user state and project storage"]
        CACHE["daemon-version.json (new)"]
        REGENT["registry/runId.json (existing)"]
        UPDATEPATH["updateStateFile path rule (existing)"]
    end
    subgraph test["module test"]
        MOCK["Mock daemon process (new, test only)"]
    end
    HOOK -->|"command name"| HELP
    LOGINOUT -->|"login and logout command"| BIN
    LOGINOUT -->|"command name"| HELP
    HELP -->|"login question"| LOGSRC
    LOGSRC -->|"reads existence and address"| LOGINFILE
    LOGSRC -->|"login state"| BLOCK
    HELP -->|"version question"| VER
    VER -->|"reads version and date"| CACHE
    VER -->|"writes version and date"| WRITE
    WRITE -->|"JSON"| CACHE
    UPDATEPATH -->|"state path rule"| CACHE
    VER -->|"refresh once a day"| REGFETCH
    REGFETCH -->|"newest 1.x"| WRITE
    HELP -->|"project root"| PROOT
    HELP -->|"detached argv with root and version"| SPAWN
    SPAWN -->|"starts"| BIN
    BIN -->|"takes"| LOCK
    HOOK -->|"run ids"| LIST
    LIST -->|"reads"| REGENT
    HOOK -->|"run ids"| CLIENT
    CLIENT -->|"status request line"| SOCK
    SOCK -->|"status reply line"| CLIENT
    CLIENT -->|"StatusReply"| BLOCK
    HELP -->|"StartResult"| BLOCK
    BLOCK -->|"block lines"| HOOK
    HOOK -->|"keeps local output and exit code"| LOCAL
    MOCK -.->|"replaces in tests"| SOCK
    UPD -->|"dependency shape"| HELP
    TYPES -->|"types"| HELP
    TYPES -->|"types"| CLIENT
    TYPES -->|"types"| BLOCK
```

## Domain Types

### darkf-cli owns

`darkf-cli` owns every type below. Only the daemon start helper, the version step, the status client, and the block renderer read them. No other module reads them.

```ts
type DaemonReason = "no login" | "starting" | "spawn failed" | "no socket" | "bad reply"; // new
type StartResult =
  | { kind: "started" }
  | { kind: "skipped"; reason: "no login" }
  | { kind: "failed"; reason: "spawn failed" }; // new
type RunReporting =
  | { id: string; state: "not started" }
  | { id: string; state: "waiting"; acked: number; total: number }
  | { id: string; state: "complete" }
  | { id: string; state: "stopped"; reason: string }; // new
type StatusReply =
  | { kind: "reply"; pid: number; runs: RunReporting[] }
  | { kind: "none"; reason: DaemonReason }; // new
type VersionCache = { version: string; checkedAt: number }; // new
type LoginState =
  | { kind: "none" }
  | { kind: "active"; address: string }; // new
```

- **DaemonReason.** These values are the full list. No other reason text reaches the block (REQ-1, REQ-3, REQ-4).
- **StartResult.** `started` means the spawn call made a child. `skipped` means no login exists. `failed` means the spawn call failed at once (REQ-1).
- **RunReporting.** The state names and the counts come from the `tracking` reply. The CLI computes none of them (REQ-4).
- **StatusReply.** The status client maps a reply it cannot read, an error field, and an unknown protocol version to `bad reply`. It maps a missing socket to `starting`. It maps no answer within 2 seconds to `starting` (REQ-3, NFR-1).
- **VersionCache.** `version` holds one exact `1.x` version. `checkedAt` holds the time of the last check in milliseconds (REQ-2).
- **LoginState.** `none` means no login exists. `active` holds the address for the login line (REQ-1, REQ-4).
- The block renderer derives the daemon state from `StatusReply` and `StartResult`. No row stores that state (REQ-4).

## Storage

### Version cache

- One file: `daemon-version.json` in the state folder of darkf. The path follows the rule of `updateStateFile` in `darkf/src/cli/index.ts`: `$XDG_STATE_HOME/darkf`, or `$HOME/.local/state/darkf` when the variable has no value. `writeJsonState` in `darkf/src/cli/state-file.ts` writes the file (REQ-2).
- The file is a plain JSON record of `VersionCache`. It needs no migration.
- A file with a damaged shape or a version that is not `1.x` reads as no cache (REQ-2).

#### Field Classification

| Field | Authored (stored) | Derived (recomputed) | Storage location |
|---|---|---|---|
| `version` | yes | no | `daemon-version.json.version` |
| `checkedAt` | yes | no | `daemon-version.json.checkedAt` |

### Data Lifecycle

No delete path — lifecycle N/A.

This feature stores no other data of its own. The CLI already stores registry entries and update state. It reads the login store of `backplane-connection` and the registry entries of the project. It reads no daemon file (REQ-4).

## Core Logic

### Start rule

`darkf-cli` owns the start rule. The daemon start helper selects whether to spawn. It runs once for each host command (REQ-1).

**Steps:**
1. Ask the login source. A login exists when a stored login exists. It also exists when the environment holds both an address and a token (REQ-1, D-5, D-6).
2. With no login, return `{ kind: "skipped", reason: "no login" }`. Spawn nothing (REQ-1, D-5).
3. Read the project root with `projectRoot()` from `darkf/src/kit/registry.ts` (REQ-1).
4. Read the version through the version step with the version rule (REQ-2).
5. Spawn `bun x darkf-daemon@<version> --root <root>` with an argument list. Use `detached: true`, `stdio: ["ignore", "ignore", "ignore"]`, and `unref()`. The new process group keeps the daemon running. It runs after the command ends, after Ctrl-C, and after the terminal closes (REQ-1, D-15).
6. If the spawn call fails at once, return `{ kind: "failed", reason: "spawn failed" }` (REQ-1).

The helper never checks for a running daemon. It never compares versions and never stops a daemon. The daemon lock stops a duplicate (D-2, D-11, NG-7).

The hooks call the helper as follows:

- `runCmd` and `startCmd` call the helper after their registry entry exists. A failure never changes their output or exit code (REQ-1, D-8).
- `darkf login` passes to `darkf-daemon login`. After a successful save, it calls the helper (REQ-1, D-6).
- `darkf logout` passes to `darkf-daemon logout`. The daemon ends on its next control tick. The CLI sends no socket request of its own for `login` or `logout` (REQ-1).
- `darkf status` calls the helper before its status query. It does not wait for daemon readiness (REQ-3, D-9).

When the forwarded `darkf-daemon login` or `darkf-daemon logout` call fails, the command prints the daemon error and returns the exit code of the daemon call (REQ-1).

### Version rule

`darkf-cli` owns the version rule. The version step reads the cache and does not wait on the network (REQ-2, NFR-1).

**Steps:**
1. Read `VersionCache` from `daemon-version.json`. No network call runs in the command (REQ-2).
2. Accept `version` only when it is a `1.x` version. With no accepted version, use `1` as the package range (REQ-2).
3. If `checkedAt` is less than one day old, return the accepted version.
4. Otherwise write `checkedAt` as now, so that one refresh a day runs, and spawn the refresh detached. Do not wait for it (REQ-2).
5. The refresh asks the package registry for the newest `1.x` version that accepts the running darkf version. It writes the answer and the check time with `writeJsonState`. When the registry does not answer, the cache keeps the earlier version (REQ-2).

The spawn names the exact accepted `1.x` version, or `@1` when the cache holds no accepted version. The helper never assembles the string `@latest` (REQ-2).

### Status rule

`darkf-cli` owns the status rule. `_built/detached-run-monitor` owns the local output. `statusCmd` keeps its local output and exit code as `_built/detached-run-monitor` defines them (REQ-4, D-8, D-12).

**Steps:**
1. `darkf status` keeps its local output and exit code. Save the exit code. This holds on every path, including `none`, `noSuchRun`, and `ambiguous` (REQ-4, D-12).
2. Ask the login source. With no login, print `login: none`, `daemon: not running (no login)`, and `reporting: unknown (no login)`. Send no query (REQ-4, D-5).
3. With a login, call the daemon start helper (REQ-1, REQ-3).
4. Read the project run ids (REQ-4).
5. If the start result is `failed`, send no status query. Otherwise, send one status request with `op: "status"` and the run ids, as `tracking` defines. Wait at most 2000 ms for the reply (REQ-3, NFR-1, D-13).
6. Print the block. Return the saved exit code (REQ-4, D-8).

The socket path comes from the XDG state folder, as `tracking` defines. The CLI reads no daemon file (REQ-4, D-7).

### Block rule

`darkf-cli` owns the block rule. The block renderer owns the block text (REQ-4). It prints the lines in this order:

1. The login line: `login: active at <address>` or `login: none`. The login source gives the address. This line shows no token (REQ-4, D-10, D-14).
2. The daemon line. A `failed` `StartResult` sets the daemon line to `daemon: not running (spawn failed)` before any status reply. A reply gives `daemon: running pid <pid>`. The `starting` reason gives `daemon: starting`. Any other reason gives `daemon: not running (<reason>)`.
3. With no reply, one line: `reporting: unknown (<reason>)` (REQ-3).
4. With a reply, one line for each run: `<id>: reporting: not started`, `<id>: reporting: waiting (<acked> of <total> entries)`, `<id>: reporting: complete`, or `<id>: reporting: stopped (<reason>)`. The state names come from `tracking` (REQ-4).

**Example:** A login exists. The daemon holds run `r1` with 3 of 5 entries sent. The block is:

```text
login: active at https://example.test
daemon: running pid 4242
r1: reporting: waiting (3 of 5 entries)
```

With no login, the block is `login: none`, `daemon: not running (no login)`, and `reporting: unknown (no login)` (REQ-4).

The block holds no token. The renderer takes no token as input (REQ-4, D-10).

### Test seam

The command hooks take a dependency object with the spawn function, the registry fetch, and the clock, as `UpdateDeps` does for the update gate. A test passes a spawn function that starts the mock daemon. The production code reads no variable that selects a mock (REQ-5, D-4, OQ-1).

A test sets `HOME` and `XDG_STATE_HOME` to a temporary folder. The CLI finds the login store, the version cache, and the socket by its path rules. The test needs no new login seam (REQ-5, OQ-2).

The mock daemon is a small Bun script in `darkf/src/test/`. It binds a socket in the temporary folder and answers `status` in the line protocol of `tracking`. It records each request. A mode flag makes it delay past 2 seconds, send bad text, or bind no socket. The spawn dependency replaces the CLI spawn, so no test gets the `darkf-daemon` package from the network (REQ-5).

## Failure Behavior

| Condition | Result |
|---|---|
| No stored login and no login from the environment | Nothing spawns. The block prints `login: none`, `daemon: not running (no login)`, and `reporting: unknown (no login)` (REQ-1, REQ-4, D-5) |
| The spawn call fails at once | The command continues unchanged. The block prints `daemon: not running (spawn failed)` (REQ-1) |
| The socket does not exist | The block prints `daemon: starting` and `reporting: unknown (starting)` (REQ-3) |
| The daemon does not answer within 2 seconds | The block prints `daemon: starting` and `reporting: unknown (starting)` (REQ-3, NFR-1) |
| The reply has a bad JSON shape, carries an error field, or has an unknown protocol version | The block prints `daemon: not running (bad reply)` and `reporting: unknown (bad reply)` (REQ-3, REQ-4) |
| The registry refresh fails | The cache keeps the earlier version (REQ-2) |
| The version cache has no file or has a bad shape | The spawn uses the range `1` (REQ-2) |
| The package `darkf-daemon` does not exist | The spawn fails at once. The run stays unchanged (REQ-1) |
| The forwarded `darkf-daemon login` or `darkf-daemon logout` call fails | The command prints the daemon error and returns the non-zero exit code of the daemon call (REQ-1) |

- The CLI treats the socket reply as input from outside. The status client parses it as JSON, checks each field type, and maps a mismatch to `bad reply` (REQ-3).
- A run id and a reason print as text only. The renderer removes control characters from each before it prints (REQ-4).
- The block shows no token. The renderer cannot receive a token (REQ-4, D-10).
- A login from the environment stays in memory. The CLI writes it nowhere and passes it to no command argument. The daemon reads it from its own environment (D-6).
- The spawn uses an argument list and a version checked as `1.x`. No command text runs (REQ-2).
- The daemon socket belongs to `tracking`, with a user-only mode in a user-only folder. A different operating system user gets no answer, and the block prints the unknown state (`tracking`).

## Delivery Order

1. The version step, the daemon start helper, the login source, and the hooks in `darkf run`, `darkf start`, `darkf login`, and `darkf status` (REQ-1, REQ-2).
2. The status client and the block renderer, with the hook in `darkf status` (REQ-3, REQ-4, NFR-1).
3. The mock daemon and the test seam (REQ-5).

All three steps ship in one release.

## Dependencies and Risks

- **`tracking`:** owns the socket, the request, the reply, and the run state names (`tracking`). This feature calls the `status` request and prints the reply. The block text belongs here (D-13).
- **`backplane-connection`:** owns the login store, the environment names, the login status summary, and the token rules. This feature reads the login state and starts the daemon when a login exists (D-6, D-14).
- **`_built/detached-run-monitor`:** owns the local output of `darkf status`. This feature keeps that output and adds the block after it (D-12).
- **`darkf-daemon`:** owns the daemon lock, the one-daemon rule, and the version compare between daemons (NG-7). The CLI only spawns and never checks for a running daemon (D-2, D-7).
- Risk: many commands spawn a starter process. The daemon lock makes each second start exit at once (D-11).
- Risk: a protocol change in the daemon breaks the mock. The status client then prints `bad reply`, and the mock test fails first.
- Risk: a slow daemon adds up to 2 seconds to `darkf status`. The other commands never wait on reporting (D-9).

## Open items

None.
