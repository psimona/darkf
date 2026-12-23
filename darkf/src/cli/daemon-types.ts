// Domain types owned by darkf-cli for the daemon hook
// (docs/specs/daemon-hook/design.md, "Domain Types"). Only the daemon start
// helper, the version step, the status client, and the block renderer read
// them; no other module reads them.

/** Every reason text that can reach the reporting block. */
export type DaemonReason = "no login" | "starting" | "spawn failed" | "no socket" | "bad reply";

/**
 * Outcome of the daemon start helper. `started` means the spawn call made a
 * child. `skipped` means no login exists. `failed` means the spawn call failed
 * at once.
 */
export type StartResult =
  | { kind: "started" }
  | { kind: "skipped"; reason: "no login" }
  | { kind: "failed"; reason: "spawn failed" };

/**
 * Reporting state of one run. The state names and the counts come from the
 * `tracking` reply; the CLI computes none of them.
 */
export type RunReporting =
  | { id: string; state: "not started" }
  | { id: string; state: "waiting"; acked: number; total: number }
  | { id: string; state: "complete" }
  | { id: string; state: "stopped"; reason: string };

/**
 * Output of the status client. A reply the client cannot read, an error field,
 * and an unknown protocol version map to `bad reply`; a missing socket and no
 * answer within 2 seconds map to `starting`.
 */
export type StatusReply =
  | { kind: "reply"; pid: number; runs: RunReporting[] }
  | { kind: "none"; reason: DaemonReason };

/**
 * Stored version cache (`daemon-version.json`). `version` holds one exact
 * `0.x` or `1.x` version, or the `0` range placeholder. `registry` holds the
 * registry base URL that produced it. `checkedAt` holds the time of the last
 * check in milliseconds.
 */
export type VersionCache = { version: string; registry: string; checkedAt: number };

/**
 * Login state. `none` means no login exists. `active` holds the address for
 * the login line; it never holds a token.
 */
export type LoginState = { kind: "none" } | { kind: "active"; address: string };
