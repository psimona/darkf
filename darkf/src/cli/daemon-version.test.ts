import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  DAEMON_FALLBACK_RANGE,
  daemonVersionFile,
  REFRESH_INTERVAL_MS,
  readVersionCache,
  refreshVersionCache,
  registryBaseUrl,
  resolveDaemonVersion,
  selectNewestDaemonVersion,
  type VersionDeps,
} from "./daemon-version.ts";

const NOW = 1_793_000_000_000;
const OLD = NOW - REFRESH_INTERVAL_MS - 1;
const INSTALLED = "0.12.0";
const ADDRESS = "https://bp.example.test";
const REGISTRY = "https://bp.example.test/npm";

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-daemon-version-"));
  roots.push(dir);
  return dir;
}

function cachePath(): string {
  return join(scratch(), "darkf", "daemon-version.json");
}

function seedCache(file: string, content: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
}

function rawCache(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function spawnStub(): {
  spawnImpl: typeof Bun.spawn;
  calls: Array<{ argv: string[]; opts: unknown }>;
  unrefs: () => number;
} {
  let unrefs = 0;
  const calls: Array<{ argv: string[]; opts: unknown }> = [];
  const spawnImpl = ((argv: unknown, opts?: unknown) => {
    calls.push({ argv: [...(argv as string[])], opts });
    return {
      unref() {
        unrefs += 1;
      },
    };
  }) as unknown as typeof Bun.spawn;
  return { spawnImpl, calls, unrefs: () => unrefs };
}

function versionDeps(overrides: Partial<VersionDeps> = {}): VersionDeps {
  return {
    cacheFile: cachePath(),
    backplaneAddress: ADDRESS,
    now: () => NOW,
    fetchImpl: (async () => {
      throw new Error("resolve must not call the network");
    }) as unknown as typeof fetch,
    spawnImpl: spawnStub().spawnImpl,
    installed: INSTALLED,
    ...overrides,
  };
}

function fetchReturning(
  body: string,
  status = 200,
): { fetchImpl: typeof fetch; calls: Array<{ url: string; init: unknown }> } {
  const calls: Array<{ url: string; init: unknown }> = [];
  const fetchImpl = (async (input: unknown, init?: unknown) => {
    calls.push({ url: String(input), init });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

// --- cache path ---

describe("daemonVersionFile", () => {
  test("uses XDG_STATE_HOME when it has a value (REQ-2)", () => {
    expect(daemonVersionFile({ HOME: "/home/u", XDG_STATE_HOME: "/state" })).toBe(
      join("/state", "darkf", "daemon-version.json"),
    );
  });

  test("falls back to HOME/.local/state when XDG_STATE_HOME is absent or empty (REQ-2)", () => {
    expect(daemonVersionFile({ HOME: "/home/u" })).toBe(
      join("/home/u", ".local", "state", "darkf", "daemon-version.json"),
    );
    expect(daemonVersionFile({ HOME: "/home/u", XDG_STATE_HOME: "" })).toBe(
      join("/home/u", ".local", "state", "darkf", "daemon-version.json"),
    );
  });
});

// --- registry base URL ---

describe("registryBaseUrl", () => {
  test("trims whitespace and trailing slashes and appends /npm (REQ-2)", () => {
    expect(registryBaseUrl("https://bp.example.test")).toBe("https://bp.example.test/npm");
    expect(registryBaseUrl("  https://bp.example.test///  ")).toBe("https://bp.example.test/npm");
  });

  test("a missing or blank address returns undefined (REQ-2)", () => {
    expect(registryBaseUrl(undefined)).toBeUndefined();
    expect(registryBaseUrl("")).toBeUndefined();
    expect(registryBaseUrl("   ")).toBeUndefined();
    expect(registryBaseUrl("///")).toBeUndefined();
  });
});

// --- cache reader ---

describe("readVersionCache", () => {
  test("absent and damaged files read as no cache (REQ-5)", () => {
    const file = cachePath();
    expect(readVersionCache(file, REGISTRY)).toBeUndefined();

    seedCache(file, "{not json");
    expect(readVersionCache(file, REGISTRY)).toBeUndefined();

    seedCache(file, "null");
    expect(readVersionCache(file, REGISTRY)).toBeUndefined();
  });

  test("a bad shape reads as no cache (REQ-5)", () => {
    const badShapes: unknown[] = [
      {},
      { version: 12, registry: REGISTRY, checkedAt: NOW },
      { version: "0.1.0", registry: REGISTRY, checkedAt: "now" },
      { version: "0.1.0", registry: REGISTRY },
      { version: "0.1.0", checkedAt: NOW },
      { version: "0.1.0", registry: REGISTRY, checkedAt: Number.POSITIVE_INFINITY },
    ];
    for (const shape of badShapes) {
      const file = cachePath();
      seedCache(file, shape);
      expect(readVersionCache(file, REGISTRY)).toBeUndefined();
    }
  });

  test("a version that is not 0.x or 1.x reads as no cache (REQ-3, REQ-5)", () => {
    for (const version of ["2.0.0", "0.9", "1.2", "latest", ""]) {
      const file = cachePath();
      seedCache(file, { version, registry: REGISTRY, checkedAt: NOW });
      expect(readVersionCache(file, REGISTRY)).toBeUndefined();
    }
  });

  test("the old 1 placeholder reads as no cache (REQ-4, REQ-5)", () => {
    const file = cachePath();
    seedCache(file, { version: "1", registry: REGISTRY, checkedAt: NOW });
    expect(readVersionCache(file, REGISTRY)).toBeUndefined();
  });

  test("a valid exact 0.x or 1.x cache round-trips for its registry (REQ-3, REQ-5)", () => {
    for (const version of ["0.1.0", "0.12.0", "1.4.0", "1.5.0-beta.1"]) {
      const file = cachePath();
      seedCache(file, { version, registry: REGISTRY, checkedAt: NOW });
      expect(readVersionCache(file, REGISTRY)).toEqual({
        version,
        registry: REGISTRY,
        checkedAt: NOW,
      });
    }
  });

  test("the stored range placeholder keeps the check time readable (REQ-4)", () => {
    const file = cachePath();
    seedCache(file, { version: DAEMON_FALLBACK_RANGE, registry: REGISTRY, checkedAt: NOW });
    expect(readVersionCache(file, REGISTRY)).toEqual({
      version: "0",
      registry: REGISTRY,
      checkedAt: NOW,
    });
  });

  test("a cache from another registry reads as no cache (REQ-5)", () => {
    const file = cachePath();
    seedCache(file, { version: "1.4.0", registry: "https://old.test/npm", checkedAt: NOW });
    expect(readVersionCache(file, REGISTRY)).toBeUndefined();
  });

  test("a cache read without a registry base reads as no cache (REQ-5)", () => {
    const file = cachePath();
    seedCache(file, { version: "1.4.0", registry: REGISTRY, checkedAt: NOW });
    expect(readVersionCache(file, undefined)).toBeUndefined();
  });
});

// --- version rule ---

describe("resolveDaemonVersion", () => {
  test("a fresh exact 1.x cache returns it with no write, spawn, or network (REQ-3, NFR-1)", () => {
    const file = cachePath();
    seedCache(file, { version: "1.4.0", registry: REGISTRY, checkedAt: NOW - 1000 });
    const stub = spawnStub();

    const version = resolveDaemonVersion(
      versionDeps({ cacheFile: file, spawnImpl: stub.spawnImpl }),
    );

    expect(version).toBe("1.4.0");
    expect(rawCache(file)).toBe(
      JSON.stringify({ version: "1.4.0", registry: REGISTRY, checkedAt: NOW - 1000 }),
    );
    expect(stub.calls).toEqual([]);
  });

  test("a fresh exact 0.x cache returns it with no write, spawn, or network (REQ-3, NFR-1)", () => {
    const file = cachePath();
    seedCache(file, { version: "0.1.0", registry: REGISTRY, checkedAt: NOW - 1000 });
    const stub = spawnStub();

    const version = resolveDaemonVersion(
      versionDeps({ cacheFile: file, spawnImpl: stub.spawnImpl }),
    );

    expect(version).toBe("0.1.0");
    expect(stub.calls).toEqual([]);
  });

  test("no cache returns the range 0, stamps the check time, and spawns the detached refresh (REQ-4)", () => {
    const file = cachePath();
    const stub = spawnStub();

    const version = resolveDaemonVersion(
      versionDeps({ cacheFile: file, spawnImpl: stub.spawnImpl }),
    );

    expect(version).toBe("0");
    expect(readVersionCache(file, REGISTRY)).toEqual({
      version: "0",
      registry: REGISTRY,
      checkedAt: NOW,
    });
    expect(stub.calls.length).toBe(1);
    const call = stub.calls[0]!;
    expect(call.argv[0]).toBe(process.execPath);
    expect(call.argv[1]).toBe("-e");
    expect(call.argv[2]).toContain("refreshVersionCache");
    expect(call.argv[3]).toBe(file);
    expect(call.argv[4]).toBe(INSTALLED);
    expect(call.argv[5]).toBe(REGISTRY);
    expect(call.opts).toEqual({ detached: true, stdio: ["ignore", "ignore", "ignore"] });
    expect(stub.unrefs()).toBe(1);
  });

  test("a stale exact version is kept while checkedAt is stamped and a refresh spawns (REQ-3)", () => {
    const file = cachePath();
    seedCache(file, { version: "1.4.0", registry: REGISTRY, checkedAt: OLD });
    const stub = spawnStub();

    const version = resolveDaemonVersion(
      versionDeps({ cacheFile: file, spawnImpl: stub.spawnImpl }),
    );

    expect(version).toBe("1.4.0");
    expect(readVersionCache(file, REGISTRY)).toEqual({
      version: "1.4.0",
      registry: REGISTRY,
      checkedAt: NOW,
    });
    expect(stub.calls.length).toBe(1);
  });

  test("one day old is stale; just under one day is fresh (REQ-3)", () => {
    const stale = cachePath();
    seedCache(stale, {
      version: "1.4.0",
      registry: REGISTRY,
      checkedAt: NOW - REFRESH_INTERVAL_MS,
    });
    const staleStub = spawnStub();
    expect(
      resolveDaemonVersion(versionDeps({ cacheFile: stale, spawnImpl: staleStub.spawnImpl })),
    ).toBe("1.4.0");
    expect(staleStub.calls.length).toBe(1);

    const fresh = cachePath();
    seedCache(fresh, {
      version: "1.4.0",
      registry: REGISTRY,
      checkedAt: NOW - REFRESH_INTERVAL_MS + 1,
    });
    const freshStub = spawnStub();
    expect(
      resolveDaemonVersion(versionDeps({ cacheFile: fresh, spawnImpl: freshStub.spawnImpl })),
    ).toBe("1.4.0");
    expect(freshStub.calls.length).toBe(0);
  });

  test("a fresh placeholder returns the range 0 without another refresh (REQ-4)", () => {
    const file = cachePath();
    seedCache(file, { version: "0", registry: REGISTRY, checkedAt: NOW - 1000 });
    const stub = spawnStub();

    expect(resolveDaemonVersion(versionDeps({ cacheFile: file, spawnImpl: stub.spawnImpl }))).toBe(
      "0",
    );
    expect(stub.calls).toEqual([]);
  });

  test("a failed refresh spawn leaves the stamped cache and returns the version (REQ-4)", () => {
    const file = cachePath();
    const spawnImpl = (() => {
      throw new Error("spawn failed");
    }) as unknown as typeof Bun.spawn;

    expect(resolveDaemonVersion(versionDeps({ cacheFile: file, spawnImpl }))).toBe("0");
    expect(readVersionCache(file, REGISTRY)).toEqual({
      version: "0",
      registry: REGISTRY,
      checkedAt: NOW,
    });
  });

  test("a future check time is fresh and triggers no refresh (REQ-3)", () => {
    const file = cachePath();
    seedCache(file, { version: "1.4.0", registry: REGISTRY, checkedAt: NOW + 10_000 });
    const stub = spawnStub();

    expect(resolveDaemonVersion(versionDeps({ cacheFile: file, spawnImpl: stub.spawnImpl }))).toBe(
      "1.4.0",
    );
    expect(stub.calls).toEqual([]);
  });

  test("a cache from another registry is ignored and refreshed for the current registry (REQ-5)", () => {
    const file = cachePath();
    seedCache(file, { version: "1.4.0", registry: "https://old.test/npm", checkedAt: NOW - 1000 });
    const stub = spawnStub();

    const version = resolveDaemonVersion(
      versionDeps({ cacheFile: file, spawnImpl: stub.spawnImpl }),
    );

    expect(version).toBe("0");
    expect(readVersionCache(file, REGISTRY)).toEqual({
      version: "0",
      registry: REGISTRY,
      checkedAt: NOW,
    });
    expect(stub.calls.length).toBe(1);
    expect(stub.calls[0]!.argv[5]).toBe(REGISTRY);
  });

  test("the old cache shape without a registry is ignored and refreshed (REQ-5)", () => {
    const file = cachePath();
    seedCache(file, { version: "1.4.0", checkedAt: NOW - 1000 });
    const stub = spawnStub();

    expect(resolveDaemonVersion(versionDeps({ cacheFile: file, spawnImpl: stub.spawnImpl }))).toBe(
      "0",
    );
    expect(stub.calls.length).toBe(1);
  });

  test("no backplane address treats the cache as absent and skips the refresh (REQ-2)", () => {
    const file = cachePath();
    const stub = spawnStub();

    expect(
      resolveDaemonVersion(
        versionDeps({ cacheFile: file, backplaneAddress: undefined, spawnImpl: stub.spawnImpl }),
      ),
    ).toBe("0");
    expect(existsSync(file)).toBe(false);
    expect(stub.calls).toEqual([]);
  });
});

// --- registry selection ---

describe("selectNewestDaemonVersion", () => {
  test("picks the newest compatible 1.x version and excludes others", () => {
    const packument = {
      versions: {
        "1.0.0": { peerDependencies: { "@psimona/darkf": "^0.11.0" } },
        "1.2.0": { peerDependencies: { "@psimona/darkf": "^0.12.0" } },
        "1.10.0": { peerDependencies: { "@psimona/darkf": ">=0.12.0" } },
        "1.11.0": { peerDependencies: { "@psimona/darkf": "^0.11.0" } },
        "2.0.0": { peerDependencies: { "@psimona/darkf": "^0.12.0" } },
        "0.9.0": {},
      },
    };

    expect(selectNewestDaemonVersion(packument, INSTALLED)).toBe("1.10.0");
  });

  test("picks a compatible 0.x version and accepts an optional exact peer (REQ-3)", () => {
    const packument = {
      versions: {
        "0.1.0": {
          peerDependencies: { "@psimona/darkf": "0.12.0" },
          peerDependenciesMeta: { "@psimona/darkf": { optional: true } },
        },
        "0.2.0": { peerDependencies: { "@psimona/darkf": "^0.13.0" } },
      },
    };

    expect(selectNewestDaemonVersion(packument, INSTALLED)).toBe("0.1.0");
  });

  test("a compatible 1.x entry wins over 0.x (REQ-3)", () => {
    const packument = {
      versions: {
        "0.5.0": {},
        "1.0.0": {},
      },
    };

    expect(selectNewestDaemonVersion(packument, INSTALLED)).toBe("1.0.0");
  });

  test("a version without a darkf range accepts the running version", () => {
    const packument = {
      versions: {
        "1.2.0": {},
        "1.3.0": { peerDependencies: {} },
        "1.4.0": { dependencies: { other: "^1.0.0" } },
      },
    };

    expect(selectNewestDaemonVersion(packument, INSTALLED)).toBe("1.4.0");
  });

  test("reads the darkf range from short peer and dependency keys", () => {
    expect(
      selectNewestDaemonVersion(
        {
          versions: {
            "1.1.0": { peerDependencies: { darkf: "^0.12.0" } },
            "1.2.0": { dependencies: { darkf: "^0.12.0" } },
          },
        },
        INSTALLED,
      ),
    ).toBe("1.2.0");

    expect(
      selectNewestDaemonVersion(
        {
          versions: {
            "1.1.0": { peerDependencies: { "@psimona/darkf": "^0.12.0" } },
            "1.2.0": { dependencies: { "@psimona/darkf": "^0.12.0" } },
          },
        },
        INSTALLED,
      ),
    ).toBe("1.2.0");
  });

  test("rejects a non-string range and a non-object version metadata", () => {
    const packument = {
      versions: {
        "1.1.0": { peerDependencies: { "@psimona/darkf": 12 } },
        "1.2.0": { peerDependencies: { "@psimona/darkf": ">=0.12.0" } },
        "1.3.0": null,
        "1.4.0": "bad",
      },
    };

    expect(selectNewestDaemonVersion(packument, INSTALLED)).toBe("1.2.0");
  });

  test("malformed packuments return undefined", () => {
    const bad: unknown[] = [
      undefined,
      null,
      [],
      {},
      { versions: null },
      { versions: [] },
      { versions: "1.0.0" },
      { versions: {} },
    ];
    for (const packument of bad) {
      expect(selectNewestDaemonVersion(packument, INSTALLED)).toBeUndefined();
    }
  });

  test("no compatible 0.x or 1.x version returns undefined", () => {
    const packument = {
      versions: {
        "0.1.0": { peerDependencies: { "@psimona/darkf": "^0.11.0" } },
        "1.0.0": { peerDependencies: { "@psimona/darkf": "^0.11.0" } },
        "2.0.0": { peerDependencies: { "@psimona/darkf": "^0.12.0" } },
      },
    };

    expect(selectNewestDaemonVersion(packument, INSTALLED)).toBeUndefined();
  });
});

// --- detached refresh work ---

describe("refreshVersionCache", () => {
  const refreshDeps = (
    cacheFile: string,
    fetchImpl: typeof fetch,
    overrides: { installed?: string; now?: () => number; registryBase?: string } = {},
  ) => ({
    cacheFile,
    registryBase: overrides.registryBase ?? REGISTRY,
    fetchImpl,
    installed: overrides.installed ?? INSTALLED,
    now: overrides.now ?? (() => NOW + 500),
  });

  test("writes the newest compatible version and registry from the backplane (REQ-2, REQ-3, REQ-5)", async () => {
    const file = cachePath();
    seedCache(file, { version: "1.2.0", registry: "https://old.test/npm", checkedAt: OLD });
    const { fetchImpl, calls } = fetchReturning(
      JSON.stringify({
        versions: {
          "1.2.0": { peerDependencies: { "@psimona/darkf": "^0.12.0" } },
          "1.8.0": { peerDependencies: { "@psimona/darkf": "^0.12.0" } },
          "2.0.0": { peerDependencies: { "@psimona/darkf": "^0.12.0" } },
        },
      }),
    );

    await refreshVersionCache(refreshDeps(file, fetchImpl));

    expect(calls.length).toBe(1);
    expect(calls[0]!.url).toBe(`${REGISTRY}/darkf-daemon`);
    expect((calls[0]!.init as { signal?: unknown }).signal).toBeInstanceOf(AbortSignal);
    expect(readVersionCache(file, REGISTRY)).toEqual({
      version: "1.8.0",
      registry: REGISTRY,
      checkedAt: NOW + 500,
    });
  });

  test("writes a compatible 0.x version from an optional exact peer (REQ-3)", async () => {
    const file = cachePath();
    seedCache(file, { version: "0", registry: REGISTRY, checkedAt: OLD });
    const { fetchImpl } = fetchReturning(
      JSON.stringify({
        versions: {
          "0.1.0": {
            peerDependencies: { "@psimona/darkf": "0.12.0" },
            peerDependenciesMeta: { "@psimona/darkf": { optional: true } },
          },
        },
      }),
    );

    await refreshVersionCache(refreshDeps(file, fetchImpl));

    expect(readVersionCache(file, REGISTRY)).toEqual({
      version: "0.1.0",
      registry: REGISTRY,
      checkedAt: NOW + 500,
    });
  });

  test("a non-200 registry reply keeps the earlier cache (REQ-5)", async () => {
    const file = cachePath();
    seedCache(file, { version: "1.2.0", registry: REGISTRY, checkedAt: OLD });
    const before = rawCache(file)!;
    const { fetchImpl } = fetchReturning("registry down", 503);

    await refreshVersionCache(refreshDeps(file, fetchImpl));

    expect(rawCache(file)).toBe(before);
  });

  test("a rejected fetch keeps the earlier cache and never throws (REQ-5)", async () => {
    const file = cachePath();
    seedCache(file, { version: "1.2.0", registry: REGISTRY, checkedAt: OLD });
    const before = rawCache(file)!;
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;

    await refreshVersionCache(refreshDeps(file, fetchImpl));

    expect(rawCache(file)).toBe(before);
  });

  test("malformed JSON keeps the earlier cache (REQ-5)", async () => {
    const file = cachePath();
    seedCache(file, { version: "1.2.0", registry: REGISTRY, checkedAt: OLD });
    const before = rawCache(file)!;
    const { fetchImpl } = fetchReturning("not json at all");

    await refreshVersionCache(refreshDeps(file, fetchImpl));

    expect(rawCache(file)).toBe(before);
  });

  test("no compatible version keeps the earlier cache (REQ-5)", async () => {
    const file = cachePath();
    seedCache(file, { version: "1.2.0", registry: REGISTRY, checkedAt: OLD });
    const before = rawCache(file)!;
    const { fetchImpl } = fetchReturning(
      JSON.stringify({
        versions: {
          "1.0.0": { peerDependencies: { "@psimona/darkf": "^0.11.0" } },
          "2.0.0": { peerDependencies: { "@psimona/darkf": "^0.12.0" } },
        },
      }),
    );

    await refreshVersionCache(refreshDeps(file, fetchImpl));

    expect(rawCache(file)).toBe(before);
  });
});
