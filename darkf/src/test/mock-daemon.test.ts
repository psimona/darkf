import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  handleRequestLine,
  type MockDaemonConfig,
  type MockDaemonMode,
  readMockDaemonConfig,
} from "./mock-daemon.ts";

const scriptPath = join(import.meta.dir, "mock-daemon.ts");
const dirs: string[] = [];
const processes: Array<ReturnType<typeof Bun.spawn>> = [];

afterAll(() => {
  for (const proc of processes) {
    if (proc.exitCode === null) proc.kill("SIGKILL");
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-mock-daemon-"));
  dirs.push(dir);
  return dir;
}

function makeConfig(dir: string, overrides: Partial<MockDaemonConfig> = {}): MockDaemonConfig {
  return {
    socketPath: join(dir, "daemon.sock"),
    mode: "status",
    recordPath: join(dir, "requests.jsonl"),
    pid: 4242,
    delayMs: 25,
    runs: {},
    ...overrides,
  };
}

interface FakeSocket {
  writes: string[];
  ended(): number;
  write(data: string): unknown;
  end(): void;
}

function fakeSocket(): FakeSocket {
  const writes: string[] = [];
  let ends = 0;
  return {
    writes,
    ended: () => ends,
    write(data: string) {
      writes.push(data);
      return data.length;
    },
    end() {
      ends += 1;
    },
  };
}

function errorReply(config: MockDaemonConfig, error: string): string {
  return `${JSON.stringify({ version: 1, pid: config.pid, error })}\n`;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await Bun.sleep(10);
  }
}

function startScript(args: string[]): ReturnType<typeof Bun.spawn> {
  const proc = Bun.spawn([process.execPath, scriptPath, ...args], {
    stdout: "ignore",
    stderr: "ignore",
  });
  processes.push(proc);
  return proc;
}

async function stopScript(proc: ReturnType<typeof Bun.spawn>): Promise<void> {
  if (proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await Promise.race([proc.exited, Bun.sleep(1_000)]);
  if (proc.exitCode === null) {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

async function exchange(socketPath: string, line: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("mock daemon reply timed out"));
    }, 3_000);
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    Bun.connect({
      unix: socketPath,
      socket: {
        data(socket, chunk) {
          buffer += chunk.toString();
          const newline = buffer.indexOf("\n");
          if (newline === -1 || settled) return;
          settled = true;
          clearTimeout(timer);
          socket.end();
          resolve(buffer.slice(0, newline));
        },
        error(_socket, error) {
          fail(error);
        },
        connectError(_socket, error) {
          fail(error);
        },
        close() {
          fail(new Error("mock daemon closed the connection"));
        },
      },
    }).then(
      (socket) => {
        if (settled) {
          socket.end();
          return;
        }
        socket.write(`${line}\n`);
      },
      (error) => fail(error),
    );
  });
}

describe("readMockDaemonConfig", () => {
  test("uses the XDG socket default, status mode, derived record path, and defaults (REQ-5)", () => {
    const config = readMockDaemonConfig([], { HOME: "/home/u", XDG_STATE_HOME: "/state" });

    expect(config).toEqual({
      socketPath: join("/state", "darkf", "daemon.sock"),
      mode: "status",
      recordPath: `${join("/state", "darkf", "daemon.sock")}.requests.jsonl`,
      pid: process.pid,
      delayMs: 2_500,
      runs: {},
    });
  });

  test("falls back to HOME/.local/state when XDG_STATE_HOME is absent or empty", () => {
    expect(readMockDaemonConfig([], { HOME: "/home/u" }).socketPath).toBe(
      join("/home/u", ".local", "state", "darkf", "daemon.sock"),
    );
    expect(readMockDaemonConfig([], { HOME: "/home/u", XDG_STATE_HOME: "" }).socketPath).toBe(
      join("/home/u", ".local", "state", "darkf", "daemon.sock"),
    );
  });

  test("parses every CLI flag, including --flag=value, before the environment (REQ-5)", () => {
    const runs = { r1: { state: "stopped", reason: "logged out" } };
    const config = readMockDaemonConfig(
      [
        "--socket=/flag/daemon.sock",
        "--mode",
        "delay",
        "--record",
        "/flag/requests.jsonl",
        "--pid",
        "77",
        "--delay-ms",
        "2100",
        "--runs",
        JSON.stringify(runs),
      ],
      {
        DARKF_MOCK_DAEMON_SOCKET: "/env/daemon.sock",
        DARKF_MOCK_DAEMON_MODE: "bad-reply",
        DARKF_MOCK_DAEMON_RECORD: "/env/requests.jsonl",
        DARKF_MOCK_DAEMON_PID: "88",
        DARKF_MOCK_DAEMON_DELAY_MS: "999",
        DARKF_MOCK_DAEMON_RUNS: JSON.stringify({ r2: { state: "complete" } }),
      },
    );

    expect(config).toEqual({
      socketPath: "/flag/daemon.sock",
      mode: "delay",
      recordPath: "/flag/requests.jsonl",
      pid: 77,
      delayMs: 2_100,
      runs,
    });
  });

  test("reads every value from the environment when no flag is present (REQ-5)", () => {
    const runs = { r9: { state: "waiting", ackedEntries: 1, totalEntries: 3 } };
    const config = readMockDaemonConfig([], {
      HOME: "/home/u",
      XDG_STATE_HOME: "/state",
      DARKF_MOCK_DAEMON_SOCKET: "/env/daemon.sock",
      DARKF_MOCK_DAEMON_MODE: "no-socket",
      DARKF_MOCK_DAEMON_RECORD: "/env/requests.jsonl",
      DARKF_MOCK_DAEMON_PID: "88",
      DARKF_MOCK_DAEMON_DELAY_MS: "150",
      DARKF_MOCK_DAEMON_RUNS: JSON.stringify(runs),
    });

    expect(config).toEqual({
      socketPath: "/env/daemon.sock",
      mode: "no-socket",
      recordPath: "/env/requests.jsonl",
      pid: 88,
      delayMs: 150,
      runs,
    });
  });

  test("normalizes mode aliases and rejects unknown modes (REQ-5)", () => {
    const cases: Array<[string, MockDaemonMode]> = [
      ["", "status"],
      ["default", "status"],
      ["Delay", "delay"],
      ["slow", "delay"],
      ["timeout", "delay"],
      ["bad", "bad-reply"],
      ["badreply", "bad-reply"],
      ["bad_reply", "bad-reply"],
      ["no_socket", "no-socket"],
      ["nosocket", "no-socket"],
    ];
    for (const [raw, expected] of cases) {
      expect(readMockDaemonConfig(["--mode", raw], { HOME: "/home/u" }).mode).toBe(expected);
    }
    expect(() => readMockDaemonConfig(["--mode", "unknown"], { HOME: "/home/u" })).toThrow(
      "unknown mock daemon mode",
    );
  });

  test("falls back on invalid pid and delay values, and rejects non-object runs", () => {
    const invalid = readMockDaemonConfig(["--pid", "zero", "--delay-ms", "-5"], {
      HOME: "/home/u",
    });
    expect(invalid.pid).toBe(process.pid);
    expect(invalid.delayMs).toBe(2_500);
    expect(() => readMockDaemonConfig(["--runs", "[]"], { HOME: "/home/u" })).toThrow(
      "--runs must be a JSON object",
    );
  });

  test("the default delay is past the 2000 ms status client limit (REQ-5, NFR-1)", () => {
    const config = readMockDaemonConfig([], { HOME: "/home/u" });
    expect(config.delayMs).toBeGreaterThan(2_000);
  });
});

describe("handleRequestLine", () => {
  test("records each request line and answers status runs in the tracking protocol (REQ-5)", () => {
    const dir = scratch();
    const config = makeConfig(dir, {
      runs: {
        r2: { state: "waiting", ackedEntries: 2, totalEntries: 4 },
        r3: { state: "stopped", reason: "logged out" },
      },
    });
    const socket = fakeSocket();
    const first = JSON.stringify({ op: "status", version: 1, runs: ["r1", "r2", "r3"] });
    const second = JSON.stringify({ op: "status", version: 1, runs: ["r4"] });

    handleRequestLine(first, socket, config);
    handleRequestLine(second, socket, config);

    expect(socket.ended()).toBe(2);
    expect(socket.writes).toEqual([
      `${JSON.stringify({
        version: 1,
        pid: 4242,
        runs: {
          r1: { state: "complete" },
          r2: { state: "waiting", ackedEntries: 2, totalEntries: 4 },
          r3: { state: "stopped", reason: "logged out" },
        },
      })}\n`,
      `${JSON.stringify({
        version: 1,
        pid: 4242,
        runs: { r4: { state: "complete" } },
      })}\n`,
    ]);
    expect(readFileSync(config.recordPath, "utf8")).toBe(`${first}\n${second}\n`);
  });

  test("records bad requests and rejects malformed lines, ops, versions, and runs (REQ-5)", () => {
    const dir = scratch();
    const config = makeConfig(dir);
    const malformed = "not json";
    const socket = fakeSocket();

    handleRequestLine(malformed, socket, config);
    expect(socket.writes.pop()).toBe(errorReply(config, "bad request"));

    for (const line of [
      "null",
      "[]",
      JSON.stringify({ version: 1 }),
      JSON.stringify({ op: 4, version: 1, runs: [] }),
    ]) {
      handleRequestLine(line, socket, config);
      expect(socket.writes.pop()).toBe(errorReply(config, "bad request"));
    }

    handleRequestLine(JSON.stringify({ op: "login", version: 1, runs: [] }), socket, config);
    expect(socket.writes.pop()).toBe(errorReply(config, "unknown op"));

    handleRequestLine(JSON.stringify({ op: "status", version: 2, runs: ["r1"] }), socket, config);
    expect(socket.writes.pop()).toBe(errorReply(config, "unknown version"));

    for (const parsed of [
      { op: "status", version: 1 },
      { op: "status", version: 1, runs: "r1" },
      { op: "status", version: 1, runs: [1] },
    ]) {
      handleRequestLine(JSON.stringify(parsed), socket, config);
      expect(socket.writes.pop()).toBe(errorReply(config, "bad runs"));
    }

    const lines = [
      malformed,
      "null",
      "[]",
      JSON.stringify({ version: 1 }),
      JSON.stringify({ op: 4, version: 1, runs: [] }),
      JSON.stringify({ op: "login", version: 1, runs: [] }),
      JSON.stringify({ op: "status", version: 2, runs: ["r1"] }),
      JSON.stringify({ op: "status", version: 1 }),
      JSON.stringify({ op: "status", version: 1, runs: "r1" }),
      JSON.stringify({ op: "status", version: 1, runs: [1] }),
    ];
    expect(readFileSync(config.recordPath, "utf8")).toBe(`${lines.join("\n")}\n`);
  });

  test("bad-reply mode records the request and answers with invalid text (REQ-5)", () => {
    const dir = scratch();
    const config = makeConfig(dir, { mode: "bad-reply" });
    const socket = fakeSocket();
    const line = JSON.stringify({ op: "status", version: 1, runs: ["r1"] });

    handleRequestLine(line, socket, config);

    expect(socket.writes).toEqual(["this is not a status reply\n"]);
    expect(socket.ended()).toBe(1);
    expect(readFileSync(config.recordPath, "utf8")).toBe(`${line}\n`);
  });

  test("delay mode records the request immediately and answers after delayMs (REQ-5)", async () => {
    const dir = scratch();
    const config = makeConfig(dir, { mode: "delay", delayMs: 40 });
    const socket = fakeSocket();
    const line = JSON.stringify({ op: "status", version: 1, runs: ["r1"] });
    const expected = `${JSON.stringify({
      version: 1,
      pid: 4242,
      runs: { r1: { state: "complete" } },
    })}\n`;

    handleRequestLine(line, socket, config);

    expect(socket.writes).toEqual([]);
    expect(socket.ended()).toBe(0);
    expect(readFileSync(config.recordPath, "utf8")).toBe(`${line}\n`);

    await waitFor(() => socket.writes.length > 0);
    expect(socket.writes).toEqual([expected]);
    expect(socket.ended()).toBe(1);
  });
});

describe("mock daemon process (REQ-5)", () => {
  test("status mode binds the socket, answers a status query, and records the request", async () => {
    const dir = scratch();
    const socketPath = join(dir, "daemon.sock");
    const recordPath = join(dir, "requests.jsonl");
    const runs = { r2: { state: "waiting", ackedEntries: 2, totalEntries: 4 } };
    const proc = startScript([
      "--socket",
      socketPath,
      "--record",
      recordPath,
      "--pid",
      "4242",
      "--runs",
      JSON.stringify(runs),
    ]);

    try {
      await waitFor(() => existsSync(socketPath));
      const request = JSON.stringify({ op: "status", version: 1, runs: ["r1", "r2"] });

      const reply = await exchange(socketPath, request);

      expect(JSON.parse(reply)).toEqual({
        version: 1,
        pid: 4242,
        runs: {
          r1: { state: "complete" },
          r2: { state: "waiting", ackedEntries: 2, totalEntries: 4 },
        },
      });
      expect(readFileSync(recordPath, "utf8")).toBe(`${request}\n`);
    } finally {
      await stopScript(proc);
    }
  });

  test("bad-reply mode answers status with invalid text and records the line", async () => {
    const dir = scratch();
    const socketPath = join(dir, "daemon.sock");
    const recordPath = join(dir, "requests.jsonl");
    const proc = startScript([
      "--socket",
      socketPath,
      "--record",
      recordPath,
      "--mode",
      "bad-reply",
    ]);

    try {
      await waitFor(() => existsSync(socketPath));
      const request = JSON.stringify({ op: "status", version: 1, runs: ["r1"] });

      expect(await exchange(socketPath, request)).toBe("this is not a status reply");
      expect(readFileSync(recordPath, "utf8")).toBe(`${request}\n`);
    } finally {
      await stopScript(proc);
    }
  });

  test("delay mode delays the status reply by the configured amount", async () => {
    const dir = scratch();
    const socketPath = join(dir, "daemon.sock");
    const recordPath = join(dir, "requests.jsonl");
    const proc = startScript([
      "--socket",
      socketPath,
      "--record",
      recordPath,
      "--mode",
      "delay",
      "--delay-ms",
      "120",
      "--pid",
      "4242",
    ]);

    try {
      await waitFor(() => existsSync(socketPath));
      const request = JSON.stringify({ op: "status", version: 1, runs: ["r1"] });
      const started = Date.now();

      const reply = await exchange(socketPath, request);
      const elapsed = Date.now() - started;

      expect(JSON.parse(reply)).toEqual({
        version: 1,
        pid: 4242,
        runs: { r1: { state: "complete" } },
      });
      expect(elapsed).toBeGreaterThanOrEqual(100);
      expect(readFileSync(recordPath, "utf8")).toBe(`${request}\n`);
    } finally {
      await stopScript(proc);
    }
  });

  test("no-socket mode stays alive without binding the socket", async () => {
    const dir = scratch();
    const socketPath = join(dir, "daemon.sock");
    const recordPath = join(dir, "requests.jsonl");
    const proc = startScript([
      "--socket",
      socketPath,
      "--record",
      recordPath,
      "--mode",
      "no-socket",
    ]);

    try {
      await waitFor(() => existsSync(recordPath));
      expect(existsSync(socketPath)).toBe(false);
      await Bun.sleep(50);
      expect(existsSync(socketPath)).toBe(false);
      expect(proc.exitCode).toBeNull();
    } finally {
      await stopScript(proc);
    }
  });
});
