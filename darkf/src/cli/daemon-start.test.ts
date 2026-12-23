import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type StartDeps, startDaemon } from "./daemon-start.ts";
import { readVersionCache } from "./daemon-version.ts";
import { LOGIN_ADDRESS_ENV, LOGIN_TOKEN_ENV } from "./login-source.ts";

const NOW = 1_793_000_000_000;
const INSTALLED = "0.12.0";
const EXAMPLE_REGISTRY = "https://example.test/npm";
const ENV_REGISTRY = "https://env.example.test/npm";

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-daemon-start-"));
  roots.push(dir);
  return dir;
}

function project(): { root: string; cwd: string; stateHome: string } {
  const root = scratch();
  mkdirSync(join(root, ".git"));
  const cwd = join(root, "packages", "app");
  mkdirSync(cwd, { recursive: true });
  const stateHome = join(root, "state");
  return { root, cwd, stateHome };
}

function envFor(stateHome: string, extra: Record<string, string | undefined> = {}) {
  return { HOME: stateHome, XDG_STATE_HOME: stateHome, ...extra };
}

function cachePath(stateHome: string): string {
  return join(stateHome, "darkf", "daemon-version.json");
}

function seedVersion(
  stateHome: string,
  version: string,
  checkedAt: number,
  registry = EXAMPLE_REGISTRY,
): void {
  mkdirSync(join(stateHome, "darkf"), { recursive: true });
  writeFileSync(cachePath(stateHome), JSON.stringify({ version, registry, checkedAt }));
}

function seedLogin(stateHome: string, address: string): void {
  mkdirSync(join(stateHome, "darkf"), { recursive: true });
  writeFileSync(
    join(stateHome, "darkf", "login.json"),
    JSON.stringify({ version: 1, address, authenticated: true }),
  );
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

function startDeps(
  env: Record<string, string | undefined>,
  cwd: string,
  spawnImpl: typeof Bun.spawn,
  overrides: Partial<StartDeps> = {},
): StartDeps {
  return {
    env,
    cwd,
    now: () => NOW,
    fetchImpl: (async () => {
      throw new Error("start must not call the network");
    }) as unknown as typeof fetch,
    spawnImpl,
    installed: INSTALLED,
    ...overrides,
  };
}

describe("startDaemon", () => {
  test("no login skips the spawn and reads no cache or network (REQ-1, D-5)", () => {
    const { cwd, stateHome } = project();
    const stub = spawnStub();

    const result = startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl));

    expect(result).toEqual({ kind: "skipped", reason: "no login" });
    expect(stub.calls).toEqual([]);
    expect(existsSync(cachePath(stateHome))).toBe(false);
  });

  test("a stored login spawns bun x --registry darkf-daemon@<version> --root <root> detached (REQ-1, REQ-2)", () => {
    const { root, cwd, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedVersion(stateHome, "1.4.0", NOW - 1_000);
    const stub = spawnStub();

    const result = startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl));

    expect(result).toEqual({ kind: "started" });
    expect(stub.calls.length).toBe(1);
    expect(stub.calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      EXAMPLE_REGISTRY,
      "darkf-daemon@1.4.0",
      "--root",
      root,
    ]);
    expect(stub.calls[0]!.opts).toEqual({
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    expect(stub.unrefs()).toBe(1);
  });

  test("a stored login address with trailing slashes derives the same registry base (REQ-2)", () => {
    const { root, cwd, stateHome } = project();
    seedLogin(stateHome, "https://example.test///");
    seedVersion(stateHome, "0.1.0", NOW - 1_000);
    const stub = spawnStub();

    expect(startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl))).toEqual({
      kind: "started",
    });
    expect(stub.calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      EXAMPLE_REGISTRY,
      "darkf-daemon@0.1.0",
      "--root",
      root,
    ]);
  });

  test("an environment login starts the daemon with its address registry and leaks no token (REQ-1, D-6, D-10)", () => {
    const { cwd, stateHome } = project();
    seedVersion(stateHome, "1.4.0", NOW - 1_000, ENV_REGISTRY);
    const token = "secret-token-value";
    const env = envFor(stateHome, {
      [LOGIN_ADDRESS_ENV]: "https://env.example.test",
      [LOGIN_TOKEN_ENV]: token,
    });
    const stub = spawnStub();

    const result = startDaemon(startDeps(env, cwd, stub.spawnImpl));

    expect(result).toEqual({ kind: "started" });
    expect(stub.calls.length).toBe(1);
    expect(stub.calls[0]!.argv).toContain("--registry");
    expect(stub.calls[0]!.argv).toContain(ENV_REGISTRY);
    expect(stub.calls[0]!.argv).toContain("darkf-daemon@1.4.0");
    expect(JSON.stringify(stub.calls[0])).not.toContain(token);
    expect(stub.calls[0]!.argv.join(" ")).not.toContain("@latest");
  });

  test("a partial environment login without a stored login starts nothing (REQ-1, D-5)", () => {
    const { cwd, stateHome } = project();
    const env = envFor(stateHome, { [LOGIN_ADDRESS_ENV]: "https://env.example.test" });
    const stub = spawnStub();

    expect(startDaemon(startDeps(env, cwd, stub.spawnImpl))).toEqual({
      kind: "skipped",
      reason: "no login",
    });
    expect(stub.calls).toEqual([]);
  });

  test("no cache spawns the range 0 with the registry and delegates the daily refresh (REQ-2, REQ-4)", () => {
    const { root, cwd, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    const stub = spawnStub();

    const result = startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl));

    expect(result).toEqual({ kind: "started" });
    expect(stub.calls.length).toBe(2);
    const refresh = stub.calls[0]!;
    expect(refresh.argv[0]).toBe(process.execPath);
    expect(refresh.argv[1]).toBe("-e");
    expect(refresh.argv[4]).toBe(INSTALLED);
    expect(refresh.argv[5]).toBe(EXAMPLE_REGISTRY);
    const daemon = stub.calls[1]!;
    expect(daemon.argv).toEqual([
      "bun",
      "x",
      "--registry",
      EXAMPLE_REGISTRY,
      "darkf-daemon@0",
      "--root",
      root,
    ]);
    expect(daemon.opts).toEqual({
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    expect(stub.unrefs()).toBe(2);
    expect(readVersionCache(cachePath(stateHome), EXAMPLE_REGISTRY)).toEqual({
      version: "0",
      registry: EXAMPLE_REGISTRY,
      checkedAt: NOW,
    });
  });

  test("a stale exact version starts that version and refreshes through the injected spawn (REQ-2)", () => {
    const { root, cwd, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedVersion(stateHome, "1.9.0", NOW - 25 * 60 * 60 * 1000);
    const stub = spawnStub();

    expect(startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl))).toEqual({
      kind: "started",
    });
    expect(stub.calls.length).toBe(2);
    expect(stub.calls[1]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      EXAMPLE_REGISTRY,
      "darkf-daemon@1.9.0",
      "--root",
      root,
    ]);
  });

  test("a cache from another registry is ignored and the range 0 spawns with a refresh (REQ-5)", () => {
    const { root, cwd, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedVersion(stateHome, "1.4.0", NOW - 1_000, "https://old.example.test/npm");
    const stub = spawnStub();

    expect(startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl))).toEqual({
      kind: "started",
    });
    expect(stub.calls.length).toBe(2);
    expect(stub.calls[0]!.argv[5]).toBe(EXAMPLE_REGISTRY);
    expect(stub.calls[1]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      EXAMPLE_REGISTRY,
      "darkf-daemon@0",
      "--root",
      root,
    ]);
  });

  test("a spawn failure returns failed and the command continues (REQ-1)", () => {
    const { cwd, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedVersion(stateHome, "1.4.0", NOW - 1_000);
    const spawnImpl = (() => {
      throw new Error("spawn failed");
    }) as unknown as typeof Bun.spawn;

    expect(startDaemon(startDeps(envFor(stateHome), cwd, spawnImpl))).toEqual({
      kind: "failed",
      reason: "spawn failed",
    });
  });

  test("uses process.env when no env is supplied (REQ-1)", () => {
    const { cwd, stateHome } = project();
    const savedHome = process.env.HOME;
    const savedXdg = process.env.XDG_STATE_HOME;
    const savedAddress = process.env[LOGIN_ADDRESS_ENV];
    const savedToken = process.env[LOGIN_TOKEN_ENV];
    const stub = spawnStub();
    try {
      process.env.HOME = stateHome;
      process.env.XDG_STATE_HOME = stateHome;
      delete process.env[LOGIN_ADDRESS_ENV];
      delete process.env[LOGIN_TOKEN_ENV];

      expect(startDaemon(startDeps({}, cwd, stub.spawnImpl, { env: undefined }))).toEqual({
        kind: "skipped",
        reason: "no login",
      });
      expect(stub.calls).toEqual([]);
    } finally {
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
      if (savedXdg === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = savedXdg;
      if (savedAddress === undefined) delete process.env[LOGIN_ADDRESS_ENV];
      else process.env[LOGIN_ADDRESS_ENV] = savedAddress;
      if (savedToken === undefined) delete process.env[LOGIN_TOKEN_ENV];
      else process.env[LOGIN_TOKEN_ENV] = savedToken;
    }
  });
});
