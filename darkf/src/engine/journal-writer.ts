// The journal writer: the engine's one append point for the run's journal
// (docs/specs/_built/journal/design.md, "The write guard (engine)"). Core owns the
// record format — the closed `RecordType` registry and the one envelope
// (REQ-1, REQ-2); the engine owns every write (D-14), and a workflow never
// sees this writer, so a workflow cannot write a journal line (REQ-1).
//
// The writer holds one append at a time, through a queue, so the lines stay
// in run order. For each append it starts a 15 second clock (NFR-1): an
// append that does not end in time, or that fails, becomes a
// `record-rejected` marker naming the reason (REQ-17, D-16). The writer never
// gives an error to its caller and never blocks one for longer than the
// guard — the run goes on with the same outcome (NFR-1, D-16).

import { mkdirSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type KnownJournalRecord,
  type RecordRejectedBody,
  RecordType,
  type RejectReason,
  type WorkflowTick,
} from "../core/index.ts";

/** The write guard per append (NFR-1): one write stops after this long. */
export const JOURNAL_WRITE_GUARD_MS = 15_000;

export interface JournalWriterOptions {
  /**
   * The guard clock per append. Default `JOURNAL_WRITE_GUARD_MS` — the 15
   * seconds of NFR-1. Tests shorten it; production code leaves it.
   */
  guardMs?: number;
  /**
   * The append primitive, one JSON line per call. Default: append to the
   * journal file. Tests inject a stand-in to hang or fail writes.
   */
  appendLine?: (line: string) => Promise<void>;
}

export interface JournalWriter {
  /**
   * Queue one typed record for append. Returns immediately; the record is
   * serialized, then appended in run order. Never throws and never blocks —
   * a write the guard stops becomes a `record-rejected` marker (NFR-1).
   */
  append(record: KnownJournalRecord): void;
  /**
   * Record why a record or a file is not recorded: writes a
   * `record-rejected` marker that names the reason (REQ-17). The `path` is
   * the file the rejected record named, when it named one; the `tick` is
   * where in the run the rejection happened — the run-level tick (empty
   * path, step 0, attempt 0) when the caller gives none. Never throws.
   */
  reject(reason: RejectReason, ref?: { path?: string; tick?: WorkflowTick }): void;
  /**
   * Resolve when every queued append has settled — appended, or replaced by
   * a `record-rejected` marker. Each append settles within the guard, so a
   * drain never waits longer than one guard per pending write. Never
   * rejects.
   */
  flush(): Promise<void>;
}

/** Why one append did not land on disk. */
type WriteOutcome = "appended" | "failed" | "timed-out";

export function createJournalWriter(
  path: string,
  options: JournalWriterOptions = {},
): JournalWriter {
  const guardMs = options.guardMs ?? JOURNAL_WRITE_GUARD_MS;
  const appendLine = options.appendLine ?? ((line: string) => appendFile(path, line, "utf8"));
  // The writer owns its file, not its folder — but a standalone writer (a
  // test, a future caller) still needs the parent to exist.
  mkdirSync(dirname(path), { recursive: true });

  // The queue: one append at a time, in call order (NFR-1). `tail` is the
  // promise of the job that is running or was enqueued last; the next job
  // chains onto it, so a job's failure (defensive — jobs never reject) never
  // breaks the queue.
  let tail: Promise<void> = Promise.resolve();

  function enqueue(job: () => Promise<void>): void {
    tail = tail.then(job, job);
  }

  /**
   * One guarded append: raced against the guard clock, never rejects. The
   * call order of `appendLine` is the enqueue order — the executor runs
   * synchronously, one append in flight at a time. An append the guard
   * abandons may still settle later, on its own; its handlers keep that from
   * surfacing as an unhandled rejection, and the marker names the record
   * lost.
   */
  function guardedWrite(line: string): Promise<WriteOutcome> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve("timed-out"), guardMs);
      timer.unref?.();
      let call: Promise<void>;
      try {
        call = appendLine(line);
      } catch {
        clearTimeout(timer);
        resolve("failed");
        return;
      }
      call.then(
        () => {
          clearTimeout(timer);
          resolve("appended");
        },
        () => {
          clearTimeout(timer);
          resolve("failed");
        },
      );
    });
  }

  /** Serialize, append under the guard, and marker a write that did not land. */
  async function writeRecord(record: KnownJournalRecord, isMarker: boolean): Promise<void> {
    let line: string;
    try {
      line = `${JSON.stringify(record)}\n`;
    } catch {
      // A record that does not serialize is not recorded — name the reason
      // (REQ-17). The tick still identifies where in the run it happened.
      if (!isMarker) writeMarker({ reason: "invalid-record" }, record.tick);
      return;
    }
    const outcome = await guardedWrite(line);
    if (outcome === "appended") return;
    if (!isMarker) {
      // The write failed or hit the guard clock: the record is not on disk.
      // A marker names why (REQ-17, NFR-1). A marker that itself fails is
      // dropped, never re-marked — that would not terminate.
      const reason: RejectReason = outcome === "timed-out" ? "write-timeout" : "invalid-record";
      writeMarker({ reason }, record.tick);
    }
  }

  function writeMarker(body: RecordRejectedBody, tick: WorkflowTick): void {
    const marker: KnownJournalRecord = { type: RecordType.RecordRejected, tick, body };
    enqueue(() => writeRecord(marker, true));
  }

  const append = (record: KnownJournalRecord): void => {
    enqueue(() => writeRecord(record, false));
  };

  const reject = (reason: RejectReason, ref?: { path?: string; tick?: WorkflowTick }): void => {
    const body: RecordRejectedBody = {
      reason,
      ...(ref?.path !== undefined ? { path: ref.path } : {}),
    };
    writeMarker(body, ref?.tick ?? { at: Date.now(), path: [], step: 0, attempt: 0 });
  };

  /**
   * Drain the queue. A marker enqueued while a job runs chains after it, so
   * a plain `await tail` could resolve before the marker lands — loop until
   * the tail stops moving.
   */
  const flush = async (): Promise<void> => {
    for (;;) {
      const current = tail;
      await current;
      if (tail === current) return;
    }
  };

  return { append, reject, flush };
}
