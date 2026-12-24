// Reporting block renderer (docs/specs/_built/daemon-hook/design.md, "Block rule").
// It turns the login state, the start result, and the status reply into the
// lines that `darkf status` prints. The renderer takes no token and strips
// control characters from text that comes from outside the CLI (REQ-3, REQ-4,
// D-10).
import type { LoginState, RunReporting, StartResult, StatusReply } from "./daemon-types.ts";

export interface ReportingBlockInput {
  login: LoginState;
  start: StartResult;
  reply: StatusReply;
}

function plainText(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += char;
  }
  return out;
}

function loginLine(login: LoginState): string {
  return login.kind === "active" ? `login: active at ${plainText(login.address)}` : "login: none";
}

function daemonLine(start: StartResult, reply: StatusReply): string {
  if (start.kind === "failed") return "daemon: not running (spawn failed)";
  if (reply.kind === "reply") return `daemon: running pid ${reply.pid}`;
  if (reply.reason === "starting") return "daemon: starting";
  return `daemon: not running (${reply.reason})`;
}

function runLine(run: RunReporting): string {
  const id = plainText(run.id);
  switch (run.state) {
    case "not started":
      return `${id}: reporting: not started`;
    case "waiting":
      return `${id}: reporting: waiting (${run.acked} of ${run.total} entries)`;
    case "complete":
      return `${id}: reporting: complete`;
    case "stopped":
      return `${id}: reporting: stopped (${plainText(run.reason)})`;
  }
}

/**
 * Render the reporting block: the login line, the daemon line, then either the
 * unknown reporting line or one reporting line for each run (REQ-3, REQ-4).
 */
export function renderReportingBlock(input: ReportingBlockInput): string {
  const lines: string[] = [loginLine(input.login), daemonLine(input.start, input.reply)];
  if (input.reply.kind === "none") {
    lines.push(`reporting: unknown (${input.reply.reason})`);
    return lines.join("\n");
  }
  for (const run of input.reply.runs) {
    lines.push(runLine(run));
  }
  return lines.join("\n");
}
