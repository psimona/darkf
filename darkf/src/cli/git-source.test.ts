import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRunRepository, readWorkflowSourceState } from "./git-source.ts";

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "darkf-git-source-"));
  roots.push(dir);
  return dir;
}

function git(args: string[], cwd: string): string {
  const res = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  const out = new TextDecoder().decode(res.stdout).trim();
  if (!res.success) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(res.stderr)}`);
  }
  return out;
}

/** A git repository with one committed file, so `HEAD` exists. */
function committedRepo(): string {
  const dir = scratch();
  writeFileSync(join(dir, "workflow.ts"), "export const workflow = {};\n");
  git(["init", "-q"], dir);
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "init"], dir);
  return dir;
}

describe("readWorkflowSourceState", () => {
  test("a clean committed source records its commit and is not dirty (REQ-2)", () => {
    const dir = committedRepo();
    const head = git(["rev-parse", "HEAD"], dir);

    const state = readWorkflowSourceState(dir);

    expect(state.commit).toBe(head);
    expect(state.dirty).toBe(false);
  });

  test("an uncommitted tracked edit makes the source dirty, commit unchanged", () => {
    const dir = committedRepo();
    const head = git(["rev-parse", "HEAD"], dir);
    writeFileSync(join(dir, "workflow.ts"), "// edited, uncommitted\n");

    const state = readWorkflowSourceState(dir);

    expect(state.commit).toBe(head);
    expect(state.dirty).toBe(true);
  });

  test("an untracked file makes the source dirty", () => {
    const dir = committedRepo();
    writeFileSync(join(dir, "scratch.txt"), "not in the commit\n");

    expect(readWorkflowSourceState(dir).dirty).toBe(true);
  });

  test("a gitignored file keeps the source clean", () => {
    const dir = committedRepo();
    writeFileSync(join(dir, ".gitignore"), ".darkf/\n");
    git(["add", "-A"], dir);
    git(["commit", "-q", "-m", "ignore the run folder"], dir);
    mkdirSync(join(dir, ".darkf", "run", "x"), { recursive: true });
    writeFileSync(join(dir, ".darkf", "run", "x", "log"), "runtime data\n");

    const state = readWorkflowSourceState(dir);

    expect(state.dirty).toBe(false);
  });

  test("a source with no commit — an unborn HEAD — is dirty with no commit", () => {
    const dir = scratch();
    git(["init", "-q"], dir);

    const state = readWorkflowSourceState(dir);

    expect(state.commit).toBeUndefined();
    expect(state.dirty).toBe(true);
  });

  test("a source outside a git repository is dirty with no commit (design.md Failure Behavior)", () => {
    const dir = scratch();

    const state = readWorkflowSourceState(dir);

    expect(state.commit).toBeUndefined();
    expect(state.dirty).toBe(true);
  });
});

describe("readRunRepository", () => {
  test("resolves the root git repo from a nested working directory", () => {
    const dir = committedRepo();
    const nested = join(dir, "src", "deep");
    mkdirSync(nested, { recursive: true });

    const repository = readRunRepository(nested);

    expect(repository?.root).toBe(git(["rev-parse", "--show-toplevel"], dir));
  });

  test("a working directory outside a git repo has no repository", () => {
    const dir = scratch();

    expect(readRunRepository(dir)).toBeUndefined();
  });

  test("the origin remote loses its credentials (design.md security facts)", () => {
    const dir = committedRepo();
    git(["remote", "add", "origin", "https://user:token123@github.com/psimona/darkf.git"], dir);

    expect(readRunRepository(dir)?.remote).toBe("https://github.com/psimona/darkf.git");
  });

  test("an scp-like remote goes through unchanged", () => {
    const dir = committedRepo();
    git(["remote", "add", "origin", "git@github.com:psimona/darkf.git"], dir);

    expect(readRunRepository(dir)?.remote).toBe("git@github.com:psimona/darkf.git");
  });

  test("a repository with no remote records none", () => {
    const dir = committedRepo();

    const repository = readRunRepository(dir);

    expect(repository?.root).toBeTruthy();
    expect(repository?.remote).toBeUndefined();
  });

  test("the one remote of a repository that names it differently is used", () => {
    const dir = committedRepo();
    git(["remote", "add", "mirror", "https://github.com/psimona/darkf.git"], dir);

    expect(readRunRepository(dir)?.remote).toBe("https://github.com/psimona/darkf.git");
  });
});
