import { statusGlyph, statusLabel, statusTone } from "./insights.ts";
import { spinnerFrame } from "./spinner.ts";
import type { LiveStore } from "./store.ts";

// The status band's one structured fact (see band.tsx for the slot). Same
// vocabulary `darkf status`/`darkf monitor` already use and insights.ts's
// statusLabel carries — one way to say "what state is this run in," not a
// second one invented for the band. The `darkf:` prefix is gone: the band
// sits inside darkf's own host, and the six cells it cost bought no
// information. The glyph leads instead — one fixed-width cell naming the
// state — and the state word comes first, ahead of the numbers: what the
// run is doing outranks how long it has been doing it. Active runs come
// from `pickerCandidates`' classification, never from `views()` — since
// picker-all-runs that map holds every run ever recorded, and the band must
// not count finished ones (or bury the one live run's real status under a
// count). Plain module, not `band.tsx`: unit-testable without loading the
// TUI JSX runtime.

export interface BandStatus {
  /** One fixed-width glyph cell: the insights.ts status mark, with the live
   *  `●` swapped for the animated spinner frame — the band is the one
   *  surface that animates, and it animates off the store's own poll tick,
   *  so no second timer exists. */
  glyph: string;
  /** The color fact for glyph and state word (insights.ts's shared tone). */
  tone: ReturnType<typeof statusTone>;
  /** The state word: the node the run is in, or the verdict/problem word. */
  state: string;
  /** The detail fields after the state — elapsed time, task progress —
   *  joined into one `·`-separated string. Empty when there are none. */
  details: string;
}

export function bandStatus(store: LiveStore): BandStatus | undefined {
  const activeIds = store
    .pickerCandidates()
    .filter((c) => c.active)
    .map((c) => c.entry.runId);
  if (activeIds.length === 0) return undefined;

  if (activeIds.length > 1) {
    return {
      glyph: spinnerFrame(store.tick()),
      tone: "accent",
      state: `${activeIds.length} runs`,
      details: "",
    };
  }

  const runId = activeIds[0]!;
  const view = store.views().get(runId);
  if (view === undefined) return undefined;

  // The glyph and tone come from the shared vocabulary; only the live `●`
  // animates. Problems ride the same mapping — `✗` in the error tone —
  // whether the run is stuck, broken, or crashed.
  const glyph = statusGlyph(view);
  const animated = glyph === "●" ? spinnerFrame(store.tick()) : glyph;
  if (glyph !== "●") {
    return {
      glyph: animated,
      tone: statusTone(view),
      state: statusLabel(view),
      details: problemDetails(view),
    };
  }

  // Live and healthy: the state word is the node the run is in — the coarse
  // "running" says nothing the spinning glyph doesn't already say, and the
  // node is the fact a person watching a run wants first. The details are
  // elapsed time and task progress, most-to-least urgent. The `!` is sound:
  // `●` is exactly the glyph for a run with an open node.
  const { state, startedAt } = view.current!;
  const taskView = store.taskViews().get(runId);
  const progress = taskView?.state === "valid" ? `${taskView.done}/${taskView.total}` : undefined;
  const elapsed =
    startedAt !== undefined ? `${Math.round((Date.now() - startedAt) / 1000)}s` : undefined;
  const fields = [elapsed, progress].filter((field): field is string => field !== undefined);
  return { glyph: animated, tone: "accent", state, details: fields.join(" · ") };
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
