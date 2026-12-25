// The Artifacts writer: at visit end it journals the one `artifacts` record
// of the visit — the `FileRef` of every file the visit checked in
// (docs/specs/_built/journal/design.md, "Ending a leaf visit (engine)", step 3,
// REQ-7) — and names the reason for every checked-in file it does not
// record (REQ-17).
//
// The check-in helper (the kit's `checkInArtifact`, design.md "The check-in
// helper (kit)") copies a file into `record/artifacts/`, hashes it and hands
// its `FileRef` over (REQ-7); only that helper writes into
// `record/artifacts/` — this writer reads the checked-in files, it never
// writes one. A checked-in file that is gone by visit end is not recorded:
// a `record-rejected` marker names `file-missing` and carries no `FileRef`
// (design.md, "Failure Behavior").
//
// Nothing here ever throws and nothing blocks the dispatch loop: a rejected
// artifact never changes the run's outcome (D-16). The engine owns every
// journal write (D-14) — a workflow never sees this writer, so it cannot
// write a journal line (REQ-1).

import { access } from "node:fs/promises";
import { join } from "node:path";
import {
  type FileRef,
  type KnownJournalRecord,
  RecordType,
  type RejectReason,
  type WorkflowTick,
} from "../core/index.ts";
import { runDir as runDirPath } from "../core/run-paths.ts";

/** What an artifacts writer hands its records and markers to. */
export interface ArtifactsWriterDeps {
  /** The engine's record sink: the journal writer's `append` (+ `onEvent`). */
  emit: (record: KnownJournalRecord) => void;
  /** The engine's reject sink: the journal writer's `reject` (REQ-17). */
  reject: (reason: RejectReason, ref?: { path?: string; tick?: WorkflowTick }) => void;
}

export interface ArtifactsWriter {
  /**
   * A node checked a file in: the check-in helper hands the `FileRef` it
   * computed over, and the visit's one `artifacts` record names it (REQ-7).
   * The tick is the dispatch the check-in happened in; the writer groups
   * the references by visit. Never throws.
   */
  checkIn(ref: FileRef, tick: WorkflowTick): void;
  /**
   * The visit's end: one `artifacts` record with the `FileRef` of every
   * file the visit checked in and that is still there — the files of its
   * earlier attempts included (REQ-7, D-8). A checked-in file that does not
   * exist at visit end is not recorded: a `record-rejected` marker names
   * `file-missing` and carries no `FileRef` (REQ-17). A visit that checked
   * in no file writes no record. Never throws.
   */
  recordVisit(tick: WorkflowTick): Promise<void>;
}

/**
 * Build the Artifacts writer for one run. The tick of a visit's record is
 * the visit-end tick — the node path with the leaf last, the step and the
 * accepted attempt (D-5, D-8).
 */
export function createArtifactsWriter(
  darkfRoot: string,
  runId: string,
  deps: ArtifactsWriterDeps,
): ArtifactsWriter {
  const runDir = runDirPath(darkfRoot, runId);
  // The checked-in references of the run, in hand-over order, grouped by
  // visit. The visit's identity is the node path and the step (D-5): the
  // attempt is not part of it — a retried visit stays one visit, and the
  // files its earlier attempts checked in are still facts of it (D-8).
  const checkedIn = new Map<string, { ref: FileRef; tick: WorkflowTick }[]>();

  function visitKeyOf(tick: WorkflowTick): string {
    return `${tick.step}:${tick.path.join(">")}`;
  }

  return {
    checkIn(ref, tick) {
      const key = visitKeyOf(tick);
      const entries = checkedIn.get(key);
      if (entries) entries.push({ ref, tick });
      else checkedIn.set(key, [{ ref, tick }]);
    },

    async recordVisit(tick) {
      const key = visitKeyOf(tick);
      const entries = checkedIn.get(key);
      if (!entries) return;
      checkedIn.delete(key);
      const files: FileRef[] = [];
      for (const { ref } of entries) {
        try {
          await access(join(runDir, ref.path));
          files.push(ref);
        } catch {
          // The file the record would name is not there at visit end: not
          // recorded — the marker names the reason and the file, and
          // carries no `FileRef` (REQ-17, design.md "Failure Behavior").
          deps.reject("file-missing", { path: ref.path, tick });
        }
      }
      // The record names what the run records; a visit whose checked-in
      // files are all gone leaves only the markers (REQ-17).
      if (files.length === 0) return;
      deps.emit({ type: RecordType.Artifacts, tick, body: { files } });
    },
  };
}
