// Daemon start helper (docs/specs/daemon-hook/design.md, "Start rule" and
// docs/specs/daemon-cli-registry/spec.md). It runs once for each host
// command: with a login it reads the project root and the cached daemon
// version, then spawns the daemon detached so the child survives the command,
// Ctrl-C, and the terminal closing (REQ-1, REQ-2). It never probes for a
// running daemon and never compares daemon versions (D-2, D-7, NG-7).
import { projectRoot } from "../kit/registry.ts";
import type { StartResult } from "./daemon-types.ts";
import {
  DAEMON_PACKAGE,
  daemonVersionFile,
  registryBaseUrl,
  resolveDaemonVersion,
} from "./daemon-version.ts";
import { readLoginState } from "./login-source.ts";

export interface StartDeps {
  env?: Record<string, string | undefined>;
  cwd?: string;
  now(): number;
  fetchImpl: typeof fetch;
  spawnImpl: typeof Bun.spawn;
  installed: string;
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
  const version = resolveDaemonVersion({
    cacheFile: daemonVersionFile(env),
    backplaneAddress: login.address,
    now: deps.now,
    fetchImpl: deps.fetchImpl,
    spawnImpl: deps.spawnImpl,
    installed: deps.installed,
  });

  try {
    const child = deps.spawnImpl(
      ["bun", "x", "--registry", registryBase, `${DAEMON_PACKAGE}@${version}`, "--root", root],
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
