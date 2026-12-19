import { connect, type Socket } from "node:net";
import type { HerdrState } from "./herdr-report.ts";

// The outbound adapter of docs/specs/_built/herdr-statusline/design.md: it sends
// the `pane.report_agent` and `pane.report_metadata` requests of herdr
// 0.9.5's socket API (protocol 22) as one JSON line per request, ending
// with `\n`, to the `AF_UNIX` socket at HERDR_SOCKET_PATH, and ignores the
// answer (D-8). Everything here fails silently — herdr being down must
// never surface an error or slow the poll tick (REQ-5).
//
// One connection per request: the manual check against the live herdr
// 0.9.5 socket (docs/specs/_built/herdr-statusline, delivery step 4) showed that
// herdr answers the first request and then resets the connection, so a
// second JSON line pipelined behind it never runs. The agent state rides
// the first connection — the metadata describes it, so it must not arrive
// first (herdr drops `display_agent` for a source with no agent state).

/** What the reporter asks the socket to carry for one report. A plain
 *  `HerdrReport` is the normal write. `clearDisplayAgent: true` clears the
 *  pane's text (clean unload, REQ-3, or a dismissed statusline): the
 *  message is null and `display_agent` is cleared instead of set, so the
 *  sidebar drops the pane's text — `text` is ignored in that case. */
export interface HerdrSocketReport {
  state: HerdrState;
  text: string;
  clearDisplayAgent?: boolean;
}

/** The `source`, `agent` and `applies_to_source` identity herdr sees. */
const SOURCE = "darkf-opencode-plugin";
const AGENT = "darkf";

/** Monotonic per-process counter for the order of reports. Both requests
 *  of one write share it: they are one report. Based on the wall clock:
 *  the manual check against the live herdr 0.9.5 socket (delivery step 4)
 *  showed herdr answers `ok` but silently drops a report whose seq is
 *  below the last one it stored for the pane's source — and this counter
 *  restarts with every opencode session, so a small counting number would
 *  be stale forever. `max(prev + 1, now)` keeps the writes of one process
 *  ordered even when two land in the same millisecond. */
let seq = 0;

/**
 * Sends one report to herdr, fire-and-forget. Returns before the write
 * happens: the caller never waits for the socket (the poll tick keeps
 * running while it drains). Opens one connection per request at
 * `socketPath`, writes each request, and closes it. Every failure — a
 * missing socket file, a refused connection, a write after a close — is
 * dropped silently: no error, no retry, no answer read (REQ-5, D-8).
 */
export function herdrSocketWrite(
  report: HerdrSocketReport,
  paneId: string,
  socketPath: string,
): void {
  seq = Math.max(seq + 1, Date.now());
  const reportSeq = seq;
  const unload = report.clearDisplayAgent === true;
  const text = unload ? null : report.text;
  const requests = [
    {
      id: `${SOURCE}-${reportSeq}`,
      method: "pane.report_agent",
      params: {
        pane_id: paneId,
        source: SOURCE,
        agent: AGENT,
        state: report.state,
        message: text,
        seq: reportSeq,
      },
    },
    {
      id: `${SOURCE}-${reportSeq}-metadata`,
      method: "pane.report_metadata",
      params: {
        pane_id: paneId,
        source: SOURCE,
        applies_to_source: SOURCE,
        display_agent: text,
        clear_display_agent: unload,
        seq: reportSeq,
      },
    },
  ];
  // One connection per request (see the module comment): herdr answers the
  // first and resets, so pipelining drops the metadata half.
  for (const request of requests) writeLine(socketPath, `${JSON.stringify(request)}\n`);
}

/** Opens the socket, writes one request line, closes. Every failure path
 *  lands in an error handler and is dropped (REQ-5, D-8). */
function writeLine(socketPath: string, payload: string): void {
  let socket: Socket;
  try {
    socket = connect(socketPath);
  } catch {
    return; // e.g. a malformed path: nothing to report (REQ-5)
  }
  socket.on("error", () => socket.destroy());
  socket.on("data", () => {}); // Ignore the answer (D-8).
  socket.on("connect", () => {
    try {
      socket.write(payload);
      socket.end();
    } catch {
      socket.destroy();
    }
  });
}
