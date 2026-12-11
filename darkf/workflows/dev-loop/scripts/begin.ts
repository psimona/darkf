import type { DispatchInfo } from "@psimona/darkf/src/core/index.ts";
import { FEATURE } from "../workflow.ts";

// Ported from a sibling project's build-backend create_branch: cut feature/<slug>
// from the current tree. Uncommitted work (the feature under construction)
// rides along on the branch — Finish commits it there before the squash.
// The slug comes from workflow.ts, the one file edited per feature.

function sh(cwd: string, ...args: string[]): [string, number] {
  const proc = Bun.spawnSync(args, { cwd, stdout: "pipe", stderr: "pipe" });
  return [`${proc.stdout?.toString() ?? ""}${proc.stderr?.toString() ?? ""}`, proc.exitCode ?? 1];
}

export default function begin(_handoff: unknown, info: DispatchInfo) {
  // Pre-flight: the tree this run rides on must pass the same gate the
  // loop's Test step enforces. A red tree on master cost the journal run
  // its first Test cycle before the feature even started (unformatted
  // glossary.json committed before dispatch).
  const gate = sh(info.rootDir, "bun", "run", "check");
  if (gate[1] !== 0) {
    return {
      event: "branch_failed",
      output: {
        reason: `pre-flight gate red on the tree before the branch — fix it before dispatching:\n${gate[0].slice(-2000)}`,
      },
    };
  }

  const target = `feature/${FEATURE}`;
  const [, exists] = sh(info.rootDir, "git", "rev-parse", "--verify", target);
  const co =
    exists === 0
      ? sh(info.rootDir, "git", "checkout", target)
      : sh(info.rootDir, "git", "checkout", "-b", target);
  return co[1] === 0
    ? { event: "started", output: { branch: target, reused: exists === 0 } }
    : { event: "branch_failed", output: { reason: co[0] } };
}
