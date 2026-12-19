import { describe, expect, test } from "bun:test";
import { selectCurrentRunId } from "./current-run.tsx";
import type { PlanView } from "./digest.ts";
import type { PickerEntry, RunBinding } from "./locate.ts";
import type { LiveStore } from "./store.ts";

function storeWith(options: {
  picker?: PickerEntry[];
  bindings?: RunBinding[];
  lastEnded?: PlanView;
}): LiveStore {
  const views = new Map<string, PlanView>();
  for (const candidate of options.picker ?? []) {
    views.set(candidate.entry.runId, { runId: candidate.entry.runId } as PlanView);
  }
  if (options.lastEnded !== undefined) views.set(options.lastEnded.runId, options.lastEnded);
  const bindings = new Map((options.bindings ?? []).map((binding) => [binding.runId, binding]));
  return {
    views: () => views,
    taskViews: () => new Map(),
    pickerCandidates: () => options.picker ?? [],
    bindingFor: (runId: string) => bindings.get(runId),
    tick: () => 0,
    spinTick: () => 0,
    lastEnded: () => options.lastEnded,
    dismissEnded: () => {},
  };
}

function pick(runId: string, startedAt: number, active: boolean): PickerEntry {
  return {
    entry: {
      runId,
      startedAt,
      pid: 0,
      rootDir: "/p",
      schemaVersion: 1,
      status: "running",
    } as PickerEntry["entry"],
    active,
  };
}

describe("selectCurrentRunId", () => {
  test("an active run bound to the panel session wins over a newer active run", () => {
    const store = storeWith({
      picker: [pick("newer", 20, true), pick("bound", 10, true)],
      bindings: [{ runId: "bound", rootDir: "/p", supervisorSessionID: "ses-1" }],
    });
    expect(selectCurrentRunId(store, "ses-1")).toBe("bound");
  });

  test("the requested live run wins when it is active", () => {
    const store = storeWith({
      picker: [pick("newer", 20, true), pick("requested", 10, true)],
    });
    expect(selectCurrentRunId(store, "ses-1", "requested")).toBe("requested");
  });

  test("with nothing active, the retained ended run is shown until dismissed", () => {
    const ended = { runId: "ended" } as PlanView;
    expect(selectCurrentRunId(storeWith({ lastEnded: ended }), "ses-1")).toBe("ended");
    expect(selectCurrentRunId(storeWith({}), "ses-1")).toBeUndefined();
  });
});
