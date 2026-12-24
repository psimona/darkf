// Mock daemon for the offline daemon-hook tests (docs/specs/_built/daemon-hook/
// design.md "Test seam", REQ-5). It replaces the private `darkf-daemon`
// package in tests: it binds the status socket and answers `status` in the
// line protocol of `tracking`, and it records each request line in a file so
// the test process can inspect it.
//
// Usage:
//   bun darkf/src/test/mock-daemon.ts --socket <path> [--mode <mode>]
//       [--record <file>] [--pid <pid>] [--runs <json>] [--delay-ms <ms>]
//
// Modes:
//   status     bind the socket and answer every requested run as complete
//   delay      bind the socket, accept `status`, answer after --delay-ms
//              (default 2500 ms, past the CLI's 2000 ms limit)
//   bad-reply  bind the socket and answer `status` with invalid text
//   no-socket  bind no socket; stay alive until a signal arrives
//
// Defaults:
//   --socket    $XDG_STATE_HOME/darkf/daemon.sock, or
//               $HOME/.local/state/darkf/daemon.sock when XDG_STATE_HOME is empty
//   --record    <socket>.requests.jsonl
//   --pid       process.pid
//   --runs      {} (every requested run reports `complete`)
//   --delay-ms  2500
//
// Environment equivalents exist for every flag:
//   DARKF_MOCK_DAEMON_SOCKET, DARKF_MOCK_DAEMON_MODE, DARKF_MOCK_DAEMON_RECORD,
//   DARKF_MOCK_DAEMON_PID, DARKF_MOCK_DAEMON_RUNS, DARKF_MOCK_DAEMON_DELAY_MS.
//
// Each request line is appended as one line to the record file. `--runs` is a
// JSON object keyed by run id whose values are `tracking` run entries; a run
// id absent from it reports `{ "state": "complete" }`.
import { appendFileSync, chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type MockDaemonMode = "status" | "delay" | "bad-reply" | "no-socket";

export interface MockDaemonConfig {
  socketPath: string;
  mode: MockDaemonMode;
  recordPath: string;
  pid: number;
  delayMs: number;
  runs: Record<string, unknown>;
}

const DEFAULT_DELAY_MS = 2_500;
const BAD_REPLY_TEXT = "this is not a status reply\n";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultSocketPath(env: Record<string, string | undefined>): string {
  const base = env.XDG_STATE_HOME || join(env.HOME ?? "", ".local", "state");
  return join(base, "darkf", "daemon.sock");
}

function parseFlags(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || !arg.startsWith("--")) continue;
    const body = arg.slice(2);
    const eq = body.indexOf("=");
    if (eq !== -1) {
      flags.set(body.slice(0, eq), body.slice(eq + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(body, next);
      i += 1;
    } else {
      flags.set(body, "");
    }
  }
  return flags;
}

function parseMode(raw: string | undefined): MockDaemonMode {
  const normalized = (raw ?? "status")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  switch (normalized) {
    case "":
    case "status":
    case "default":
      return "status";
    case "delay":
    case "slow":
    case "timeout":
      return "delay";
    case "bad-reply":
    case "bad":
    case "badreply":
      return "bad-reply";
    case "no-socket":
    case "nosocket":
      return "no-socket";
    default:
      throw new Error(`unknown mock daemon mode: ${raw}`);
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function parseDelayMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_DELAY_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_DELAY_MS;
}

function parseRuns(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined || raw.trim() === "") return {};
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error("--runs must be a JSON object");
  return parsed;
}

/** Build the configuration from CLI flags first, then environment values. */
export function readMockDaemonConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): MockDaemonConfig {
  const flags = parseFlags(argv);
  const pick = (flag: string, envName: string): string | undefined => {
    if (flags.has(flag)) return flags.get(flag);
    return env[envName];
  };

  const socketPath = pick("socket", "DARKF_MOCK_DAEMON_SOCKET") || defaultSocketPath(env);
  const mode = parseMode(pick("mode", "DARKF_MOCK_DAEMON_MODE"));
  const recordPath = pick("record", "DARKF_MOCK_DAEMON_RECORD") || `${socketPath}.requests.jsonl`;
  const pid = parsePositiveInt(pick("pid", "DARKF_MOCK_DAEMON_PID"), process.pid);
  const delayMs = parseDelayMs(pick("delay-ms", "DARKF_MOCK_DAEMON_DELAY_MS"));
  const runs = parseRuns(pick("runs", "DARKF_MOCK_DAEMON_RUNS"));
  return { socketPath, mode, recordPath, pid, delayMs, runs };
}

interface ClientSocket {
  write(data: string): unknown;
  end(): void;
}

function writeAndEnd(socket: ClientSocket, text: string): void {
  try {
    socket.write(text);
    socket.end();
  } catch {
    // The client may have closed after the 2000 ms limit.
  }
}

function sendError(socket: ClientSocket, config: MockDaemonConfig, error: string): void {
  writeAndEnd(socket, `${JSON.stringify({ version: 1, pid: config.pid, error })}\n`);
}

function statusReply(config: MockDaemonConfig, runIds: readonly string[]): string {
  const runs: Record<string, unknown> = {};
  for (const id of runIds) {
    runs[id] = Object.hasOwn(config.runs, id) ? config.runs[id] : { state: "complete" };
  }
  return `${JSON.stringify({ version: 1, pid: config.pid, runs })}\n`;
}

function extractRunIds(parsed: Record<string, unknown>): string[] | undefined {
  if (!Array.isArray(parsed.runs)) return undefined;
  const ids: string[] = [];
  for (const entry of parsed.runs) {
    if (typeof entry !== "string") return undefined;
    ids.push(entry);
  }
  return ids;
}

/**
 * Handle one newline-delimited request line. The line is recorded before any
 * reply so a test can inspect a request even when the daemon delays or sends a
 * bad reply. (REQ-3, REQ-5)
 */
export function handleRequestLine(
  line: string,
  socket: ClientSocket,
  config: MockDaemonConfig,
): void {
  try {
    appendFileSync(config.recordPath, `${line}\n`);
  } catch {
    // Recording is best effort; the reply still follows the chosen mode.
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    sendError(socket, config, "bad request");
    return;
  }
  if (!isRecord(parsed) || typeof parsed.op !== "string") {
    sendError(socket, config, "bad request");
    return;
  }
  if (config.mode === "bad-reply") {
    writeAndEnd(socket, BAD_REPLY_TEXT);
    return;
  }
  if (parsed.op !== "status") {
    sendError(socket, config, "unknown op");
    return;
  }
  if (parsed.version !== 1) {
    sendError(socket, config, "unknown version");
    return;
  }
  const runIds = extractRunIds(parsed);
  if (runIds === undefined) {
    sendError(socket, config, "bad runs");
    return;
  }

  const reply = statusReply(config, runIds);
  if (config.mode === "delay") {
    setTimeout(() => writeAndEnd(socket, reply), config.delayMs);
    return;
  }
  writeAndEnd(socket, reply);
}

function ensureParent(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
}

async function main(): Promise<void> {
  const config = readMockDaemonConfig();
  ensureParent(config.recordPath);
  writeFileSync(config.recordPath, "");

  let server: { stop(closeActive?: boolean): void } | undefined;
  let bound = false;

  const shutdown = (): void => {
    try {
      server?.stop(true);
    } catch {
      // The server may already be stopped.
    }
    if (bound) {
      try {
        rmSync(config.socketPath, { force: true });
      } catch {
        // The socket may already be gone.
      }
    }
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  if (config.mode === "no-socket") {
    // Stay alive like a daemon that never bound its control socket.
    setInterval(() => {}, 60_000);
    await new Promise(() => {});
    return;
  }

  ensureParent(config.socketPath);
  rmSync(config.socketPath, { force: true });

  const buffers = new WeakMap<object, string>();
  const serverHandle = Bun.listen({
    unix: config.socketPath,
    socket: {
      data(socket, chunk) {
        const prior = buffers.get(socket) ?? "";
        const combined = prior + chunk.toString();
        const lines = combined.split("\n");
        const rest = lines.pop() ?? "";
        buffers.set(socket, rest);
        for (const raw of lines) {
          const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
          if (line.trim() === "") continue;
          handleRequestLine(line, socket, config);
        }
      },
      close(socket) {
        buffers.delete(socket);
      },
      error(socket) {
        buffers.delete(socket);
      },
    },
  });
  server = serverHandle;
  bound = true;
  try {
    chmodSync(config.socketPath, 0o600);
  } catch {
    // The socket file mode is best effort on platforms without chmod.
  }
  await new Promise(() => {});
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
