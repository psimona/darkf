// Status socket client (docs/specs/_built/daemon-hook/design.md, "Status rule" and
// "Status client"). It sends one `status` request line on the daemon socket
// and waits at most 2000 ms for the reply (REQ-3, NFR-1). The reply is
// untrusted input: every field is checked, and a reply the client cannot read,
// an error field, or an unknown protocol version maps to `bad reply`. A
// missing socket or no answer within the limit maps to `starting`.
import { join } from "node:path";
import type { RunReporting, StatusReply } from "./daemon-types.ts";

export const STATUS_TIMEOUT_MS = 2_000;
export const STATUS_PROTOCOL_VERSION = 1;
export const STATUS_OP = "status";

export interface StatusClientDeps {
  socketPath: string;
  runIds: string[];
  now(): number;
}

/** The status socket path under the XDG state folder rule:
 *  `$XDG_STATE_HOME/darkf/daemon.sock`, or
 *  `$HOME/.local/state/darkf/daemon.sock` when XDG_STATE_HOME has no value. */
export function daemonSocketFile(env: Record<string, string | undefined> = process.env): string {
  const base = env.XDG_STATE_HOME || join(env.HOME ?? "", ".local", "state");
  return join(base, "darkf", "daemon.sock");
}

/**
 * Send one status request and wait at most 2000 ms for the line reply. A
 * missing socket, a closed connection, or the limit maps to `starting`
 * (REQ-3, NFR-1).
 */
export function queryStatus(deps: StatusClientDeps): Promise<StatusReply> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let socket: { write(data: string): unknown; end(): void } | undefined;
    let buffer = "";

    const finish = (result: StatusReply): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      try {
        socket?.end();
      } catch {
        // The socket may already be closed.
      }
      resolve(result);
    };

    const deadline = deps.now() + STATUS_TIMEOUT_MS;
    const delay = Math.max(0, deadline - deps.now());
    timer = setTimeout(() => finish({ kind: "none", reason: "starting" }), delay);

    const request = `${JSON.stringify({
      op: STATUS_OP,
      version: STATUS_PROTOCOL_VERSION,
      runs: deps.runIds,
    })}\n`;

    Bun.connect({
      unix: deps.socketPath,
      socket: {
        data(_socket, chunk) {
          buffer += chunk.toString();
          const newline = buffer.indexOf("\n");
          if (newline === -1) return;
          finish(parseStatusReply(buffer.slice(0, newline), deps.runIds));
        },
        error() {
          finish({ kind: "none", reason: "starting" });
        },
        connectError() {
          finish({ kind: "none", reason: "starting" });
        },
        close() {
          finish({ kind: "none", reason: "starting" });
        },
      },
    }).then(
      (connected) => {
        if (settled) {
          try {
            connected.end();
          } catch {
            // Already closed.
          }
          return;
        }
        socket = connected;
        try {
          connected.write(request);
        } catch {
          finish({ kind: "none", reason: "bad reply" });
        }
      },
      () => finish({ kind: "none", reason: "starting" }),
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function badReply(): StatusReply {
  return { kind: "none", reason: "bad reply" };
}

function parseRun(id: string, entry: unknown): RunReporting | undefined {
  if (!isRecord(entry) || typeof entry.state !== "string") return undefined;
  switch (entry.state) {
    case "not started":
      return { id, state: "not started" };
    case "waiting":
      if (!isNonNegativeInteger(entry.ackedEntries)) return undefined;
      if (!isNonNegativeInteger(entry.totalEntries)) return undefined;
      return {
        id,
        state: "waiting",
        acked: entry.ackedEntries,
        total: entry.totalEntries,
      };
    case "complete":
      return { id, state: "complete" };
    case "stopped":
      if (typeof entry.reason !== "string") return undefined;
      return { id, state: "stopped", reason: entry.reason };
    default:
      return undefined;
  }
}

function parseStatusReply(line: string, runIds: readonly string[]): StatusReply {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return badReply();
  }
  if (!isRecord(parsed)) return badReply();
  if (Object.hasOwn(parsed, "error")) return badReply();
  if (parsed.version !== STATUS_PROTOCOL_VERSION) return badReply();
  if (typeof parsed.pid !== "number" || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
    return badReply();
  }
  if (!isRecord(parsed.runs)) return badReply();

  const runs: RunReporting[] = [];
  for (const id of runIds) {
    const reported = parseRun(id, parsed.runs[id]);
    if (reported === undefined) return badReply();
    runs.push(reported);
  }
  return { kind: "reply", pid: parsed.pid, runs };
}
