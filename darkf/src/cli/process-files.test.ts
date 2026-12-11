import { afterAll, describe, expect, test } from "bun:test";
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
import { pidFilePath, processLogPath } from "../core/index.ts";
import { currentBootId } from "../kit/registry.ts";
import { logProcessLine, processLogTail, teeProcessLog, writePidFile } from "./process-files.ts";

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-process-files-"));
  roots.push(dir);
  return dir;
}

function runDir(root: string): string {
  return join(root, ".darkf", "run", "run-1");
}

function processDir(root: string): string {
  return join(runDir(root), "process");
}

function readLog(root: string): string {
  return readFileSync(processLogPath(root, "run-1"), "utf8");
}

/** Silence the writers the tee copies into, so a test's own console calls
 *  never reach the real terminal. Returns the restore function. */
function quietTerminal(): () => void {
  const consoleMethods = ["log", "info", "debug", "error", "warn", "trace"] as const;
  const savedStdout = process.stdout.write;
  const savedStderr = process.stderr.write;
  const savedConsole = Object.fromEntries(
    consoleMethods.map((name) => [name, console[name] as (...args: unknown[]) => void]),
  ) as Record<(typeof consoleMethods)[number], (...args: unknown[]) => void>;
  process.stdout.write = () => true;
  process.stderr.write = () => true;
  for (const name of consoleMethods) console[name] = () => {};
  return () => {
    process.stdout.write = savedStdout;
    process.stderr.write = savedStderr;
    for (const name of consoleMethods) console[name] = savedConsole[name]!;
  };
}

describe("pid file", () => {
  test("holds pid, startedAt and bootId, and leaves no temp file", () => {
    const root = scratch();
    const now = 1_700_000_000_000;

    writePidFile(root, "run-1", now);

    const body = JSON.parse(readFileSync(pidFilePath(root, "run-1"), "utf8")) as {
      pid: number;
      startedAt: number;
      bootId?: string;
    };
    expect(body.pid).toBe(process.pid);
    expect(body.startedAt).toBe(now);
    expect(body.bootId).toBe(currentBootId());
    // The one atomic step (D-6): only the pid file itself is on disk — no
    // temp sibling a reader could mistake for the flag.
    expect(readdirSync(processDir(root))).toEqual(["pid"]);
  });

  test("a rewrite replaces the file in the same step", () => {
    const root = scratch();

    writePidFile(root, "run-1", 1);
    writePidFile(root, "run-1", 2);

    const body = JSON.parse(readFileSync(pidFilePath(root, "run-1"), "utf8")) as {
      startedAt: number;
    };
    expect(body.startedAt).toBe(2);
    expect(readdirSync(processDir(root))).toEqual(["pid"]);
  });
});

describe("process log lines", () => {
  test("logProcessLine appends a tagged line and creates the file", () => {
    const root = scratch();

    logProcessLine(root, "run-1", "stderr", "Error: boom at module load");

    expect(readLog(root)).toBe("[stderr] Error: boom at module load\n");

    logProcessLine(root, "run-1", "stdout", "later line");
    expect(readLog(root)).toBe("[stderr] Error: boom at module load\n[stdout] later line\n");
  });

  test("processLogTail returns the trimmed tail up to max chars, empty without a log", () => {
    const root = scratch();
    expect(processLogTail(root, "run-1", 2000)).toBe("");

    mkdirSync(processDir(root), { recursive: true });
    writeFileSync(processLogPath(root, "run-1"), "first\nsecond\n  third \n");

    expect(processLogTail(root, "run-1", 2000)).toBe("first\nsecond\n  third");
    expect(processLogTail(root, "run-1", 7)).toBe("  third");
  });
});

describe("process log tee", () => {
  test("copies console and stream output, tagged, and restores the writers on close", () => {
    const root = scratch();
    const restore = quietTerminal();

    const tee = teeProcessLog(root, "run-1");
    console.log("from console.log");
    console.error("from console.error");
    console.warn("from console.warn");
    process.stdout.write("direct stdout\n");
    process.stderr.write("direct stderr\n");
    tee.close();

    expect(readLog(root)).toBe(
      "[stdout] from console.log\n" +
        "[stderr] from console.error\n" +
        "[stderr] from console.warn\n" +
        "[stdout] direct stdout\n" +
        "[stderr] direct stderr\n",
    );

    // The writers are back: nothing after close lands in the log.
    console.log("after close");
    process.stdout.write("after close\n");
    expect(readLog(root)).not.toContain("after close");
    restore();
  });

  test("tags each line of a multi-line write, not each write", () => {
    const root = scratch();
    const restore = quietTerminal();

    const tee = teeProcessLog(root, "run-1");
    console.log("one\ntwo\nthree");
    tee.close();

    expect(readLog(root)).toBe("[stdout] one\n[stdout] two\n[stdout] three\n");
    restore();
  });

  test("a write without its newline stays pending until the next one", () => {
    const root = scratch();
    const restore = quietTerminal();

    const tee = teeProcessLog(root, "run-1");
    process.stdout.write("part");
    expect(existsSync(processLogPath(root, "run-1"))).toBe(true);
    expect(readLog(root)).toBe(""); // nothing complete yet
    process.stdout.write("ual line\nmore\n");
    tee.close();

    expect(readLog(root)).toBe("[stdout] partual line\n[stdout] more\n");
    restore();
  });

  test("close is idempotent, and a pending partial line flushes at exit-time close", () => {
    const root = scratch();
    const restore = quietTerminal();

    const tee = teeProcessLog(root, "run-1");
    process.stdout.write("flushed at close");
    tee.close();
    tee.close();

    expect(readLog(root)).toBe("[stdout] flushed at close\n");
    restore();
  });
});
