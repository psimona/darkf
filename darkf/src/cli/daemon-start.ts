// Daemon start helper (docs/specs/daemon-cli-registry/spec.md). It runs once
// for each host command: with a login it reads the project root, then spawns
// the latest daemon detached so the child survives the command, Ctrl-C, and
// the terminal closing (REQ-1, REQ-2). The daemon owns compatibility checks
// and reports its own issues.
import { projectRoot } from "../kit/registry.ts";
import { DAEMON_PACKAGE, registryBaseUrl } from "./daemon-registry.ts";
import type { StartResult } from "./daemon-types.ts";
import { readLoginState } from "./login-source.ts";

export interface StartDeps {
  env?: Record<string, string | undefined>;
  cwd?: string;
  spawnImpl: typeof Bun.spawn;
}

type ChildLike = { unref(): void };

/**
 * Start the daemon when a login exists. Return `skipped` with no spawn when
 * no login exists, `failed` when the spawn call fails at once, and `started`
 * when the spawn call made a child (REQ-1).
 */
export function startDaemon(deps: StartDeps): StartResult {
  const env = deps.env ?? process.env;
  const login = readLoginState(env);
  if (login.kind === "none") return { kind: "skipped", reason: "no login" };
  const registryBase = registryBaseUrl(login.address);
  if (registryBase === undefined) return { kind: "skipped", reason: "no login" };

  const root = projectRoot(deps.cwd);

  try {
    const child = deps.spawnImpl(
      ["bun", "x", "--registry", registryBase, `${DAEMON_PACKAGE}@latest`, "--root", root],
      {
        detached: true,
        stdio: ["ignore", "ignore", "ignore"],
      },
    ) as unknown as ChildLike;
    child.unref();
    return { kind: "started" };
  } catch {
    return { kind: "failed", reason: "spawn failed" };
  }
}
