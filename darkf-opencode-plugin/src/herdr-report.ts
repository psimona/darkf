import type { PlanView } from "./digest.ts";
import { endLine, type RunLine, runLine } from "./summary.ts";

// The pure rule of docs/specs/_built/herdr-statusline: turn one poll tick's run
// views into the one report herdr's `pane.report_agent` should carry — or
// none. No socket, no environment reads, no side effects: `HerdrReporter`
// (next delivery step) owns those and only asks this rule what to send.
// The state vocabulary is herdr 0.9.5's (CON-1): no `done`, no `unknown`.
// The text is always the band's own line (`runLine`, D-5), so the sidebar
// and the band cannot disagree.

export type { RunLine };

/** The states herdr 0.9.5 accepts in `pane.report_agent` (CON-1). */
export type HerdrState = "idle" | "working" | "blocked";

/** One report: `state` goes to `pane.report_agent`, `text` is the band
 *  line the reporter sends as `display_agent` (D-3, NG-3). */
export interface HerdrReport {
  state: HerdrState;
  text: string;
}

/**
 * The report for this tick, or `null` to send nothing (D-6: the reporter
 * keeps its last sent report on `null`).
 *
 * Live runs (REQ-1, REQ-2, REQ-7): one live run reports its own `RunLine`.
 * Two or more report `N darkf runs active` — `blocked` when any live
 * run's line is blocked, `working` otherwise. A live run always wins over
 * an ended one.
 *
 * End of a run (REQ-8, REQ-9): the ids that were live on the previous
 * tick (`previousRunIds`) and are gone now end the report — `blocked`
 * when an end view carries a crash or a workflow error, or when its
 * journal graded the run `failed` or `crashed` on the `run-end` outcome
 * (a failed exit, or a guard crash: no crash record, no workflow error,
 * `current === null` — the outcome is the only proof of it), else `idle`
 * + the success line (`endLine`: `✓`, the run's whole duration, its title)
 * when the view has no open dispatch. Failure is
 * checked before success: failure beats success. An ended view's
 * `current` is `null` once the run is over — the engine records the last
 * dispatch's terminal before `run-end`, and no state id `[*]` ever exists
 * (DONE/FAILED is a routing sentinel, not a state) — so "no open dispatch
 * left, and none of the failure checks above" is the journal-proven
 * success shape. An empty
 * `previousRunIds` gives none — nothing was ever live since opencode
 * started (REQ-6), or the end state was read on the previous tick
 * already: the reporter passes the last tick's active ids, so the end
 * rule fires exactly once per end.
 */
export function herdrReport(
  views: ReadonlyMap<string, PlanView>,
  activeRunIds: readonly string[],
  previousRunIds: readonly string[],
): HerdrReport | null {
  if (activeRunIds.length === 1) {
    const view = views.get(activeRunIds[0]!);
    if (view === undefined) return null; // bandStatus renders nothing here either
    const line = runLine(view);
    return { state: line.signal, text: line.text };
  }
  if (activeRunIds.length > 1) {
    const blocked = activeRunIds.some((id) => {
      const view = views.get(id);
      return view !== undefined && runLine(view).signal === "blocked";
    });
    return {
      state: blocked ? "blocked" : "working",
      text: `${activeRunIds.length} darkf runs active`,
    };
  }
  if (previousRunIds.length === 0) return null;
  const endedViews = previousRunIds.flatMap((id) => {
    const view = views.get(id);
    return view === undefined ? [] : [view];
  });
  const failed = endedViews.find((v) => v.workflowError !== undefined || v.crash !== undefined);
  if (failed !== undefined) return { state: "blocked", text: runLine(failed).text };
  // A failed exit — the engine routed the run to FAILED — records no crash
  // and no workflow error, and `current` is `null` like any ended run's: the
  // journal's `run-end` outcome (threaded through `JournalDigest` into
  // `PlanView.endOutcome`) is the only proof (REQ-9). A guard crash shows
  // the same shape with outcome `crashed`: its `run-end` body carries the
  // outcome only — no reason kind, so no crash digest forms. The outcome
  // body carries no failure text either, so the text names the outcome.
  const failedExit = endedViews.find(
    (v) => v.endOutcome !== undefined && v.endOutcome !== "succeeded",
  );
  if (failedExit !== undefined) {
    return {
      state: "blocked",
      text: failedExit.endOutcome === "crashed" ? "darkf: crashed" : "darkf: failed exit",
    };
  }
  const finished = endedViews.find((v) => v.current === null);
  if (finished !== undefined) return { state: "idle", text: endLine(finished) };
  // Still an open dispatch in the journal (a killed run mid-visit): the
  // design names no third end state and D-5 forbids inventing band text —
  // send nothing, keep the last report.
  return null;
}
