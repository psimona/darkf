// Daemon version cache and detached daily registry refresh
// (docs/specs/daemon-cli-registry/spec.md, and the version rule of
// docs/specs/daemon-hook/design.md). The command reads only the cache and
// never waits on the network (REQ-2, NFR-1). A detached child refreshes the
// cache at most once a day with the newest compatible 0.x or 1.x daemon
// version from the backplane registry.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VersionCache } from "./daemon-types.ts";
import { writeJsonState } from "./state-file.ts";

export const DAEMON_PACKAGE = "darkf-daemon";
export const DAEMON_FALLBACK_RANGE = "0";
export const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const REFRESH_FETCH_TIMEOUT_MS = 2_000;

// Trust boundary: the registry answer is untrusted input. Only an exact 0.x
// or 1.x semver version may reach a spawn argument (REQ-3).
const DAEMON_VERSION_RE = /^[01]\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export interface VersionDeps {
  cacheFile: string;
  backplaneAddress?: string;
  now(): number;
  fetchImpl: typeof fetch;
  spawnImpl?: typeof Bun.spawn;
  installed: string;
}

export interface RefreshDeps {
  cacheFile: string;
  registryBase: string;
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

/** Derive the registry base URL from the backplane address: trim whitespace
 *  and trailing slashes, then append `/npm`. A blank address returns
 *  undefined (REQ-2). */
export function registryBaseUrl(address: string | undefined): string | undefined {
  const trimmed = (address ?? "").trim().replace(/\/+$/, "");
  if (trimmed === "") return undefined;
  return `${trimmed}/npm`;
}

function isExactVersion(version: string): boolean {
  return DAEMON_VERSION_RE.test(version);
}

/** `"0"` is the stored range placeholder while the first refresh is pending,
 *  so `checkedAt` still limits the refresh to once a day. */
function isCacheVersion(version: string): boolean {
  return version === DAEMON_FALLBACK_RANGE || isExactVersion(version);
}

/** Read the stored cache for `registryBase`. A damaged shape, a missing or
 *  different registry, a version that is not 0.x or 1.x, or the old `1`
 *  placeholder reads as no cache (REQ-3, REQ-5). */
export function readVersionCache(
  file: string,
  registryBase: string | undefined,
): VersionCache | undefined {
  if (registryBase === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const rec = parsed as Record<string, unknown>;
    const { version, registry, checkedAt } = rec;
    if (typeof version !== "string" || !isCacheVersion(version)) return undefined;
    if (typeof registry !== "string" || registry !== registryBase) return undefined;
    if (typeof checkedAt !== "number" || !Number.isFinite(checkedAt)) return undefined;
    return { version, registry, checkedAt };
  } catch {
    return undefined;
  }
}

type ChildLike = { unref(): void };

/**
 * Return the daemon package range for a spawn: the exact accepted 0.x or 1.x
 * version, or `"0"` when the cache holds none (REQ-3, REQ-4). A stale cache is
 * stamped with the current check time and refreshed by a detached child; this
 * function never waits on the network (NFR-1). With no backplane address it
 * treats the cache as absent and starts no refresh (REQ-2).
 */
export function resolveDaemonVersion(deps: VersionDeps): string {
  const registryBase = registryBaseUrl(deps.backplaneAddress);
  if (registryBase === undefined) return DAEMON_FALLBACK_RANGE;
  const cache = readVersionCache(deps.cacheFile, registryBase);
  const accepted = cache !== undefined && isExactVersion(cache.version) ? cache.version : undefined;
  const now = deps.now();
  if (cache !== undefined && now - cache.checkedAt < REFRESH_INTERVAL_MS) {
    return accepted ?? DAEMON_FALLBACK_RANGE;
  }
  writeJsonState(deps.cacheFile, {
    version: accepted ?? DAEMON_FALLBACK_RANGE,
    registry: registryBase,
    checkedAt: now,
  } satisfies VersionCache);
  spawnRefresh(deps, registryBase);
  return accepted ?? DAEMON_FALLBACK_RANGE;
}

function spawnRefresh(deps: VersionDeps, registryBase: string): void {
  const spawnImpl = deps.spawnImpl ?? Bun.spawn;
  const script =
    `import { refreshVersionCache } from ${JSON.stringify(import.meta.url)};\n` +
    `await refreshVersionCache({ cacheFile: process.argv[1], installed: process.argv[2], registryBase: process.argv[3], fetchImpl: fetch, now: Date.now });`;
  try {
    const child = spawnImpl(
      [process.execPath, "-e", script, deps.cacheFile, deps.installed, registryBase],
      {
        detached: true,
        stdio: ["ignore", "ignore", "ignore"],
      },
    ) as unknown as ChildLike;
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

/** Choose the newest exact 0.x or 1.x version whose metadata accepts the
 *  running darkf version. A version with no darkf range accepts every darkf
 *  version. */
export function selectNewestDaemonVersion(
  packument: unknown,
  installed: string,
): string | undefined {
  if (!isRecord(packument) || !isRecord(packument.versions)) return undefined;
  let newest: string | undefined;
  for (const [version, meta] of Object.entries(packument.versions)) {
    if (!isExactVersion(version)) continue;
    if (!acceptsDarkf(meta, installed)) continue;
    if (newest === undefined || Bun.semver.order(version, newest) > 0) newest = version;
  }
  return newest;
}

/**
 * Ask the registry for the newest compatible 0.x or 1.x daemon and write the
 * answer with its registry and check time. When the registry does not answer,
 * the cache keeps the earlier version (REQ-3, REQ-5).
 */
export async function refreshVersionCache(deps: RefreshDeps): Promise<void> {
  try {
    const res = await deps.fetchImpl(`${deps.registryBase}/${DAEMON_PACKAGE}`, {
      signal: AbortSignal.timeout(REFRESH_FETCH_TIMEOUT_MS),
    });
    if (res.status !== 200) return;
    const body: unknown = await res.json();
    const newest = selectNewestDaemonVersion(body, deps.installed);
    if (newest === undefined) return;
    writeJsonState(deps.cacheFile, {
      version: newest,
      registry: deps.registryBase,
      checkedAt: deps.now(),
    } satisfies VersionCache);
  } catch {
    // A failed refresh keeps the earlier cached version.
  }
}
