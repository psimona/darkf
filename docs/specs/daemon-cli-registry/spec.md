---
status: implemented
---

# Daemon CLI registry: run the latest daemon from the backplane registry

A spec for the darkf CLI's daemon registry and `bun x` spawn. The backplane
serves `darkf-daemon` from its `/npm` registry on the API host. The CLI runs
the latest daemon from that registry. The daemon owns compatibility checks
and reports its own issues.

## Problem

The CLI hard-coded `https://registry.npmjs.org/darkf-daemon` and spawned
`bun x darkf-daemon@<version>` without a registry argument. A backplane user
therefore ignored the backplane registry. Version selection, metadata
fetching, a compatibility range check, and a daily cache complicated the CLI
for no user benefit.

## Requirements

- REQ-1 (Must): When a login exists, every daemon spawn shall pass the
  registry URL to `bun x` with `--registry` and request `darkf-daemon@latest`.
- REQ-2 (Must): The CLI shall derive the registry URL from the backplane
  address plus `/npm`. The address source is the address argument for
  `darkf login <address>`, the environment address for an environment login,
  and the stored login address otherwise.
- REQ-3 (Must): The CLI shall keep no daemon version cache and shall fetch no
  daemon metadata. The daemon reports compatibility and startup issues.
- REQ-4 (Must): The CLI shall spawn `bun x --registry <registry-base>
  darkf-daemon@latest` for `darkf run`, `darkf start`, `darkf login`,
  `darkf logout`, and `darkf status`.
- REQ-5 (Must): With no valid backplane address, spawn no process. A naked
  `darkf login` with no login prints `login: none` and returns 1. A naked
  `darkf logout` with no login prints `logout: no login stored`,
  `daemon: not running`, and `run data: kept`, and returns 0.

## Behavior

### Registry URL

1. For `darkf login <address>`, take the first non-flag argument as the
   backplane address and validate it.
2. Otherwise take the address from the login source. An environment login
   wins over a stored login, as in `readLoginState`.
3. Trim whitespace and trailing slashes, validate HTTPS (or HTTP on loopback),
   and append `/npm`. Reject credentials, query strings, fragments, and
   malformed URLs.
4. With no valid backplane address, spawn nothing.
5. For background commands (`run`, `start`, and `status`) with no login, start
   no daemon, as today.

### Spawn

1. Spawn `bun x --registry <registry-base> darkf-daemon@latest` for `darkf run`,
   `darkf start`, `darkf login`, `darkf logout`, and `darkf status`.
2. Put `--registry` and the base URL before the package name.
3. Keep inherited stdio for the foreground `login` and `logout` forwards.
   Keep the detached spawn with discarded stdio for background starts.
4. Keep the existing failure handling. A failed start leaves the command
   output and exit code unchanged. A failed forward keeps the daemon error
   and exit code.

## Implementation

| File | Change |
|---|---|
| `darkf/src/cli/backplane-address.ts` | Validate and normalize the backplane address |
| `darkf/src/cli/daemon-registry.ts` | Hold `DAEMON_PACKAGE` and derive the `/npm` registry base |
| `darkf/src/cli/daemon-types.ts` | Remove `VersionCache` and its metadata fields |
| `darkf/src/cli/daemon-start.ts` | Spawn `darkf-daemon@latest` with `--registry <base>`; no cache, refresh, or metadata lookup |
| `darkf/src/cli/index.ts` | Forward `login` and `logout` to `darkf-daemon@latest` with the derived registry; keep missing-login behavior |

## Verification

- `bun run check` passes in the darkf repository.
- Every daemon spawn carries `--registry <backplane>/npm` before
  `darkf-daemon@latest`.
- No `daemon-version.json` is written and no daemon metadata request is made.
- A daemon spawn still passes the environment login token only to the daemon.
- Naked `darkf login` and `darkf logout` without a login spawn no process and
  print the missing-login lines with exit codes 1 and 0.

## Non-goals

- NG-1: The backplane registry routes, daemon package, distribution build,
  chart, and end-to-end test. The backplane's `daemon-package` spec owns them.
- NG-2: Moving the CLI or daemon between repositories.
- NG-3: Registry authentication or proxying public npm packages.
- NG-4: Comparing or stopping running daemons. The daemon owns that behavior.
- NG-5: Daemon compatibility checks and issue reporting. The daemon owns them.
