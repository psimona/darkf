import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, resolveHelp } from "./help.ts";

// docs/specs/_built/cli-help/spec.md

test("--help, -h, and help print every command and exit 0 (REQ-1)", () => {
  for (const argv of [["--help"], ["-h"], ["help"]]) {
    const res = resolveHelp(argv)!;
    expect(res.code).toBe(0);
    expect(res.stderr).toBe("");
    for (const c of COMMANDS) expect(res.stdout).toContain(c.name);
  }
});

test("help <command> and <command> --help print that command's usage (REQ-2)", () => {
  const viaHelp = resolveHelp(["help", "run"])!;
  const viaFlag = resolveHelp(["run", "--help"])!;
  expect(viaHelp.code).toBe(0);
  expect(viaHelp.stdout).toContain("usage: darkf");
  expect(viaFlag.stdout).toBe(viaHelp.stdout);
  expect(resolveHelp(["start", "-h"])!.stdout).toContain("--allow-dirty-workflow");
  expect(resolveHelp(["monitor", "--help"])!.stdout).toContain("--window");
});

test("a leading dash is never a workflow reference (REQ-3)", () => {
  const res = resolveHelp(["--bogus"])!;
  expect(res.code).not.toBe(0);
  expect(res.stderr).toContain("--bogus");
  expect(res.stdout).toBe("");
});

test("help <name> for a non-command says so and does not resolve a workflow (REQ-6)", () => {
  const res = resolveHelp(["help", "nope"])!;
  expect(res.code).toBe(1);
  expect(res.stderr).toContain("unknown command 'nope'");
});

test("everything else is left to the CLI: a bare darkf, a path, a command with args", () => {
  expect(resolveHelp([])).toBeNull();
  expect(resolveHelp(["./my-workflow"])).toBeNull();
  expect(resolveHelp(["run", "./dir", "a message"])).toBeNull();
  expect(resolveHelp(["__worker", "--help"])).toBeNull();
});

test("a word that is not a command is not run as a workflow (REQ-7)", () => {
  const home = mkdtempSync(join(tmpdir(), "darkf-bare-"));
  try {
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "index.ts"), "my-workflow"], {
      cwd: home,
      env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, "cfg") },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr.toString()).toContain("darkf run my-workflow");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the help table and the command dispatch name the same commands (REQ-5)", () => {
  const source = readFileSync(join(import.meta.dir, "index.ts"), "utf8");
  const dispatched = [...source.matchAll(/^\s{2}if \(cmd === "([\w-]+)"\)/gm)]
    .map((m) => m[1]!)
    .filter((n) => n !== "__worker");
  const listed = COMMANDS.map((c) => c.name);
  expect(dispatched.length).toBeGreaterThan(5); // the scan finds the chain it exists for
  expect([...listed].sort()).toEqual([...dispatched].sort());
});

test("the help text names paths with the path model's names, never an old root name (path-model REQ-14)", () => {
  for (const c of COMMANDS) {
    const res = resolveHelp(["help", c.name])!;
    expect(`${res.stdout}${res.stderr}`).not.toMatch(/rootDir|storageRoot|projectRoot|baseDir/);
  }
});

test("--help runs offline and writes no state (REQ-4)", () => {
  const home = mkdtempSync(join(tmpdir(), "darkf-help-"));
  try {
    const proc = Bun.spawnSync(["bun", join(import.meta.dir, "index.ts"), "--help"], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        XDG_STATE_HOME: join(home, "state"),
        XDG_CONFIG_HOME: join(home, "cfg"),
      },
      cwd: home,
    });
    expect(proc.exitCode).toBe(0);
    expect(proc.stdout.toString()).toContain("usage: darkf");
    // `.bun` is the Bun runtime's own folder. Anything else would be darkf
    // state: the update stamp, the skills probe stamp, or a config file.
    expect(readdirSync(home).filter((n) => n !== ".bun")).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
