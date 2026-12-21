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
A backplane user therefore ignores the backplane registry, cannot resolve a
`0.x` daemon, and cannot install the package from the backplane.

## Requirements

- REQ-1 (Must): The darkf CLI shall read daemon version metadata from the
  backplane registry and shall pass the registry URL to `bun x` with
  `--registry`.
- REQ-2 (Must): The CLI shall derive the registry URL from the backplane
  address plus `/npm`. For `darkf login <address>`, it shall use the address
  argument; for other commands, it shall use the stored login address.
- REQ-3 (Must): The CLI shall accept both `0.x` and `1.x` daemon versions.
- REQ-4 (Must): Before the first metadata refresh, the CLI shall target the
  `0` major version.

## Behavior

### Registry URL

1. Take the backplane address from the login source.
2. Trim trailing slashes and append `/npm`.
3. For `darkf login <address>`, use the command address before the login
   store exists. For other commands, use the stored login address. For an
   environment login, use the environment address.
4. If no login exists, run no lookup and start no daemon, as today.

### Metadata refresh

1. Keep the cache read in the command with no network wait.
2. The detached refresh child fetches `GET <registry-base>/darkf-daemon`.
3. Pass the resolved URL to the refresh child.
4. Keep the existing 2-second fetch timeout. On any failure, keep the earlier
   cache value.
5. Select the newest compatible exact version from the packument. Accept
   versions on the `0.x` and `1.x` lines.
6. Read `peerDependencies["@psimona/darkf"]`, with `dependencies` as fallback,
   from each version entry. The optional peer in the daemon manifest satisfies
   the check without another registry fetch.

### Version cache

1. Accept an exact `0.x` or `1.x` version in `daemon-version.json`.
2. Use `0` as the range placeholder before the first refresh.
3. Keep `checkedAt` and the once-a-day refresh rule. Never spawn `@latest`.

### Spawn

1. Spawn `bun x --registry <registry-base> darkf-daemon@<version>` for
   `darkf run`, `darkf start`, `darkf login`, `darkf logout`, and
   `darkf status`.
2. Put `--registry` and the base URL before the package name.
3. Keep the detached spawn with discarded stdio for background starts.
4. Keep the existing failure handling. A failed start leaves the command
   output and exit code unchanged.

## Implementation

| File | Change |
|---|---|
| `darkf/src/cli/daemon-version.ts` | Derive the registry base URL from the backplane address; remove the hard-coded public registry URL; accept `0.x` and `1.x`; change the fallback range to `0`; pass the URL to the refresh child |
| `darkf/src/cli/daemon-start.ts` | Derive the registry base URL from the login state and add `--registry <base>` to the spawn |
| `darkf/src/cli/index.ts` | Derive the registry base URL for the `login` and `logout` forward spawns; use the login address argument when present |
| `darkf/src/cli/daemon-version.test.ts` | Cover `0.x` and `1.x`, the `0` fallback, registry URL derivation, and the metadata request URL |
| `darkf/src/cli/daemon-start.test.ts` | Assert `--registry <base>` in the spawn arguments and cover the stored login address |
| `darkf/src/cli/daemon-hook.test.ts` | Cover login and logout forwarding with `--registry <base>` and the login address argument |

## Verification

- `bun run check` passes in the darkf repository.
- A `0.1.0` metadata entry selects `0.1.0`; a `1.x` entry still selects the
  newest compatible `1.x`.
- The first refresh request goes to `<backplane>/npm/darkf-daemon`.
- Every daemon spawn carries `--registry <backplane>/npm` before
  `darkf-daemon@<version>`.
- The compatibility check accepts `@psimona/darkf` `0.12.0` from an optional
  peer dependency.

## Non-goals

- NG-1: The backplane registry routes, daemon package, distribution build,
  chart, and end-to-end test. The backplane's `daemon-package` spec owns them.
- NG-2: Moving the CLI or daemon between repositories.
- NG-3: Registry authentication or proxying public npm packages.
- NG-4: Comparing or stopping running daemons. The daemon owns that behavior.
