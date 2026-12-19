// The process files of a run (D-6, docs/specs/_built/journal/design.md, "darkf cli
// owns"): `<runDir>/process/pid` and `<runDir>/process/log`. Both sit in the
// run tree the engine lays out (REQ-5); each one creates its own folder, so a
// startup crash before the engine runs still leaves its file behind.
//
// `process/pid` is the ready flag: one JSON body with the pid, the start time
// and the boot id, written in one atomic step (temp file + rename) after the
// workflow module loads. `start` waits for its existence, so its presence
// proves the module loaded — the proof the `ready` file used to carry
// (D-6, D-23).
//
// `process/log` is a copy of the process's stdout and stderr, in the
// foreground and detached runs (D-6). Every line is tagged with the stream it
// came from. The tee intercepts the writers a run uses: the console methods
// and `process.stdout`/`process.stderr.write`. Output Bun prints straight to
// the fd, past every JS writer — an uncaught error at top level — is not
// seen by the tee; the CLI hands such a crash to `logProcessLine` itself, so
// the startup failure a `start` reports self-documents from the log.

import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { format } from "node:util";
import { pidFilePath, processLogPath } from "../core/index.ts";
import { currentBootId } from "../kit/registry.ts";

/** The body of `process/pid` (D-6). `bootId` is absent on a non-Linux host,
 *  where `currentBootId()` reads nothing. */
export interface PidFile {
  pid: number;
  startedAt: number;
  bootId?: string;
}

/** The stream tag a line in `process/log` carries. */
const TAG = { stdout: "[stdout]", stderr: "[stderr]" } as const;

/** The pid file: the ready flag of the run (D-6, D-23). Written in one
 *  atomic step — the temp file lands in the same directory, so the rename
 *  never crosses a filesystem and a reader sees the file whole or not at
 *  all. A rewrite replaces the file in the same step. */
export function writePidFile(rootDir: string, runId: string, now: number = Date.now()): void {
  const path = pidFilePath(rootDir, runId);
  mkdirSync(dirname(path), { recursive: true });
  const bootId = currentBootId();
  const body: PidFile = {
    pid: process.pid,
    startedAt: now,
    ...(bootId !== undefined ? { bootId } : {}),
  };
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(body)}\n`);
  renameSync(tmp, path);
}

/** One tagged block of lines in `process/log`. A trailing line without its
 *  newline stays without one — the tee keeps it pending instead. */
function tagged(stream: "stdout" | "stderr", text: string): string {
  const lines = text.split("\n");
  const rest = lines.pop() ?? "";
  return (
    lines.map((line) => `${TAG[stream]} ${line}\n`).join("") +
    (rest ? `${TAG[stream]} ${rest}` : "")
  );
}

/** One tagged line in `process/log`, for output the tee cannot see — the
 *  uncaught error Bun prints straight to the fd. Creates the file when it
 *  does not exist yet, so a crash before the tee ran is still on record. */
export function logProcessLine(
  rootDir: string,
  runId: string,
  stream: "stdout" | "stderr",
  text: string,
): void {
  const path = processLogPath(rootDir, runId);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, tagged(stream, text.endsWith("\n") ? text : `${text}\n`));
}

/** The last `max` characters of `process/log`, for the tail `startCmd`
 *  prints with a `failed-start` report. Empty when the log does not exist —
 *  a worker that died before its first output still gets a report, just
 *  without detail lines. */
export function processLogTail(rootDir: string, runId: string, max: number): string {
  try {
    return readFileSync(processLogPath(rootDir, runId), "utf8").trim().slice(-max);
  } catch {
    return "";
  }
}

/** A tee of one process's stdout and stderr into `process/log` (D-6). */
export interface ProcessLogTee {
  /** Flush the partial line, close the log, and put the original writers
   *  back. The `exit` handler calls it; safe to call twice. */
  close(): void;
}

const STREAMS = [
  { tag: "stdout" as const, methods: ["log", "info", "debug"] },
  { tag: "stderr" as const, methods: ["error", "warn", "trace"] },
] as const;

/** Tee the process's stdout and stderr into `process/log`. Every line the
 *  process prints through the console methods or the stream writes lands in
 *  the log with its stream tag, and still reaches its stream, so a
 *  foreground run prints exactly as before (D-6). */
export function teeProcessLog(rootDir: string, runId: string): ProcessLogTee {
  const path = processLogPath(rootDir, runId);
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "a");

  let closed = false;
  // Set while a console method writes: Node routes console output through
  // `process.stdout.write`, and the flag keeps that inner write from
  // appending the line a second time. Bun's console reaches the fd past the
  // stream object, where the flag is simply never observed.
  let inConsole = false;

  // The partial line of each stream: a write without its newline waits for
  // the next one, so the file holds lines, not write chunks.
  const pending: Record<"stdout" | "stderr", string> = { stdout: "", stderr: "" };

  function append(stream: "stdout" | "stderr", text: string): void {
    if (closed) return;
    pending[stream] += text;
    const nl = pending[stream].lastIndexOf("\n");
    if (nl < 0) return;
    appendFileSync(fd, tagged(stream, pending[stream].slice(0, nl + 1)));
    pending[stream] = pending[stream].slice(nl + 1);
  }

  const originals: Array<() => void> = [];
  const exit = () => tee.close();

  for (const { tag, methods } of STREAMS) {
    const stream = tag === "stdout" ? process.stdout : process.stderr;
    const origWrite = stream.write;
    stream.write = function patchedWrite(
      chunk: unknown,
      encoding?: BufferEncoding | ((err?: Error | null) => void),
      cb?: (err?: Error | null) => void,
    ): boolean {
      if (!inConsole) {
        const text =
          typeof chunk === "string"
            ? chunk
            : Buffer.from(chunk as Uint8Array).toString(
                typeof encoding === "string" ? encoding : "utf8",
              );
        append(tag, text);
      }
      // The runtime shifts a callback-only call on its own; the write types'
      // overloads fight this exact call shape, so the passthrough is one
      // untyped call.
      return (origWrite as (...args: unknown[]) => boolean).call(stream, chunk, encoding, cb);
    } as typeof stream.write;
    originals.push(() => {
      stream.write = origWrite;
    });

    for (const name of methods) {
      const orig = console[name] as (...args: unknown[]) => void;
      console[name] = (...args: unknown[]) => {
        if (!closed) {
          inConsole = true;
          try {
            append(tag, `${format(...args)}\n`);
          } finally {
            inConsole = false;
          }
        }
        orig.apply(console, args);
      };
      originals.push(() => {
        console[name] = orig;
      });
    }
  }

  const tee: ProcessLogTee = {
    close() {
      if (closed) return;
      closed = true;
      process.off("exit", exit);
      for (const stream of ["stdout", "stderr"] as const) {
        if (pending[stream].length > 0) {
          appendFileSync(fd, `${TAG[stream]} ${pending[stream]}\n`);
          pending[stream] = "";
        }
      }
      closeSync(fd);
      for (const restore of originals) restore();
    },
  };
  process.on("exit", exit);
  return tee;
}
