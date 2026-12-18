import { EXIT } from "@psimona/darkf/src/core/index.ts";
import type { PlanView } from "./digest.ts";
import { elapsedFor, planStage, statusGlyph, statusLabel, statusTone } from "./insights.ts";
import { spinnerFrame } from "./spinner.ts";
import type { LiveStore } from "./store.ts";

// The status band's one structured fact (see band.tsx for the slot). Same
// vocabulary `darkf status`/`darkf monitor` already use and insights.ts's
// statusLabel carries — one way to say "what state is this run in," not a
// second one invented for the band. The `darkf:` prefix is gone: the band
// sits inside darkf's own host, and the six cells it cost bought no
// information. The glyph leads instead — one fixed-width cell naming the
// state — and the fields follow in display order. Active runs come from
// `pickerCandidates`' classification, never from `views()` — since
// picker-all-runs that map holds every run ever recorded, and the band must
// not count finished ones (or bury the one live run's real status under a
// count). Plain module, not `band.tsx`: unit-testable without loading the
// TUI JSX runtime.

export interface BandStatus {
  /** One fixed-width glyph cell: the insights.ts status mark, with the live
   *  `●` swapped for the animated spinner frame — the band is the one
   *  surface that animates, and it animates off the store's own spinner
   *  clock (`spinTick`, 500ms steps) — data still moves at the poll's pace. */
  glyph: string;
  /** The color fact for glyph (insights.ts's shared tone). */
  tone: ReturnType<typeof statusTone>;
  /** The line's fields after the glyph, in display order, joined with `·`
   *  by the band. A problem or a finished run names its word first, its
   *  reason second. A live run runs timer, plan step counts, plan step
   *  title, then the workflow node — the plan speaks only while a task is
   *  in-progress, so before the first step starts (and after the last
   *  finishes) the line is timer then node. */
  fields: readonly string[];
}

export function bandStatus(store: LiveStore): BandStatus | undefined {
  const activeIds = store
    .pickerCandidates()
    .filter((c) => c.active)
    .map((c) => c.entry.runId);
  if (activeIds.length === 0) return undefined;

  if (activeIds.length > 1) {
    return {
      glyph: spinnerFrame(store.spinTick()),
      tone: "accent",
      fields: [`${activeIds.length} runs`],
    };
  }

  const runId = activeIds[0]!;
  const view = store.views().get(runId);
  if (view === undefined) return undefined;

  // The glyph and tone come from the shared vocabulary; only the live `●`
  // animates. Problems ride the same mapping — `✗` in the error tone —
  // whether the run is stuck, broken, or crashed.
  const glyph = statusGlyph(view);
  const animated = glyph === "●" ? spinnerFrame(store.spinTick()) : glyph;
  if (glyph !== "●") {
    const state = statusLabel(view);
    const details = problemDetails(view);
    return {
      glyph: animated,
      tone: statusTone(view),
      fields: details === "" ? [state] : [state, details],
    };
  }

  // Live and healthy. Display order: run timer (the run's total, never the
  // current node's dwell — elapsedFor's rule), plan step counts, plan step
  // title, workflow node last — the plan is what the run is executing, the
  // node is the mechanism underneath it. The plan speaks only while a task
  // is in-progress (`planStage` is undefined otherwise), and the counts
  // ride the same gate: a written-but-untouched plan contributes nothing.
  // The `!` is sound: `●` is exactly the glyph for a run with an open node.
  const { state } = view.current!;
  const taskView = store.taskViews().get(runId);
  const stage = planStage(taskView);
  const progress =
    stage !== undefined && taskView?.state === "valid"
      ? `${taskView.done}/${taskView.total}`
      : undefined;
  const elapsed = elapsedFor(view);
  const fields = [elapsed, progress, stage, state].filter(
    (field): field is string => field !== undefined,
  );
  return { glyph: animated, tone: "accent", fields };
}

/** The one detail a problem or a finished run carries: the reason, in the
 *  wording the band has always used. Nothing more — the detail view owns
 *  the full breakdown; the band names the fact and stops. */
function problemDetails(view: PlanProblemSource): string {
  if (view.workflowError !== undefined) return view.workflowError;
  if (view.stall !== null && view.stall !== undefined) return view.stall;
  if (view.crash !== undefined)
    return `${JSON.stringify(view.crash.reason)} (attempt ${view.crash.attempt})`;
  return "";
}

/** The plan-view facts a non-running band status can name, structurally —
 *  the test fixtures build partial views, so the helper takes only what it
 *  reads instead of the whole `PlanView`. */
interface PlanProblemSource {
  workflowError?: string;
  stall: string | null;
  crash?: { reason: unknown; attempt: number };
}

// The herdr-facing line of one run plus the signal herdr maps it to:
// `blocked` when the view has a stall, a crash or a workflow error,
// `working` in all other cases (docs/specs/_built/herdr-statusline/design.md,
// RunLine). Unlike the band line this keeps the `darkf:` prefix — the
// sidebar sits outside darkf's own host, where the prefix names the source.
export type RunLine = { signal: "working" | "blocked"; text: string };

export function runLine(view: PlanView): RunLine {
  if (view.workflowError) {
    return { signal: "blocked", text: `darkf: workflow definition error — ${view.workflowError}` };
  }
  if (view.stall) return { signal: "blocked", text: `darkf: ${view.stall}` };
  if (view.crash) {
    return {
      signal: "blocked",
      text: `darkf: crashed — ${JSON.stringify(view.crash.reason)} (attempt ${view.crash.attempt})`,
    };
  }
  if (view.current === null) return { signal: "working", text: "darkf: starting…" };
  if (view.current.state === EXIT) return { signal: "working", text: "darkf: finished" };
  const { state, phase } = view.current;
  const elapsed = elapsedFor(view);
  return {
    signal: "working",
    text: `darkf: ${state} (${phase}${elapsed !== undefined ? `, ${elapsed}` : ""})`,
  };
}
