import { describe, expect, test } from "bun:test";
import { detectSupervisorSignal, SUPERVISOR_ENV_SIGNALS } from "./supervisor.ts";

describe("detectSupervisorSignal", () => {
  test("the signal table pairs both harnesses with their env vars", () => {
    expect(SUPERVISOR_ENV_SIGNALS).toEqual([
      { env: "CLAUDE_CODE_SESSION_ID", harness: "claude-code" },
      { env: "OPENCODE_SESSION_ID", harness: "opencode" },
    ]);
  });

  test("reads CLAUDE_CODE_SESSION_ID as claude-code", () => {
    expect(detectSupervisorSignal({ CLAUDE_CODE_SESSION_ID: "claude-ses-1" })).toEqual({
      sessionId: "claude-ses-1",
      harness: "claude-code",
    });
  });

  test("reads OPENCODE_SESSION_ID as opencode", () => {
    expect(detectSupervisorSignal({ OPENCODE_SESSION_ID: "ses_open_1" })).toEqual({
      sessionId: "ses_open_1",
      harness: "opencode",
    });
  });

  test("the first row with a value wins when both are set", () => {
    expect(
      detectSupervisorSignal({
        CLAUDE_CODE_SESSION_ID: "claude-ses-1",
        OPENCODE_SESSION_ID: "ses_open_1",
      }),
    ).toEqual({ sessionId: "claude-ses-1", harness: "claude-code" });
  });

  test("empty values are ignored and the next non-empty row wins", () => {
    expect(
      detectSupervisorSignal({
        CLAUDE_CODE_SESSION_ID: "",
        OPENCODE_SESSION_ID: "ses_open_1",
      }),
    ).toEqual({ sessionId: "ses_open_1", harness: "opencode" });
    expect(
      detectSupervisorSignal({
        CLAUDE_CODE_SESSION_ID: "",
        OPENCODE_SESSION_ID: "",
      }),
    ).toBeUndefined();
  });

  test("unset variables leave no signal", () => {
    expect(detectSupervisorSignal({})).toBeUndefined();
    expect(detectSupervisorSignal({ HOME: "/home/user" })).toBeUndefined();
  });

  test("recordSupervisorSession false disables detection", () => {
    expect(
      detectSupervisorSignal(
        { OPENCODE_SESSION_ID: "ses_open_1" },
        { recordSupervisorSession: false },
      ),
    ).toBeUndefined();
  });

  test("recordSupervisorSession true keeps env detection", () => {
    expect(
      detectSupervisorSignal(
        { OPENCODE_SESSION_ID: "ses_open_1" },
        { recordSupervisorSession: true },
      ),
    ).toEqual({ sessionId: "ses_open_1", harness: "opencode" });
  });
});
