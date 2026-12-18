---
status: draft
---

# Daemon hook Design Document

> 2026-12-18: the prd was aligned to `journal-readers` — the fixed
> reporting block is now a relay of the reader's own output, the
> no-login block is gone, and the status query carries only the root
> and the command. This design still describes the old block model and
> needs a redo before any build.

## Need

`darkf status` shows only the local run state. Nothing starts the daemon, and no reporting state reaches the user (REQ-1, REQ-7). The `darkf-daemon` package is private, so the CLI half needs a mock daemon to build and test the hook (REQ-16). The users are people who run workflows with `darkf run`, `darkf start`, `darkf login` and `darkf status`.

## Success Criteria

- With a login, `darkf run` and `darkf start` spawn the daemon detached and do not wait for it (REQ-1, REQ-4).
- The spawn carries `--root <project root>`. The root is the nearest parent directory with `.git` (REQ-2).
- With no login, nothing spawns and the block prints `login: none` and `reporting: unknown (no login)` (REQ-3).
- `darkf login` spawns the daemon after it writes the login. `darkf logout` removes the login and ends the daemon (REQ-5).
- `darkf status` prints the block on every exit path. The local output and the exit code stay the same (REQ-6, REQ-7, REQ-11).
- With the mock stopped, `darkf status` returns in about two seconds with `reporting: unknown (starting)` (REQ-6, REQ-10).
- The block uses only the texts of REQ-9 and shows no token (REQ-9, REQ-11).
- The spawn names an exact `1.x` version. It never names `@latest` (REQ-4, REQ-12, REQ-14).
- A run start does not wait on the registry or the daemon (NFR-1).
- The test suite passes offline and loads no package from the network (REQ-16).

## Non-Functional Requirements

The PRD numbers one NFR, NFR-1, and its 2-second budget sits in REQ-6. The design keeps both as follows.

| NFR ID | Requirement Summary | Design Response | Verification Approach |
|--------|---------------------|-----------------|-----------------------|
| REQ-6 | The status query ends within 2 seconds | `queryStatus` sets a 2000 ms timer on the socket and returns the `starting` reason when it fires | A CLI test with a mock that never answers. The test asserts the block and a time below 2.5 seconds |
| REQ-1 | No command waits on the daemon | `startDaemon` spawns with `detached: true`, `stdio: "ignore"` and `unref()`. It returns at once | A CLI test with a spawn dependency that never exits. The command still completes |
| NFR-1 | A run start does not wait | The start reads the cache from a file. The registry refresh runs detached. No network call runs in the command | A CLI test with a registry fetch that never answers and a spawn that never exits. `darkf run` completes in its usual time |

## Components and Composition

| Component | Phrase | In | Out |
|---|---|---|---|
| Daemon start helper | Spawns the daemon detached, once for each host command | project root, resolved version, spawn dependency | a start result: `started` or `spawn failed` |
| Login source | Tells whether a login exists | stored login file, environment | a yes or no, and the address |
| Version step | Gives the newest `1.x` from the cache, and refreshes it in the background | cache file, registry answer, clock | one version string |
| Status client | Sends one status query on the socket | socket path, run ids | the reply as data, or a failure reason |
| Block renderer | Turns the login, the start result and the reply into lines | login summary, start result, reply or reason | the block text |
| Host command hooks | Call the helper from `darkf run`, `darkf start`, `darkf login`, `darkf status` and `darkf logout` | command name | none |
| Mock daemon | Binds the socket, answers `status`, records the request | request line | a reply line |

Connections:

- A host command hook asks the login source. With a login, it passes the project root and the cached version to the start helper.
- `darkf status` then passes the run ids to the status client. It passes the login summary, the start result and the client output to the block renderer.
- The mock daemon replaces the production daemon on the socket. The spawn dependency of a test starts it.

```mermaid
flowchart TD
    subgraph cli["module darkf-cli (darkf/src/cli)"]
        subgraph inbound["adapter.inbound"]
            IDX["Host command hooks"]
            LOGIN["Host command hooks: login and logout (new)"]
        end
        subgraph svc["domain.service"]
            HELP["Daemon start helper (new)"]
            LOGSRC["Login source (new)"]
            VER["Version step (new)"]
            CLIENT["Status client (new)"]
            BLOCK["Block renderer (new)"]
        end
        subgraph outb["adapter.outbound"]
            SPAWN["Detached spawn of the daemon (new use)"]
            CACHE["XDG state: daemon-version.json (new)"]
            REG["registry fetch: newest 1.x (new use)"]
        end
        subgraph test["test"]
            MOCK["Mock daemon (new, test only)"]
        end
    end
    subgraph kit["module kit (darkf/src/kit)"]
        PR["Project registry"]
    end
    subgraph daemon["module darkf-daemon (outside this repo)"]
        SOCK["daemon socket, line protocol (tracking)"]
        LSTORE["stored login (backplane-connection)"]
        BIN["daemon binary login and logout (new use)"]
    end
    HELP -->|"project root"| PR
    IDX -->|"command name"| HELP
    LOGIN -->|"command name"| HELP
    LOGIN -->|"login and logout"| BIN
    HELP -->|"login state"| LOGSRC
    LOGSRC -->|"reads"| LSTORE
    LOGSRC -->|"login summary"| BLOCK
    HELP -->|"cached version"| VER
    VER -->|"cached version and date"| CACHE
    VER -->|"refresh, detached"| REG
    HELP -->|"--root path, version"| SPAWN
    IDX -->|"run ids"| CLIENT
    CLIENT -->|"status request"| SOCK
    SOCK -->|"status reply"| CLIENT
    MOCK -.->|"replaces in tests"| SOCK
    CLIENT -->|"reply or reason"| BLOCK
    HELP -->|"start result"| BLOCK
    BLOCK -->|"block lines"| IDX
```

## Domain Types

### darkf-cli owns

```ts
type DaemonReason = "no login" | "starting" | "spawn failed" | "no socket" | "bad reply"; // new
type StartResult = { kind: "started" } | { kind: "skipped"; reason: "no login" } | { kind: "failed"; reason: "spawn failed" }; // new
type RunReporting =
  | { id: string; state: "not started" }
  | { id: string; state: "waiting"; acked: number; total: number }
  | { id: string; state: "complete" }
  | { id: string; state: "stopped"; reason: string }; // new
type StatusReply =
  | { kind: "reply"; pid: number; runs: RunReporting[] }
  | { kind: "none"; reason: DaemonReason }; // new
type VersionCache = { version: string; checkedAt: number }; // new
```

- The darkf-cli module owns all the types here. Only the block renderer and the status command read them.
- **DaemonReason.** These values are the full list. No other reason text reaches the block (REQ-10).
- **StatusReply.** The client maps a reply it cannot read, and an unknown protocol version, to `bad reply`. It maps a missing socket to `no socket`. It maps no answer for 2 seconds to `starting` (REQ-10).
- **RunReporting.** The run state names come from the `tracking` spec. The CLI computes none of them. It prints what the reply holds (REQ-8).
- **VersionCache.** It holds one exact `1.x` string and the time of the check (REQ-12).
- The renderer derives the daemon state from `StatusReply` and `StartResult`. No row stores it (REQ-8).
## Storage

### Version cache

- One file: `daemon-version.json` in the XDG state folder of darkf. It follows the rule of `updateStateFile` in `darkf/src/cli/index.ts`. `writeJsonState` writes it (REQ-12, REQ-13).
- The file is a plain record of `VersionCache`. The file needs no migration.
- No delete path — lifecycle N/A.

The CLI stores no other data. It reads the login store of backplane-connection and the registry entries of the project. It reads no daemon file (REQ-8).

## Core Logic

### Start rule

The start helper selects whether to spawn. It runs once for each host command (REQ-1, REQ-5, REQ-6).

**Steps:**
1. Ask the login source. The login source is the stored login, or an environment that holds both an address and a token (REQ-1, REQ-3).
2. With no login, return `skipped`. Spawn nothing (REQ-3).
3. Read the project root with `projectRoot()` from `darkf/src/kit/registry.ts` (REQ-2).
4. Read the version from the cache (see "Version rule").
5. Spawn `bun x darkf-daemon@<version> --root <root>` detached, with `stdio: "ignore"`. Call `unref()`. Do not wait (REQ-1, REQ-4).
6. If the spawn call fails or reports a failure at once, return `failed` with `spawn failed` (REQ-10).

The helper never checks for a running daemon. The daemon lock stops a duplicate (REQ-15). The helper never compares versions and never stops a daemon for a version reason (REQ-15).

`darkf run` and `darkf start` call the helper after the registry entry exists. A failure never changes their exit code or output (REQ-1). `darkf login` runs `bun x darkf-daemon login` and then calls the helper. `darkf logout` runs `bun x darkf-daemon logout`, which removes the login. The daemon ends on its next control tick (REQ-5). The CLI sends no socket request of its own for login or logout.

### Version rule

**Steps:**
1. Read `VersionCache` from the file. No network call runs in the command (NFR-1).
2. If `checkedAt` is less than one day old, return `version` (REQ-12).
3. Otherwise write `checkedAt` as now, so that one refresh a day runs, and
   spawn the refresh detached. Do not wait for it (NFR-1).
4. Return the cached `version`. With no cache, return the major `1`, so that the
   spawn is `darkf-daemon@1` (REQ-4, REQ-12, REQ-13).
5. The refresh asks the registry for the newest `1.x` and writes the cache. When
   the registry does not answer, it keeps the cached version (REQ-13).

The helper never assembles the string `@latest` (REQ-14). The refresh uses the
bun registry setup of the machine, as the install does.

### Status rule

**Steps:**
1. `statusCmd` prints its local output and computes its exit code as today. It keeps both unchanged (REQ-11).
2. It asks the login source. With no login, it prints `login: none`, `daemon: not running (no login)` and `reporting: unknown (no login)`, and sends no query (REQ-3).
3. It calls the start helper. It does not wait for readiness (REQ-6).
4. It sends one status request with the run ids of the project. The ids come from `listEntries` in `darkf/src/kit/registry.ts`. The client waits at most 2 seconds (REQ-6).
5. It prints the block, then it returns the saved exit code. This holds on the paths `none`, `noSuchRun` and `ambiguous` as well (REQ-7).

### Block rule

The block renderer owns the text (REQ-9). It prints these lines in order:

1. The login line: `login: active at <address>` or `login: none`. The login summary of backplane-connection REQ-12 gives the address. The stored login is the only source (REQ-9).
2. The daemon line. A reply gives `daemon: running pid <pid>`. A `starting` reason gives `daemon: starting`. Any other reason gives `daemon: not running (<reason>)`.
3. With no run state available: `reporting: unknown (<reason>)`.
4. With a reply: one line for each run, from `RunReporting` (REQ-9).

**Example:** A login exists. The daemon holds run `r1` with 3 of 5 entries sent. The block is:

```text
login: active at https://example.test
daemon: running pid 4242
r1: reporting: waiting (3 of 5 entries)
```

With no login, the block is `login: none`, `daemon: not running (no login)` and `reporting: unknown (no login)` (REQ-3).

The block holds no token. The renderer takes no token as input (REQ-11).

### Test seam

Each of these commands takes its spawn function, its registry fetch, and its clock as parameters of a dependency object, as `UpdateDeps` does for the update gate. A test passes a spawn function that starts the mock daemon. The production code reads no test switch (REQ-16). A test sets `HOME` and the `XDG_*` settings to a temporary folder to supply the login store.

The mock daemon is a small Bun script in `darkf/src/test/`. It binds a socket in the temporary folder. It answers `status` with the line protocol of the `tracking` spec and records the request. A mode flag makes it reply after the time limit, reply with bad text, or not bind. The flag serves REQ-16.

## Failure Behavior

| Condition | Result |
|---|---|
| No login | Nothing spawns. The block states `login: none` (REQ-3) |
| Spawn fails at once | The command continues. The block states `daemon: not running (spawn failed)` (REQ-10) |
| The package or the registry does not exist | The run stays unchanged. The next `darkf status` states the reason (REQ-4) |
| The socket does not exist | `daemon: not running (no socket)` (REQ-10) |
| No answer within 2 seconds | `daemon: starting` and `reporting: unknown (starting)` (REQ-10) |
| Unreadable reply or unknown protocol version | `bad reply` (REQ-10) |
| The registry does not answer | The helper uses the cached version (REQ-13) |
| A different operating system user owns the socket | The query fails and the block shows the unknown state (A-1) |

- The block prints no token. The renderer cannot receive one (REQ-11).
- The reply is input that the CLI does not accept as safe. The client parses it as JSON, checks each field type, and maps any mismatch to `bad reply`.
- A run id from the reply prints as text only. The client strips control codes from it, so that a bad reply cannot change the terminal.
- The environment login stays in memory. The CLI writes it nowhere. The daemon reads it from its own environment (D-6).

## Delivery Order

1. The block renderer and the status client, with the mock daemon and the test seam (REQ-7 to REQ-11, REQ-16).
2. The start helper and the version step (REQ-1 to REQ-4, REQ-12 to REQ-14, NFR-1).
3. The hooks in `runCmd`, `startCmd`, `statusCmd`, and the login and logout commands (REQ-1, REQ-5, REQ-6).

All three steps ship in one release.

## Dependencies and Risks

- **tracking:** owns the socket, the request, the reply and the run state names. The mock follows its line protocol (CON-1). REQ-15 sits in the daemon: the lock record and the signal path are its work.
- **backplane-connection:** owns the login store, the environment variable names, and the login status summary. The `darkf login` and `darkf logout` commands do not exist in `darkf/src/cli/index.ts` today. This design adds both as thin pass-throughs to `darkf-daemon login` and `darkf-daemon logout`. When the package does not exist, they state the reason. No other spec adds them.
- **_built/detached-run-monitor:** owns the local output of `darkf status`. The block adds to it and does not restate that output.
- Risk: a protocol change in the daemon breaks the mock. The CLI then shows `bad reply`, and the mock test fails first.
- Risk: the helper spawns on every host command. Many starts take process time. The daemon lock ends each second start at once (D-11).

## Open items

None.
