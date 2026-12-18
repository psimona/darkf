// Daemon version cache and detached daily registry refresh
// (docs/specs/daemon-hook/design.md, "Version rule"). The command reads only
// the cache and never waits on the network (REQ-2, NFR-1). A detached child
// refreshes the cache at most once a day with the newest compatible 1.x
// daemon version.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VersionCache } from "./daemon-types.ts";
import { writeJsonState } from "./state-file.ts";

export const DAEMON_PACKAGE = "darkf-daemon";
export const DAEMON_FALLBACK_RANGE = "1";
export const REGISTRY_URL = `https://registry.npmjs.org/${DAEMON_PACKAGE}`;
export const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const REFRESH_FETCH_TIMEOUT_MS = 2_000;

// Trust boundary: the registry answer is untrusted input. Only an exact 1.x
// semver version may reach a spawn argument (REQ-2).
const DAEMON_VERSION_RE = /^1\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export interface VersionDeps {
  cacheFile: string;
  now(): number;
  fetchImpl: typeof fetch;
  spawnImpl?: typeof Bun.spawn;
  installed: string;
}

export interface RefreshDeps {
  cacheFile: string;
  now(): number;
  fetchImpl: typeof fetch;
  installed: string;
}

/** The cache file under the XDG state folder rule of `updateStateFile`:
 *  `$XDG_STATE_HOME/darkf/daemon-version.json`, or
 *  `$HOME/.local/state/darkf/daemon-version.json` when XDG_STATE_HOME has no
 *  value. */
export function daemonVersionFile(env: Record<string, string | undefined> = process.env): string {
  const base = env.XDG_STATE_HOME || join(env.HOME ?? "", ".local", "state");
  return join(base, "darkf", "daemon-version.json");
}

function isExactOneX(version: string): boolean {
  return DAEMON_VERSION_RE.test(version);
}

/** `"1"` is the stored range placeholder while the first refresh is pending,
 *  so `checkedAt` still limits the refresh to once a day. */
function isCacheVersion(version: string): boolean {
  return version === DAEMON_FALLBACK_RANGE || isExactOneX(version);
}

/** Read the stored cache. A damaged shape or a version that is not 1.x reads
 *  as no cache (REQ-2). */
export function readVersionCache(file: string): VersionCache | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const rec = parsed as Record<string, unknown>;
    const { version, checkedAt } = rec;
    if (typeof version !== "string" || !isCacheVersion(version)) return undefined;
    if (typeof checkedAt !== "number" || !Number.isFinite(checkedAt)) return undefined;
    return { version, checkedAt };
  } catch {
    return undefined;
  }
}

type ChildLike = { unref(): void };

/**
 * Return the daemon package range for a spawn: the exact accepted 1.x version,
 * or `"1"` when the cache holds none (REQ-2). A stale cache is stamped with
 * the current check time and refreshed by a detached child; this function
 * never waits on the network (NFR-1).
 */
export function resolveDaemonVersion(deps: VersionDeps): string {
  const cache = readVersionCache(deps.cacheFile);
  const accepted = cache !== undefined && isExactOneX(cache.version) ? cache.version : undefined;
  const now = deps.now();
  if (cache !== undefined && now - cache.checkedAt < REFRESH_INTERVAL_MS) {
    return accepted ?? DAEMON_FALLBACK_RANGE;
  }
  writeJsonState(deps.cacheFile, {
    version: accepted ?? DAEMON_FALLBACK_RANGE,
    checkedAt: now,
  } satisfies VersionCache);
  spawnRefresh(deps);
  return accepted ?? DAEMON_FALLBACK_RANGE;
}

function spawnRefresh(deps: VersionDeps): void {
  const spawnImpl = deps.spawnImpl ?? Bun.spawn;
  const script =
    `import { refreshVersionCache } from ${JSON.stringify(import.meta.url)};\n` +
    `await refreshVersionCache({ cacheFile: process.argv[1], installed: process.argv[2], fetchImpl: fetch, now: Date.now });`;
  try {
    const child = spawnImpl([process.execPath, "-e", script, deps.cacheFile, deps.installed], {
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    }) as unknown as ChildLike;
    child.unref();
  } catch {
    // A failed refresh spawn leaves the earlier cache in place.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function acceptsDarkf(meta: unknown, installed: string): boolean {
  if (!isRecord(meta)) return false;
  let range: unknown;
  const peers = meta.peerDependencies;
  if (isRecord(peers)) range = peers["@psimona/darkf"] ?? peers.darkf;
  if (range === undefined) {
    const deps = meta.dependencies;
    if (isRecord(deps)) range = deps["@psimona/darkf"] ?? deps.darkf;
  }
  if (range === undefined) return true;
  if (typeof range !== "string") return false;
  return Bun.semver.satisfies(installed, range);
}

/** Choose the newest exact 1.x version whose metadata accepts the running
 *  darkf version. A version with no darkf range accepts every darkf version. */
export function selectNewestDaemonVersion(
  packument: unknown,
  installed: string,
): string | undefined {
  if (!isRecord(packument) || !isRecord(packument.versions)) return undefined;
  let newest: string | undefined;
  for (const [version, meta] of Object.entries(packument.versions)) {
    if (!isExactOneX(version)) continue;
    if (!acceptsDarkf(meta, installed)) continue;
    if (newest === undefined || Bun.semver.order(version, newest) > 0) newest = version;
  }
  return newest;
}

/**
 * Ask the registry for the newest compatible 1.x daemon and write the answer
 * with its check time. When the registry does not answer, the cache keeps the
 * earlier version (REQ-2).
 */
export async function refreshVersionCache(deps: RefreshDeps): Promise<void> {
  try {
    const res = await deps.fetchImpl(REGISTRY_URL, {
      signal: AbortSignal.timeout(REFRESH_FETCH_TIMEOUT_MS),
    });
    if (res.status !== 200) return;
    const body: unknown = await res.json();
    const newest = selectNewestDaemonVersion(body, deps.installed);
    if (newest === undefined) return;
    writeJsonState(deps.cacheFile, {
      version: newest,
      checkedAt: deps.now(),
    } satisfies VersionCache);
  } catch {
    // A failed refresh keeps the earlier cached version.
  }
}
