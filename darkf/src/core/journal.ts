// The journal reader: parses journal text into typed records, keeping lines
// whose record type it does not know as raw envelopes
// (docs/specs/_built/journal/design.md, "Domain Types"). Core owns the parse; the
// run fold, the kit folds, the CLI commands and outside tools read the
// journal through it. The `parseEventLog` it replaces read the pre-journal
// wire format and is deleted (design.md, delivery order step 1).
//
// The journal is input a reader must check (design.md, "Security facts"):
// parseJournal narrows each line and never fails on one line. A torn line —
// the process crashed mid-append — or a line that is not a journal envelope
// is skipped, as parseEventLog skipped torn lines.

import { type KnownJournalRecord, RecordType, type WorkflowTick } from "./records.ts";

/**
 * A line whose record type this reader does not know: the raw envelope, with
 * the body kept unparsed (REQ-10). A newer darkf wrote the line; this reader
 * keeps it so a fold still sees that something happened, when and where.
 * `body` is the raw parsed value, never checked or narrowed.
 */
export interface RawRecord {
  type: string;
  tick: WorkflowTick;
  body?: unknown;
}

/** One parsed line: a known record with its own body type, or a raw envelope. */
export type ParsedRecord = KnownJournalRecord | RawRecord;

/** The parsed journal text: the format version and every readable line. */
export interface ParsedJournal {
  /**
   * The `formatVersion` of the `workflow-start` body (D-12): one integer that
   * names the record registry and the run layout. `0` when the journal
   * carries no readable one — no `workflow-start` record, or no numeric
   * `formatVersion` in its body. A reader that finds a higher version than
   * it knows still reads the journal and can print a notice.
   */
  formatVersion: number;
  records: ParsedRecord[];
}

/** A tick as the envelope requires it: finite `at`/`step`/`attempt`, a path of node ids. */
function isTick(value: unknown): value is WorkflowTick {
  if (typeof value !== "object" || value === null) return false;
  const tick = value as Partial<WorkflowTick>;
  return (
    typeof tick.at === "number" &&
    Number.isFinite(tick.at) &&
    Array.isArray(tick.path) &&
    tick.path.every((id) => typeof id === "string") &&
    typeof tick.step === "number" &&
    Number.isFinite(tick.step) &&
    typeof tick.attempt === "number" &&
    Number.isFinite(tick.attempt)
  );
}

const RECORD_TYPES: Set<string> = new Set(Object.values(RecordType));

/**
 * Parse a journal's JSONL text into its records. Pure and synchronous — no
 * filesystem access — so a reader fetches the file's contents itself and
 * hands the text here. Narrows each line and never fails on one line:
 * unparsable, torn or non-envelope lines are skipped; a line with an unknown
 * type is kept as its raw envelope with the body unparsed (REQ-10). A known
 * type narrows the envelope — the body's shape is the formatVersion's
 * contract (D-12), not re-checked line by line.
 */
export function parseJournal(text: string): ParsedJournal {
  const records: ParsedRecord[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // torn or malformed line
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const envelope = parsed as { type?: unknown; tick?: unknown; body?: unknown };
    if (typeof envelope.type !== "string" || !isTick(envelope.tick)) continue;
    const tick = envelope.tick;
    if (RECORD_TYPES.has(envelope.type)) {
      const record = { type: envelope.type as RecordType, tick } as KnownJournalRecord;
      if ("body" in envelope) (record as { body?: unknown }).body = envelope.body;
      records.push(record);
    } else {
      const raw: RawRecord = { type: envelope.type, tick };
      if ("body" in envelope) raw.body = envelope.body;
      records.push(raw);
    }
  }
  const first = records[0];
  // The version travels in the workflow-start body, not in the envelope —
  // read it through the raw envelope shape, since a wrong body must not fail
  // the parse either.
  const firstBody =
    first !== undefined && first.type === RecordType.WorkflowStart
      ? (first.body as { formatVersion?: unknown } | undefined)
      : undefined;
  const formatVersion = typeof firstBody?.formatVersion === "number" ? firstBody.formatVersion : 0;
  return { formatVersion, records };
}
