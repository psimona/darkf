// The user config (~/.config/darkf/config.json, XDG_CONFIG_HOME respected)
// and the launch-time supervisor detection that reads its one opt-out key
// (docs/specs/supervisor-session/idea.md).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { detectSupervisorSignal, type SupervisorSignal } from "../core/index.ts";

/** The user config path: `$XDG_CONFIG_HOME/darkf/config.json`, else
 *  `~/.config/darkf/config.json`. */
export function userConfigFile(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg) return join(xdg, "darkf", "config.json");
  return join(env.HOME ?? "", ".config", "darkf", "config.json");
}

/**
 * Read `recordSupervisorSession` from the user config. Absent, corrupt, or
 * wrong-shaped files return `undefined` (the default: detection enabled).
 */
export function readRecordSupervisorSession(file: string): boolean | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const value = (parsed as Record<string, unknown>).recordSupervisorSession;
    return typeof value === "boolean" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Detect the launch supervisor using the shell env and the user config
 *  opt-out. `recordSupervisorSession: false` turns detection off for every
 *  run. */
export function detectLaunchSupervisor(
  env: Readonly<Record<string, string | undefined>> = process.env,
  configFile: string = userConfigFile(env),
): SupervisorSignal | undefined {
  const recordSupervisorSession = readRecordSupervisorSession(configFile);
  return detectSupervisorSignal(env, {
    ...(recordSupervisorSession !== undefined ? { recordSupervisorSession } : {}),
  });
}
