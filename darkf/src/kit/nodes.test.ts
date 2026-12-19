import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EXIT,
  type FileRef,
  type ParsedRecord,
  parseJournal,
  RecordType,
  type ScriptRunner,
  type WorkflowDef,
} from "../core/index.ts";
import { run } from "../engine/run.ts";
import {
  checkInArtifact,
  cutAtUtf8Boundary,
  log,
  MAX_ARTIFACT_BYTES,
  MAX_LOG_BYTES,
  nodeFunctions,
} from "./nodes.ts";

// Every run journals unconditionally — root the test runs under a scratch
// temp dir instead of cwd, the way the engine tests do.
const testRootDir = mkdtempSync(join(tmpdir(), "darkf-kit-nodes-test-"));
afterAll(() => rmSync(testRootDir, { recursive: true, force: true }));

/** A run over the scratch root: the journal lands where readJournal reads it. */
function runHere(opts: Parameters<typeof run>[0]) {
  return run({ ...opts, rootDir: testRootDir });
}

/** The typed journal a run wrote, read back through `parseJournal`. */
function readJournal(runId: string): ParsedRecord[] {
  const path = join(testRootDir, ".darkf", "run", runId, "record", "journal.jsonl");
  return parseJournal(readFileSync(path, "utf8")).records;
}

const noopAgent = { run: async () => ({}) };

// The unbound call must run before any test below binds the module's writer
// through a run — bun runs a file's tests in declaration order.

test("log with no bound writer never throws and writes nothing", () => {
  expect(() => log("info", "no engine is listening")).not.toThrow();
});

describe("cutAtUtf8Boundary (NFR-2)", () => {
  test("a message at or under the cap passes back unchanged", () => {
    expect(cutAtUtf8Boundary("hello", MAX_LOG_BYTES)).toBe("hello");
    const exact = "a".repeat(MAX_LOG_BYTES);
    expect(cutAtUtf8Boundary(exact, MAX_LOG_BYTES)).toBe(exact);
  });

  test("an ASCII message over the cap is cut to the cap", () => {
    const cut = cutAtUtf8Boundary("a".repeat(MAX_LOG_BYTES + 1), MAX_LOG_BYTES);
    expect(cut).toBe("a".repeat(MAX_LOG_BYTES));
    expect(Buffer.byteLength(cut, "utf8")).toBe(MAX_LOG_BYTES);
  });

  test("a cut in the middle of a two-byte group drops the whole group", () => {
    // 511 ASCII bytes + one two-byte group = 513 bytes; the cap splits the
    // group, so the group goes whole.
    const cut = cutAtUtf8Boundary(`${"a".repeat(511)}é`, MAX_LOG_BYTES);
    expect(cut).toBe("a".repeat(511));
    expect(cut).not.toContain("\uFFFD");
  });

  test("a cut in the middle of a three-byte group drops the whole group", () => {
    const cut = cutAtUtf8Boundary(`${"a".repeat(511)}€`, MAX_LOG_BYTES);
    expect(cut).toBe("a".repeat(511));
    expect(cut).not.toContain("\uFFFD");
  });

  test("a cut in the middle of a four-byte group drops the whole group", () => {
    // 511 ASCII bytes + one four-byte group = 515 bytes.
    const cut = cutAtUtf8Boundary(`${"a".repeat(511)}😀`, MAX_LOG_BYTES);
    expect(cut).toBe("a".repeat(511));
    expect(cut).not.toContain("\uFFFD");
  });

  test("a group that ends exactly at the cap stays", () => {
    const message = `${"a".repeat(508)}😀`; // 508 + 4 = 512 bytes
    expect(cutAtUtf8Boundary(message, MAX_LOG_BYTES)).toBe(message);
  });

  test("a cut between groups of a multi-byte prefix keeps whole groups", () => {
    // 300 two-byte groups + 10 ASCII bytes = 610 bytes; the cap lands
    // inside the prefix, on a boundary between two whole groups.
    const message = "é".repeat(300) + "b".repeat(10);
    expect(cutAtUtf8Boundary(message, MAX_LOG_BYTES)).toBe("é".repeat(256));
  });
});

describe("the kit log function over a run (REQ-14)", () => {
  test("three log calls leave three log records with the time and the level of each call", async () => {
    const workflow: WorkflowDef = {
      initial: "Solo",
      states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
    };
    const scriptRunner: ScriptRunner = {
      run: async () => {
        log("info", "first");
        log("warn", "second");
        log("error", "third");
        return { event: "ok" };
      },
    };

    const result = await runHere({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

    expect(result.node.phase).toBe("succeeded");
    const records = readJournal(result.runId);
    const logs = records.filter(
      (r): r is Extract<ParsedRecord, { type: "log" }> => r.type === RecordType.Log,
    );
    expect(logs).toHaveLength(3);
    // The level of each call, and the message each call carried (REQ-14) —
    // the node fills only the body (REQ-1, D-14).
    expect(logs.map((r) => r.body!.level)).toEqual(["info", "warn", "error"]);
    expect(logs.map((r) => r.body!.message)).toEqual(["first", "second", "third"]);
    // Each record sits on the tick of the visit that logged it, and holds
    // the time of its call (REQ-2, D-5).
    for (const record of logs) {
      expect(record.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
    }
    const times = logs.map((r) => r.tick.at);
    expect(times.every((t) => Number.isFinite(t) && t > 0)).toBe(true);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    // The records ride the visit's timeline: after `node-started`, before
    // the visit's terminal record.
    const types = records.map((r) => r.type);
    const first = types.indexOf(RecordType.Log);
    const last = types.lastIndexOf(RecordType.Log);
    expect(first).toBeGreaterThan(types.indexOf(RecordType.NodeStarted));
    expect(last).toBeLessThan(types.indexOf(RecordType.NodeSucceeded));
  });

  test("a log call with a message over the cap journals the cut message", async () => {
    const workflow: WorkflowDef = {
      initial: "Solo",
      states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
    };
    // 511 ASCII bytes + one four-byte group = 529 bytes; the cap splits the
    // group, so the message arrives as the 511 ASCII bytes alone.
    const long = `${"a".repeat(511)}😀 plus four bytes`;
    const scriptRunner: ScriptRunner = {
      run: async () => {
        log("debug", long);
        return { event: "ok" };
      },
    };

    const result = await runHere({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

    expect(result.node.phase).toBe("succeeded");
    const logs = readJournal(result.runId).filter(
      (r): r is Extract<ParsedRecord, { type: "log" }> => r.type === RecordType.Log,
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]!.body!.message).toBe(cutAtUtf8Boundary(long, MAX_LOG_BYTES));
    expect(logs[0]!.body!.message).not.toBe(long);
    expect(Buffer.byteLength(logs[0]!.body!.message, "utf8")).toBeLessThanOrEqual(MAX_LOG_BYTES);
    expect(logs[0]!.body!.message).not.toContain("\uFFFD");
  });

  test("a log call on each attempt of one visit carries that attempt's tick", async () => {
    const workflow: WorkflowDef = {
      initial: "Solo",
      states: { Solo: { type: "script", file: "solo.ts", retries: 1, on: { ok: EXIT } } },
    };
    let calls = 0;
    const scriptRunner: ScriptRunner = {
      run: async () => {
        calls++;
        log("info", `attempt ${calls}`);
        if (calls === 1) throw new Error("crash once");
        return { event: "ok" };
      },
    };

    const result = await runHere({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

    expect(result.node.phase).toBe("succeeded");
    const logs = readJournal(result.runId).filter(
      (r): r is Extract<ParsedRecord, { type: "log" }> => r.type === RecordType.Log,
    );
    expect(logs).toHaveLength(2);
    // The engine rebinds the writer per attempt, so the second call hands
    // its record to attempt 2's writer (D-8).
    expect(logs[0]!.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
    expect(logs[1]!.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 2 });
    expect(logs.map((r) => r.body!.message)).toEqual(["attempt 1", "attempt 2"]);
  });
});

// The check-in helper (docs/specs/_built/journal/design.md, "The check-in helper
// (kit)", REQ-7, REQ-17, NFR-4). A script writes its source files into the
// workspace — the engine never reads that folder (D-18) — and hands them to
// `checkInArtifact` with the node id and the dispatch info it received.

describe("checkInArtifact over a run (REQ-7)", () => {
  test("a check-in below the limit copies the file into record/artifacts/ and journals its FileRef", async () => {
    const workflow: WorkflowDef = {
      initial: "Solo",
      states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
    };
    const refs: FileRef[] = [];
    const scriptRunner: ScriptRunner = {
      run: async (_id, _def, _handoff, _baseDir, info) => {
        mkdirSync(info.dirs.workspace, { recursive: true });
        writeFileSync(join(info.dirs.workspace, "report.txt"), "artifact bytes");
        writeFileSync(join(info.dirs.workspace, "data.json"), "{}");
        const report = await checkInArtifact(join(info.dirs.workspace, "report.txt"), "Solo", info);
        const data = await checkInArtifact(join(info.dirs.workspace, "data.json"), "Solo", info);
        // Each reference names the copy under the run directory, relative
        // to it, with the visit's step and attempt in the folder (REQ-7, D-1).
        expect(report.path).toBe(join("record", "artifacts", "00001-Solo.1", "report.txt"));
        expect(report.bytes).toBe(Buffer.byteLength("artifact bytes", "utf8"));
        expect(report.mediaType).toBe("text/plain");
        expect(data.path).toBe(join("record", "artifacts", "00001-Solo.1", "data.json"));
        expect(data.mediaType).toBe("application/json");
        refs.push(report, data);
        return { event: "ok" };
      },
    };

    const result = await runHere({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

    expect(result.node.phase).toBe("succeeded");
    // The hash in each reference matches the copy in record/artifacts/
    // (REQ-7), and the byte count matches the copy's length.
    const runDir = join(testRootDir, ".darkf", "run", result.runId);
    for (const ref of refs) {
      const bytes = readFileSync(join(runDir, ref.path));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(ref.sha256);
      expect(ref.bytes).toBe(bytes.byteLength);
    }
    // The visit's one artifacts record, on the visit's tick, with the
    // FileRef of every checked-in file, after the visit's terminal record
    // (REQ-7, design.md "Ending a leaf visit (engine)", step 3).
    const records = readJournal(result.runId);
    const artifactRecords = records.filter(
      (r): r is Extract<ParsedRecord, { type: "artifacts" }> => r.type === RecordType.Artifacts,
    );
    expect(artifactRecords).toHaveLength(1);
    const record = artifactRecords[0]!;
    expect(record.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
    expect(record.body!.files).toEqual(refs);
    const types = records.map((r) => r.type);
    expect(types.indexOf(RecordType.Artifacts)).toBeGreaterThan(
      types.indexOf(RecordType.NodeSucceeded),
    );
  });

  test("a file past the 10 MB cap is not copied and journals file-too-large (NFR-4, REQ-17)", async () => {
    const workflow: WorkflowDef = {
      initial: "Solo",
      states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
    };
    let refusal: unknown;
    let sourcePath = "";
    const scriptRunner: ScriptRunner = {
      run: async (_id, _def, _handoff, _baseDir, info) => {
        mkdirSync(info.dirs.workspace, { recursive: true });
        // An 11 MB file, the case the design's check names (NFR-4): the cap
        // plus a megabyte.
        sourcePath = join(info.dirs.workspace, "big.bin");
        writeFileSync(sourcePath, Buffer.alloc(MAX_ARTIFACT_BYTES + 1024 * 1024, 0x61));
        try {
          await checkInArtifact(sourcePath, "Solo", info);
        } catch (err) {
          refusal = err;
        }
        return { event: "ok" };
      },
    };

    const result = await runHere({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

    // The helper refuses the file: the script gets the error (NFR-4), and
    // the run still goes on (D-16).
    expect(result.node.phase).toBe("succeeded");
    expect(refusal).toBeInstanceOf(Error);
    // It finds no copy (NFR-4): the engine laid the check-in folder out at
    // run start (REQ-5), and the helper put nothing in it.
    const artifactsDir = join(testRootDir, ".darkf", "run", result.runId, "record", "artifacts");
    expect(existsSync(artifactsDir)).toBe(true);
    expect(readdirSync(artifactsDir)).toEqual([]);
    // A checked-in file past its limit leaves a record that names the
    // reason (REQ-17), on the visit's tick, and no artifacts record.
    const records = readJournal(result.runId);
    const rejected = records.filter(
      (r): r is Extract<ParsedRecord, { type: "record-rejected" }> =>
        r.type === RecordType.RecordRejected,
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.body).toEqual({ reason: "file-too-large", path: sourcePath });
    expect(rejected[0]!.tick).toMatchObject({ path: ["Solo"], step: 1, attempt: 1 });
    expect(records.some((r) => r.type === RecordType.Artifacts)).toBe(false);
  });

  test("a source that is not there journals file-missing (REQ-17)", async () => {
    const workflow: WorkflowDef = {
      initial: "Solo",
      states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
    };
    let refusal: unknown;
    let sourcePath = "";
    const scriptRunner: ScriptRunner = {
      run: async (_id, _def, _handoff, _baseDir, info) => {
        sourcePath = join(info.dirs.workspace, "gone.txt");
        try {
          await checkInArtifact(sourcePath, "Solo", info);
        } catch (err) {
          refusal = err;
        }
        return { event: "ok" };
      },
    };

    const result = await runHere({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

    expect(result.node.phase).toBe("succeeded");
    expect(refusal).toBeInstanceOf(Error);
    const records = readJournal(result.runId);
    const rejected = records.filter(
      (r): r is Extract<ParsedRecord, { type: "record-rejected" }> =>
        r.type === RecordType.RecordRejected,
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.body).toEqual({ reason: "file-missing", path: sourcePath });
    expect(records.some((r) => r.type === RecordType.Artifacts)).toBe(false);
  });

  test("a second check-in of one name refuses and leaves the first reference truthful (D-17)", async () => {
    const workflow: WorkflowDef = {
      initial: "Solo",
      states: { Solo: { type: "script", file: "solo.ts", on: { ok: EXIT } } },
    };
    let first: FileRef | undefined;
    let refusal: unknown;
    const scriptRunner: ScriptRunner = {
      run: async (_id, _def, _handoff, _baseDir, info) => {
        mkdirSync(info.dirs.workspace, { recursive: true });
        const source = join(info.dirs.workspace, "report.txt");
        writeFileSync(source, "first bytes");
        first = await checkInArtifact(source, "Solo", info);
        // The same name again, with new content: the visit's folder already
        // holds a checked-in file of that name.
        writeFileSync(source, "second bytes");
        try {
          await checkInArtifact(source, "Solo", info);
        } catch (err) {
          refusal = err;
        }
        return { event: "ok" };
      },
    };

    const result = await runHere({ workflow, agentRunner: noopAgent, scriptRunner, nodeFunctions });

    expect(result.node.phase).toBe("succeeded");
    expect(refusal).toBeInstanceOf(Error);
    // The copy was not overwritten: the file the first reference names
    // still holds the first content, and its hash still matches (D-17).
    const bytes = readFileSync(join(testRootDir, ".darkf", "run", result.runId, first!.path));
    expect(bytes.toString("utf8")).toBe("first bytes");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(first!.sha256);
    // The visit's one artifacts record names only the first file; the
    // refused check-in left a record that names the reason (REQ-17).
    const records = readJournal(result.runId);
    const artifactRecords = records.filter(
      (r): r is Extract<ParsedRecord, { type: "artifacts" }> => r.type === RecordType.Artifacts,
    );
    expect(artifactRecords).toHaveLength(1);
    expect(artifactRecords[0]!.body!.files).toEqual([first!]);
    const rejected = records.filter(
      (r): r is Extract<ParsedRecord, { type: "record-rejected" }> =>
        r.type === RecordType.RecordRejected,
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.body).toEqual({ reason: "invalid-record", path: first!.path });
  });
});
