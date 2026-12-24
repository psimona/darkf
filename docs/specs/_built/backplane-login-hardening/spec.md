---
status: implemented
---

# Backplane login hardening: token isolation, address validation, and docs

A spec for the CLI's opt-in backplane login and reporting daemon. It keeps the
backplane token out of workflow, agent, and script environments. It validates
the login address. It aligns the public docs and help with the login argument
and the latest-daemon behavior.

## Problem

- `DARKF_BACKPLANE_TOKEN` is inherited by agent subprocesses, workflow module
  code, and in-process scripts, where an agent or script can read it.
- `darkf login <address>` accepts any non-empty string and appends `/npm`.
  It does not require HTTPS, validate the host, or reject credentials, query
  strings, or fragments.
- Public docs and help show `darkf login` without `<address>`. The CLI
  requires an address for the first login.

## Requirements

- REQ-1 (Must): The CLI shall remove `DARKF_BACKPLANE_TOKEN` from the
  environment of the detached worker, agents, workflow module load, and
  in-process scripts.
- REQ-2 (Must): The daemon spawn and daemon command forwards shall still
  receive the environment login token.
- REQ-3 (Must): A backplane address shall be a valid HTTPS URL, or HTTP only
  for a loopback host. It shall carry no credentials, query string, or
  fragment. A trailing slash is removed.
- REQ-4 (Must): An invalid address on `darkf login <address>` shall print a
  clear error and exit nonzero without spawning. A stored or environment
  address that fails validation shall read as no login.
- REQ-5 (Must): `darkf login <address>` shall be documented in the README,
  CLI reference, guide, and CLI help. The docs shall say the CLI runs the
  latest daemon from the login address's registry.

## Behavior

- Workflow module import runs with the token removed from `process.env`.
  The token is restored before the CLI starts the daemon.
- Agents spawn with a copy of the environment without the token.
- Scripts and the rest of `run()` execute with the token removed from
  `process.env`. The token returns after the run callback completes.
- `darkf login <address>` validates the first non-flag argument. A valid
  address is normalized and forwarded to the daemon. An invalid address
  prints `darkf login: invalid backplane address '<address>' — use an https URL (http is allowed only for localhost)`
  and exits `2`.
- Registry base URLs derive from the normalized address plus `/npm`.
- The daemon spawn requests `darkf-daemon@latest`; the daemon owns
  compatibility checks and issue reports.

## Implementation

| File | Change |
|---|---|
| `darkf/src/core/backplane-env.ts` | Add `BACKPLANE_TOKEN_ENV`, `withoutBackplaneToken`, and `withoutBackplaneTokenInProcess` |
| `darkf/src/kit/agents/claude-code.ts` | Spawn the Claude CLI with the token removed |
| `darkf/src/kit/agents/opencode.ts` | Spawn `opencode models` and `opencode run` with the token removed |
| `darkf/src/engine/run.ts` | Run the default script import and call without the token |
| `darkf/src/cli/backplane-address.ts` | Validate and normalize the backplane address |
| `darkf/src/cli/daemon-registry.ts` | Derive the registry URL from the validated address |
| `darkf/src/cli/login-source.ts` | Validate stored and environment addresses; share the token env name |
| `darkf/src/cli/index.ts` | Hide the token during workflow import and run; validate `darkf login <address>`; strip the token from the worker spawn |
| `darkf/src/cli/help.ts` | Change login usage to `darkf login <address>` |
| `README.md`, `darkf/docs/reference/cli-commands.md`, `darkf/docs/guides/run-detached-and-monitor.md` | Document the login argument, address trust requirement, and latest-daemon behavior |

## Verification

- `bun run check` passes.
- Tests prove token absence in agent, script, and worker environments.
- Tests cover valid and invalid addresses: HTTPS, HTTP localhost, HTTP remote,
  missing scheme, credentials, query, fragment, whitespace, and trailing
  slashes.
- Tests cover the help and documentation usage strings.
- Tests prove the CLI spawns `darkf-daemon@latest` and writes no version cache.
