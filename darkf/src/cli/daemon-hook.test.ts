// Offline CLI tests for the daemon hook (docs/specs/daemon-hook/). Every test
// drives the exported command hooks with an injected spawn, clock, and fetch,
// and the running mock daemon process speaks the `tracking` status protocol.
// No test reaches the network or loads the private `darkf-daemon` package
// (REQ-5).
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { listEntries, SCHEMA_VERSION, writeEntry } from "../kit/registry.ts";
import { readVersionCache } from "./daemon-version.ts";
import { type DaemonHookDeps, loginCmd, logoutCmd, startCmd, statusCmd } from "./index.ts";
import { LOGIN_ADDRESS_ENV, LOGIN_TOKEN_ENV } from "./login-source.ts";

const NOW = Date.now();
const INSTALLED = "0.12.0";
const EXAMPLE_REGISTRY = "https://example.test/npm";
const STORED_REGISTRY = "https://stored.example.test/npm";
const LOGIN_REGISTRY = "https://login.example.test/npm";
const ENV_REGISTRY = "https://env.example.test/npm";
const mockScript = join(import.meta.dir, "..", "test", "mock-daemon.ts");
const indexUrl = pathToFileURL(join(import.meta.dir, "index.ts")).href;

const roots: string[] = [];
const mockProcs: Array<ReturnType<typeof Bun.spawn>> = [];

afterAll(async () => {
  for (const proc of mockProcs) {
    if (proc.exitCode === null) proc.kill("SIGKILL");
  }
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-daemon-hook-"));
  roots.push(dir);
  return dir;
}

function project(): { root: string; stateHome: string } {
  const root = scratch();
  mkdirSync(join(root, ".git"));
  const stateHome = join(root, "state");
  mkdirSync(join(stateHome, "darkf"), { recursive: true });
  return { root, stateHome };
}

function stateEnv(
  stateHome: string,
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return { HOME: stateHome, XDG_STATE_HOME: stateHome, ...extra };
}

function cachePath(stateHome: string): string {
  return join(stateHome, "darkf", "daemon-version.json");
}

function socketPath(stateHome: string): string {
  return join(stateHome, "darkf", "daemon.sock");
}

function seedVersion(
  stateHome: string,
  version: string,
  checkedAt: number,
  registry = EXAMPLE_REGISTRY,
): void {
  writeFileSync(cachePath(stateHome), JSON.stringify({ version, registry, checkedAt }));
}

function seedLogin(stateHome: string, address: string, extra: Record<string, unknown> = {}): void {
  writeFileSync(
    join(stateHome, "darkf", "login.json"),
    JSON.stringify({ version: 1, address, authenticated: true, ...extra }),
  );
}

function seedFinishedRun(root: string, runId: string, startedAt = NOW): void {
  writeEntry(root, {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid: process.pid,
    rootDir: root,
    startedAt,
    status: "succeeded",
    finishedAt: startedAt + 10,
  });
}

function hookDeps(
  env: Record<string, string | undefined>,
  cwd: string,
  spawnImpl: typeof Bun.spawn,
  overrides: Partial<DaemonHookDeps> = {},
): DaemonHookDeps {
  return {
    env,
    cwd,
    now: () => NOW,
    fetchImpl: (async () => {
      throw new Error("the daemon hook tests must stay offline");
    }) as unknown as typeof fetch,
    spawnImpl,
    installed: INSTALLED,
    ...overrides,
  };
}

interface SpawnCall {
  argv: string[];
  opts: unknown;
}

function spawnStub(
  handler?: (argv: string[], opts: unknown) => { exited?: Promise<number> } | undefined,
): {
  spawnImpl: typeof Bun.spawn;
  calls: SpawnCall[];
  unrefs: () => number;
} {
  let unrefs = 0;
  const calls: SpawnCall[] = [];
  const spawnImpl = ((argv: unknown, opts?: unknown) => {
    const args = [...(argv as string[])];
    calls.push({ argv: args, opts });
    const extra = handler?.(args, opts) ?? {};
    return {
      unref() {
        unrefs += 1;
      },
      exited: extra.exited ?? Promise.resolve(0),
    };
  }) as unknown as typeof Bun.spawn;
  return { spawnImpl, calls, unrefs: () => unrefs };
}

function captureConsole(method: "log" | "error"): { lines: string[]; restore(): void } {
  const lines: string[] = [];
  const spy = spyOn(console, method).mockImplementation((...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === "string" ? arg : String(arg))).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

interface MockDaemon {
  proc: ReturnType<typeof Bun.spawn>;
  socketPath: string;
  recordPath: string;
}

function startMock(
  stateHome: string,
  options: {
    mode?: "status" | "delay" | "bad-reply" | "no-socket";
    runs?: Record<string, unknown>;
    delayMs?: number;
  } = {},
): MockDaemon {
  const sock = socketPath(stateHome);
  const recordPath = join(stateHome, "darkf", "requests.jsonl");
  const args = [
    process.execPath,
    mockScript,
    "--socket",
    sock,
    "--record",
    recordPath,
    "--mode",
    options.mode ?? "status",
  ];
  if (options.runs !== undefined) args.push("--runs", JSON.stringify(options.runs));
  if (options.delayMs !== undefined) args.push("--delay-ms", String(options.delayMs));
  const proc = Bun.spawn(args, { stdout: "ignore", stderr: "ignore" });
  mockProcs.push(proc);
  return { proc, socketPath: sock, recordPath };
}

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

async function stopMock(proc: ReturnType<typeof Bun.spawn>): Promise<void> {
  if (proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await Promise.race([proc.exited, Bun.sleep(1_000)]);
  if (proc.exitCode === null) {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

function recordedRequests(recordPath: string): string[] {
  const text = readFileSync(recordPath, "utf8").trim();
  return text === "" ? [] : text.split("\n");
}

function writeSimpleWorkflow(root: string): string {
  const dir = join(root, "workflow");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(
    join(dir, "workflow.ts"),
    `export const workflow = {
  initial: "S",
  states: { S: { type: "script", file: "solo.ts", on: { ok: "[*]" } } },
};
`,
  );
  writeFileSync(
    join(dir, "scripts", "solo.ts"),
    `export default function solo() {
  return { event: "ok", output: "done" };
}
`,
  );
  return dir;
}

function killPid(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // The process already exited.
  }
}

describe("daemon hook from darkf status (REQ-1, REQ-2, REQ-4)", () => {
  test("starts the cached 1.x daemon, queries the mock, and prints the reporting block (REQ-1, REQ-2, REQ-4, REQ-5)", async () => {
    const { root, stateHome } = project();
    const token = "secret-login-token";
    seedLogin(stateHome, "https://example.test", { token });
    seedVersion(stateHome, "1.4.0", NOW - 1_000);
    seedFinishedRun(root, "r1", NOW);
    seedFinishedRun(root, "r2", NOW + 1);
    const mock = startMock(stateHome, {
      runs: { r2: { state: "waiting", ackedEntries: 3, totalEntries: 5 } },
    });
    await waitFor(() => existsSync(mock.socketPath), "mock daemon socket");
    const stub = spawnStub();
    const log = captureConsole("log");

    let code = -1;
    try {
      code = await statusCmd([], hookDeps(stateEnv(stateHome), root, stub.spawnImpl));
    } finally {
      log.restore();
      await stopMock(mock.proc);
    }

    const output = log.lines.join("\n");
    expect(code).toBe(7);
    expect(output).toContain("nothing to monitor (most recent finished run: r");
    expect(output).toContain("login: active at https://example.test");
    expect(output).toContain(`daemon: running pid ${mock.proc.pid}`);
    expect(output).toContain("r1: reporting: complete");
    expect(output).toContain("r2: reporting: waiting (3 of 5 entries)");
    expect(output).not.toContain(token);
    expect(output).not.toContain("@latest");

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

    const requests = recordedRequests(mock.recordPath);
    expect(requests.length).toBe(1);
    const request = JSON.parse(requests[0]!) as {
      op: string;
      version: number;
      runs: string[];
    };
    expect(request.op).toBe("status");
    expect(request.version).toBe(1);
    expect([...request.runs].sort()).toEqual(["r1", "r2"]);
  });

  test("keeps the local output and exit code when a run is unknown (REQ-4)", async () => {
    const { root, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedCacheAt(stateHome);
    const stub = spawnStub();
    const log = captureConsole("log");
    const error = captureConsole("error");

    let code = -1;
    try {
      code = await statusCmd(
        ["--run", "missing"],
        hookDeps(stateEnv(stateHome), root, stub.spawnImpl),
      );
    } finally {
      log.restore();
      error.restore();
    }

    expect(code).toBe(4);
    expect(error.lines.join("\n")).toContain("no such run: missing");
    expect(log.lines.join("\n")).toContain("login: active at https://example.test");
    expect(log.lines.join("\n")).toContain("daemon: starting");
    expect(log.lines.join("\n")).toContain("reporting: unknown (starting)");
  });
});

function seedCacheAt(stateHome: string, registry = EXAMPLE_REGISTRY): void {
  seedVersion(stateHome, "1.4.0", NOW - 1_000, registry);
}

describe("version cache in the command hook (REQ-2)", () => {
  test("with no cache, spawns the range 0 with the registry, stamps the cache, and schedules a detached refresh (REQ-2, REQ-4)", async () => {
    const { root, stateHome } = project();
    const token = "env-secret-token";
    const env = stateEnv(stateHome, {
      [LOGIN_ADDRESS_ENV]: "https://env.example.test",
      [LOGIN_TOKEN_ENV]: token,
    });
    seedFinishedRun(root, "r1");
    const mock = startMock(stateHome);
    await waitFor(() => existsSync(mock.socketPath), "mock daemon socket");
    const stub = spawnStub();
    const log = captureConsole("log");

    let code = -1;
    try {
      code = await statusCmd([], hookDeps(env, root, stub.spawnImpl));
    } finally {
      log.restore();
      await stopMock(mock.proc);
    }

    expect(code).toBe(7);
    const output = log.lines.join("\n");
    expect(output).toContain("login: active at https://env.example.test");
    expect(output).toContain(`daemon: running pid ${mock.proc.pid}`);
    expect(output).toContain("r1: reporting: complete");
    expect(output).not.toContain(token);

    expect(stub.calls.length).toBe(2);
    const refresh = stub.calls[0]!;
    expect(refresh.argv[0]).toBe(process.execPath);
    expect(refresh.argv[1]).toBe("-e");
    expect(refresh.argv[4]).toBe(INSTALLED);
    expect(refresh.argv[5]).toBe(ENV_REGISTRY);
    expect(refresh.opts).toEqual({
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    const daemon = stub.calls[1]!;
    expect(daemon.argv).toEqual([
      "bun",
      "x",
      "--registry",
      ENV_REGISTRY,
      "darkf-daemon@0",
      "--root",
      root,
    ]);
    expect(daemon.opts).toEqual({
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    expect(stub.calls.map((call) => call.argv.join(" ")).join("\n")).not.toContain("@latest");
    expect(stub.calls.map((call) => JSON.stringify(call)).join("\n")).not.toContain(token);
    expect(stub.unrefs()).toBe(2);
    expect(readVersionCache(cachePath(stateHome), ENV_REGISTRY)).toEqual({
      version: "0",
      registry: ENV_REGISTRY,
      checkedAt: NOW,
    });
  });
});

describe("no login behavior (REQ-4, D-5)", () => {
  test("prints the no-login block, spawns nothing, and sends no status query (REQ-1, REQ-4, REQ-5)", async () => {
    const { root, stateHome } = project();
    const mock = startMock(stateHome);
    await waitFor(() => existsSync(mock.socketPath), "mock daemon socket");
    const stub = spawnStub();
    const log = captureConsole("log");

    let code = -1;
    try {
      code = await statusCmd([], hookDeps(stateEnv(stateHome), root, stub.spawnImpl));
    } finally {
      log.restore();
      await stopMock(mock.proc);
    }

    const output = log.lines.join("\n");
    expect(code).toBe(7);
    expect(output).toContain("nothing to monitor");
    expect(output).toContain("login: none");
    expect(output).toContain("daemon: not running (no login)");
    expect(output).toContain("reporting: unknown (no login)");
    expect(stub.calls).toEqual([]);
    expect(stub.unrefs()).toBe(0);
    expect(recordedRequests(mock.recordPath)).toEqual([]);
    expect(existsSync(cachePath(stateHome))).toBe(false);
  });
});

describe("status timeout and failure block (REQ-3, NFR-1)", () => {
  test("a slow mock daemon ends the status block at the 2 second limit with starting (REQ-3, NFR-1)", async () => {
    const { root, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedCacheAt(stateHome);
    const mock = startMock(stateHome, { mode: "delay", delayMs: 3_000 });
    await waitFor(() => existsSync(mock.socketPath), "mock daemon socket");
    const stub = spawnStub();
    const log = captureConsole("log");

    let code = -1;
    let elapsed = 0;
    try {
      const started = Date.now();
      code = await statusCmd([], hookDeps(stateEnv(stateHome), root, stub.spawnImpl));
      elapsed = Date.now() - started;
    } finally {
      log.restore();
      await stopMock(mock.proc);
    }

    expect(code).toBe(7);
    const output = log.lines.join("\n");
    expect(output).toContain("login: active at https://example.test");
    expect(output).toContain("daemon: starting");
    expect(output).toContain("reporting: unknown (starting)");
    expect(elapsed).toBeGreaterThanOrEqual(1_800);
    expect(elapsed).toBeLessThan(2_500);
    expect(recordedRequests(mock.recordPath).length).toBe(1);
  });

  test("a missing socket prints starting without waiting for a daemon (REQ-3)", async () => {
    const { root, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedCacheAt(stateHome);
    const stub = spawnStub();
    const log = captureConsole("log");

    let code = -1;
    let elapsed = 0;
    try {
      const started = Date.now();
      code = await statusCmd([], hookDeps(stateEnv(stateHome), root, stub.spawnImpl));
      elapsed = Date.now() - started;
    } finally {
      log.restore();
    }

    expect(code).toBe(7);
    expect(log.lines.join("\n")).toContain("daemon: starting");
    expect(log.lines.join("\n")).toContain("reporting: unknown (starting)");
    expect(elapsed).toBeLessThan(2_000);
    expect(stub.calls.length).toBe(1);
  });

  test("a spawn failure prints the failed block and sends no status query (REQ-1, REQ-4)", async () => {
    const { root, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedCacheAt(stateHome);
    const mock = startMock(stateHome);
    await waitFor(() => existsSync(mock.socketPath), "mock daemon socket");
    const spawnImpl = (() => {
      throw new Error("spawn failed");
    }) as unknown as typeof Bun.spawn;
    const log = captureConsole("log");

    let code = -1;
    try {
      code = await statusCmd([], hookDeps(stateEnv(stateHome), root, spawnImpl));
    } finally {
      log.restore();
      await stopMock(mock.proc);
    }

    const output = log.lines.join("\n");
    expect(code).toBe(7);
    expect(output).toContain("login: active at https://example.test");
    expect(output).toContain("daemon: not running (spawn failed)");
    expect(output).toContain("reporting: unknown (spawn failed)");
    expect(recordedRequests(mock.recordPath)).toEqual([]);
  });
});

describe("darkf login and logout forwarding (REQ-1)", () => {
  test("a successful login starts the daemon after forwarding to the daemon binary (REQ-1, REQ-2)", async () => {
    const { root, stateHome } = project();
    seedVersion(stateHome, "1.4.0", NOW - 1_000, LOGIN_REGISTRY);
    const stub = spawnStub((argv) => {
      if (argv.includes("login")) {
        seedLogin(stateHome, "https://login.example.test");
      }
      return { exited: Promise.resolve(0) };
    });

    const code = await loginCmd(
      ["https://login.example.test"],
      hookDeps(stateEnv(stateHome), root, stub.spawnImpl),
    );

    expect(code).toBe(0);
    expect(stub.calls.length).toBe(2);
    expect(stub.calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      LOGIN_REGISTRY,
      "darkf-daemon@1.4.0",
      "login",
      "https://login.example.test",
    ]);
    expect(stub.calls[0]!.opts).toEqual({ stdio: ["inherit", "inherit", "inherit"] });
    expect(stub.calls[1]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      LOGIN_REGISTRY,
      "darkf-daemon@1.4.0",
      "--root",
      root,
    ]);
    expect(stub.calls[1]!.opts).toEqual({
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
    expect(stub.unrefs()).toBe(1);
  });

  test("a failed login returns the daemon exit code and starts no daemon (REQ-1)", async () => {
    const { root, stateHome } = project();
    seedCacheAt(stateHome, STORED_REGISTRY);
    seedLogin(stateHome, "https://stored.example.test");
    const stub = spawnStub(() => ({ exited: Promise.resolve(5) }));

    const code = await loginCmd([], hookDeps(stateEnv(stateHome), root, stub.spawnImpl));

    expect(code).toBe(5);
    expect(stub.calls.length).toBe(1);
    expect(stub.calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      STORED_REGISTRY,
      "darkf-daemon@1.4.0",
      "login",
    ]);
    expect(stub.unrefs()).toBe(0);
  });

  test("a login spawn error prints the daemon error and returns 1 (REQ-1)", async () => {
    const { root, stateHome } = project();
    seedCacheAt(stateHome);
    seedLogin(stateHome, "https://example.test");
    const spawnImpl = ((argv: unknown) => {
      if ((argv as string[]).includes("login")) throw new Error("daemon binary missing");
      throw new Error("unexpected daemon start");
    }) as unknown as typeof Bun.spawn;
    const error = captureConsole("error");

    let code = -1;
    try {
      code = await loginCmd([], hookDeps(stateEnv(stateHome), root, spawnImpl));
    } finally {
      error.restore();
    }

    expect(code).toBe(1);
    expect(error.lines.join("\n")).toContain("darkf login: daemon binary missing");
  });

  test("logout forwards to the daemon, returns its exit code, and starts no daemon (REQ-1)", async () => {
    const { root, stateHome } = project();
    seedCacheAt(stateHome, STORED_REGISTRY);
    seedLogin(stateHome, "https://stored.example.test");
    const stub = spawnStub(() => ({ exited: Promise.resolve(9) }));

    const code = await logoutCmd([], hookDeps(stateEnv(stateHome), root, stub.spawnImpl));

    expect(code).toBe(9);
    expect(stub.calls.length).toBe(1);
    expect(stub.calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      STORED_REGISTRY,
      "darkf-daemon@1.4.0",
      "logout",
    ]);
    expect(stub.calls[0]!.opts).toEqual({ stdio: ["inherit", "inherit", "inherit"] });
    expect(stub.unrefs()).toBe(0);
  });

  test("logout with an environment login forwards with the environment registry (REQ-2)", async () => {
    const { root, stateHome } = project();
    seedVersion(stateHome, "1.4.0", NOW - 1_000, ENV_REGISTRY);
    const env = stateEnv(stateHome, {
      [LOGIN_ADDRESS_ENV]: "https://env.example.test",
      [LOGIN_TOKEN_ENV]: "env-secret-token",
    });
    const stub = spawnStub(() => ({ exited: Promise.resolve(0) }));

    const code = await logoutCmd([], hookDeps(env, root, stub.spawnImpl));

    expect(code).toBe(0);
    expect(stub.calls.length).toBe(1);
    expect(stub.calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      ENV_REGISTRY,
      "darkf-daemon@1.4.0",
      "logout",
    ]);
    expect(stub.unrefs()).toBe(0);
  });

  test("naked login and logout with no login spawn nothing and print the missing-login lines (REQ-1, REQ-2)", async () => {
    const { root, stateHome } = project();
    const stub = spawnStub();
    const log = captureConsole("log");

    let loginCode = -1;
    let logoutCode = -1;
    try {
      loginCode = await loginCmd([], hookDeps(stateEnv(stateHome), root, stub.spawnImpl));
      logoutCode = await logoutCmd([], hookDeps(stateEnv(stateHome), root, stub.spawnImpl));
    } finally {
      log.restore();
    }

    expect(loginCode).toBe(1);
    expect(logoutCode).toBe(0);
    expect(stub.calls).toEqual([]);
    expect(existsSync(cachePath(stateHome))).toBe(false);
    expect(log.lines).toContain("login: none");
    expect(log.lines).toContain("logout: no login stored");
    expect(log.lines).toContain("daemon: not running");
    expect(log.lines).toContain("run data: kept");
  });
});

describe("darkf run and start daemon hooks (REQ-1, REQ-2)", () => {
  test("runCmd starts the daemon with the project root and keeps its output (REQ-1, REQ-2)", async () => {
    const { root, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedCacheAt(stateHome);
    const workflowDir = writeSimpleWorkflow(root);
    const recordPath = join(stateHome, "spawn-calls.jsonl");
    const script = `
import { runCmd } from ${JSON.stringify(indexUrl)};
import { appendFileSync } from "node:fs";
await runCmd(process.env.HOOK_WORKFLOW_DIR, undefined, {
  env: JSON.parse(process.env.HOOK_ENV),
  cwd: process.env.HOOK_ROOT,
  now: () => ${NOW},
  fetchImpl: async () => { throw new Error("offline"); },
  spawnImpl: (argv, opts) => {
    appendFileSync(process.env.HOOK_RECORD, JSON.stringify({ argv: [...argv], opts }) + "\\n");
    return { unref() {}, exited: Promise.resolve(0) };
  },
  installed: ${JSON.stringify(INSTALLED)},
});
`;
    const proc = Bun.spawn([process.execPath, "-e", script], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        HOME: stateHome,
        XDG_STATE_HOME: stateHome,
        HOOK_WORKFLOW_DIR: workflowDir,
        HOOK_ROOT: root,
        HOOK_ENV: JSON.stringify(stateEnv(stateHome)),
        HOOK_RECORD: recordPath,
      },
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    expect(code, stderr).toBe(0);
    expect(stdout).toContain("status: succeeded");
    const calls = recordedRequests(recordPath).map(
      (line) => JSON.parse(line) as { argv: string[]; opts: unknown },
    );
    expect(calls.length).toBe(1);
    expect(calls[0]!.argv).toEqual([
      "bun",
      "x",
      "--registry",
      EXAMPLE_REGISTRY,
      "darkf-daemon@1.4.0",
      "--root",
      root,
    ]);
    expect(calls[0]!.opts).toEqual({
      detached: true,
      stdio: ["ignore", "ignore", "ignore"],
    });
  });

  test("startCmd starts the daemon after the registry entry and keeps its JSON output and exit code (REQ-1, REQ-2)", async () => {
    const { root, stateHome } = project();
    seedLogin(stateHome, "https://example.test");
    seedCacheAt(stateHome);
    const workflowDir = writeSimpleWorkflow(root);
    const stub = spawnStub();
    const log = captureConsole("log");
    const originalCwd = process.cwd();
    let code = -1;
    try {
      process.chdir(root);
      code = await startCmd(
        workflowDir,
        undefined,
        true,
        hookDeps(stateEnv(stateHome), root, stub.spawnImpl),
      );
    } finally {
      process.chdir(originalCwd);
      log.restore();
    }

    const entries = listEntries(root);
    for (const entry of entries) killPid(entry.pid);

    expect(code).toBe(0);
    const jsonLine = log.lines.find((line) => line.trim().startsWith("{"));
    expect(jsonLine).toBeDefined();
    const printed = JSON.parse(jsonLine!) as { runId: string; pid: number };
    expect(typeof printed.runId).toBe("string");
    expect(typeof printed.pid).toBe("number");
    expect(printed.runId).toBe(entries[0]?.runId);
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
});
