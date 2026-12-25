import { describe, expect, test } from "bun:test";
import { parseJournal, type RawRecord, UnsupportedJournalVersionError } from "./journal.ts";
import { JOURNAL_FORMAT_VERSION, RecordType, type WorkflowTick } from "./records.ts";
import type { WorkflowShape } from "./shape.ts";

const RUN_TICK: WorkflowTick = { at: 1_700_000_000_000, path: [], step: 0, attempt: 0 };

function tick(at = 1_700_000_000_001): WorkflowTick {
  return { at, path: ["classify"], step: 1, attempt: 0 };
}

const SHAPE: WorkflowShape = {
  start: "classify",
  nodes: [{ id: "classify", title: "classify", kind: "script", transitions: [] }],
};

function workflowStartBody(formatVersion: number = JOURNAL_FORMAT_VERSION) {
  return { formatVersion, runId: "r", pid: 1, source: { dirty: false }, shape: SHAPE };
}

function journal(...lines: (object | string)[]): string {
  return `${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`;
}

describe("parseJournal", () => {
  test("keeps a line with an unknown type as its raw envelope, without an error (REQ-10)", () => {
    const parsed = parseJournal(
      journal(
        { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
        { type: "future-thing", tick: tick(), body: { anything: ["goes", 1] } },
      ),
    );
    expect(parsed.records).toHaveLength(2);
    const raw = parsed.records[1] as RawRecord;
    expect(raw.type).toBe("future-thing");
    expect(raw.tick).toEqual(tick());
    // The body stays raw: parsed as-is, never narrowed to a typed body.
    expect(raw.body).toEqual({ anything: ["goes", 1] });
  });

  test("a raw envelope without a body field carries no body key", () => {
    const parsed = parseJournal(journal({ type: "mystery", tick: tick() }));
    const raw = parsed.records[0] as RawRecord;
    expect(raw.type).toBe("mystery");
    expect("body" in raw).toBe(false);
  });

  test("narrows known types to their typed records", () => {
    const parsed = parseJournal(
      journal({ type: RecordType.Log, tick: tick(), body: { level: "warn", message: "slow" } }),
    );
    expect(parsed.records).toHaveLength(1);
    const record = parsed.records[0]!;
    expect(record.type).toBe(RecordType.Log);
    const body = record.body as { level: string; message: string };
    expect(body.level).toBe("warn");
    expect(body.message).toBe("slow");
  });

  test("a known type with a differently shaped body still comes back typed, body as-is", () => {
    // The body's shape is the formatVersion's contract (D-12), not re-checked
    // per line — the parse never fails on one line.
    const parsed = parseJournal(
      journal({ type: RecordType.Log, tick: tick(), body: { nonsense: true } }),
    );
    const record = parsed.records[0]!;
    expect(record.type).toBe(RecordType.Log);
    expect(record.body).toEqual({ nonsense: true });
  });

  test("returns the formatVersion of the workflow-start body (D-12)", () => {
    const parsed = parseJournal(
      journal(
        { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
        { type: RecordType.RunEnd, tick: tick(), body: { outcome: "succeeded" } },
      ),
    );
    expect(parsed.formatVersion).toBe(JOURNAL_FORMAT_VERSION);
    expect(parsed.records).toHaveLength(2);
  });

  test("rejects a version 1 journal with UnsupportedJournalVersionError (path-model REQ-12, A-2)", () => {
    // Version 1 named the old `workspace/` layout (path-model D-7): the
    // reader takes no record of a journal that carries it.
    let error: unknown;
    try {
      parseJournal(
        journal(
          { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody(1) },
          { type: RecordType.RunEnd, tick: tick(), body: { outcome: "succeeded" } },
        ),
      );
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(UnsupportedJournalVersionError);
    const unsupported = error as UnsupportedJournalVersionError;
    expect(unsupported.found).toBe(1);
    expect(unsupported.message).toContain(`${JOURNAL_FORMAT_VERSION}`);
  });

  test("rejects a journal of a newer readable version: 3 (path-model REQ-12)", () => {
    // A newer release wrote the journal; a higher version no longer reads.
    expect(() =>
      parseJournal(
        journal(
          { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody(3) },
          { type: "newer-release-type", tick: tick() },
        ),
      ),
    ).toThrow(UnsupportedJournalVersionError);
  });

  test("a journal of the supported version reads (path-model REQ-12)", () => {
    const parsed = parseJournal(
      journal(
        { type: RecordType.WorkflowStart, tick: RUN_TICK, body: workflowStartBody() },
        { type: "newer-release-type", tick: tick() },
      ),
    );
    expect(parsed.formatVersion).toBe(JOURNAL_FORMAT_VERSION);
    expect(parsed.records).toHaveLength(2);
  });

  test("formatVersion is 0 without a readable workflow-start version", () => {
    // No workflow-start record at all.
    expect(parseJournal(journal({ type: RecordType.Log, tick: tick() })).formatVersion).toBe(0);
    // workflow-start whose body carries no numeric formatVersion.
    expect(
      parseJournal(
        journal({ type: RecordType.WorkflowStart, tick: RUN_TICK, body: { runId: "r" } }),
      ).formatVersion,
    ).toBe(0);
    expect(parseJournal("").formatVersion).toBe(0);
  });

  test("skips torn, malformed and empty lines, and keeps the rest", () => {
    const parsed = parseJournal(
      journal(
        { type: RecordType.NodeStarted, tick: tick() },
        '{"type":"node-failed","tick":{"at":17', // torn mid-append
        "not json at all",
        "42", // JSON, but not an envelope
        "",
        { type: RecordType.NodeSucceeded, tick: tick(), body: { event: "ok" } },
      ),
    );
    expect(parsed.records.map((r) => r.type)).toEqual([
      RecordType.NodeStarted,
      RecordType.NodeSucceeded,
    ]);
  });

  test("skips lines whose envelope does not narrow: no type, or no plausible tick", () => {
    const parsed = parseJournal(
      journal(
        { tick: tick() }, // no type
        { type: 7, tick: tick() }, // type not a string
        { type: RecordType.Heartbeat }, // no tick
        { type: RecordType.Heartbeat, tick: { at: "x", path: [], step: 0, attempt: 0 } },
        { type: RecordType.Heartbeat, tick: { at: 1, path: ["a", 3], step: 0, attempt: 0 } },
        { type: RecordType.Heartbeat, tick: { at: 1, path: [], attempt: 0 } }, // no step
        { type: RecordType.Heartbeat, tick: { at: 1, path: [], step: 0, attempt: 0 } }, // minimal, kept
        { type: "unknown-but-enveloped", tick: tick() }, // unknown type, kept as raw
      ),
    );
    expect(parsed.records.map((r) => r.type)).toEqual([
      RecordType.Heartbeat,
      "unknown-but-enveloped",
    ]);
  });
});
