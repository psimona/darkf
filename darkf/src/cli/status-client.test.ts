import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonSocketFile, queryStatus, STATUS_TIMEOUT_MS } from "./status-client.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function scratchSocket(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-status-client-"));
  dirs.push(dir);
  return join(dir, "daemon.sock");
}

interface MockClient {
  write(data: string): unknown;
  end(): void;
}

function serve(
  path: string,
  handler: (line: string, client: MockClient) => void,
): { received: string[]; stop(): void } {
  const received: string[] = [];
  let buffer = "";
  const server = Bun.listen({
    unix: path,
    socket: {
      data(client, chunk) {
        buffer += chunk.toString();
        const newline = buffer.indexOf("\n");
        if (newline === -1) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        received.push(line);
        handler(line, client);
      },
    },
  });
  return { received, stop: () => server.stop(true) };
}

function ask(path: string, runIds: string[]) {
  return queryStatus({ socketPath: path, runIds, now: () => Date.now() });
}

async function replyWith(body: string, runIds: string[] = ["r1"]) {
  const path = scratchSocket();
  const server = serve(path, (_line, client) => {
    client.write(`${body}\n`);
    client.end();
  });
  try {
    return await ask(path, runIds);
  } finally {
    server.stop();
  }
}

describe("daemonSocketFile", () => {
  test("uses XDG_STATE_HOME when it has a value", () => {
    expect(daemonSocketFile({ HOME: "/home/u", XDG_STATE_HOME: "/state" })).toBe(
      join("/state", "darkf", "daemon.sock"),
    );
  });

  test("falls back to HOME/.local/state when XDG_STATE_HOME is absent or empty", () => {
    expect(daemonSocketFile({ HOME: "/home/u" })).toBe(
      join("/home/u", ".local", "state", "darkf", "daemon.sock"),
    );
    expect(daemonSocketFile({ HOME: "/home/u", XDG_STATE_HOME: "" })).toBe(
      join("/home/u", ".local", "state", "darkf", "daemon.sock"),
    );
  });
});

describe("queryStatus", () => {
  test("sends the status request line and maps every run reporting state (REQ-3, REQ-4)", async () => {
    const path = scratchSocket();
    const server = serve(path, (_line, client) => {
      client.write(
        `${JSON.stringify({
          version: 1,
          pid: 4242,
          runs: {
            r1: { state: "not started" },
            r2: { state: "waiting", ackedEntries: 3, totalEntries: 5 },
            r3: { state: "complete", ackedEntries: 1, totalEntries: 1 },
            r4: { state: "stopped", reason: "logged out" },
          },
        })}\n`,
      );
      client.end();
    });
    try {
      const result = await ask(path, ["r1", "r2", "r3", "r4"]);

      expect(server.received.length).toBe(1);
      expect(JSON.parse(server.received[0]!)).toEqual({
        op: "status",
        version: 1,
        runs: ["r1", "r2", "r3", "r4"],
      });
      expect(result).toEqual({
        kind: "reply",
        pid: 4242,
        runs: [
          { id: "r1", state: "not started" },
          { id: "r2", state: "waiting", acked: 3, total: 5 },
          { id: "r3", state: "complete" },
          { id: "r4", state: "stopped", reason: "logged out" },
        ],
      });
    } finally {
      server.stop();
    }
  });

  test("accumulates a reply split across chunks (REQ-3)", async () => {
    const path = scratchSocket();
    const server = serve(path, (_line, client) => {
      client.write('{"version":1,"pid":7,');
      setTimeout(() => {
        client.write('"runs":{"r1":{"state":"complete"}}}\n');
        client.end();
      }, 10);
    });
    try {
      expect(await ask(path, ["r1"])).toEqual({
        kind: "reply",
        pid: 7,
        runs: [{ id: "r1", state: "complete" }],
      });
    } finally {
      server.stop();
    }
  });

  test("a missing socket maps to starting (REQ-3, NFR-1)", async () => {
    const path = scratchSocket();

    expect(await ask(path, ["r1"])).toEqual({ kind: "none", reason: "starting" });
  });

  test("a reply with an error field, bad version, or unknown protocol version maps to bad reply (REQ-3)", async () => {
    expect(
      await replyWith(
        '{"version":1,"pid":42,"runs":{"r1":{"state":"complete"}},"error":"unknown-op"}',
      ),
    ).toEqual({ kind: "none", reason: "bad reply" });
    expect(await replyWith('{"version":2,"pid":42,"runs":{"r1":{"state":"complete"}}}')).toEqual({
      kind: "none",
      reason: "bad reply",
    });
    expect(await replyWith('{"pid":42,"runs":{"r1":{"state":"complete"}}}')).toEqual({
      kind: "none",
      reason: "bad reply",
    });
  });

  test("a reply that is not valid JSON or not a JSON object maps to bad reply (REQ-3)", async () => {
    for (const body of ["{not json", "null", "[]", '"text"', "42"]) {
      expect(await replyWith(body)).toEqual({ kind: "none", reason: "bad reply" });
    }
  });

  test("a reply with an invalid pid or missing runs map maps to bad reply (REQ-3)", async () => {
    for (const body of [
      '{"version":1,"pid":"42","runs":{"r1":{"state":"complete"}}}',
      '{"version":1,"pid":0,"runs":{"r1":{"state":"complete"}}}',
      '{"version":1,"pid":4.5,"runs":{"r1":{"state":"complete"}}}',
      '{"version":1,"pid":42}',
      '{"version":1,"pid":42,"runs":[]}',
      '{"version":1,"pid":42,"runs":{}}',
    ]) {
      expect(await replyWith(body)).toEqual({ kind: "none", reason: "bad reply" });
    }
  });

  test("a reply with an invalid run entry maps to bad reply (REQ-3)", async () => {
    for (const body of [
      '{"version":1,"pid":42,"runs":{"r1":null}}',
      '{"version":1,"pid":42,"runs":{"r1":{"state":1}}}',
      '{"version":1,"pid":42,"runs":{"r1":{"state":"paused"}}}',
      '{"version":1,"pid":42,"runs":{"r1":{"state":"waiting","ackedEntries":1}}}',
      '{"version":1,"pid":42,"runs":{"r1":{"state":"waiting","ackedEntries":-1,"totalEntries":2}}}',
      '{"version":1,"pid":42,"runs":{"r1":{"state":"waiting","ackedEntries":1.5,"totalEntries":2}}}',
      '{"version":1,"pid":42,"runs":{"r1":{"state":"waiting","ackedEntries":"1","totalEntries":2}}}',
      '{"version":1,"pid":42,"runs":{"r1":{"state":"stopped"}}}',
    ]) {
      expect(await replyWith(body)).toEqual({ kind: "none", reason: "bad reply" });
    }
  });

  test("a connection that closes before a reply maps to starting (REQ-3)", async () => {
    const path = scratchSocket();
    const server = serve(path, (_line, client) => {
      client.end();
    });
    try {
      expect(await ask(path, ["r1"])).toEqual({ kind: "none", reason: "starting" });
    } finally {
      server.stop();
    }
  });

  test("a daemon that never answers ends at the 2000 ms limit with starting (REQ-3, NFR-1)", async () => {
    const path = scratchSocket();
    const server = serve(path, () => {
      // Accept the request and never answer.
    });
    try {
      const started = Date.now();
      const result = await ask(path, ["r1"]);
      const elapsed = Date.now() - started;

      expect(result).toEqual({ kind: "none", reason: "starting" });
      expect(elapsed).toBeGreaterThanOrEqual(STATUS_TIMEOUT_MS - 100);
      expect(elapsed).toBeLessThan(STATUS_TIMEOUT_MS + 500);
      expect(server.received.length).toBe(1);
    } finally {
      server.stop();
    }
  });
});
