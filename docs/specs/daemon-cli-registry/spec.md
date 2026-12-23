---
status: draft
---

# Daemon CLI registry: install the daemon from the backplane registry

A spec for the darkf CLI's daemon version lookup and `bun x` spawn. The
backplane serves the `darkf-daemon` package from its own `/npm` registry on
the API host. The CLI must read metadata from that registry and install from
it. It must also accept the `0.x` version line used by early daemon builds.

## Problem

`daemon-version.ts` hard-codes `https://registry.npmjs.org/darkf-daemon`.
The version pattern and fallback accept only `1.x`. `daemon-start.ts` and
`index.ts` spawn `bun x darkf-daemon@<version>` without a registry argument.
The version cache is not tied to a registry, so a cached public-npm version
can survive an address change. A backplane user therefore ignores the
backplane registry, cannot resolve a `0.x` daemon, and cannot install the
package from the backplane.

## Requirements

- REQ-1 (Must): When a login exists, the darkf CLI shall read daemon version
  metadata from the backplane registry and shall pass the registry URL to
  `bun x` with `--registry`. Every daemon spawn shall carry `--registry`.
- REQ-2 (Must): The CLI shall derive the registry URL from the backplane
  address plus `/npm`. The address source is the address argument for
  `darkf login <address>`, the environment address for an environment login,
  and the stored login address otherwise.
- REQ-3 (Must): The CLI shall accept both `0.x` and `1.x` daemon versions.
- REQ-4 (Must): Before the first metadata refresh, the CLI shall target the
  `0` major version.
- REQ-5 (Must): The CLI shall accept a cached daemon version only for the
  registry URL that produced it.

## Behavior

### Registry URL

1. For `darkf login <address>`, take the first argument as the backplane
   address. A leading flag is not an address.
2. Otherwise take the address from the login source. An environment login
   wins over a stored login, as in `readLoginState`.
3. Trim surrounding whitespace and trailing slashes, then append `/npm`.
4. With no backplane address, spawn no process and run no metadata refresh.
   A naked `darkf login` with no login prints `login: none` and returns 1. A
   naked `darkf logout` with no login prints `logout: no login stored`,
   `daemon: not running`, and `run data: kept`, and returns 0. The CLI prints
   these lines without probing for a daemon.
5. For background commands (`run`, `start`, and `status`) with no login, run
   no lookup and start no daemon, as today.

### Metadata refresh

1. Keep the cache read in the command with no network wait.
2. The detached refresh child fetches `GET <registry-base>/darkf-daemon`.
3. Pass the resolved registry URL to the refresh child.
4. Keep the existing 2-second fetch timeout. On any failure, keep the earlier
   cache value for the same registry.
5. Select the newest compatible exact version from the packument. Accept
   versions on the `0.x` and `1.x` lines.
6. Read `peerDependencies["@psimona/darkf"]`, with `dependencies` as fallback,
   from each version entry. The optional peer in the daemon manifest satisfies
   the check without another registry fetch.

### Version cache

1. `daemon-version.json` holds `version`, `registry`, and `checkedAt`.
   `registry` is the registry base URL that produced the version.
2. Accept an exact `0.x` or `1.x` version only when `registry` equals the
   current registry base URL.
3. A missing or different `registry`, a damaged shape, or the old `1`
   placeholder reads as no cache. A missing file therefore starts the first
   refresh from the fallback range.
4. Use `0` as the range placeholder before the first refresh.
5. Keep `checkedAt` and the once-a-day refresh rule. Never spawn `@latest`.

### Spawn

1. Spawn `bun x --registry <registry-base> darkf-daemon@<version>` for
   `darkf run`, `darkf start`, `darkf login`, `darkf logout`, and
   `darkf status`.
2. Put `--registry` and the base URL before the package name.
3. Keep inherited stdio for the foreground `login` and `logout` forwards.
   Keep the detached spawn with discarded stdio for background starts.
4. With no backplane address, no spawn occurs.
5. Keep the existing failure handling. A failed start leaves the command
   output and exit code unchanged. A failed forward keeps the daemon error
   and exit code.

## Implementation

| File | Change |
|---|---|
| `darkf/src/cli/daemon-version.ts` | Add one helper that derives the registry base URL from a backplane address; remove the hard-coded public registry URL; accept `0.x` and `1.x`; change the fallback range to `0`; require the cache registry to match; pass the URL to the refresh child and skip the refresh without one |
| `darkf/src/cli/daemon-types.ts` | Add `registry` to `VersionCache` |
| `darkf/src/cli/daemon-start.ts` | Pass the login address to the version lookup and add `--registry <base>` to the spawn when an address exists |
| `darkf/src/cli/index.ts` | Derive the registry base for the `login` and `logout` forward spawns from the login address argument or login state; with no address print the missing-login result and return its exit code |
| `darkf/src/cli/daemon-version.test.ts` | Cover `0.x` and `1.x`, the `0` fallback, registry URL derivation, cache registry matching, and the metadata request URL |
| `darkf/src/cli/daemon-start.test.ts` | Assert `--registry <base>` in the spawn arguments; cover stored and environment login addresses |
| `darkf/src/cli/daemon-hook.test.ts` | Cover login and logout forwarding with `--registry <base>`, the login address argument, the stored address, and the missing-login output and exit codes with no spawn |

## Verification

- `bun run check` passes in the darkf repository.
- A `0.1.0` metadata entry selects `0.1.0`; a `1.x` entry still selects the
  newest compatible `1.x`.
- The first refresh request goes to `<backplane>/npm/darkf-daemon`.
- Every daemon spawn carries `--registry <backplane>/npm` before
  `darkf-daemon@<version>`.
- A cache from another registry base or the old cache shape is ignored; the
  first spawn uses the `0` range.
- The compatibility check accepts `@psimona/darkf` `0.12.0` from an optional
  peer dependency.
- Naked `darkf login` and `darkf logout` without a login spawn no process and
  fetch no metadata. They print the missing-login lines with exit codes 1 and
  0.

## Non-goals

- NG-1: The backplane registry routes, daemon package, distribution build,
  chart, and end-to-end test. The backplane's `daemon-package` spec owns them.
- NG-2: Moving the CLI or daemon between repositories.
- NG-3: Registry authentication or proxying public npm packages.
- NG-4: Comparing or stopping running daemons. The daemon owns that behavior.
