// Git facts for the `workflow-start` record (REQ-2,
// docs/specs/_built/journal/design.md, "Writing the workflow-start record
// (engine)"):
// - `readWorkflowSourceState(workflowDir)` reads the `HEAD` commit and dirty
//   state of the workflow source.
// - `readRunRepository(cwd)` resolves the root git repository of the run's
//   working directory and reads its remote without credentials. A repository
//   has one remote for this record (origin when present, else the single
//   configured remote).
//
// `runCmd` and `workerCmd` read both once per run and hand them to `run()`,
// which stores them in the `workflow-start` body — the run folder alone then
// tells which source a run came from (D-15, REQ-8).
//
// Every read fails open (design.md, "Failure Behavior"): a source outside a
// git repository, git not installed, or any other read error omits the fact.
// The record never states a fact the git read could not prove, and no git
// hiccup ever blocks a run.

/** The git state of the workflow source, as the `workflow-start` body
 *  stores it (REQ-2). */
export interface WorkflowSourceState {
  /** The git `HEAD` of the workflow source. Absent when no commit exists —
   *  outside a repository, an unborn `HEAD`, or a failed read. */
  commit?: string;
  /** `true` when the source differs from `commit`, or no commit exists. */
  dirty: boolean;
}

/** The git repository the run works in: its root and its remote. */
export interface RunRepository {
  /** Absolute root directory of the git repository that contains `cwd`. */
  root: string;
  /** The repository remote URL without credentials. Absent when there is
   *  none. */
  remote?: string;
}

/** Read the git state of the workflow source at `workflowDir`. */
export function readWorkflowSourceState(workflowDir: string): WorkflowSourceState {
  const commit = gitOut(["rev-parse", "HEAD"], workflowDir);
  // The working tree against its commit: every listed change — tracked edits
  // and untracked files, as `status --porcelain` prints them — makes the
  // source differ from the commit it is recorded with. Ignored files (a
  // gitignored `.darkf/`, the usual layout) do not count.
  const status = gitOut(["status", "--porcelain"], workflowDir);
  return {
    ...(commit !== undefined ? { commit } : {}),
    dirty: commit === undefined || status !== "",
  };
}

/** Resolve the root git repository of `cwd` and read its single remote. */
export function readRunRepository(cwd: string): RunRepository | undefined {
  const root = gitOut(["rev-parse", "--show-toplevel"], cwd);
  if (root === undefined || root === "") return undefined;
  const remote = remoteUrl(root);
  return {
    root,
    ...(remote !== undefined ? { remote: withoutCredentials(remote) } : {}),
  };
}

/** One git read: the trimmed standard output, or `undefined` when the
 *  command fails — not a repository, git not installed, anything else. */
function gitOut(args: string[], cwd: string): string | undefined {
  let out: { exitCode: number; stdout: Buffer };
  try {
    out = Bun.spawnSync(["git", ...args], { cwd });
  } catch {
    return undefined;
  }
  if (out.exitCode !== 0) return undefined;
  return new TextDecoder().decode(out.stdout).trim();
}

/** The URL of the repository's one remote: `origin` when it exists, the sole
 *  configured remote when it has another name, and none when there is no
 *  remote or more than one without `origin`. */
function remoteUrl(cwd: string): string | undefined {
  const origin = gitOut(["remote", "get-url", "origin"], cwd);
  if (origin !== undefined) return origin;
  const remotes = gitOut(["remote"], cwd);
  if (remotes === undefined || remotes === "") return undefined;
  const names = remotes.split("\n");
  if (names.length !== 1) return undefined;
  return gitOut(["remote", "get-url", names[0]!], cwd);
}

/** Strip the credentials from a remote URL (design.md security facts):
 *  `https://user:token@host/path` becomes `https://host/path`. A URL the
 *  parser does not understand — the scp-like `git@host:path`, a plain local
 *  path — goes through unchanged, since it carries no credential part. */
function withoutCredentials(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.username === "" && parsed.password === "") return url;
  return parsed.origin + parsed.pathname + parsed.search + parsed.hash;
}
