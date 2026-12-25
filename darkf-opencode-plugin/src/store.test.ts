import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Plugin } from "@opencode/plugin/tui";
import {
  CrashKind,
  JOURNAL_FORMAT_VERSION,
  type KnownJournalRecord,
  RecordType,
  type RegistryEntry,
  SCHEMA_VERSION,
  type WorkflowTick,
  writeEntry,
} from "@psimona/darkf";
// The journal file of a run: callers compute it from the darkfRoot they
// already hold (path-model design, "Registry reading") — this test seeds
// runs under the project root it creates.
import { journalFile } from "@psimona/darkf/src/core/run-paths.ts";
import { type LiveStoreHandle, startStore } from "./store.ts";

// The store's `views` map is the herdr reporter's source for the end read
// (docs/specs/_built/herdr-statusline/design.md, "End of a run"): when a live run
// leaves the active set, the reporter reads its final `PlanView` once from
// `views`. These tests pin the store rule that makes that read work —
// `views` keeps every run the registry has ever recorded, active or not.
// Dropping an ended run from `views` breaks REQ-8 and REQ-9.

const tmpRoot = mkdtempSync(join(tmpdir(), "darkf-store-test-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

let scenario = 0;
/** A project root the way the store finds one: `gitRootOf` stops at the
 *  first ancestor holding `.git`, and the store lists runs from the
 *  darkfRoot it resolves out of that gitRoot. */
function freshProject(): string {
  const project = join(tmpRoot, `p${scenario++}`);
  mkdirSync(join(project, ".git"), { recursive: true });
  return project;
}

// Typed journal fixtures, the record shapes the engine writes since the
// journal feature (docs/specs/_built/journal) — same fixture style as the kit's
// registry tests.

function tick(at: number, path: string[]): WorkflowTick {
  return { at, path, step: 1, attempt: 1 };
}

function start(runId: string, at = 1000): KnownJournalRecord {
  return {
    type: RecordType.WorkflowStart,
    tick: { at, path: [], step: 0, attempt: 0 },
    body: {
      formatVersion: JOURNAL_FORMAT_VERSION,
      runId,
      pid: 4242,
      source: { dirty: false },
      shape: {
        start: "Implement",
        nodes: [{ id: "Implement", title: "Implement", kind: "agent", transitions: [] }],
      },
    },
  };
}

function opened(node: string, at: number): KnownJournalRecord {
  return { type: RecordType.NodeStarted, tick: tick(at, [node]), body: {} };
}

function nodeOk(node: string, at: number, event?: string): KnownJournalRecord {
  return {
    type: RecordType.NodeSucceeded,
    tick: tick(at, [node]),
    body: { ...(event !== undefined ? { event } : {}) },
  };
}

function nodeCrashed(node: string, at: number, reason: CrashKind): KnownJournalRecord {
  return { type: RecordType.NodeCrashed, tick: tick(at, [node]), body: { reason } };
}

function runEnd(outcome: "succeeded" | "failed" | "crashed", at = 3000): KnownJournalRecord {
  return {
    type: RecordType.RunEnd,
    tick: { at, path: [], step: 0, attempt: 0 },
    body: { outcome },
  };
}

function journalText(records: KnownJournalRecord[]): string {
  return `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
}

/** Registers a live run under `project`: the entry carries the test
 *  process's own pid (alive by construction) and the journal has no
 *  terminal outcome yet — exactly how `runEntryStates` classifies
 *  "running" (`classifyTerminal === "running"`). */
function seedLiveRun(project: string, runId: string, records: KnownJournalRecord[]): RegistryEntry {
  const entry: RegistryEntry = {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid: process.pid,
    cwd: project,
    gitRoot: project,
    workflowDir: join(project, "wf"),
    startedAt: Date.now(),
    status: "running",
    finishedAt: null,
  };
  writeEntry(project, entry);
  writeJournal(project, runId, journalText(records));
  return entry;
}

function writeJournal(project: string, runId: string, text: string): void {
  mkdirSync(dirname(journalFile(project, runId)), { recursive: true });
  writeFileSync(journalFile(project, runId), text);
}

function appendRecords(project: string, entry: RegistryEntry, records: KnownJournalRecord[]): void {
  appendFileSync(
    journalFile(project, entry.runId),
    `${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
  );
}

/** Brief pause before the end write. The store's view memo rebuilds a past
 *  run only when the journal mtime moves; production separates the last
 *  live poll from the run's end write by seconds. The fixture compresses
 *  that gap, and the pause keeps it above any filesystem's mtime
 *  granularity, so the end write always lands on a new mtime. */
async function beforeEndWrite(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

// Only `ui.router.current()` and `data` are ever read; the non-session
// route binds no session to newly-seen runs.
const context = {
  ui: { router: { current: () => ({ type: "home" }) } },
  data: {},
} as unknown as Plugin.Context;

function openStore(project: string): LiveStoreHandle {
  return startStore(context, () => project);
}

/** Polls until `check` holds. The store's journal watcher fires the refresh
 *  within milliseconds; its 1s poll tick is the fallback, so the deadline
 *  has ample margin either way. */
async function waitFor(what: string, check: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${ms}ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function pickerEntry(store: LiveStoreHandle["store"], runId: string) {
  return store.pickerCandidates().find((c) => c.entry.runId === runId);
}

describe("startStore — views keeps an ended run (the herdr end read, REQ-8/REQ-9)", () => {
  test("a run that ends with success keeps its view: the end state stays readable", async () => {
    const project = freshProject();
    const entry = seedLiveRun(project, "end-success", [
      start("end-success"),
      opened("Implement", 1500),
    ]);
    const handle = openStore(project);
    try {
      await waitFor("the live run's view", () => handle.store.views().has("end-success"));
      expect(handle.store.views().get("end-success")!.current?.state).toBe("Implement");
      expect(pickerEntry(handle.store, "end-success")?.active).toBe(true);

      // The engine closes the leaf before the run ends, so the end journal
      // records the node's success first, then the run-end.
      await beforeEndWrite();
      appendRecords(project, entry, [
        nodeOk("Implement", 1600, "implemented"),
        runEnd("succeeded"),
      ]);
      await waitFor(
        "the ended run to leave the active set",
        () => pickerEntry(handle.store, "end-success")?.active === false,
      );

      // The run left the active set, and `views` still holds its final
      // PlanView — the reporter reads `idle`/`darkf: finished` from it.
      const ended = handle.store.views().get("end-success")!;
      expect(ended.current).toBeNull();
      expect(ended.crash).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  test("a run that ends crashed keeps its view: the crash digest stays readable", async () => {
    const project = freshProject();
    const entry = seedLiveRun(project, "end-crash", [
      start("end-crash"),
      opened("Implement", 1500),
    ]);
    const handle = openStore(project);
    try {
      await waitFor("the live run's view", () => handle.store.views().has("end-crash"));
      expect(handle.store.views().get("end-crash")!.crash).toBeUndefined();

      await beforeEndWrite();
      appendRecords(project, entry, [
        nodeCrashed("Implement", 1600, CrashKind.Timeout),
        runEnd("crashed", 1650),
      ]);
      await waitFor(
        "the ended run to leave the active set",
        () => pickerEntry(handle.store, "end-crash")?.active === false,
      );

      // The failure text of REQ-9 comes from this crash digest — the view
      // must survive the run's end with it intact.
      const ended = handle.store.views().get("end-crash")!;
      expect(ended.crash).toEqual({ attempt: 1, reason: CrashKind.Timeout });
      expect(ended.current).toBeNull();
    } finally {
      handle.dispose();
    }
  });

  test("a run that leaves the active set becomes lastEnded, with its title", async () => {
    const project = freshProject();
    const entry = seedLiveRun(project, "end-title", [
      start("end-title"),
      opened("Implement", 1500),
    ]);
    const handle = openStore(project);
    try {
      await waitFor("the live run's view", () => handle.store.views().has("end-title"));
      expect(handle.store.lastEnded()).toBeUndefined(); // live: no end line yet

      await beforeEndWrite();
      appendRecords(project, entry, [
        nodeOk("Implement", 1600, "implemented"),
        runEnd("succeeded"),
      ]);
      await waitFor(
        "lastEnded to hold the ended run",
        () => handle.store.lastEnded()?.runId === "end-title",
      );

      const ended = handle.store.lastEnded()!;
      expect(ended.current).toBeNull();
      // The seeded entry carries no message, so the title is the workflow
      // directory's basename — the end line's title.
      expect(ended.title).toBe("wf");

      handle.store.dismissEnded();
      expect(handle.store.lastEnded()).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  test("history alone never lands in lastEnded — the end line needs a run this session watched", async () => {
    const project = freshProject();
    const entry = seedLiveRun(project, "already-over", [
      start("already-over"),
      opened("Implement", 1500),
      nodeOk("Implement", 1600, "implemented"),
      runEnd("succeeded"),
    ]);
    // Kill the pid so the journal's terminal outcome classifies the run
    // inactive on the very first poll: it was never live here.
    entry.pid = 1;
    writeEntry(project, entry);
    const handle = openStore(project);
    try {
      await waitFor("the past run's view", () => handle.store.views().has("already-over"));
      expect(handle.store.views().get("already-over")!.hasEnd).toBe(true);
      expect(handle.store.lastEnded()).toBeUndefined();
    } finally {
      handle.dispose();
    }
  });

  test("a journal with an unsupported formatVersion shows the reader error, not a lost run", async () => {
    const project = freshProject();
    seedLiveRun(project, "old-format", []);
    // Overwrite the seeded journal with a formatVersion the engine no
    // longer writes (path-model REQ-12): the fold throws, and the store
    // must keep the run with the error as its failure message.
    writeJournal(
      project,
      "old-format",
      `${JSON.stringify({
        type: RecordType.WorkflowStart,
        tick: { at: 1000, path: [], step: 0, attempt: 0 },
        body: {
          formatVersion: 1,
          runId: "old-format",
          pid: process.pid,
          source: { dirty: false },
        },
      })}\n`,
    );
    const handle = openStore(project);
    try {
      await waitFor("the version error as the run's failure message", () =>
        (handle.store.views().get("old-format")?.workflowError ?? "").includes("formatVersion"),
      );
      // The pid is this test process's own — alive — so the run stays in
      // the active set while its journal cannot be read.
      expect(pickerEntry(handle.store, "old-format")?.active).toBe(true);
    } finally {
      handle.dispose();
    }
  });
});
