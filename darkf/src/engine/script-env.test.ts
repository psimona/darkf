import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKPLANE_TOKEN_ENV } from "../core/backplane-env.ts";
import { EXIT, type WorkflowDef } from "../core/index.ts";
import { run } from "./run.ts";

const root = mkdtempSync(join(tmpdir(), "darkf-script-env-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("a default script cannot read the backplane token from process.env", async () => {
  // The script folder derives from the workflow dir as `<workflowDir>/scripts`
  // (path-model REQ-9); the probe lives there.
  const scripts = join(root, "scripts");
  mkdirSync(scripts, { recursive: true });
  writeFileSync(
    join(scripts, "probe.ts"),
    `export default function probe() {
  return { event: "ok", output: process.env.${BACKPLANE_TOKEN_ENV} ?? "hidden" };
}
`,
  );
  const workflow: WorkflowDef = {
    initial: "Probe",
    states: {
      Probe: { type: "script", file: "probe.ts", on: { ok: EXIT } },
    },
  };
  const saved = process.env[BACKPLANE_TOKEN_ENV];
  process.env[BACKPLANE_TOKEN_ENV] = "script-secret-token";
  try {
    const result = await run({
      workflow,
      cwd: root,
      darkfRoot: root,
      workflowDir: root,
      runId: "script-env-probe",
    });
    if (result.node.phase !== "succeeded") throw new Error("probe run did not succeed");
    expect(result.node.result.output).toBe("hidden");
    expect(process.env[BACKPLANE_TOKEN_ENV]).toBe("script-secret-token");
  } finally {
    if (saved === undefined) delete process.env[BACKPLANE_TOKEN_ENV];
    else process.env[BACKPLANE_TOKEN_ENV] = saved;
  }
});
