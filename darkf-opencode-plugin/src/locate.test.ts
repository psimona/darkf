import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCHEMA_VERSION, writeEntry } from "@psimona/darkf";
import { type PickerEntry, pickerOrder, runEntryStates } from "./locate.ts";

const tmpRoot = mkdtempSync(join(tmpdir(), "darkf-locate-test-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

let scenario = 0;
function worktreeFixture(): { main: string; worktreeA: string; worktreeB: string } {
  const base = join(tmpRoot, `s${scenario++}`);
  const main = join(base, "main");
  const worktreeA = join(base, "wt-a");
  const worktreeB = join(base, "wt-b");
  mkdirSync(join(main, ".git", "worktrees", "wt-a"), { recursive: true });
  mkdirSync(join(main, ".git", "worktrees", "wt-b"), { recursive: true });
  writeFileSync(join(main, ".git", "worktrees", "wt-a", "commondir"), "../..\n");
  writeFileSync(join(main, ".git", "worktrees", "wt-b", "commondir"), "../..\n");
  mkdirSync(worktreeA, { recursive: true });
  mkdirSync(worktreeB, { recursive: true });
  writeFileSync(join(worktreeA, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt-a")}\n`);
  writeFileSync(join(worktreeB, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt-b")}\n`);
  return { main, worktreeA, worktreeB };
}

function seedEntry(
  storage: string,
  runId: string,
  rootDir: string,
  extra: { storageRoot?: string } = {},
): void {
  writeEntry(storage, {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid: 999_999,
    rootDir,
    startedAt: 1000,
    status: "running",
    finishedAt: null,
    ...extra,
  });
}

function mk(runId: string, startedAt: number, active: boolean): PickerEntry {
  return {
    entry: {
      runId,
      startedAt,
      pid: 0,
      rootDir: "/p",
      schemaVersion: 1,
      status: "running",
    } as PickerEntry["entry"],
    active,
  };
}

describe("pickerOrder", () => {
  test("active sorts before inactive regardless of recency", () => {
    const ordered = pickerOrder([mk("old-live", 100, true), mk("new-done", 999, false)]);
    expect(ordered.map((e) => e.entry.runId)).toEqual(["old-live", "new-done"]);
  });

  test("recency desc within the active group and within the inactive group", () => {
    const ordered = pickerOrder([
      mk("done-old", 100, false),
      mk("live-old", 100, true),
      mk("done-new", 300, false),
      mk("live-new", 200, true),
    ]);
    expect(ordered.map((e) => e.entry.runId)).toEqual([
      "live-new",
      "live-old",
      "done-new",
      "done-old",
    ]);
  });

  test("input array is not mutated", () => {
    const input = [mk("a", 1, false), mk("b", 2, true)];
    pickerOrder(input);
    expect(input.map((e) => e.entry.runId)).toEqual(["a", "b"]);
  });
});

describe("runEntryStates", () => {
  test("shows each workspace only its own runs from the shared main-root storage", () => {
    const { main, worktreeA, worktreeB } = worktreeFixture();
    seedEntry(main, "main-run", main);
    seedEntry(main, "a-run", worktreeA, { storageRoot: main });
    seedEntry(main, "b-run", worktreeB, { storageRoot: main });

    expect(runEntryStates(main).map((s) => s.entry.runId)).toEqual(["main-run"]);
    expect(runEntryStates(worktreeA).map((s) => s.entry.runId)).toEqual(["a-run"]);
    expect(runEntryStates(worktreeB).map((s) => s.entry.runId)).toEqual(["b-run"]);
  });

  test("an entry launched from a subdirectory stays in its worktree workspace", () => {
    const { main, worktreeA } = worktreeFixture();
    const subdir = join(worktreeA, "packages", "app");
    mkdirSync(subdir, { recursive: true });
    seedEntry(main, "sub-run", subdir, { storageRoot: main });

    expect(runEntryStates(worktreeA).map((s) => s.entry.runId)).toEqual(["sub-run"]);
    expect(runEntryStates(main)).toHaveLength(0);
  });
});
