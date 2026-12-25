import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type FileRef,
  type KnownJournalRecord,
  RecordType,
  type RejectReason,
  type WorkflowTick,
} from "../core/index.ts";
import { runDir } from "../core/run-paths.ts";
import { createArtifactsWriter } from "./artifacts-writer.ts";

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

const ROOT = mkdtempSync(join(tmpdir(), "darkf-artifacts-writer-"));
roots.push(ROOT);
const RUN_ID = "run-1";
const RUN_DIR = runDir(ROOT, RUN_ID);

const VISIT_TICK: WorkflowTick = { at: 1_700_000_000_000, path: ["Ship"], step: 1, attempt: 1 };

/** A real file under the run directory, with the `FileRef` that names it (D-1). */
function checkedInFile(name: string, bytes: string): FileRef {
  const dir = join(RUN_DIR, "record", "artifacts", "00001-Ship.1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
  const buffer = Buffer.from(bytes, "utf8");
  return {
    path: join("record", "artifacts", "00001-Ship.1", name),
    sha256: createHash("sha256").update(buffer).digest("hex"),
    bytes: buffer.byteLength,
    mediaType: "text/plain",
  };
}

/** A `FileRef` whose file was never on disk. */
function missingRef(name: string): FileRef {
  return {
    path: join("record", "artifacts", "00001-Ship.1", name),
    sha256: "aa".repeat(32),
    bytes: 3,
    mediaType: "text/plain",
  };
}

function writer() {
  const emitted: KnownJournalRecord[] = [];
  const rejected: { reason: RejectReason; path?: string; tick?: WorkflowTick }[] = [];
  const artifacts = createArtifactsWriter(ROOT, RUN_ID, {
    emit: (record) => emitted.push(record),
    reject: (reason, ref) => rejected.push({ reason, path: ref?.path, tick: ref?.tick }),
  });
  return { artifacts, emitted, rejected };
}

test("one artifacts record names every checked-in file of the visit (REQ-7)", async () => {
  const { artifacts, emitted, rejected } = writer();
  const first = checkedInFile("a.txt", "aaa");
  const second = checkedInFile("b.txt", "bbb");
  artifacts.checkIn(first, VISIT_TICK);
  artifacts.checkIn(second, VISIT_TICK);

  await artifacts.recordVisit({ ...VISIT_TICK, at: VISIT_TICK.at + 5 });

  expect(rejected).toEqual([]);
  expect(emitted).toHaveLength(1);
  const record = emitted[0]!;
  expect(record.type).toBe(RecordType.Artifacts);
  expect(record.tick).toEqual({ ...VISIT_TICK, at: VISIT_TICK.at + 5 });
  if (record.type !== RecordType.Artifacts) throw new Error("not an artifacts record");
  expect(record.body).toEqual({ files: [first, second] });
});

test("a checked-in file that is gone by visit end is not recorded — the marker names file-missing and no FileRef (REQ-17)", async () => {
  const { artifacts, emitted, rejected } = writer();
  const present = checkedInFile("kept.txt", "kept");
  const gone = checkedInFile("gone.txt", "gone");
  const endTick = { ...VISIT_TICK, at: VISIT_TICK.at + 5 };
  artifacts.checkIn(present, VISIT_TICK);
  artifacts.checkIn(gone, VISIT_TICK);
  rmSync(join(RUN_DIR, gone.path));

  await artifacts.recordVisit(endTick);

  // The marker names the reason and the file, and carries no FileRef
  // (design.md, "Failure Behavior").
  expect(rejected).toEqual([{ reason: "file-missing", path: gone.path, tick: endTick }]);
  // The one record names only the file that is still there.
  expect(emitted).toHaveLength(1);
  const record = emitted[0]!;
  if (record.type !== RecordType.Artifacts) throw new Error("not an artifacts record");
  expect(record.body).toEqual({ files: [present] });
});

test("a visit whose checked-in files are all gone leaves only markers (REQ-17)", async () => {
  const { artifacts, emitted, rejected } = writer();
  const endTick = { ...VISIT_TICK, at: VISIT_TICK.at + 5 };
  artifacts.checkIn(missingRef("never.txt"), VISIT_TICK);

  await artifacts.recordVisit(endTick);

  expect(emitted).toEqual([]);
  expect(rejected).toEqual([
    { reason: "file-missing", path: missingRef("never.txt").path, tick: endTick },
  ]);
});

test("a visit that checked in no file writes no record", async () => {
  const { artifacts, emitted, rejected } = writer();
  await artifacts.recordVisit(VISIT_TICK);
  expect(emitted).toEqual([]);
  expect(rejected).toEqual([]);
});

test("the files of a visit's earlier attempts land in the visit's one record (D-8)", async () => {
  const { artifacts, emitted, rejected } = writer();
  const firstTry = checkedInFile("try-1.txt", "one");
  const secondTry = checkedInFile("try-2.txt", "two");
  const retryTick: WorkflowTick = { ...VISIT_TICK, attempt: 2 };
  artifacts.checkIn(firstTry, VISIT_TICK);
  artifacts.checkIn(secondTry, retryTick);

  await artifacts.recordVisit(retryTick);

  expect(rejected).toEqual([]);
  const record = emitted[0]!;
  if (record.type !== RecordType.Artifacts) throw new Error("not an artifacts record");
  expect(record.body).toEqual({ files: [firstTry, secondTry] });
  // The visit is recorded once: a second visit end records nothing.
  await artifacts.recordVisit(retryTick);
  expect(emitted).toHaveLength(1);
});

test("the files of different visits stay apart", async () => {
  const { artifacts, emitted, rejected } = writer();
  const ships = checkedInFile("ship.txt", "ship");
  const buildTick: WorkflowTick = { at: VISIT_TICK.at, path: ["Build"], step: 2, attempt: 1 };
  const builds = checkedInFile("build.txt", "build");
  artifacts.checkIn(ships, VISIT_TICK);
  artifacts.checkIn(builds, buildTick);

  await artifacts.recordVisit(buildTick);
  expect(emitted).toHaveLength(1);
  const record = emitted[0]!;
  if (record.type !== RecordType.Artifacts) throw new Error("not an artifacts record");
  expect(record.body).toEqual({ files: [builds] });
  expect(rejected).toEqual([]);

  // The other visit's record waits for its own visit end.
  await artifacts.recordVisit(VISIT_TICK);
  expect(emitted).toHaveLength(2);
  const second = emitted[1]!;
  if (second.type !== RecordType.Artifacts) throw new Error("not an artifacts record");
  expect(second.body).toEqual({ files: [ships] });
});
