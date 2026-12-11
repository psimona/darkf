import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type KnownJournalRecord,
  type ParsedRecord,
  parseJournal,
  RecordType,
  type WorkflowTick,
} from "../core/index.ts";
import { createJournalWriter, JOURNAL_WRITE_GUARD_MS } from "./journal-writer.ts";

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-journal-writer-"));
  roots.push(dir);
  return dir;
}

const TICK: WorkflowTick = { at: 1_700_000_000_000, path: ["Solo"], step: 1, attempt: 0 };

function logRecord(message: string, tick: WorkflowTick = TICK): KnownJournalRecord {
  return makeRecord(RecordType.Log, tick, { level: "info", message });
}

/** Build a typed record with an arbitrary body — tests only. */
function makeRecord(type: RecordType, tick: WorkflowTick, body: unknown): KnownJournalRecord {
  return (body === undefined ? { type, tick } : { type, tick, body }) as KnownJournalRecord;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function never(): Promise<void> {
  return new Promise(() => {});
}

/** Let the queue's already-enqueued jobs start (they run on microtasks). */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

/** The real append, wrapped so tests can observe the call order. */
function spyingAppend(path: string): {
  calls: string[];
  appendLine: (line: string) => Promise<void>;
} {
  const calls: string[] = [];
  return {
    calls,
    appendLine: (line: string) => {
      calls.push(line);
      return appendFile(path, line, "utf8");
    },
  };
}

/** The journal text, empty when no append ever landed (the file starts at its first write). */
function readJournalText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function readLines(path: string): string[] {
  return readJournalText(path)
    .split("\n")
    .filter((line) => line.trim() !== "");
}

function parsedRecords(path: string): ParsedRecord[] {
  return parseJournal(readJournalText(path)).records;
}

function rejected(records: ParsedRecord[]): Extract<ParsedRecord, { type: "record-rejected" }>[] {
  return records.filter(
    (r): r is Extract<ParsedRecord, { type: "record-rejected" }> =>
      r.type === RecordType.RecordRejected,
  );
}

describe("JOURNAL_WRITE_GUARD_MS", () => {
  test("is the 15 seconds of NFR-1", () => {
    expect(JOURNAL_WRITE_GUARD_MS).toBe(15_000);
  });
});

describe("createJournalWriter", () => {
  test("creates the journal's parent directory", () => {
    const dir = scratch();
    const path = join(dir, "record", "journal.jsonl");
    createJournalWriter(path);
    expect(statSync(join(dir, "record")).isDirectory()).toBe(true);
  });

  test("appends one JSON line per record, in run order (REQ-1, REQ-2, NFR-1)", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    const spy = spyingAppend(path);
    const writer = createJournalWriter(path, { appendLine: spy.appendLine });
    const first = logRecord("one", { at: 1, path: ["A"], step: 1, attempt: 1 });
    const second = logRecord("two", { at: 2, path: ["A"], step: 2, attempt: 1 });
    const third = logRecord("three", { at: 3, path: ["B"], step: 3, attempt: 1 });
    writer.append(first);
    writer.append(second);
    writer.append(third);
    await writer.flush();

    // The queue put the writes one after another — the call order is the
    // enqueue order, and the file holds the lines in that order (NFR-1).
    expect(spy.calls).toHaveLength(3);
    const records = parsedRecords(path);
    expect(records).toHaveLength(3);
    expect(records.map((r) => r.type)).toEqual([RecordType.Log, RecordType.Log, RecordType.Log]);
    expect(records.map((r) => r.tick)).toEqual([first.tick, second.tick, third.tick]);
    const bodies = records.map((r) => (r as { body?: { message?: string } }).body?.message);
    expect(bodies).toEqual(["one", "two", "three"]);
    // Every line carries a type of the registry and a tick (REQ-1, REQ-2).
    const registryTypes: string[] = Object.values(RecordType);
    for (const line of readLines(path)) {
      const envelope = JSON.parse(line) as { type: unknown; tick: unknown };
      expect(registryTypes).toContain(envelope.type as string);
      expect(typeof (envelope.tick as WorkflowTick).at).toBe("number");
    }
  });

  test("holds one append at a time — the next write starts only after the previous settles (NFR-1)", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    const gate = deferred();
    let calls = 0;
    const writer = createJournalWriter(path, {
      appendLine: (line) => {
        calls++;
        const write = appendFile(path, line, "utf8");
        // The first write lands, then stays in flight until the gate opens.
        return calls === 1 ? write.then(() => gate.promise) : write;
      },
    });
    writer.append(logRecord("first"));
    writer.append(logRecord("second"));
    await settle();
    // The queue holds the second record while the first append is in flight.
    expect(calls).toBe(1);
    gate.resolve();
    await writer.flush();
    expect(calls).toBe(2);
    expect(readLines(path)).toHaveLength(2);
  });

  test("append never blocks its caller, even while a write hangs (NFR-1)", () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    const writer = createJournalWriter(path, { appendLine: () => deferred().promise });
    expect(() => writer.append(logRecord("hung"))).not.toThrow();
  });

  test("a write that does not end within the guard becomes a record-rejected marker with write-timeout (NFR-1)", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    let calls = 0;
    const writer = createJournalWriter(path, {
      guardMs: 25,
      appendLine: (line) => {
        calls++;
        return calls === 1 ? never() : appendFile(path, line, "utf8");
      },
    });
    writer.append(logRecord("slow"));
    // flush resolves at the guard — the run goes on (D-16).
    await writer.flush();
    expect(calls).toBe(2); // the record, then its marker

    const records = parsedRecords(path);
    expect(records).toHaveLength(1);
    const [marker] = rejected(records);
    expect(marker?.body).toEqual({ reason: "write-timeout" });
    // The marker carries the rejected record's tick — where in the run it was lost.
    expect(marker?.tick).toEqual(TICK);
  });

  test("the queue keeps run order: the marker lands at its detection point, later records keep theirs", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    let calls = 0;
    const writer = createJournalWriter(path, {
      guardMs: 25,
      appendLine: (line) => {
        calls++;
        // The first append hangs past the guard; every later one lands.
        return calls === 1 ? never() : appendFile(path, line, "utf8");
      },
    });
    writer.append(logRecord("lost"));
    writer.append(logRecord("kept"));
    await writer.flush();

    // "lost" hit the guard while "kept" was already queued, so the queue
    // order on disk is: kept, then the marker that names lost. No record
    // besides the two enqueued ones is missing, and none is duplicated.
    const records = parsedRecords(path);
    expect(records.map((r) => r.type)).toEqual([RecordType.Log, RecordType.RecordRejected]);
    expect((records[0] as { body?: { message?: string } }).body?.message).toBe("kept");
    expect(rejected(records)[0]?.body).toEqual({ reason: "write-timeout" });
  });

  test("a failed append becomes a record-rejected marker with invalid-record", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    let calls = 0;
    const writer = createJournalWriter(path, {
      appendLine: (line) => {
        calls++;
        return calls === 1 ? Promise.reject(new Error("ENOSPC")) : appendFile(path, line, "utf8");
      },
    });
    writer.append(logRecord("dropped"));
    await writer.flush();

    const [marker] = rejected(parsedRecords(path));
    expect(marker?.body).toEqual({ reason: "invalid-record" });
    expect(marker?.tick).toEqual(TICK);
  });

  test("an appendLine that throws synchronously is a failed write, and the queue goes on", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    let calls = 0;
    const writer = createJournalWriter(path, {
      appendLine: (line) => {
        calls++;
        if (calls === 1) throw new Error("closed fd");
        return appendFile(path, line, "utf8");
      },
    });
    expect(() => writer.append(logRecord("boom"))).not.toThrow();
    writer.append(logRecord("after"));
    await writer.flush();

    // "boom" failed at the append (the throw), "after" was already queued,
    // and the marker naming "boom" entered the queue at its detection point.
    const records = parsedRecords(path);
    expect(records).toHaveLength(2);
    expect((records[0] as { body?: { message?: string } }).body?.message).toBe("after");
    expect(rejected(records)[0]?.body).toEqual({ reason: "invalid-record" });
    expect(rejected(records)[0]?.tick).toEqual(TICK);
  });

  test("a record that does not serialize is rejected as invalid-record, without an append", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    const spy = spyingAppend(path);
    const writer = createJournalWriter(path, { appendLine: spy.appendLine });
    const circular: { body: unknown; type: RecordType; tick: WorkflowTick } = {
      type: RecordType.Log,
      tick: TICK,
      body: {},
    };
    (circular.body as { self?: unknown }).self = circular;
    writer.append(circular as never);
    await writer.flush();

    // The only append attempt is the marker naming the reason — the record
    // itself was never serialized to a line.
    expect(spy.calls).toHaveLength(1);
    const [marker] = rejected(parsedRecords(path));
    expect(marker?.body).toEqual({ reason: "invalid-record" });
    expect(marker?.tick).toEqual(TICK);
  });

  test("a marker that itself does not land is dropped, never re-marked", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    const calls: string[] = [];
    const writer = createJournalWriter(path, {
      guardMs: 15,
      appendLine: (line) => {
        calls.push(line);
        return never(); // every write hangs, markers included
      },
    });
    writer.append(logRecord("one"));
    writer.append(logRecord("two"));
    await writer.flush(); // resolves: each append settles at its guard

    // Exactly one marker attempt per rejected record — no marker for a
    // marker, so the guard chain terminates. The queue tried, in order:
    // record one, record two, one's marker, two's marker.
    expect(calls).toHaveLength(4);
    const kinds = calls.map((line) => (JSON.parse(line) as { type: string }).type);
    expect(kinds).toEqual([
      RecordType.Log,
      RecordType.Log,
      RecordType.RecordRejected,
      RecordType.RecordRejected,
    ]);
    expect(readLines(path)).toHaveLength(0); // nothing landed; all writes hung
  });

  test("reject writes a marker naming the reason and the file it names (REQ-17)", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    const writer = createJournalWriter(path);
    const tick: WorkflowTick = { at: 5, path: ["A"], step: 1, attempt: 2 };
    writer.reject("file-too-large", { path: "record/artifacts/00001-A.1/big.bin", tick });
    await writer.flush();

    const [marker] = rejected(parsedRecords(path));
    expect(marker?.body).toEqual({
      reason: "file-too-large",
      path: "record/artifacts/00001-A.1/big.bin",
    });
    expect(marker?.tick).toEqual(tick);
  });

  test("reject without a tick uses the run-level tick (empty path, step 0, attempt 0)", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    const writer = createJournalWriter(path);
    const before = Date.now();
    writer.reject("file-missing");
    await writer.flush();

    const [marker] = rejected(parsedRecords(path));
    expect(marker?.body).toEqual({ reason: "file-missing" });
    expect(marker?.tick.path).toEqual([]);
    expect(marker?.tick.step).toBe(0);
    expect(marker?.tick.attempt).toBe(0);
    expect(marker?.tick.at).toBeGreaterThanOrEqual(before);
  });

  test("flush resolves on an idle writer and after pending appends", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    const writer = createJournalWriter(path);
    await writer.flush();
    writer.append(logRecord("drained"));
    await writer.flush();
    await writer.flush();
    expect(parsedRecords(path)).toHaveLength(1);
  });

  test("a rejected record keeps the run's outcome: append and reject never throw (NFR-1, D-16)", async () => {
    const dir = scratch();
    const path = join(dir, "journal.jsonl");
    let calls = 0;
    const writer = createJournalWriter(path, {
      appendLine: (line) => {
        calls++;
        // The record's append fails; the markers naming it land.
        return calls === 1 ? Promise.reject(new Error("no")) : appendFile(path, line, "utf8");
      },
    });
    expect(() => {
      writer.append(logRecord("a"));
      writer.reject("invalid-record");
    }).not.toThrow();
    await writer.flush(); // both rejected; the writer stays usable

    const markers = rejected(parsedRecords(path));
    expect(markers).toHaveLength(2);
    expect(markers[0]?.body).toEqual({ reason: "invalid-record" });
    expect(markers[1]?.body).toEqual({ reason: "invalid-record" });
  });
});
