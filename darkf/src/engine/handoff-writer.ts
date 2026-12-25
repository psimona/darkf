// The Script handoff writer: puts a leaf visit's handoff where REQ-15
// stores it and journals the `handoff` record with its `FileRef`
// (docs/specs/_built/journal/design.md, component row "Script handoff writer",
// "Ending a leaf visit (engine)" step 2). At visit end — after the terminal
// record, before the run advances —
//
// - a script node's result becomes the visit's handoff file: the writer
//   serializes `{event, output}` to
//   `record/handoff/<step, 5 digits>-<nodeId>.<attempt>.json`, hashes the
//   file and hands the `handoff` record to the engine writer (REQ-15,
//   D-22). The file holds exactly `{event, output}` — no session and no
//   usage telemetry rides it (design.md, "Field Classification").
// - an agent wrote its own file there during its dispatch (the prompt
//   contract names the same run-paths path); the writer hashes it and
//   hands the same record. The engine never rewrites an agent's file.
//
// Every path comes from the run paths module — the one source (D-19); no
// code assembles a run path by hand. A file the record would name but that
// is not there — an agent that wrote none, a failed write — is not
// recorded: a `record-rejected` marker names `file-missing` (REQ-17,
// design.md "Failure Behavior"). Nothing here ever throws and nothing
// blocks the dispatch loop: a rejected handoff never changes the run's
// outcome (D-16). The engine owns every journal write (D-14) — a workflow
// never sees this writer, so it cannot write a journal line (REQ-1).

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import {
  type FileRef,
  type KnownJournalRecord,
  type NodeResult,
  RecordType,
  type RejectReason,
  type WorkflowTick,
} from "../core/index.ts";
import { handoffFile as handoffFilePath, runDir as runDirPath } from "../core/run-paths.ts";

/** The media type of every handoff file: a JSON document. */
const HANDOFF_MEDIA_TYPE = "application/json";

/** What a handoff writer hands its records and markers to. */
export interface HandoffWriterDeps {
  /** The engine's record sink: the journal writer's `append` (+ `onEvent`). */
  emit: (record: KnownJournalRecord) => void;
  /** The engine's reject sink: the journal writer's `reject` (REQ-17). */
  reject: (reason: RejectReason, ref?: { path?: string; tick?: WorkflowTick }) => void;
}

export interface HandoffWriter {
  /**
   * A script visit's end: write `{event, output}` to the visit's handoff
   * file, hash it, and hand the `handoff` record to `emit` (REQ-15, D-22).
   * Never throws.
   */
  writeScriptHandoff(tick: WorkflowTick, result: NodeResult): Promise<void>;
  /**
   * An agent visit's end: hash the handoff file the agent wrote at the
   * visit's handoff path and hand the same `handoff` record to `emit`
   * (REQ-15, D-22). A file that is not there is not recorded — `reject`
   * names `file-missing` (REQ-17). Never throws.
   */
  recordAgentHandoff(tick: WorkflowTick): Promise<void>;
}

/**
 * Build the Script handoff writer for one run. The tick of every call is
 * the visit's own tick — the node path with the leaf last, the step and
 * the accepted attempt; the leaf names the file (D-5, D-8, D-22).
 */
export function createHandoffWriter(
  darkfRoot: string,
  runId: string,
  deps: HandoffWriterDeps,
): HandoffWriter {
  const runDir = runDirPath(darkfRoot, runId);

  /** The leaf of the visit's unique path is the node id (D-5). */
  function nodeIdOf(tick: WorkflowTick): string {
    return tick.path.at(-1) ?? "";
  }

  /** The visit's handoff file, from the run paths module (D-19, D-22). */
  function fileOf(tick: WorkflowTick): string {
    return handoffFilePath(darkfRoot, runId, tick.step, nodeIdOf(tick), tick.attempt);
  }

  /** The reference the journal carries: path, hash, bytes, media type (D-1, D-17). */
  function refOf(file: string, bytes: Buffer): FileRef {
    return {
      path: relative(runDir, file),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.byteLength,
      mediaType: HANDOFF_MEDIA_TYPE,
    };
  }

  /** Why the record could not be written: the marker names the reason (REQ-17, D-16). */
  function rejected(reason: RejectReason, file: string, tick: WorkflowTick): void {
    deps.reject(reason, { path: relative(runDir, file), tick });
  }

  return {
    async writeScriptHandoff(tick, result) {
      const file = fileOf(tick);
      // The file holds exactly `{event, output}` — the result's data
      // channels (design.md, "Field Classification"). A payload that does
      // not serialize is not recorded: the marker names `invalid-record`
      // (REQ-17).
      let bytes: Buffer;
      try {
        bytes = Buffer.from(
          JSON.stringify({
            ...(result.event !== undefined ? { event: result.event } : {}),
            ...(result.output !== undefined ? { output: result.output } : {}),
          }),
          "utf8",
        );
      } catch {
        rejected("invalid-record", file, tick);
        return;
      }
      try {
        await writeFile(file, bytes);
      } catch {
        rejected("file-missing", file, tick);
        return;
      }
      deps.emit({ type: RecordType.Handoff, tick, body: { file: refOf(file, bytes) } });
    },

    async recordAgentHandoff(tick) {
      const file = fileOf(tick);
      let bytes: Buffer;
      try {
        bytes = await readFile(file);
      } catch {
        rejected("file-missing", file, tick);
        return;
      }
      deps.emit({ type: RecordType.Handoff, tick, body: { file: refOf(file, bytes) } });
    },
  };
}
