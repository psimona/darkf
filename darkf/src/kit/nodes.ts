// The kit's node functions: the `log` function and the `checkInArtifact`
// helper a node calls, and the `nodeFunctions` instance a caller hands to
// `run()` alongside its runners (docs/specs/_built/journal/design.md, component row
// "Node functions", sections "The log function (kit)" and "The check-in
// helper (kit)").
//
// The functions run in the engine's process (D-14) and reach the journal
// only through the node writer the engine binds once per dispatch attempt.
// No raw append sits on that writer, so a workflow can call `log` and
// `checkInArtifact` but can never write a journal line by hand (REQ-1,
// D-14): the `log` body is the only record body a node fills (REQ-14), and
// the engine authors the tick — it stamps every hand-over with the visit's
// tick and the time of the call (REQ-2, D-5).
//
// A node function never throws at the writer: the writer never gives an
// error to the dispatch loop (NFR-1, D-16), and a call with no bound writer
// — outside a run, or under a caller that injected no `nodeFunctions` —
// writes nothing and returns (`log`) or copies and returns the reference
// without journaling it (`checkInArtifact`). The one error a node function
// gives its caller is the check-in helper's refusal (NFR-4): a file the
// helper will not check in stops the script that asked for it, and the
// engine journals the reason (REQ-17).

import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import type { DispatchInfo, FileRef, LogBody, RejectReason } from "../core/index.ts";
import { visitArtifactsFolderName } from "../core/run-paths.ts";
import type { NodeFunctions, NodeWriter } from "../engine/index.ts";

/** The cap on one `log` message, in bytes (NFR-2). */
export const MAX_LOG_BYTES = 512;

/**
 * The cap on one checked-in file, in bytes (NFR-4): 10 MB, because
 * artifacts hold text files. The helper reads the source's length first;
 * past the cap it copies nothing and refuses the file (REQ-7, REQ-17).
 */
export const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;

/**
 * The media type of a checked-in file (D-1). Artifacts hold text files
 * (NFR-4), so the table names the text types; a file of no listed
 * extension is `application/octet-stream`.
 */
const MEDIA_TYPES: Record<string, string> = {
  ".css": "text/css",
  ".csv": "text/csv",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".md": "text/markdown",
  ".mjs": "text/javascript",
  ".sh": "text/x-shellscript",
  ".ts": "text/typescript",
  ".txt": "text/plain",
  ".xml": "application/xml",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
};

/**
 * Cut a message to `maxBytes` UTF-8 bytes without splitting a group of
 * bytes (NFR-2): the cut walks back to the group that straddles the limit
 * and drops it whole when the limit splits it, so the result always decodes
 * to whole content. A message at or under the cap passes back unchanged.
 */
export function cutAtUtf8Boundary(message: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(message);
  if (bytes.length <= maxBytes) return message;
  let end = maxBytes;
  // Walk back over the continuation bytes (10xxxxxx) of the group the cut
  // straddles, to its lead byte — or to 0 when every byte is one.
  while (end > 0 && (bytes[end - 1]! & 0xc0) === 0x80) end--;
  // The walk landed on a lead byte (11xxxxxx): its group either ends
  // exactly at the cut — keep the whole prefix — or the cut splits it, and
  // the lead goes too.
  if (end > 0 && bytes[end - 1]! >= 0xc0) {
    const lead = bytes[end - 1]!;
    const length = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : 2;
    if (end - 1 + length > maxBytes) end--;
    else end = maxBytes;
  }
  return new TextDecoder().decode(bytes.slice(0, end));
}

// The node writer of the dispatch attempt the engine has open. The engine
// binds it once per attempt — a rebind replaces it, so every call of one
// attempt hands its records to that attempt's writer, stamped with that
// attempt's tick.
let bound: NodeWriter | undefined;

/**
 * The run's node functions. A caller that runs workflows passes this to
 * `run()` as `nodeFunctions`, the way it passes its runners; the engine
 * binds it to the visit's node writer at the start of every dispatch
 * attempt. The same module's `log` is what a script or a runner calls.
 */
export const nodeFunctions: NodeFunctions = {
  bind(writer: NodeWriter): void {
    bound = writer;
  },
};

/**
 * Log one line from a node (REQ-14, D-9). It cuts the message to 512 bytes
 * at a UTF-8 boundary (NFR-2), fills the `log` body — the level of the call
 * and the cut message — and hands it to the engine's writer, which stamps
 * the visit's tick with the time of the call. Never throws; with no bound
 * writer it writes nothing.
 */
export function log(level: LogBody["level"], message: string): void {
  if (bound === undefined) return;
  bound.log({ level, message: cutAtUtf8Boundary(message, MAX_LOG_BYTES) });
}

/** Why a check-in could not go through: the marker names the reason (REQ-17). */
function refuse(reason: RejectReason, path: string, message: string): never {
  bound?.reject(reason, path);
  throw new Error(message);
}

/**
 * The media type of a checked-in file, from its extension (D-1).
 */
function mediaTypeOf(file: string): string {
  return MEDIA_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
}

/**
 * Check one file in (REQ-7, docs/specs/_built/journal/design.md, "The check-in
 * helper (kit)"). Takes the source path, the node id of the dispatch and
 * the dispatch's `DispatchInfo`, and gives the `FileRef` of the copy.
 *
 * 1. It reads the source's length first. Past `MAX_ARTIFACT_BYTES` it
 *    copies nothing, hands a `record-rejected` reason of `file-too-large`
 *    to the engine writer, and gives an error to the script (NFR-4,
 *    REQ-17). A source it cannot read refuses the same way, as
 *    `file-missing` (REQ-17).
 * 2. Below the limit it copies the source into
 *    `record/artifacts/<step, 5 digits>-<nodeId>.<attempt>/` (D-8, D-19),
 *    hashes the copy, counts its bytes and returns the `FileRef` (REQ-7);
 *    the engine journals the reference in the visit's one `artifacts`
 *    record at visit end. Only this helper writes into
 *    `record/artifacts/` (REQ-7).
 *
 * It follows a symlink only to read its source; it never writes through a
 * link — the copy lands under a name this visit has not used, and a
 * destination that already exists refuses with `invalid-record` instead of
 * overwriting it, so a `FileRef` the engine holds always still matches its
 * copy (D-17, REQ-7).
 *
 * With no bound writer — outside a run — it still copies and returns the
 * reference, and journals nothing.
 */
export async function checkInArtifact(
  sourcePath: string,
  nodeId: string,
  info: DispatchInfo,
): Promise<FileRef> {
  // The length first (NFR-4): `stat` reads through a source symlink, and
  // nothing is copied past the cap.
  let size: number;
  try {
    size = (await stat(sourcePath)).size;
  } catch {
    refuse("file-missing", sourcePath, `checkInArtifact: no readable file at ${sourcePath}`);
  }
  if (size > MAX_ARTIFACT_BYTES) {
    refuse(
      "file-too-large",
      sourcePath,
      `checkInArtifact: ${sourcePath} is ${size} bytes, past the ${MAX_ARTIFACT_BYTES}-byte cap`,
    );
  }

  // The copy's home: the visit's check-in folder, composed onto
  // `info.dirs.artifacts` — the folder the engine filled from the run paths
  // (D-19, REQ-7) — with the visit's folder name from the path module, the
  // one source of every run path (D-19, D-8).
  const visitDir = join(
    info.dirs.artifacts,
    visitArtifactsFolderName(info.step, nodeId, info.attempt),
  );
  const destPath = join(visitDir, basename(sourcePath));
  const refPath = relative(info.runDir, destPath);
  // A destination that exists — a second check-in of one name, or a link
  // someone seeded there — refuses: copying over it would change a file a
  // handed-out `FileRef` already names, or write through the link (D-17,
  // REQ-7). `lstat` sees the link itself.
  let taken = false;
  try {
    await lstat(destPath);
    taken = true;
  } catch {
    taken = false;
  }
  if (taken) {
    refuse(
      "invalid-record",
      refPath,
      `checkInArtifact: ${refPath} already holds a checked-in file`,
    );
  }
  await mkdir(visitDir, { recursive: true });
  await copyFile(sourcePath, destPath);

  // The reference describes the copy, so the hash in the journal always
  // matches the file in `record/artifacts/` (REQ-7, D-17).
  const bytes = await readFile(destPath);
  const ref: FileRef = {
    path: refPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
    mediaType: mediaTypeOf(destPath),
  };
  // The visit's one `artifacts` record names it at visit end (REQ-7).
  bound?.checkIn(ref);
  return ref;
}
