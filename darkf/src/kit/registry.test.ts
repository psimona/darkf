import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CrashKind,
  JOURNAL_FORMAT_VERSION,
  type KnownJournalRecord,
  RecordType,
  type WorkflowTick,
} from "../core/index.ts";
import { journalFile } from "../core/run-paths.ts";
import {
  darkfRootOf,
  entryPath,
  gitRootOf,
  isPidAlive,
  journalTerminal,
  listEntries,
  type RegistryEntry,
  type RunResolution,
  readEntry,
  registryDir,
  resolveRun,
  SCHEMA_VERSION,
  writeEntry,
} from "./registry.ts";

const tmpRoot = mkdtempSync(join(tmpdir(), "darkf-registry-test-"));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

// A pid that is guaranteed gone by the time the matrix runs: spawn a child,
// await its exit, reuse its (now-dead) pid.
const deadChild = Bun.spawn(["bun", "-e", "setTimeout(()=>{},20)"]);
await deadChild.exited;
const deadPid: number = deadChild.pid;
const livePid = process.pid;

let scenario = 0;
function freshRoot(): string {
  const root = join(tmpRoot, `s${scenario++}`);
  mkdirSync(root, { recursive: true });
  return root;
}

// New-shape entry (REQ-5): `cwd` is the invocation directory, `gitRoot` the
// repository root it belongs to, `workflowDir` the folder holding
// `workflow.ts`. `gitRoot` defaults to `cwd` — the plain-checkout case; a
// worktree fixture passes the worktree's own root explicitly.
function makeEntry(
  runId: string,
  pid: number,
  cwd: string,
  overrides?: Partial<RegistryEntry>,
): RegistryEntry {
  return {
    schemaVersion: SCHEMA_VERSION,
    runId,
    pid,
    cwd,
    gitRoot: cwd,
    workflowDir: join(cwd, "workflow"),
    startedAt: Date.now(),
    status: "running",
    finishedAt: null,
    ...overrides,
  };
}

// Typed journal fixtures: the record shapes the engine writes since the
// journal feature (docs/specs/_built/journal). Journals written before it have no
// reader anymore (NG-6: the old layout breaks, with no fallback).
const R = "run-id";

function tick(at: number, path: string[]): WorkflowTick {
  return { at, path, step: 1, attempt: 1 };
}

function start(at = 1000): KnownJournalRecord {
  return {
    type: RecordType.WorkflowStart,
    tick: { at, path: [], step: 0, attempt: 0 },
    body: {
      formatVersion: JOURNAL_FORMAT_VERSION,
      runId: R,
      pid: 4242,
      source: { dirty: false },
      shape: { start: "S", nodes: [{ id: "S", title: "S", kind: "script", transitions: [] }] },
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

function endRun(outcome: "succeeded" | "failed" | "crashed", at = 3000): KnownJournalRecord {
  return {
    type: RecordType.RunEnd,
    tick: { at, path: [], step: 0, attempt: 0 },
    body: { outcome },
  };
}

function journal(records: KnownJournalRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join("\n") + (records.length ? "\n" : "");
}

// The journal lives under the darkfRoot a reader passes to `resolveRun`
// (REQ-4) — in these fixtures the scenario root. The path comes from the
// core run paths module, the one source the code under test reads too.
function writeJournal(root: string, runId: string, records: KnownJournalRecord[]): string {
  const path = journalFile(root, runId);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, journal(records));
  return path;
}

// entry + journal wired together under one scenario root: the registry and
// the journal both live under `root` (the darkfRoot), while `cwd` is a
// nested invocation directory — the shape of a run launched from a linked
// worktree, whose storage stays beside the main `.git` (REQ-3, REQ-13).
function seeded(
  runId: string,
  pid: number,
  records: KnownJournalRecord[],
  overrides?: Partial<RegistryEntry>,
): {
  root: string;
  entry: RegistryEntry;
} {
  const root = freshRoot();
  const cwd = join(root, "wt");
  const entry = makeEntry(runId, pid, cwd, { gitRoot: root, ...overrides });
  writeEntry(root, entry);
  writeJournal(root, runId, records);
  return { root, entry };
}

test("gitRootOf walks up to the nearest ancestor with a .git, else returns cwd", () => {
  const proj = join(tmpRoot, "proj");
  mkdirSync(join(proj, ".git"), { recursive: true });
  const deep = join(proj, "a", "b", "c");
  mkdirSync(deep, { recursive: true });
  expect(gitRootOf(deep)).toBe(proj);
  expect(gitRootOf(proj)).toBe(proj);
  // no .git anywhere up from an os tmpdir path -> fall back to the given dir
  const lone = join(tmpRoot, "no-git-here");
  mkdirSync(lone, { recursive: true });
  expect(gitRootOf(lone)).toBe(lone);
});

test("darkfRootOf falls back to cwd outside any repository (A-3)", () => {
  const lone = join(tmpRoot, "no-git-darkf-root");
  mkdirSync(lone, { recursive: true });
  expect(darkfRootOf(lone)).toBe(lone);
});

test("gitRootOf keeps a linked worktree separate from the main checkout; darkfRootOf resolves the main root (REQ-2, REQ-3)", () => {
  const main = join(tmpRoot, "wt-main");
  const worktree = join(tmpRoot, "wt-linked");
  const gitDir = join(main, ".git", "worktrees", "linked");
  mkdirSync(gitDir, { recursive: true });
  writeFileSync(join(gitDir, "commondir"), "../..\n");
  const deep = join(worktree, "a", "b");
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);

  expect(gitRootOf(worktree)).toBe(worktree);
  expect(gitRootOf(deep)).toBe(worktree);
  expect(darkfRootOf(worktree)).toBe(main);
  expect(darkfRootOf(deep)).toBe(main);
  expect(darkfRootOf(main)).toBe(main);
});

test("darkfRootOf falls back to gitRoot when the worktree metadata is unreadable", () => {
  // a .git pointer whose gitdir exists but carries no commondir
  const noCommon = join(tmpRoot, "wt-no-commondir");
  const plainGitDir = join(tmpRoot, "plain-gitdir");
  mkdirSync(noCommon, { recursive: true });
  mkdirSync(plainGitDir, { recursive: true });
  writeFileSync(join(noCommon, ".git"), `gitdir: ${plainGitDir}\n`);
  expect(gitRootOf(noCommon)).toBe(noCommon);
  expect(darkfRootOf(noCommon)).toBe(noCommon);

  // a .git file with no gitdir line at all
  const noLine = join(tmpRoot, "wt-no-gitdir-line");
  mkdirSync(noLine, { recursive: true });
  writeFileSync(join(noLine, ".git"), "not a gitdir pointer\n");
  expect(darkfRootOf(noLine)).toBe(noLine);

  // an unreadable .git file (design "Failure Behavior": worktree metadata
  // unreadable -> darkfRoot equals gitRoot)
  const unreadable = join(tmpRoot, "wt-unreadable-git");
  mkdirSync(unreadable, { recursive: true });
  const dotGit = join(unreadable, ".git");
  writeFileSync(dotGit, "gitdir: /nowhere\n");
  chmodSync(dotGit, 0o000);
  try {
    expect(darkfRootOf(unreadable)).toBe(unreadable);
  } finally {
    chmodSync(dotGit, 0o644);
  }
});

test("a written entry records cwd, gitRoot and workflowDir and no darkfRoot (REQ-5)", () => {
  const root = freshRoot();
  const cwd = join(root, "wt");
  writeEntry(root, makeEntry("r1", livePid, cwd, { gitRoot: root }));
  const raw = JSON.parse(readFileSync(entryPath(root, "r1"), "utf8")) as Record<string, unknown>;
  expect(raw.cwd).toBe(cwd);
  expect(raw.gitRoot).toBe(root);
  expect(raw.workflowDir).toBe(join(cwd, "workflow"));
  // the storage root is derived, never recorded (REQ-5) — under either name
  expect("darkfRoot" in raw).toBe(false);
  expect("storageRoot" in raw).toBe(false);
  expect("rootDir" in raw).toBe(false);
});

test("registry entry round-trips through write/read, listEntries includes it", () => {
  const root = freshRoot();
  const entry = makeEntry("r1", livePid, "/some/cwd", { message: "hello" });
  writeEntry(root, entry);
  expect(readEntry(root, "r1")).toEqual(entry);
  expect(listEntries(root)).toEqual([entry]);
  // an entry without a message round-trips with message undefined, not ""
  writeEntry(root, makeEntry("r2", livePid, "/r2"));
  const r2 = readEntry(root, "r2");
  expect(r2?.message).toBeUndefined();
  expect(
    listEntries(root)
      .map((e) => e.runId)
      .sort(),
  ).toEqual(["r1", "r2"]);
});

test("readEntry returns undefined for a missing runId", () => {
  const root = freshRoot();
  writeEntry(root, makeEntry("present", livePid, "/p"));
  expect(readEntry(root, "absent")).toBeUndefined();
});

test("unknown schemaVersion is skipped with a warning, not a crash", () => {
  const root = freshRoot();
  const dir = registryDir(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "old.json"),
    JSON.stringify({ schemaVersion: 2, runId: "old", pid: 1, cwd: "/x", gitRoot: "/x" }),
  );
  writeEntry(root, makeEntry("new", livePid, "/n"));

  const orig = console.warn;
  let warned = "";
  console.warn = (msg: string) => {
    warned += msg;
  };
  let entries: RegistryEntry[] = [];
  try {
    entries = listEntries(root);
  } finally {
    console.warn = orig;
  }
  expect(entries.map((e) => e.runId)).toEqual(["new"]);
  expect(readEntry(root, "old")).toBeUndefined();
  expect(warned).toContain("schemaVersion");
});

test("an old-shape entry (rootDir/storageRoot, no new fields) is skipped, not repaired (A-1, REQ-6)", () => {
  const root = freshRoot();
  const dir = registryDir(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "old.json"),
    JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      runId: "old",
      pid: 1,
      rootDir: "/wt",
      storageRoot: "/main",
    }),
  );
  writeEntry(root, makeEntry("new", livePid, "/n"));
  // the run list omits the old-shape file and never reads its field names
  const orig = console.warn;
  let warned = "";
  console.warn = (msg: string) => {
    warned += msg;
  };
  let entries: RegistryEntry[] = [];
  let old: RegistryEntry | undefined;
  try {
    entries = listEntries(root);
    old = readEntry(root, "old");
  } finally {
    console.warn = orig;
  }
  expect(entries.map((e) => e.runId)).toEqual(["new"]);
  expect(old).toBeUndefined();
  // the skip is visible, and still never mentions the old field names
  expect(warned).toContain("old.json");
  expect(warned).toContain("missing cwd, gitRoot or workflowDir");
  expect(warned).not.toContain("rootDir");
  expect(warned).not.toContain("storageRoot");
});

test("an entry missing just one of the new fields is skipped (REQ-6)", () => {
  const root = freshRoot();
  const dir = registryDir(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "incomplete.json"),
    JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      runId: "incomplete",
      pid: 1,
      cwd: "/wt",
      gitRoot: "/main",
      // workflowDir missing
    }),
  );
  const orig = console.warn;
  console.warn = () => {};
  try {
    expect(readEntry(root, "incomplete")).toBeUndefined();
    expect(listEntries(root)).toEqual([]);
  } finally {
    console.warn = orig;
  }
});

test("listEntries skips malformed JSON and structurally-bad entries without crashing", () => {
  const root = freshRoot();
  const dir = registryDir(root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "garbage.json"), "{not json at all");
  writeFileSync(
    join(dir, "badshape.json"),
    JSON.stringify({ schemaVersion: SCHEMA_VERSION, runId: 42, pid: 1, cwd: "/x" }),
  );
  writeEntry(root, makeEntry("good", livePid, "/g"));
  expect(listEntries(root).map((e) => e.runId)).toEqual(["good"]);
});

test("listEntries returns [] when the registry directory does not exist", () => {
  expect(listEntries(join(tmpRoot, "never-created"))).toEqual([]);
});

test("isPidAlive is true for a live pid and false for a dead one", () => {
  expect(isPidAlive(livePid)).toBe(true);
  expect(isPidAlive(deadPid)).toBe(false);
});

test("journalTerminal reads the run-end outcome: succeeded, failed, crashed, else undefined", () => {
  expect(journalTerminal(journal([endRun("succeeded")]))).toBe("succeeded");
  expect(
    journalTerminal(
      journal([start(), opened("Solo", 2000), nodeCrashed("Solo", 2600, CrashKind.NoTransition)]),
    ),
  ).toBe("crashed");
  expect(journalTerminal(journal([start(), opened("Solo", 2000)]))).toBeUndefined();
  expect(journalTerminal("")).toBeUndefined();
  // The outcome travels in the `run-end` body (D-24), so a journal without
  // one has no terminal outcome — even with its workflow-start record
  // present. (The legacy wire graded a run off a bare begin marker; the
  // orphan test below avoids that degenerate shape by killing after the
  // journal has grown.)
  expect(journalTerminal(journal([start()]))).toBeUndefined();
});

test("journalTerminal reads a run-end failed outcome as failed, not crashed", () => {
  expect(
    journalTerminal(
      journal([
        start(),
        opened("RunFailure", 2000),
        nodeOk("RunFailure", 2500, "gave_up"),
        endRun("failed"),
      ]),
    ),
  ).toBe("failed");
});

// --- the full 9-case resolution matrix ---

test("case 1: no registry dir / empty -> nothing to monitor", () => {
  expect(resolveRun(join(tmpRoot, "no-such-dir"))).toEqual({
    kind: "none",
    recentFinished: undefined,
  });
  const empty = freshRoot();
  mkdirSync(registryDir(empty), { recursive: true });
  expect(resolveRun(empty)).toEqual({ kind: "none", recentFinished: undefined });
});

test("case 2: --run given, no matching entry -> no such run", () => {
  const { root } = seeded("a", livePid, [start(), opened("S", 2000)]);
  expect(resolveRun(root, "missing")).toEqual({ kind: "noSuchRun" });
});

test("case 3: --run matches and is already terminal -> short-circuit (even with a dead PID)", () => {
  const ok = seeded("ok", deadPid, [
    start(),
    opened("S", 2500),
    nodeOk("S", 2500),
    endRun("succeeded"),
  ]);
  expect(resolveRun(ok.root, "ok").kind).toBe("terminal");
  const okRes = resolveRun(ok.root, "ok");
  if (okRes.kind === "terminal") expect(okRes.outcome).toBe("succeeded");

  const bad = seeded("bad", deadPid, [
    start(),
    opened("S", 2500),
    nodeCrashed("S", 2500, CrashKind.RunnerError),
  ]);
  const badRes = resolveRun(bad.root, "bad");
  expect(badRes.kind).toBe("terminal");
  if (badRes.kind === "terminal") expect(badRes.outcome).toBe("crashed");

  const failed = seeded("failed-run", deadPid, [
    start(),
    opened("RunFailure", 2500),
    nodeOk("RunFailure", 2500),
    endRun("failed"),
  ]);
  const failedRes = resolveRun(failed.root, "failed-run");
  expect(failedRes.kind).toBe("terminal");
  if (failedRes.kind === "terminal") expect(failedRes.outcome).toBe("failed");
});

test("case 4: --run, cached running, dead PID, journal has no run-end -> orphaned", () => {
  const { root } = seeded("orphan", deadPid, [start(), opened("S", 2000)]);
  expect(resolveRun(root, "orphan")).toEqual({
    kind: "orphaned",
    entry: expect.anything(),
    journalPath: expect.anything(),
  } as never);
});

test("case 5: no --run, entries exist but none running -> nothing, mentioning most recent finished", () => {
  const root = freshRoot();
  const done = makeEntry("done", deadPid, "/d", { status: "succeeded", finishedAt: 9999 });
  writeEntry(root, done);
  const res = resolveRun(root);
  expect(res.kind).toBe("none");
  if (res.kind === "none") expect(res.recentFinished?.runId).toBe("done");
});

test("case 6: no --run, exactly one cached running with a live PID -> resolve to it", () => {
  const { root, entry } = seeded("live", livePid, [start(), opened("S", 2000)]);
  const res = resolveRun(root);
  expect(res.kind).toBe("resolved");
  if (res.kind === "resolved") expect(res.entry.runId).toBe(entry.runId);
});

test("case 7: no --run, one cached running, dead PID -> journal decides (succeeded / crashed / orphaned)", () => {
  const ok = seeded("ok", deadPid, [
    start(),
    opened("S", 2500),
    nodeOk("S", 2500),
    endRun("succeeded"),
  ]);
  const okRes = resolveRun(ok.root);
  expect(okRes.kind).toBe("terminal");
  if (okRes.kind === "terminal") expect(okRes.outcome).toBe("succeeded");

  const bad = seeded("bad", deadPid, [
    start(),
    opened("S", 2500),
    nodeCrashed("S", 2500, CrashKind.NoTransition),
  ]);
  const badRes = resolveRun(bad.root);
  expect(badRes.kind).toBe("terminal");
  if (badRes.kind === "terminal") expect(badRes.outcome).toBe("crashed");

  const gone = seeded("gone", deadPid, [start(), opened("S", 2000)]);
  expect(resolveRun(gone.root).kind).toBe("orphaned");
});

test("case 8: no --run, 2+ cached running with live PIDs -> ambiguous, listing the live ones", () => {
  const root = freshRoot();
  const a = makeEntry("a", livePid, "/a");
  const b = makeEntry("b", livePid, "/b");
  writeEntry(root, a);
  writeEntry(root, b);
  const res = resolveRun(root);
  expect(res.kind).toBe("ambiguous");
  if (res.kind === "ambiguous") expect(res.entries.map((e) => e.runId).sort()).toEqual(["a", "b"]);
});

test("case 9: no --run, 2+ cached running, only one live -> resolve to the live one, warn about the rest", () => {
  const root = freshRoot();
  writeEntry(root, makeEntry("dead-one", deadPid, join(root, "d")));
  writeEntry(root, makeEntry("live-one", livePid, join(root, "l")));
  writeJournal(root, "live-one", [start(), opened("S", 2000)]);
  const orig = console.warn;
  let warned = "";
  console.warn = (msg: string) => {
    warned += msg;
  };
  let res: RunResolution;
  try {
    res = resolveRun(root);
  } finally {
    console.warn = orig;
  }
  expect(res.kind).toBe("resolved");
  if (res.kind === "resolved") expect(res.entry.runId).toBe("live-one");
  expect(warned).toContain("dead-one");
});

test("no --run, 2+ cached running, none live -> ambiguous (refuse to guess between dead runs)", () => {
  const root = freshRoot();
  writeEntry(root, makeEntry("d1", deadPid, "/d1"));
  writeEntry(root, makeEntry("d2", deadPid, "/d2"));
  const res = resolveRun(root);
  expect(res.kind).toBe("ambiguous");
  if (res.kind === "ambiguous")
    expect(res.entries.map((e) => e.runId).sort()).toEqual(["d1", "d2"]);
});

test("a dead cached-running entry with a terminal journal is written back as finished", () => {
  const { root } = seeded("settled", deadPid, [
    start(),
    opened("S", 2500),
    nodeOk("S", 2500),
    endRun("succeeded"),
  ]);
  resolveRun(root, "settled");
  const settled = readEntry(root, "settled");
  expect(settled?.status).toBe("succeeded");
  expect(settled?.finishedAt).not.toBeNull();
  // the next resolution sees a finished entry, not a running one
  expect(resolveRun(root).kind).toBe("none");
});

test("write-back dissolves the ambiguity between a finished run and an orphaned one", () => {
  const root = freshRoot();
  writeEntry(root, makeEntry("done", deadPid, join(root, "done")));
  writeJournal(root, "done", [start(), opened("S", 2500), nodeOk("S", 2500), endRun("failed")]);
  writeEntry(root, makeEntry("orphan", deadPid, join(root, "orphan")));
  writeJournal(root, "orphan", [start(), opened("S", 2000)]);

  // both start cached "running" and dead -> refuse to guess
  expect(resolveRun(root).kind).toBe("ambiguous");
  // the first resolution writes the terminal one back; only the orphan remains
  const res = resolveRun(root);
  expect(res.kind).toBe("orphaned");
  if (res.kind === "orphaned") expect(res.entry.runId).toBe("orphan");
  expect(readEntry(root, "done")?.status).toBe("failed");
});

test("a dead cached-running entry with no terminal journal stays running on disk", () => {
  const { root } = seeded("killed", deadPid, [start(), opened("S", 2000)]);
  resolveRun(root, "killed");
  const kept = readEntry(root, "killed");
  expect(kept?.status).toBe("running");
  expect(kept?.finishedAt).toBeNull();
});
