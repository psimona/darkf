import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectLaunchSupervisor, readRecordSupervisorSession, userConfigFile } from "./config.ts";

function tempConfig(content?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-config-test-"));
  const file = join(dir, "darkf", "config.json");
  if (content !== undefined) {
    mkdirSync(join(dir, "darkf"), { recursive: true });
    writeFileSync(file, content);
  }
  return file;
}

describe("userConfigFile", () => {
  test("uses XDG_CONFIG_HOME when set", () => {
    expect(userConfigFile({ XDG_CONFIG_HOME: "/tmp/xdg" })).toBe("/tmp/xdg/darkf/config.json");
  });

  test("falls back to HOME/.config", () => {
    expect(userConfigFile({ HOME: "/home/user" })).toBe("/home/user/.config/darkf/config.json");
  });
});

describe("readRecordSupervisorSession", () => {
  test("round-trips a boolean value", () => {
    const falseFile = tempConfig(JSON.stringify({ recordSupervisorSession: false }));
    expect(readRecordSupervisorSession(falseFile)).toBe(false);
    const trueFile = tempConfig(JSON.stringify({ recordSupervisorSession: true }));
    expect(readRecordSupervisorSession(trueFile)).toBe(true);
    rmSync(join(falseFile, "..", ".."), { recursive: true, force: true });
    rmSync(join(trueFile, "..", ".."), { recursive: true, force: true });
  });

  test("absent, corrupt, and wrong-shaped files read as undefined", () => {
    const absent = tempConfig();
    expect(readRecordSupervisorSession(absent)).toBeUndefined();
    const corrupt = tempConfig("{not json");
    expect(readRecordSupervisorSession(corrupt)).toBeUndefined();
    const wrong = tempConfig(JSON.stringify({ recordSupervisorSession: "no" }));
    expect(readRecordSupervisorSession(wrong)).toBeUndefined();
    rmSync(join(absent, "..", ".."), { recursive: true, force: true });
    rmSync(join(corrupt, "..", ".."), { recursive: true, force: true });
    rmSync(join(wrong, "..", ".."), { recursive: true, force: true });
  });
});

describe("detectLaunchSupervisor", () => {
  test("ignores the env signal when the config file is absent", () => {
    const absent = tempConfig();
    expect(detectLaunchSupervisor({ OPENCODE_SESSION_ID: "ses_open_1" }, absent)).toBeUndefined();
    rmSync(join(absent, "..", ".."), { recursive: true, force: true });
  });

  test("recordSupervisorSession true enables detection whatever the env says", () => {
    const file = tempConfig(JSON.stringify({ recordSupervisorSession: true }));
    expect(detectLaunchSupervisor({ OPENCODE_SESSION_ID: "ses_open_1" }, file)).toEqual({
      sessionId: "ses_open_1",
      harness: "opencode",
    });
    rmSync(join(file, "..", ".."), { recursive: true, force: true });
  });

  test("recordSupervisorSession false disables detection whatever the env says", () => {
    const file = tempConfig(JSON.stringify({ recordSupervisorSession: false }));
    expect(detectLaunchSupervisor({ OPENCODE_SESSION_ID: "ses_open_1" }, file)).toBeUndefined();
    rmSync(join(file, "..", ".."), { recursive: true, force: true });
  });
});
