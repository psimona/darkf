import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrReport, HerdrState } from "./herdr-report.ts";
import { type HerdrSocketReport, herdrSocketWrite } from "./herdr-socket.ts";

// The outbound adapter's checks (docs/specs/_built/herdr-statusline/design.md):
// each request rides its own connection as one JSON line ending in `\n`
// (herdr 0.9.5 answers the first request per connection and resets — see
// the module comment), the params match herdr 0.9.5's protocol-22 schema,
// and every failure path stays silent — a dead herdr must never surface an
// error (REQ-5, D-8). The transport is exercised against a real `AF_UNIX`
// server, not a mock.

interface ParsedRequest {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

const REPORT: HerdrReport = { state: "working", text: "darkf: implement (verify, 120s)" };

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A moment for silent failure paths to fail in, so an escaped error
 *  surfaces inside the test instead of after it. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A real `AF_UNIX` server that collects every JSON line it receives. */
function listen(): {
  path: string;
  raw: string[];
  lines: string[];
  stop: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), "herdr-socket-test-"));
  const path = join(dir, "herdr.sock");
  const decoder = new TextDecoder();
  const raw: string[] = [];
  const lines: string[] = [];
  const server = Bun.listen({
    unix: path,
    socket: {
      data(_socket, chunk) {
        const text = decoder.decode(chunk);
        raw.push(text);
        for (const line of text.split("\n")) {
          if (line !== "") lines.push(line);
        }
      },
      error() {},
    },
  });
  return {
    path,
    raw,
    lines,
    stop: () => {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function parse(lines: string[]): ParsedRequest[] {
  return lines.map((line) => JSON.parse(line) as ParsedRequest);
}

describe("herdrSocketWrite — request shapes", () => {
  test("one write sends pane.report_agent and pane.report_metadata, one JSON line each on its own connection (REQ-1, D-3)", async () => {
    const server = listen();
    try {
      herdrSocketWrite(REPORT, "pane-1", server.path);
      await until(() => server.lines.length >= 2, "both requests");
      const joined = server.raw.join("");
      expect(joined.endsWith("\n")).toBe(true);
      expect(joined.split("\n")).toHaveLength(3); // two lines, each closed by \n
      // One connection per request (see the module comment): each chunk the
      // server sees is exactly one line, agent state first.
      expect(server.raw).toHaveLength(2);
      expect(
        server.raw.every((chunk) => chunk.endsWith("\n") && !chunk.slice(0, -1).includes("\n")),
      ).toBe(true);
      const [agent, metadata] = parse(server.lines);
      expect(agent?.id).toBeString();
      expect(agent?.method).toBe("pane.report_agent");
      expect(agent?.params).toEqual({
        pane_id: "pane-1",
        source: "darkf-opencode-plugin",
        agent: "darkf",
        state: "working",
        message: REPORT.text,
        seq: expect.any(Number),
      });
      expect(metadata?.id).toBeString();
      expect(metadata?.method).toBe("pane.report_metadata");
      expect(metadata?.params).toEqual({
        pane_id: "pane-1",
        source: "darkf-opencode-plugin",
        applies_to_source: "darkf-opencode-plugin",
        display_agent: REPORT.text,
        clear_display_agent: false,
        seq: expect.any(Number),
      });
    } finally {
      server.stop();
    }
  });

  test("both requests of one write share one seq; ids are unique; the next write advances seq", async () => {
    const server = listen();
    try {
      herdrSocketWrite(REPORT, "pane-1", server.path);
      herdrSocketWrite(REPORT, "pane-1", server.path);
      await until(() => server.lines.length >= 4, "four requests");
      const requests = parse(server.lines);
      const agents = requests.filter((r) => r.method === "pane.report_agent");
      const metas = requests.filter((r) => r.method === "pane.report_metadata");
      expect(agents).toHaveLength(2);
      expect(metas).toHaveLength(2);
      expect(new Set(requests.map((r) => r.id)).size).toBe(4);
      // one report = one seq: the agent requests and the metadata requests carry the same two seqs
      const agentSeqs = new Set(agents.map((r) => r.params.seq as number));
      const metaSeqs = metas.map((m) => m.params.seq as number);
      expect(agentSeqs.size).toBe(2);
      expect(agentSeqs).toEqual(new Set(metaSeqs));
      // the second report carries a later seq than the first
      expect(metaSeqs[1]).toBeGreaterThan(metaSeqs[0]!);
    } finally {
      server.stop();
    }
  });

  test("seq rides the wall clock, so a restarted session is never stale (manual-check finding)", async () => {
    const server = listen();
    try {
      herdrSocketWrite(REPORT, "pane-1", server.path);
      await until(() => server.lines.length >= 2, "both requests");
      // herdr 0.9.5 silently drops a report whose seq is below the last one
      // stored for the pane's source — and this module's counter restarts
      // with every opencode start. A wall-clock ms is always ahead of any
      // earlier session's seqs.
      for (const request of parse(server.lines)) {
        expect(request.params.seq as number).toBeGreaterThan(1_000_000_000_000);
      }
    } finally {
      server.stop();
    }
  });

  test("a clean-unload write sends idle with no message and clears display_agent (REQ-3)", async () => {
    const server = listen();
    try {
      const unload: HerdrSocketReport = { ...REPORT, state: "idle", clearDisplayAgent: true };
      herdrSocketWrite(unload, "pane-1", server.path);
      await until(() => server.lines.length >= 2, "both requests");
      const [agent, metadata] = parse(server.lines);
      expect(agent?.method).toBe("pane.report_agent");
      expect(agent?.params.state).toBe("idle");
      expect(agent?.params.message).toBeNull();
      expect(metadata?.method).toBe("pane.report_metadata");
      expect(metadata?.params.display_agent).toBeNull();
      expect(metadata?.params.clear_display_agent).toBe(true);
    } finally {
      server.stop();
    }
  });

  test("every report_agent state is one herdr 0.9.5 accepts, verbatim (CON-1)", async () => {
    const server = listen();
    try {
      const states: HerdrState[] = ["idle", "working", "blocked"];
      for (const state of states) {
        herdrSocketWrite({ state, text: "darkf: x" }, "pane-1", server.path);
      }
      await until(() => server.lines.length >= 6, "six requests");
      const agentStates = parse(server.lines)
        .filter((r) => r.method === "pane.report_agent")
        .map((r) => r.params.state);
      expect(new Set(agentStates)).toEqual(new Set(states));
      const accepted = new Set(["idle", "working", "blocked", "unknown"]);
      for (const state of agentStates) expect(accepted.has(state as string)).toBe(true);
    } finally {
      server.stop();
    }
  });
});

describe("herdrSocketWrite — failures are silent (REQ-5, D-8)", () => {
  test("a socket path that does not exist throws nothing, returns no promise", async () => {
    const missing = join(tmpdir(), `herdr-socket-test-missing-${Date.now()}`);
    expect(() => herdrSocketWrite(REPORT, "pane-1", missing)).not.toThrow();
    // void, not a promise: the caller cannot wait for the write
    expect(herdrSocketWrite(REPORT, "pane-1", missing)).toBeUndefined();
    await pause(50);
  });

  test("a connection herdr refuses throws nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-socket-test-"));
    const path = join(dir, "dead.sock");
    writeFileSync(path, ""); // a regular file where the socket should be: connect is refused
    try {
      expect(() => herdrSocketWrite(REPORT, "pane-1", path)).not.toThrow();
      await pause(50);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a socket that closes before the write lands throws nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "herdr-socket-test-"));
    const path = join(dir, "herdr.sock");
    const server = Bun.listen({
      unix: path,
      socket: {
        // drop every client the moment it connects: the write must still be silent
        open(socket) {
          socket.end();
        },
        data() {},
        error() {},
      },
    });
    try {
      expect(() => herdrSocketWrite(REPORT, "pane-1", path)).not.toThrow();
      await pause(50);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
