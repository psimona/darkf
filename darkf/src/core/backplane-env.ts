// Backplane token isolation for user workflow code.
// The opt-in backplane integration supplies the token in the environment for
// the daemon. Workflow modules, agents, and scripts must not see it.

export const BACKPLANE_TOKEN_ENV = "DARKF_BACKPLANE_TOKEN";

/** A copy of `env` with the backplane token removed. */
export function withoutBackplaneToken(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key === BACKPLANE_TOKEN_ENV || value === undefined) continue;
    safe[key] = value;
  }
  return safe;
}

/**
 * Run `fn` with the backplane token removed from this process's environment,
 * restoring it afterward. CLI workflow import and script execution use it so
 * in-process user code cannot read the token.
 */
export async function withoutBackplaneTokenInProcess<T>(fn: () => T | Promise<T>): Promise<T> {
  const saved = process.env[BACKPLANE_TOKEN_ENV];
  delete process.env[BACKPLANE_TOKEN_ENV];
  try {
    return await fn();
  } finally {
    if (saved !== undefined) process.env[BACKPLANE_TOKEN_ENV] = saved;
  }
}
