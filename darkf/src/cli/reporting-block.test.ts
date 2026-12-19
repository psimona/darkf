import { describe, expect, test } from "bun:test";
import type { LoginState, StartResult, StatusReply } from "./daemon-types.ts";
import { renderReportingBlock } from "./reporting-block.ts";

const ACTIVE: LoginState = { kind: "active", address: "https://example.test" };
const NONE: LoginState = { kind: "none" };
const STARTED: StartResult = { kind: "started" };

function render(login: LoginState, start: StartResult, reply: StatusReply): string {
  return renderReportingBlock({ login, start, reply });
}

describe("renderReportingBlock", () => {
  test("prints the login, daemon, and one line for each run state (REQ-4)", () => {
    const reply: StatusReply = {
      kind: "reply",
      pid: 4242,
      runs: [
        { id: "r1", state: "not started" },
        { id: "r2", state: "waiting", acked: 3, total: 5 },
        { id: "r3", state: "complete" },
        { id: "r4", state: "stopped", reason: "logged out" },
      ],
    };

    expect(render(ACTIVE, STARTED, reply)).toBe(
      [
        "login: active at https://example.test",
        "daemon: running pid 4242",
        "r1: reporting: not started",
        "r2: reporting: waiting (3 of 5 entries)",
        "r3: reporting: complete",
        "r4: reporting: stopped (logged out)",
      ].join("\n"),
    );
  });

  test("a project with no login prints the no-login block (REQ-4, D-5)", () => {
    expect(
      render(NONE, { kind: "skipped", reason: "no login" }, { kind: "none", reason: "no login" }),
    ).toBe(
      ["login: none", "daemon: not running (no login)", "reporting: unknown (no login)"].join("\n"),
    );
  });

  test("the starting reason prints daemon starting and reporting unknown (REQ-3)", () => {
    expect(render(ACTIVE, STARTED, { kind: "none", reason: "starting" })).toBe(
      [
        "login: active at https://example.test",
        "daemon: starting",
        "reporting: unknown (starting)",
      ].join("\n"),
    );
  });

  test("another reason prints daemon not running with that reason (REQ-3, REQ-4)", () => {
    for (const reason of ["no socket", "bad reply"] as const) {
      expect(render(ACTIVE, STARTED, { kind: "none", reason })).toBe(
        [
          "login: active at https://example.test",
          `daemon: not running (${reason})`,
          `reporting: unknown (${reason})`,
        ].join("\n"),
      );
    }
  });

  test("a failed start sets the daemon line to spawn failed before any reply (REQ-1)", () => {
    expect(
      render(
        ACTIVE,
        { kind: "failed", reason: "spawn failed" },
        { kind: "none", reason: "spawn failed" },
      ),
    ).toBe(
      [
        "login: active at https://example.test",
        "daemon: not running (spawn failed)",
        "reporting: unknown (spawn failed)",
      ].join("\n"),
    );
    expect(
      render(
        ACTIVE,
        { kind: "failed", reason: "spawn failed" },
        {
          kind: "reply",
          pid: 7,
          runs: [{ id: "r1", state: "complete" }],
        },
      ),
    ).toBe(
      [
        "login: active at https://example.test",
        "daemon: not running (spawn failed)",
        "r1: reporting: complete",
      ].join("\n"),
    );
  });

  test("a reply with no runs prints only the login and daemon lines (REQ-4)", () => {
    expect(render(ACTIVE, STARTED, { kind: "reply", pid: 12, runs: [] })).toBe(
      ["login: active at https://example.test", "daemon: running pid 12"].join("\n"),
    );
  });

  test("removes control characters from run ids, reasons, and the address (REQ-4)", () => {
    expect(
      render({ kind: "active", address: "https://example.test\nlogin: none" }, STARTED, {
        kind: "reply",
        pid: 1,
        runs: [{ id: "r1\nfake: line", state: "stopped", reason: "stop\u001b[0m\nnow" }],
      }),
    ).toBe(
      [
        "login: active at https://example.testlogin: none",
        "daemon: running pid 1",
        "r1fake: line: reporting: stopped (stop[0mnow)",
      ].join("\n"),
    );
  });
});
