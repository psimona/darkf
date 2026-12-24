import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type StartDeps, startDaemon } from "./daemon-start.ts";
import { LOGIN_ADDRESS_ENV, LOGIN_TOKEN_ENV } from "./login-source.ts";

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
    spawnImpl,
    ...overrides,
  };
}

describe("startDaemon", () => {
  test("no login skips the spawn and reads no state (REQ-1, D-5)", () => {
    const { cwd, stateHome } = project();
    const stub = spawnStub();

    const result = startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl));

    expect(result).toEqual({ kind: "skipped", reason: "no login" });
    expect(stub.calls).toEqual([]);
    expect(existsSync(join(stateHome, "darkf"))).toBe(false);
  });

  test("a stored login spawns the latest daemon from its registry detached (REQ-1, REQ-2)", () => {
    const { root, cwd, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    const stub = spawnStub();

    const result = startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl));

    expect(result).toEqual({ kind: "started" });
    expect(stub.calls.length).toBe(1);
    expect(stub.calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      EXAMPLE_REGISTRY,
      "darkf-daemon@latest",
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
    const stub = spawnStub();

    expect(startDaemon(startDeps(envFor(stateHome), cwd, stub.spawnImpl))).toEqual({
      kind: "started",
    });
    expect(stub.calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      EXAMPLE_REGISTRY,
      "darkf-daemon@latest",
      "--root",
      root,
    ]);
  });

  test("an environment login starts the latest daemon with its address registry and leaks no token (REQ-1, D-6, D-10)", () => {
    const { cwd, stateHome } = project();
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
    expect(stub.calls[0]!.argv).toContain("darkf-daemon@latest");
    expect(JSON.stringify(stub.calls[0])).not.toContain(token);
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

  test("an invalid environment login address starts nothing (REQ-3, REQ-4)", () => {
    const { cwd, stateHome } = project();
    const env = envFor(stateHome, {
      [LOGIN_ADDRESS_ENV]: "http://remote.example.test",
      [LOGIN_TOKEN_ENV]: "secret-token-value",
    });
    const stub = spawnStub();

    expect(startDaemon(startDeps(env, cwd, stub.spawnImpl))).toEqual({
      kind: "skipped",
      reason: "no login",
    });
    expect(stub.calls).toEqual([]);
  });

  test("a spawn failure returns failed and the command continues (REQ-1)", () => {
    const { cwd, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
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
