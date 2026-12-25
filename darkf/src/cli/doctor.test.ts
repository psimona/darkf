import { afterAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { todayLocal, writeProbeState } from "./setup.ts";

// doctor/validate split, `darkf setup`, and the daily probe — the CLI-level
// wiring from docs/specs/_built/skill-setup. These spawn the real CLI entrypoint:
// a temp HOME (host skill dirs), a temp XDG_STATE_HOME (probe stamp), and a
// temp cwd keep the suite off the real ~ and off the network.

const pkgDir = resolve(import.meta.dir, "..", "..");
const indexTs = join(pkgDir, "src", "cli", "index.ts");
const bundledDir = join(pkgDir, "skills");
const SKILLS = ["darkf-usage", "darkf-writing-workflows"];
// The CLI's own version — the engine side of the doctor skew check.
const installedVersion = (
  JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { version: string }
).version;
const skewMajorMinor = installedVersion.split(".").slice(0, 2).join(".");

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tempDir(prefix = "darkf-cli-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

interface Env {
  home: string;
  stateHome: string;
  cwd: string;
}

function makeEnv({ git = false, stamp = true } = {}): Env {
  const home = tempDir();
  const stateHome = tempDir();
  const cwd = tempDir();
  if (git) mkdirSync(join(cwd, ".git"));
  if (stamp) {
    writeProbeState(join(stateHome, "darkf", "last-skills-check.json"), {
      lastProbe: todayLocal(),
    });
  }
  return { home, stateHome, cwd };
}

function seedOk(env: Env, host: string, skill: string): void {
  const dir = join(env.home, host, "skills", skill);
  mkdirSync(dir, { recursive: true });
  cpSync(join(bundledDir, skill), dir, { recursive: true });
}

function seedStale(env: Env, host: string, skill: string, content = "a stale copy\n"): void {
  const file = join(env.home, host, "skills", skill, "SKILL.md");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
}

async function runCli(
  args: string[],
  env: Env,
  extraEnv: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, indexTs, ...args], {
    cwd: env.cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      HOME: env.home,
      XDG_STATE_HOME: env.stateHome,
      DARKF_NO_UPDATE_CHECK: "1",
      ...extraEnv,
    },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function lines(stdout: string): string[] {
  return stdout.split("\n").filter((l) => l.length > 0);
}

// --- doctor: environment only ---

test("doctor with no ref checks the environment only and never loads a workflow module", async () => {
  const env = makeEnv({ git: true });
  seedOk(env, ".claude", "darkf-usage");
  seedOk(env, ".claude", "darkf-writing-workflows");
  seedOk(env, ".opencode", "darkf-usage");
  seedOk(env, ".opencode", "darkf-writing-workflows");

  const res = await runCli(["doctor"], env);

  const out = lines(res.stdout);
  // Environment only — no workflow check ever ran.
  expect(out.some((l) => l.includes("workflow"))).toBe(false);
  expect(out.some((l) => l.includes("agent binary 'claude'"))).toBe(true);
  expect(out.some((l) => l.includes("agent binary 'opencode'"))).toBe(true);
  expect(out).toContain("ok   skills (claude) — 2/2 installed");
  expect(out).toContain("ok   skills (opencode) — 2/2 installed");
  // Every known harness is always named; undetected ones are informational.
  for (const host of ["codex", "gemini", "cursor"]) {
    expect(out.some((l) => l === `ok   skills (${host}) — harness not present`)).toBe(true);
  }
  const binariesReady = Bun.which("claude") !== null && Bun.which("opencode") !== null;
  expect(res.code).toBe(binariesReady ? 0 : 1); // git repo cwd, skills ok
});

test("doctor reports a differing copy via FAIL with the run darkf setup hint, and writes nothing", async () => {
  const env = makeEnv({ git: true });
  seedStale(env, ".claude", "darkf-usage", "locally edited\n");
  seedOk(env, ".claude", "darkf-writing-workflows");
  seedOk(env, ".opencode", "darkf-usage");
  seedOk(env, ".opencode", "darkf-writing-workflows");

  const res = await runCli(["doctor"], env);

  expect(lines(res.stdout)).toContain(
    "FAIL skills (claude) — darkf-usage differs from bundled — run: darkf setup",
  );
  expect(res.code).toBe(1);
  // Read-only: the installed (stale) copy was not touched.
  expect(readFileSync(join(env.home, ".claude", "skills", "darkf-usage", "SKILL.md"), "utf8")).toBe(
    "locally edited\n",
  );
});

test("doctor reports a missing copy and fails the exit code", async () => {
  const env = makeEnv({ git: true });
  mkdirSync(join(env.home, ".claude", "skills"), { recursive: true });
  seedOk(env, ".opencode", "darkf-usage");
  seedOk(env, ".opencode", "darkf-writing-workflows");

  const res = await runCli(["doctor"], env);

  expect(lines(res.stdout)).toContain(
    "FAIL skills (claude) — darkf-usage missing; darkf-writing-workflows missing — run: darkf setup",
  );
  expect(res.code).toBe(1);
});
test("doctor reports no skew line failure when the repo has no darkf dependency", async () => {
  const env = makeEnv({ git: true });
  const res = await runCli(["doctor"], env);
  const line = lines(res.stdout).find((l) => l.includes("darkf version skew"));
  expect(line).toBeDefined();
  expect(line).toContain("no @psimona/darkf dependency here");
});

test("doctor reports matching engine and dependency versions as ok", async () => {
  const env = makeEnv({ git: true });
  const depDir = join(env.cwd, "node_modules", "@psimona", "darkf");
  mkdirSync(depDir, { recursive: true });
  writeFileSync(
    join(depDir, "package.json"),
    JSON.stringify({ name: "@psimona/darkf", version: `${skewMajorMinor}.99` }),
  );

  const res = await runCli(["doctor"], env);
  const line = lines(res.stdout).find((l) => l.includes("darkf version skew"));
  expect(line).toContain(`engine ${installedVersion}, dependency ${skewMajorMinor}.99`);
  expect(line?.startsWith("ok")).toBe(true);
});

test("doctor FAILs when the dependency minor drifts from the engine", async () => {
  const env = makeEnv({ git: true });
  const depDir = join(env.cwd, "node_modules", "@psimona", "darkf");
  mkdirSync(depDir, { recursive: true });
  const [maj, min] = skewMajorMinor.split(".");
  writeFileSync(
    join(depDir, "package.json"),
    JSON.stringify({ name: "@psimona/darkf", version: `${maj}.${Number(min) + 1}.0` }),
  );

  const res = await runCli(["doctor"], env);
  const line = lines(res.stdout).find((l) => l.includes("darkf version skew"));
  expect(line).toContain("engine and dependency minor versions drift");
  expect(line?.startsWith("FAIL")).toBe(true);
  expect(res.code).toBe(1);
});

test("doctor names a published newer release from the update record", async () => {
  const env = makeEnv({ git: true });
  const updateState = join(env.stateHome, "darkf", "last-update-check.json");
  mkdirSync(join(updateState, ".."), { recursive: true });
  writeFileSync(
    updateState,
    JSON.stringify({ lastCheck: new Date().toISOString(), latestSeen: "99.0.0" }),
  );

  const res = await runCli(["doctor"], env);
  const line = lines(res.stdout).find((l) => l.includes("darkf version skew"));
  expect(line).toContain("published 99.0.0 available — run: darkf upgrade");
});

test("doctor <ref> prints the new usage and exits 1", async () => {
  const env = makeEnv({ git: true });
  const res = await runCli(["doctor", "my-workflow"], env);
  expect(lines(res.stdout)).toEqual([
    "usage: darkf doctor takes no ref — darkf validate <ref> for workflow checks",
  ]);
  expect(res.code).toBe(1);
});

test("doctor names the invocation cwd in its cwd-sanity detail, never an old root name", async () => {
  // Sitting in the darkf checkout is the failure this check exists for. The
  // detail explains it with the path model's own names (path-model REQ-14):
  // the invocation cwd, never rootDir or another old root name.
  const env = makeEnv({ git: true });
  env.cwd = pkgDir; // the darkf checkout itself

  const res = await runCli(["doctor"], env);

  const line = lines(res.stdout).find((l) => l.includes("cwd is not inside the darkf checkout"));
  expect(line?.startsWith("FAIL")).toBe(true);
  expect(line).toContain("agents run in this cwd");
  expect(line?.includes("rootDir")).toBe(false);
  // No old path name anywhere in the output (path-model REQ-14, NFR-1).
  expect(res.stdout).not.toMatch(/rootDir|storageRoot|projectRoot|baseDir/);
  expect(res.code).toBe(1);
});

// --- validate: the inherited workflow checks ---

const RUNNER_IMPORTS = `import { EXIT, type AgentRunner, type WorkflowDef } from "${pkgDir}/src/core/index.ts";
import { claudeCodeRunner } from "${pkgDir}/src/kit/agents/claude-code.ts";

export const agentRunner: AgentRunner = claudeCodeRunner;
`;

function writeFixture(env: Env, name: string, states: string, extra = ""): string {
  const dir = join(env.cwd, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "workflow.ts"),
    `${RUNNER_IMPORTS}\nexport const workflow: WorkflowDef = {\n  initial: "A",\n  ${extra}\n  states: { ${states} },\n};\n`,
  );
  return dir;
}

test("validate inherits the workflow checks: happy path, same lines, exit 0", async () => {
  const env = makeEnv();
  const dir = writeFixture(
    env,
    "happy",
    `A: { type: "agent", agent: { model: "claude-test-model" }, prompt: "p", outputType: { safeParse: () => ({ success: true }) }, on: { done: EXIT } }`,
  );

  const res = await runCli(["validate", dir], env);

  // The same lines doctor's workflow path has always printed — including the
  // runner hint detail on the passing exports check.
  expect(lines(res.stdout)).toEqual([
    `ok   workflow resolves — ${dir}`,
    "ok   workflow.ts loads",
    "ok   exports `workflow`",
    "ok   agent runners",
    "ok   workflow structure",
  ]);
  expect(res.code).toBe(0);
});

test("validate reports unresolved targets", async () => {
  const env = makeEnv();
  const dir = writeFixture(
    env,
    "unresolved",
    `A: { type: "agent", agent: { model: "claude-test-model" }, prompt: "p", outputType: { safeParse: () => ({ success: true }) }, on: { done: "nope" } }`,
  );
  const res = await runCli(["validate", dir], env);
  expect(lines(res.stdout)).toContain('FAIL workflow structure — A -> "nope": no such state');
  expect(res.code).toBe(1);
});

test("validate reports an agent state with no model, and accepts the workflow default", async () => {
  const env = makeEnv();
  const bare = writeFixture(
    env,
    "no-model",
    `A: { type: "agent", prompt: "p", outputType: { safeParse: () => ({ success: true }) }, on: { done: EXIT } }`,
  );

  const res = await runCli(["validate", bare], env);

  expect(lines(res.stdout)).toContain(
    'FAIL workflow structure — "A": no model, pin agent: { model } on the state or, without a runner, on the workflow',
  );
  expect(res.code).toBe(1);

  const defaulted = writeFixture(
    env,
    "default-model",
    `A: { type: "agent", prompt: "p", outputType: { safeParse: () => ({ success: true }) }, on: { done: EXIT } }`,
    `agent: { model: "claude-test-model" },`,
  );
  expect((await runCli(["validate", defaulted], env)).code).toBe(0);
});

// --- validate: per-state runners (stub runners, never dispatched) ---

const STUB = `{ async run() { return { event: "done" }; } }`;

/** A workflow module with exactly the runner exports given, none implied. */
function writeRunnerFixture(env: Env, name: string, exports: string, states: string): string {
  const dir = join(env.cwd, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "workflow.ts"),
    `import { EXIT, type WorkflowDef } from "${pkgDir}/src/core/index.ts";\n${exports}\nexport const workflow: WorkflowDef = {\n  initial: "A",\n  states: { ${states} },\n};\n`,
  );
  return dir;
}

function agentState(runner?: string, next = "EXIT"): string {
  const selected = runner === undefined ? "" : `runner: "${runner}", `;
  return `{ type: "agent", ${selected}agent: { model: "claude-test-model" }, prompt: "p", outputType: { safeParse: () => ({ success: true }) }, next: ${next} }`;
}

test("validate reports an unknown runner name with the state and the known names", async () => {
  const env = makeEnv();
  const dir = writeRunnerFixture(
    env,
    "unknown-runner",
    `export const agentRunner = ${STUB};\nexport const agentRunners = { claude: ${STUB}, other: ${STUB} };`,
    `A: ${agentState("typo", `"B"`)}, B: ${agentState("toString")}`,
  );

  const res = await runCli(["validate", dir], env);

  const out = lines(res.stdout);
  expect(out).toContain(
    'FAIL workflow structure — "A": unknown runner "typo", known: claude, other',
  );
  expect(out).toContain(
    'FAIL workflow structure — "B": unknown runner "toString", known: claude, other',
  );
  expect(res.code).toBe(1);
});

test("validate needs no default runner when every agent state names a registered one", async () => {
  const env = makeEnv();
  const exports = `export const agentRunners = { claude: ${STUB} };`;
  const named = writeRunnerFixture(env, "all-named", exports, `A: ${agentState("claude")}`);

  const passing = await runCli(["validate", named], env);

  expect(lines(passing.stdout)).toContain("ok   agent runners");
  expect(passing.code).toBe(0);

  const bare = writeRunnerFixture(
    env,
    "one-bare",
    exports,
    `A: ${agentState("claude", `"B"`)}, B: ${agentState()}`,
  );

  const failing = await runCli(["validate", bare], env);

  expect(lines(failing.stdout)).toContain(
    'FAIL workflow structure — "B": names no runner and the workflow has no default agentRunner',
  );
  expect(failing.code).toBe(1);
});

test("validate needs no runner for a workflow without agent states", async () => {
  const env = makeEnv();
  const dir = writeRunnerFixture(
    env,
    "scripts-only",
    "",
    `A: { type: "script", file: "a.ts", next: EXIT }`,
  );

  expect((await runCli(["validate", dir], env)).code).toBe(0);
});

test("validate fails each present runner export that has no run function", async () => {
  const env = makeEnv();
  const dir = writeRunnerFixture(
    env,
    "no-run",
    `export const agentRunner = {};\nexport const agentRunners = { good: ${STUB}, bad: { kind: "x" }, empty: undefined };`,
    `A: ${agentState("good")}`,
  );

  const res = await runCli(["validate", dir], env);

  expect(lines(res.stdout).filter((l) => l.includes("agent runners"))).toEqual([
    "FAIL agent runners — agentRunner has no run function",
    "FAIL agent runners — agentRunners.bad has no run function",
    "FAIL agent runners — agentRunners.empty has no run function",
  ]);
  expect(res.code).toBe(1);
});

// --- validate: advisory model checks (a fake `opencode` on PATH) ---

/** PATH extension holding an `opencode` stand-in that runs `script`. */
function fakeOpencode(script: string): Record<string, string> {
  const bin = tempDir();
  writeFileSync(join(bin, "opencode"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH}` };
}

function writeModelFixture(env: Env): string {
  const state = (model: string, next: string, runner = "") =>
    `{ type: "agent", ${runner}agent: { model: "${model}" }, prompt: "p", outputType: { safeParse: () => ({ success: true }) }, next: ${next} }`;
  return writeRunnerFixture(
    env,
    "models",
    [
      `import { claudeCodeRunner } from "${pkgDir}/src/kit/agents/claude-code.ts";`,
      `import { opencodeRunner } from "${pkgDir}/src/kit/agents/opencode.ts";`,
      "export const agentRunner = opencodeRunner;",
      "export const agentRunners = { claude: claudeCodeRunner };",
    ].join("\n"),
    [
      `A: ${state("acme/listed#high", '"B"')}`,
      `B: ${state("acme/typo", '"C"')}`,
      `C: ${state("acme/listed", '"D"', 'runner: "claude", ')}`,
      `D: ${state("claude-sonnet-5-5", "EXIT", 'runner: "claude", ')}`,
    ].join(", "),
  );
}

test("validate warns about unrecognized models without failing", async () => {
  const env = makeEnv();
  const dir = writeModelFixture(env);

  const res = await runCli(["validate", dir], env, fakeOpencode("echo acme/listed"));

  expect(lines(res.stdout).filter((l) => l.startsWith("warn"))).toEqual([
    'warn agent models — "B": model "acme/typo" is not in `opencode models`',
    'warn agent models — "C": model "acme/listed" is neither a Claude Code alias nor a "claude-" id',
  ]);
  expect(res.code).toBe(0);
});

test("validate warns when the model list is unavailable", async () => {
  const env = makeEnv();
  const dir = writeModelFixture(env);

  const res = await runCli(["validate", dir], env, fakeOpencode("exit 3"));

  expect(lines(res.stdout)).toContain(
    'warn agent models — "A", "B": could not check the model: `opencode models` exited 3 with 0 models',
  );
  expect(res.code).toBe(0);
});

test("every shipped workflow and example passes validate", async () => {
  const env = makeEnv();
  // Keeps the suite off the real opencode CLI.
  const path = fakeOpencode("echo zai-coding-plan/glm-5.3-flash");
  const dirs = ["workflows", "examples"].flatMap((root) =>
    readdirSync(join(pkgDir, root))
      .map((name) => join(pkgDir, root, name))
      .filter((dir) => existsSync(join(dir, "workflow.ts"))),
  );
  expect(dirs.length).toBeGreaterThan(0);

  const results = await Promise.all(
    dirs.map(async (dir) => ({ dir, ...(await runCli(["validate", dir], env, path)) })),
  );

  expect(results.filter((r) => r.code !== 0).map((r) => `${r.dir}\n${r.stdout}`)).toEqual([]);
}, 30_000);

test("validate reports dead-end leaves", async () => {
  const env = makeEnv();
  const dir = writeFixture(
    env,
    "dead-end",
    `A: { type: "agent", agent: { model: "claude-test-model" }, prompt: "p", outputType: { safeParse: () => ({ success: true }) } }`,
  );
  const res = await runCli(["validate", dir], env);
  expect(lines(res.stdout)).toContain('FAIL workflow structure — "A": dead end, no on/next');
  expect(res.code).toBe(1);
});

test("validate reports initial cycles", async () => {
  const env = makeEnv();
  const dir = join(env.cwd, "cycle");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "workflow.ts"),
    `${RUNNER_IMPORTS}
export const workflow: WorkflowDef = {
  initial: "A",
  states: {
    A: { initial: "B", states: { LeafA: { type: "script", file: "l.ts", next: EXIT } } },
    B: { initial: "A", states: { LeafB: { type: "script", file: "l.ts", next: EXIT } } },
  },
};
`,
  );
  const res = await runCli(["validate", dir], env);
  expect(lines(res.stdout)).toContain("FAIL workflow structure — initial cycle: A -> B -> A");
  expect(res.code).toBe(1);
});

test("validate with no ref prints its usage and exits 1", async () => {
  const env = makeEnv();
  const res = await runCli(["validate"], env);
  expect(lines(res.stdout)).toContain("FAIL workflow ref — usage: darkf validate <ref-or-path>");
  expect(res.code).toBe(1);
});

test("validate with an unresolvable ref skips the load and exports checks", async () => {
  const env = makeEnv();
  const missing = join(env.cwd, "no-such-workflow");
  const res = await runCli(["validate", missing], env);
  const out = lines(res.stdout);
  expect(out[0]).toContain("FAIL workflow resolves");
  expect(out).toContain("FAIL workflow.ts loads — skipped — no resolved workflow");
  expect(out).toContain("FAIL exports `workflow` — skipped — no resolved workflow");
  expect(out).toContain("FAIL agent runners — skipped — no resolved workflow");
  expect(out).toHaveLength(4);
  expect(res.code).toBe(1);
});

test("validate does not check skills — stale copies never touch its verdict", async () => {
  const env = makeEnv();
  seedStale(env, ".claude", "darkf-usage");
  const dir = writeFixture(
    env,
    "happy",
    `A: { type: "agent", agent: { model: "claude-test-model" }, prompt: "p", outputType: { safeParse: () => ({ success: true }) }, on: { done: EXIT } }`,
  );

  const res = await runCli(["validate", dir], env);

  expect(res.code).toBe(0);
  expect(res.stdout).not.toContain("skills");
});

// --- daily probe wiring: silent unless actionable, never fatal ---

test("the first invocation of the day prints the block before the command output", async () => {
  const env = makeEnv({ stamp: false });
  seedStale(env, ".claude", "darkf-usage");
  seedOk(env, ".claude", "darkf-writing-workflows");

  const res = await runCli(["workflows"], env);

  const out = lines(res.stdout);
  // One compact block — failing harness lines, then the fix — before the
  // command's own output. (The opencode line depends on the machine's PATH;
  // claude is seeded stale, so it always leads the block.)
  expect(out[0]).toBe("skills (claude): darkf-usage differs from bundled");
  const fixIdx = out.indexOf("fix: run darkf setup");
  expect(fixIdx).toBeGreaterThan(0);
  // The invoked command's own output follows the block.
  expect(out.slice(fixIdx + 1)).toContain("dev-loop                 built-in");
  expect(res.code).toBe(0); // never changes the invoking command's exit code
  // Stamped, so the rest of the day stays silent.
  expect(readFileSync(join(env.stateHome, "darkf", "last-skills-check.json"), "utf8")).toContain(
    todayLocal(),
  );
});

test("a stamped same-day invocation skips the probe silently", async () => {
  const env = makeEnv({ stamp: true });
  seedStale(env, ".claude", "darkf-usage");

  const res = await runCli(["workflows"], env);

  expect(res.stdout).not.toContain("fix: run darkf setup");
  expect(res.code).toBe(0);
});

test("setup and upgrade skip the probe; setup refreshes the stamp", async () => {
  const env = makeEnv({ stamp: false });
  seedStale(env, ".claude", "darkf-usage");

  const res = await runCli(["setup"], env);

  expect(res.stdout).not.toContain("fix: run darkf setup");
  expect(readFileSync(join(env.stateHome, "darkf", "last-skills-check.json"), "utf8")).toContain(
    todayLocal(),
  );
});

// --- setup wiring ---

test("darkf setup syncs a detected host and skips an absent one; exits 0", async () => {
  const env = makeEnv({ stamp: true });
  seedStale(env, ".claude", "darkf-usage", "stale\n");

  const res = await runCli(["setup"], env);

  expect(res.code).toBe(0);
  const out = lines(res.stdout);
  expect(out).toContain("host claude (~/.claude/skills)");
  expect(out.some((l) => l.startsWith("  darkf-usage") && l.endsWith("updated (was stale)"))).toBe(
    true,
  );
  expect(out).toContain("host codex — harness not present");
  for (const skill of SKILLS) {
    expect(readFileSync(join(env.home, ".claude", "skills", skill, "SKILL.md"), "utf8")).toBe(
      readFileSync(join(bundledDir, skill, "SKILL.md"), "utf8"),
    );
  }
});

test("darkf setup takes no positional args — a stray arg is still just a sync", async () => {
  // No flags, no positionals: the arg list is ignored by contract.
  const env = makeEnv({ stamp: true });
  const res = await runCli(["setup", "--check"], env);
  expect(res.stdout).toContain("host claude");
  expect(res.code).toBe(0);
});
