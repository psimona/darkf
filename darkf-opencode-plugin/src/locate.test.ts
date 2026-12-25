import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { registryDir, SCHEMA_VERSION, writeEntry } from "@psimona/darkf";
import { journalFile, taskListFile } from "@psimona/darkf/src/core/run-paths.ts";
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

function seedEntry(root: string, runId: string, cwd: string, gitRoot: string, pid = 999_999): void {
  writeEntry(root, {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid,
    cwd,
    gitRoot,
    workflowDir: join(cwd, "wf"),
    startedAt: 1000,
    status: "running",
    finishedAt: null,
  });
}

function mk(runId: string, startedAt: number, active: boolean): PickerEntry {
  return {
    entry: {
      runId,
      startedAt,
      pid: 0,
      cwd: "/p",
      gitRoot: "/p",
      workflowDir: "/p/wf",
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
  test("shows each worktree only its own runs from the shared darkfRoot registry", () => {
    const { main, worktreeA, worktreeB } = worktreeFixture();
    seedEntry(main, "main-run", main, main);
    seedEntry(main, "a-run", worktreeA, worktreeA);
    seedEntry(main, "b-run", worktreeB, worktreeB);

    expect(runEntryStates(main).map((s) => s.entry.runId)).toEqual(["main-run"]);
    expect(runEntryStates(worktreeA).map((s) => s.entry.runId)).toEqual(["a-run"]);
    expect(runEntryStates(worktreeB).map((s) => s.entry.runId)).toEqual(["b-run"]);
  });

  test("an entry launched from a subdirectory stays in its worktree", () => {
    const { main, worktreeA } = worktreeFixture();
    const subdir = join(worktreeA, "packages", "app");
    mkdirSync(subdir, { recursive: true });
    seedEntry(main, "sub-run", subdir, worktreeA);

    expect(runEntryStates(worktreeA).map((s) => s.entry.runId)).toEqual(["sub-run"]);
    expect(runEntryStates(main)).toHaveLength(0);
  });

  test("a worktree reads its run's journal and task list from the darkfRoot", () => {
    const { main, worktreeA } = worktreeFixture();
    seedEntry(main, "a-run", worktreeA, worktreeA);
    mkdirSync(dirname(journalFile(main, "a-run")), { recursive: true });
    writeFileSync(journalFile(main, "a-run"), "j-line\n");
    mkdirSync(dirname(taskListFile(main, "a-run")), { recursive: true });
    writeFileSync(taskListFile(main, "a-run"), "[]\n");

    const [state] = runEntryStates(worktreeA);
    expect(state.journalPath).toBe(journalFile(main, "a-run"));
    expect(state.journalText).toBe("j-line\n");
    expect(state.taskListPath).toBe(taskListFile(main, "a-run"));
  });

  test("an old-shape registry entry is skipped, not repaired (path-model REQ-6, A-1)", () => {
    const { main, worktreeA } = worktreeFixture();
    mkdirSync(registryDir(main), { recursive: true });
    writeFileSync(
      join(registryDir(main), "old-run.json"),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        runId: "old-run",
        pid: 999_999,
        rootDir: main,
        storageRoot: main,
        startedAt: 1000,
        status: "running",
        finishedAt: null,
      }),
    );
    seedEntry(main, "a-run", worktreeA, worktreeA);

    expect(runEntryStates(worktreeA).map((s) => s.entry.runId)).toEqual(["a-run"]);
    expect(runEntryStates(main)).toHaveLength(0);
  });

  test("a journal with an unsupported formatVersion leaves the pid to classify (REQ-12)", () => {
    const { main, worktreeA } = worktreeFixture();
    seedEntry(main, "a-run", worktreeA, worktreeA, process.pid);
    mkdirSync(dirname(journalFile(main, "a-run")), { recursive: true });
    writeFileSync(
      journalFile(main, "a-run"),
      `${JSON.stringify({
        type: "workflow-start",
        tick: { at: 1000, path: [], step: 0, attempt: 0 },
        body: { formatVersion: 1, runId: "a-run" },
      })}\n`,
    );

    // This test process's own pid is alive, so the unreadable journal
    // degrades to "live" — and never the other way round for a dead pid.
    expect(runEntryStates(worktreeA).map((s) => s.active)).toEqual([true]);
    expect(runEntryStates(main)).toHaveLength(0);
  });
});
