import { DONE } from "@psimona/darkf/src/core/index.ts";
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
// count). When nothing is live, the run that most recently ended while the
// plugin watched keeps the line (the store's `lastEnded`) — its verdict,
// the whole duration, its title — until another run goes live. Plain
// module, not `band.tsx`: unit-testable without loading the TUI JSX runtime.

export interface BandStatus {
  /** One fixed-width glyph cell: the insights.ts status mark, with the live
   *  `●` swapped for the animated spinner frame — the band is the one
   *  surface that animates, and it animates off the store's own spinner
   *  clock (`spinTick`, 250ms steps) — data still moves at the poll's pace. */
  glyph: string;
  /** The color fact for glyph (insights.ts's shared tone). */
  tone: ReturnType<typeof statusTone>;
  /** The line's fields after the glyph, in display order, joined with `·`
   *  by the band. A problem names its word first, its reason second. A
   *  finished run names the frozen duration, then the run's title. A live
   *  run runs timer, plan step counts, plan step title, then the workflow
   *  node — the plan speaks only while a task is in-progress, so before the
   *  first step starts (and after the last finishes) the line is timer then
   *  node. */
  fields: readonly string[];
  /** Set when the line is the retained end line (`lastEnded`) and the run is
   *  in a final state, so the band can offer a manual dismiss control. Live
   *  lines and lines still showing a running state are never dismissable. */
  dismissable?: true;
}

/** Whether a run reached a final state: a recorded end, an DONE marker, a
 *  graded end outcome, or a terminal problem. A live or merely stalled run
 *  is not dismissable. */
function isFinalStatus(view: PlanView): boolean {
  return (
    view.hasEnd ||
    (view.hasBegin && view.current === null) ||
    view.current?.state === DONE ||
    view.endOutcome !== undefined ||
    view.crash !== undefined ||
    view.workflowError !== undefined
  );
}

export function bandStatus(store: LiveStore): BandStatus | undefined {
  const activeIds = store
    .pickerCandidates()
    .filter((c) => c.active)
    .map((c) => c.entry.runId);
  if (activeIds.length === 0) {
    // Nothing is live: the run that most recently ended while this plugin
    // watched keeps the line — its verdict, the frozen duration, its title
    // — until another run goes live (the herdr end rule's persistence).
    // A fresh session over history alone has no such run and renders
    // nothing, exactly as before.
    const ended = store.lastEnded();
    if (ended === undefined) return undefined;
    const status = nonLiveStatus(ended);
    return isFinalStatus(ended) ? { ...status, dismissable: true } : status;
  }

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
  if (glyph !== "●") return nonLiveStatus(view);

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
  return { glyph: spinnerFrame(store.spinTick()), tone: "accent", fields };
}

/** Every non-live status the band can carry — `✓` ended, `✗` problem, `○`
 *  not running — as one function, so the run that is still classified
 *  active at its DONE window and the run the store kept after its end
 *  (`lastEnded`) render identically. */
function nonLiveStatus(view: PlanView): BandStatus {
  const glyph = statusGlyph(view);
  const state = statusLabel(view);
  if (glyph === "✓" || state === "ended") {
    // The journal's own `run-end` outcome grades the verdict, the same
    // words the herdr end rule sends (herdr-report.ts): a succeeded end
    // (or the mid-write DONE window, where no outcome exists yet) shows
    // the facts — frozen duration, then the run's title; a graded failure
    // names the outcome after the facts, in the error tone. An ended run
    // whose journal has no readable `run-end` still gets the success
    // verdict instead of the bare "ended" word.
    const facts = endFacts(view);
    if (view.endOutcome === "failed" || view.endOutcome === "crashed") {
      return {
        glyph: "✗",
        tone: "error",
        fields: [...facts, view.endOutcome === "crashed" ? "crashed" : "failed exit"],
      };
    }
    return {
      glyph: "✓",
      tone: statusTone(view),
      fields: facts.length > 0 ? facts : [state],
    };
  }
  const details = problemDetails(view);
  return { glyph, tone: statusTone(view), fields: details === "" ? [state] : [state, details] };
}

/** The facts an ended run's line carries, in display order: the journal's
 *  frozen span (`elapsedFor`'s ended rule — the run's whole duration), then
 *  the run's display title. Empty when the view has neither — a hand-built
 *  fixture, or a journal with no readable records; callers degrade to the
 *  bare verdict word then. */
function endFacts(view: PlanView): string[] {
  const facts = [elapsedFor(view), view.title];
  return facts.filter((fact): fact is string => fact !== undefined);
}

/** The one detail a problem carries: the reason, in the wording the band
 *  has always used. Nothing more — the detail view owns the full
 *  breakdown; the band names the fact and stops. */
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
  if (view.current.state === DONE) return { signal: "working", text: endLine(view) };
  const { state, phase } = view.current;
  const elapsed = elapsedFor(view);
  return {
    signal: "working",
    text: `darkf: ${state} (${phase}${elapsed !== undefined ? `, ${elapsed}` : ""})`,
  };
}

/** The herdr-facing line of a finished run — the band's ✓ line in words:
 *  the checkmark verdict, the run's frozen duration, then its title. The
 *  reporter's end rule sends exactly this on success (herdr-report.ts), so
 *  sidebar and band cannot disagree (D-5). `darkf: finished` — the verdict
 *  word this line has always carried — stands in when the view has neither
 *  duration nor title to name. */
export function endLine(view: PlanView): string {
  const facts = endFacts(view);
  return facts.length > 0 ? `darkf: ✓ ${facts.join(" · ")}` : "darkf: finished";
}
