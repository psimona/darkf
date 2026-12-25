import { type DispatchInfo, runDir } from "@psimona/darkf/src/core/index.ts";

// Ported from a sibling project's build-backend create_branch: cut feature/<slug>
// from the current tree. Uncommitted work (the feature under construction)
// rides along on the branch — Finish commits it there before the squash.
// The slug comes from the run's start message (the journal's workflow-start
// record): its text before the first ":" must be the feature's spec folder
// name under docs/specs/. The branch then carries the slug for every later
// node — no per-feature file edit anywhere.

// The engine that launched a run may lag the tree this workflow rides on: a
// pre-path-model engine fills `storageRoot` instead of `runDir`. Derive the
// run folder either way, through the path module's public `runDir` — never a
// hand-built `.darkf` join.
function runDirOf(info: DispatchInfo): string {
  return (
    info.runDir ?? runDir((info as unknown as { storageRoot: string }).storageRoot, info.runId)
  );
}

function sh(cwd: string, ...args: string[]): [string, number] {
  const proc = Bun.spawnSync(args, { cwd, stdout: "pipe", stderr: "pipe" });
  return [`${proc.stdout?.toString() ?? ""}${proc.stderr?.toString() ?? ""}`, proc.exitCode ?? 1];
}

// The run's start message names the feature: "slug: free-form description".
// The engine records it verbatim in the journal's first line (the
// workflow-start record), so this reads the slug back from disk instead of
// a compile-time constant.
function featureSlug(cwd: string, runDir: string): { slug?: string; reason?: string } {
  const [out, rc] = sh(runDir, "head", "-1", "record/journal.jsonl");
  if (rc !== 0) {
    return {
      reason: `cannot read the run journal ${runDir}/record/journal.jsonl: ${out.slice(-500)}`,
    };
  }
  let message = "";
  try {
    const record = JSON.parse(out);
    const body = record?.body;
    message = typeof body?.message === "string" ? body.message : "";
  } catch {
    return { reason: "cannot parse the run journal's workflow-start record" };
  }
  const slug = (message.split(":")[0] ?? "").trim();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    return {
      reason: `the start message must name the feature slug before any ":" (e.g. "herdr-statusline: what the run does"); got "${message.slice(0, 80)}"`,
    };
  }
  const [, specRc] = sh(cwd, "test", "-d", `docs/specs/${slug}`);
  if (specRc !== 0) {
    return {
      reason: `no spec folder docs/specs/${slug}/ — the start message must name an existing spec folder`,
    };
  }
  return { slug };
}

export default function begin(_handoff: unknown, info: DispatchInfo) {
  const { slug, reason } = featureSlug(info.cwd, runDirOf(info));
  if (!slug) {
    return { event: "branch_failed", output: { reason } };
  }

  // Bootstrap and self-heal before the gate. A fresh linked worktree has
  // no node_modules, and the gate dies on bun-types before it says why
  // (run 6f1a11c6). Formatting churn on committed files turns the lint
  // gate red (run 6a95875f, unformatted concepts.json). Install when the
  // folder is missing, apply biome's safe fixes, and let the healed files
  // ride the branch — Finish commits them — so the gate judges the healed
  // tree instead of refusing it.
  const [, nm] = sh(info.cwd, "test", "-d", "node_modules");
  if (nm !== 0) {
    const install = sh(info.cwd, "bun", "install");
    if (install[1] !== 0) {
      return {
        event: "branch_failed",
        output: { reason: `bun install failed:\n${install[0].slice(-2000)}` },
      };
    }
  }
  sh(info.cwd, "bunx", "biome", "check", "--write", ".");

  // Pre-flight: the tree this run rides on must pass the same gate the
  // loop's Test step enforces. A red tree on master cost the journal run
  // its first Test cycle before the feature even started (unformatted
  // glossary.json committed before dispatch).
  const gate = sh(info.cwd, "bun", "run", "check");
  if (gate[1] !== 0) {
    return {
      event: "branch_failed",
      output: {
        reason: `pre-flight gate red on the tree before the branch — fix it before dispatching:\n${gate[0].slice(-2000)}`,
      },
    };
  }

  const target = `feature/${slug}`;
  const [, exists] = sh(info.cwd, "git", "rev-parse", "--verify", target);
  const co =
    exists === 0
      ? sh(info.cwd, "git", "checkout", target)
      : sh(info.cwd, "git", "checkout", "-b", target);
  return co[1] === 0
    ? { event: "started", output: { branch: target, reused: exists === 0 } }
    : { event: "branch_failed", output: { reason: co[0] } };
}
