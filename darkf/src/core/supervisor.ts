// Supervisor session detection (docs/specs/supervisor-session/idea.md): the
// session that launched a run, from the environment of the harness that
// spawned the darkf command. One harness-neutral table; adding a harness is
// one row.

/** One env-var signal: the variable a harness sets in its tool subprocesses
 *  and the harness name recorded beside the session id. */
export interface SupervisorEnvSignal {
  env: string;
  harness: string;
}

/** The one signal table: each row pairs an env var with its harness. The
 *  first row with a non-empty value wins. */
export const SUPERVISOR_ENV_SIGNALS: readonly SupervisorEnvSignal[] = [
  { env: "CLAUDE_CODE_SESSION_ID", harness: "claude-code" },
  { env: "OPENCODE_SESSION_ID", harness: "opencode" },
];

/** The supervisor identity recorded in `workflow-start`. */
export interface SupervisorSignal {
  sessionId: string;
  harness: string;
}

/**
 * Detect the supervisor signal from `env`. Recording is opt-in:
 * `recordSupervisorSession: true` (the user config opt-in) enables detection
 * for every run, and any other value disables it. Unset or empty variables
 * are ignored; the first row with a non-empty value wins.
 */
export function detectSupervisorSignal(
  env: Readonly<Record<string, string | undefined>> = process.env,
  opts: { recordSupervisorSession?: boolean } = {},
): SupervisorSignal | undefined {
  if (opts.recordSupervisorSession !== true) return undefined;
  for (const { env: name, harness } of SUPERVISOR_ENV_SIGNALS) {
    const value = env[name];
    if (!value) continue;
    return { sessionId: value, harness };
  }
  return undefined;
}
