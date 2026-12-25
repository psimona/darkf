import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type DispatchInfo,
  type NodeResult,
  parseTaskList,
  runDir,
} from "@psimona/darkf/src/core/index.ts";

// The engine that launched a run may lag the tree this workflow rides on: a
// pre-path-model engine fills `storageRoot` instead of `runDir`. Derive the
// run folder either way, through the path module's public `runDir` — never a
// hand-built `.darkf` join.
function runDirOf(info: DispatchInfo): string {
  return (
    info.runDir ?? runDir((info as unknown as { storageRoot: string }).storageRoot, info.runId)
  );
}

// Plan (agent) distills the spec into a candidate TaskList and hands it on
// as its own output — judgment work, free-form prose in, structured JSON
// out, not something a deterministic script could do. Persisting it to the
// canonical .darkf/run/<runId>/tasks.json path (docs/specs/_built/task-list-json/spec.md,
// Decisions: Colocation) needs info.runDir — only a script
// gets those; a static agent prompt can't interpolate a per-dispatch runId.
// Validating once here with parseTaskList means every downstream node
// (Implement, Fix, Review) trusts the file on disk instead of re-checking
// Plan's own judgment call.
export default async function validatePlan(
  handoff: NodeResult,
  info: DispatchInfo,
): Promise<NodeResult> {
  const parsed = parseTaskList(handoff.output);
  if ("error" in parsed) {
    return { event: "invalid", output: { error: parsed.error } };
  }
  const dir = runDirOf(info);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "tasks.json"), JSON.stringify(parsed, null, 2));
  return { event: "valid", output: parsed };
}
