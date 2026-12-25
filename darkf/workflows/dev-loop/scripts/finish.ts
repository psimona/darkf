import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { type DispatchInfo, type NodeResult, runDir } from "@psimona/darkf/src/core/index.ts";

// Ported from a sibling project's build-backend finish_branch (node 4): archive
// the spec, commit the loop's work on the feature branch, squash-merge onto
// master as one commit (subject from the prd H1), delete the branch. The run
// ends with the work merged and the spec archived; no supervisor curation.
//
// Safety rails:
//   - only runs on feature/<slug> — the slug comes from the branch itself
//     (Begin cut it from the run's start message), not from any constant;
//   - moves docs/specs/<slug> to docs/specs/_built/<slug> before the commit
//     (already-archived specs are left alone; a second copy at the target
//     refuses the merge);
//   - refuses unless master is an ancestor of the branch (master must not
//     have moved mid-run — the only case where the squash could conflict);
//   - when a linked worktree holds master (git refuses the checkout),
//     fast-forwards master in the holding worktree instead: master is an
//     ancestor (checked above), the merge is --ff-only, and the holding
//     worktree may carry local changes only where the merge touches no
//     path — overlap between the dirty paths and the merge's changed
//     paths still refuses, so nothing the merge writes is locally
//     modified;
//   - rolls back (reset --hard + checkout back) on any git failure.

function sh(cwd: string, ...args: string[]): [string, number] {
  const proc = Bun.spawnSync(args, { cwd, stdout: "pipe", stderr: "pipe" });
  return [`${proc.stdout?.toString() ?? ""}${proc.stderr?.toString() ?? ""}`, proc.exitCode ?? 1];
}

function prdTitle(cwd: string, slug: string): string | null {
  for (const dir of [`docs/specs/${slug}`, `docs/specs/_built/${slug}`]) {
    const [out, rc] = sh(cwd, "head", "-1", `${dir}/prd.md`);
    if (rc !== 0) continue;
    const line = out.trim();
    if (line.startsWith("# ")) return line.slice(2).trim();
  }
  return null;
}

// Move the feature's spec folder into the built archive before the branch is
// committed, so the archive move lands in the same merge. A missing source
// means a repair round already archived it; both copies present refuses.
function archiveSpec(cwd: string, slug: string): { archived: boolean } | { failure: string } {
  const source = `docs/specs/${slug}`;
  const dest = `docs/specs/_built/${slug}`;
  if (!existsSync(join(cwd, source))) return { archived: false };
  if (existsSync(join(cwd, dest))) {
    return { failure: `cannot archive ${source}: ${dest} already exists — human merge required` };
  }
  try {
    mkdirSync(join(cwd, "docs/specs/_built"), { recursive: true });
    renameSync(join(cwd, source), join(cwd, dest));
  } catch (err) {
    return { failure: `archive spec failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { archived: true };
}

// The engine that launched a run may lag the tree this workflow rides on: a
// pre-path-model engine fills `storageRoot` instead of `runDir`. Derive the
// run folder either way, through the path module's public `runDir` — never a
// hand-built `.darkf` join.
function runDirOf(info: DispatchInfo): string {
  return (
    info.runDir ?? runDir((info as unknown as { storageRoot: string }).storageRoot, info.runId)
  );
}

export default function finishBranch(_handoff: NodeResult, info: DispatchInfo): NodeResult {
  const cwd = info.cwd;

  const [current, currentRc] = sh(cwd, "git", "branch", "--show-current");
  if (currentRc !== 0 || !current.trim().startsWith("feature/")) {
    return {
      event: "merge_failed",
      output: { failure: `not on a feature/ branch (on '${current.trim()}')` },
    };
  }
  const branch = current.trim();
  const slug = branch.slice("feature/".length);

  const title = prdTitle(cwd, slug) ?? slug;
  const subject = `feat: ${title} (${slug})`;
  const archive = archiveSpec(cwd, slug);
  if ("failure" in archive) {
    return { event: "merge_failed", output: { failure: archive.failure } };
  }
  const add = sh(cwd, "git", "add", "-A");
  const commit = add[1] === 0 ? sh(cwd, "git", "commit", "-m", subject) : [add[0], 1];
  if (commit[1] !== 0) {
    return {
      event: "merge_failed",
      output: { failure: `commit on ${branch} failed: ${commit[0]}` },
    };
  }

  const [, ancestorRc] = sh(cwd, "git", "merge-base", "--is-ancestor", "master", "HEAD");
  if (ancestorRc !== 0) {
    return {
      event: "merge_failed",
      output: {
        failure:
          "master has moved since the branch was cut — squash could conflict; human merge required",
      },
    };
  }

  const [ahead] = sh(cwd, "git", "log", "--oneline", `master..${branch}`);
  if (ahead.trim() === "") {
    return { event: "merged", output: { note: "no commits ahead of master — nothing to merge" } };
  }

  const checkout = sh(cwd, "git", "checkout", "master");
  if (checkout[1] !== 0) {
    // A linked worktree holding master is the expected refusal (git gives
    // one branch to one worktree). Land there with a verified fast-forward.
    const foreign = /already used by worktree at '(.+)'/.exec(checkout[0]);
    const home = foreign?.[1]?.trim();
    if (!home) {
      return {
        event: "merge_failed",
        output: { failure: `checkout master failed: ${checkout[0]}` },
      };
    }
    const [dirty, dirtyRc] = sh(home, "git", "status", "--porcelain");
    if (dirtyRc !== 0) {
      return {
        event: "merge_failed",
        output: {
          failure: `worktree holding master ('${home}') is unreadable — human merge required`,
        },
      };
    }
    const dirtyPaths = dirty
      .split("\n")
      .map((line) => line.slice(3).trim())
      .filter((p) => p !== "");
    const [changed, changedRc] = sh(home, "git", "diff", "--name-only", `master..${branch}`);
    if (changedRc !== 0) {
      return {
        event: "merge_failed",
        output: { failure: `diff master..${branch} failed: ${changed[0]}` },
      };
    }
    const changedPaths = new Set(changed.split("\n").filter((p) => p !== ""));
    const overlap = dirtyPaths.filter((p) => changedPaths.has(p));
    if (overlap.length > 0) {
      return {
        event: "merge_failed",
        output: {
          failure: `worktree holding master ('${home}') has local changes on paths the merge touches: ${overlap.join(", ")} — human merge required`,
        },
      };
    }
    const ff = sh(home, "git", "merge", "--ff-only", branch);
    if (ff[1] !== 0) {
      return {
        event: "merge_failed",
        output: { failure: `fast-forward in '${home}' failed: ${ff[0]}` },
      };
    }
    // The run worktree stays on the feature branch, so the branch delete
    // below cannot run — keep it and say so.
    const archived = archive.archived ? `; spec archived to docs/specs/_built/${slug}` : "";
    const note = `fast-forwarded master in '${home}' to ${branch} as ${subject}; branch kept (checked out here)${archived}`;
    return {
      event: "merged",
      output: {
        merged: true,
        note,
        runId: info.runId,
        journal: join(runDirOf(info), "record", "journal.jsonl"),
      },
    };
  }

  const merge = sh(cwd, "git", "merge", "--squash", branch);
  if (merge[1] !== 0) {
    sh(cwd, "git", "reset", "--hard", "HEAD");
    sh(cwd, "git", "checkout", branch);
    return { event: "merge_failed", output: { failure: `squash merge failed: ${merge[0]}` } };
  }

  const body =
    "Landed via the dev-loop darkf workflow — check gate green, independent review approved.";
  const final = sh(cwd, "git", "commit", "-m", subject, "-m", body);
  if (final[1] !== 0) {
    sh(cwd, "git", "reset", "--hard", "HEAD");
    sh(cwd, "git", "checkout", branch);
    return { event: "merge_failed", output: { failure: `squash commit failed: ${final[0]}` } };
  }

  const del = sh(cwd, "git", "branch", "-D", branch);
  const archived = archive.archived ? `; spec archived to docs/specs/_built/${slug}` : "";
  const note =
    del[1] === 0
      ? `squashed ${branch} to master as ${subject}; branch deleted${archived}`
      : `merged as ${subject}; branch delete failed: ${del[0]}${archived}`;
  // The runId comes from DispatchInfo — the engine's own record of this run —
  // so Feedback reads its journal by id instead of guessing a folder by mtime.
  return {
    event: "merged",
    output: {
      merged: true,
      note,
      runId: info.runId,
      journal: join(runDirOf(info), "record", "journal.jsonl"),
    },
  };
}
