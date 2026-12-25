import { type FSWatcher, readFileSync, statSync, watch } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "@opencode/plugin/tui";
import type { RegistryEntry as RunEntry } from "@psimona/darkf";
import type { WorkflowDef } from "@psimona/darkf/src/core/index.ts";
import { createSignal } from "solid-js";
import { buildPlanView, buildTaskListView, type PlanView, type TaskListView } from "./digest.ts";
import {
  bindingFor,
  ensureBinding,
  forgetUnless,
  type PickerEntry,
  type RunBinding,
  type RunEntryState,
  runEntryStates,
  runTitle,
} from "./locate.ts";

const POLL_MS = 1000;

/** The spinner's pace, independent of the poll: one glyph per `SPIN_MS`
 *  step, full loop in 2.5s. Data refresh stays on `POLL_MS` — animation
 *  speed must not buy double journal parsing (see `spinTick`). */
const SPIN_MS = 250;

// Cached by `workflowDir` for the plugin's lifetime — workflow modules don't
// change at runtime, and re-importing on every poll tick would be wasted
// work. `null` means "tried once, failed" (missing file, bad module shape,
// etc.) so a broken workflowDir isn't retried every tick either; it degrades
// the same way an absent `workflowDir` does (see digest.ts). Shared with the
// workflows tab's catalog (workflows-tab.tsx), whose per-entry `import()`
// this is — one loader, one cache, both consumers.
const workflowCache = new Map<string, WorkflowDef | null>();

/** One run's view, rebuilt from the state's journal text. A journal this
 *  darkf cannot read — an unsupported formatVersion (path-model REQ-12) —
 *  fails the fold and must not lose the run: the design shows the reader
 *  error as the run's failure message, so the view is rebuilt from no
 *  journal text with the error in its `workflowError` slot. */
async function buildView(entry: RunEntry, state: RunEntryState): Promise<PlanView> {
  try {
    return buildPlanView(
      entry.runId,
      await loadWorkflowCached(entry.workflowDir),
      state.journalText,
      runTitle(entry),
    );
  } catch (err) {
    return {
      ...buildPlanView(entry.runId, undefined, "", runTitle(entry)),
      workflowError: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function loadWorkflowCached(
  workflowDir: string | undefined,
): Promise<WorkflowDef | undefined> {
  if (workflowDir === undefined) return undefined;
  const cached = workflowCache.get(workflowDir);
  if (cached !== undefined) return cached ?? undefined;
  try {
    const url = pathToFileURL(resolve(workflowDir, "workflow.ts")).href;
    const mod = (await import(url)) as { workflow?: WorkflowDef };
    workflowCache.set(workflowDir, mod.workflow ?? null);
    return mod.workflow;
  } catch {
    workflowCache.set(workflowDir, null);
    return undefined;
  }
}

function currentSessionID(context: Plugin.Context): string | undefined {
  const route = context.ui.router.current();
  // A plugin route carries no session; only the session route does.
  return route.type === "session" ? route.sessionID : undefined;
}

export interface LiveStore {
  views: () => ReadonlyMap<string, PlanView>;
  taskViews: () => ReadonlyMap<string, TaskListView>;
  /** Every run this project's registry has ever recorded, active-first
   *  then most-recent-first — the picker's full data source, not just
   *  live-and-unbound ones. */
  pickerCandidates: () => PickerEntry[];
  bindingFor: (runId: string) => RunBinding | undefined;
  /** Monotonic poll counter: +1 once per `POLL_MS` interval tick, nothing
   *  else. Data surfaces (the herdr reporter, the tile grid's membership)
   *  read this to move at the poll's pace. */
  tick: () => number;
  /** Monotonic spinner counter: +1 once per `SPIN_MS` interval tick, on its
   *  own timer — deliberately not `tick`. The poll does real work (journal
   *  re-parses, registry scans), so coupling the animation to it would buy
   *  smoothness with doubled parsing (r14's one-timer design); the glyph
   *  advances on this cheap clock instead, while the poll stays at 1s. */
  spinTick: () => number;
  /** The view of the run that most recently left the active set — the
   *  band's end-of-run line (`✓`/`✗`, the frozen duration, the run's
   *  title), kept until another run goes live the way the herdr end rule
   *  keeps its report. Only a run that ended while this plugin watched
   *  lands here: a fresh session over history alone reads `undefined`, so
   *  the band still renders nothing without a run of its own. */
  lastEnded: () => PlanView | undefined;
  /** Clears the retained ended-run line, so the statusline returns to its
   *  idle/hidden state. It never affects a live run. */
  dismissEnded: () => void;
}

export interface LiveStoreHandle {
  store: LiveStore;
  /** Stops the poll/watch loop and closes its file watchers. The setup hook
   *  returns this so the host disposes it on plugin unload. */
  dispose: () => void;
}

/**
 * Starts the one poll/watch loop this plugin runs, and returns its teardown.
 * New runs are bound to the current session but never opened automatically;
 * the statusline reports them.
 */
export function startStore(context: Plugin.Context, directory: () => string): LiveStoreHandle {
  const [views, setViews] = createSignal<ReadonlyMap<string, PlanView>>(new Map());
  const [taskViews, setTaskViews] = createSignal<ReadonlyMap<string, TaskListView>>(new Map());
  const [picker, setPicker] = createSignal<PickerEntry[]>([]);
  // The poll's clock: the counter data surfaces read to move at the poll's
  // pace. `refresh()` also runs from the file watchers — but the counter
  // moves only on the interval, so watcher events don't double-fire them.
  const [tick, setTick] = createSignal(0);
  // The spinner's clock (r14, superseded): its own fast interval, so the
  // glyph steps every `SPIN_MS` without dragging the poll's parse work
  // along, and watcher-triggered `refresh()` calls can't spin it at all.
  const [spinTick, setSpinTick] = createSignal(0);
  // The band's end-of-run line: the view of whichever run left the active
  // set most recently, set exactly once per active→inactive transition
  // (never from history read at startup — `previousLiveIds` starts empty,
  // so nothing counts as "just ended" before it was ever live here).
  const [lastEnded, setLastEnded] = createSignal<PlanView | undefined>(undefined);
  const watchers = new Map<string, FSWatcher>();
  const taskWatchers = new Map<string, FSWatcher>();
  // Past runs' journals never change, and there can be far more of them
  // than live runs — rebuilt only when the file's mtime moves, so a tick
  // costs a `stat` per historical run instead of a re-parse.
  const viewCache = new Map<string, { mtimeMs: number; view: PlanView }>();
  const taskCache = new Map<string, { mtimeMs: number; view: TaskListView }>();

  function mtimeOf(path: string): number {
    try {
      return statSync(path).mtimeMs;
    } catch {
      return -1;
    }
  }

  function ensureWatcher(runId: string, journalPath: string): void {
    if (watchers.has(runId)) return;
    try {
      const watcher = watch(journalPath, { persistent: false }, () => {
        void refresh();
      });
      watchers.set(runId, watcher);
    } catch {
      // Journal file may not exist yet (run just registered, hasn't written
      // its first event) — retried next tick via this same `ensureWatcher`
      // call until it succeeds; the interval fallback below still converges
      // in the meantime.
    }
  }

  // Same pattern as the journal watcher, one file over: tasks.json may not
  // exist yet (the run hasn't written its plan) — retried next tick until
  // the watch takes, with the 1s poll covering the gap.
  function ensureTaskWatcher(runId: string, taskListPath: string): void {
    if (taskWatchers.has(runId)) return;
    try {
      const watcher = watch(taskListPath, { persistent: false }, () => {
        void refresh();
      });
      taskWatchers.set(runId, watcher);
    } catch {
      // retried next tick, same as the journal watcher
    }
  }

  function dropStaleWatchers(liveIds: ReadonlySet<string>): void {
    for (const [runId, watcher] of watchers) {
      if (liveIds.has(runId)) continue;
      watcher.close();
      watchers.delete(runId);
    }
    for (const [runId, watcher] of taskWatchers) {
      if (liveIds.has(runId)) continue;
      watcher.close();
      taskWatchers.delete(runId);
    }
  }

  /** `undefined` = tasks.json absent (the tasks tab hides) — distinct from
   *  `""`-ish contents, which count as invalid instead. */
  function readTaskListText(taskListPath: string): string | undefined {
    try {
      return readFileSync(taskListPath, "utf8");
    } catch {
      return undefined;
    }
  }

  // The live run ids of the previous refresh — the baseline the active→
  // inactive transition (`lastEnded`) is measured against. Watcher-driven
  // refreshes between ticks update it too, so a run that ends mid-interval
  // is never missed and never counted twice.
  let previousLiveIds: ReadonlySet<string> = new Set();

  async function refresh(): Promise<void> {
    const states = runEntryStates(directory());
    const entries = states.filter((s) => s.active).map((s) => s.entry);
    const liveIds = new Set(entries.map((e) => e.runId));
    forgetUnless(liveIds);

    const sessionID = currentSessionID(context);
    for (const entry of entries) {
      ensureBinding(entry, sessionID);
    }

    const next = new Map<string, PlanView>();
    const nextTasks = new Map<string, TaskListView>();
    for (const state of states) {
      const entry = state.entry;
      // Live runs rebuild every tick (their journal is moving); past runs
      // take the memo unless the journal mtime moved, which for a finished
      // run it never does.
      const journalMtime = mtimeOf(state.journalPath);
      const cachedView = viewCache.get(entry.runId);
      const view =
        state.active || cachedView === undefined || cachedView.mtimeMs !== journalMtime
          ? await buildView(entry, state)
          : cachedView.view;
      viewCache.set(entry.runId, { mtimeMs: journalMtime, view });
      next.set(entry.runId, view);

      const tasksMtime = mtimeOf(state.taskListPath);
      const cachedTasks = taskCache.get(entry.runId);
      const taskView =
        state.active || cachedTasks === undefined || cachedTasks.mtimeMs !== tasksMtime
          ? buildTaskListView(entry.runId, readTaskListText(state.taskListPath))
          : cachedTasks.view;
      taskCache.set(entry.runId, { mtimeMs: tasksMtime, view: taskView });
      nextTasks.set(entry.runId, taskView);

      if (state.active) {
        ensureWatcher(entry.runId, state.journalPath);
        ensureTaskWatcher(entry.runId, state.taskListPath);
      }
    }

    setViews(next);
    setTaskViews(nextTasks);
    setPicker(states.map(({ entry, active }) => ({ entry, active })));
    // A run the previous refresh saw live and this one doesn't has ended:
    // its final view (always present — `next` covers every registered run,
    // live or past) becomes the band's end line. Several runs can leave the
    // active set in one gap (a batch finishing together): the latest end
    // wins, by the registry's own timestamps.
    const justEnded = states
      .filter(
        (s) =>
          previousLiveIds.has(s.entry.runId) &&
          !liveIds.has(s.entry.runId) &&
          next.has(s.entry.runId),
      )
      .sort(
        (a, b) =>
          (a.entry.finishedAt ?? a.entry.startedAt) - (b.entry.finishedAt ?? b.entry.startedAt),
      );
    const latest = justEnded.at(-1);
    if (latest !== undefined) setLastEnded(next.get(latest.entry.runId));
    previousLiveIds = liveIds;
    dropStaleWatchers(liveIds);
  }

  void refresh();
  const pollInterval = setInterval(() => {
    setTick((t) => t + 1);
    void refresh();
  }, POLL_MS);
  // The animation timer owns no data work — a signal bump and nothing else.
  const spinInterval = setInterval(() => setSpinTick((t) => t + 1), SPIN_MS);
  const dispose = (): void => {
    clearInterval(pollInterval);
    clearInterval(spinInterval);
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    for (const watcher of taskWatchers.values()) watcher.close();
    taskWatchers.clear();
  };

  const dismissEnded = (): void => {
    // A running run is not dismissable; the retained end line is only
    // something the user can clear when nothing is live.
    if (picker().some((candidate) => candidate.active)) return;
    setLastEnded(undefined);
  };

  return {
    store: {
      views,
      taskViews,
      pickerCandidates: picker,
      bindingFor,
      tick,
      spinTick,
      lastEnded,
      dismissEnded,
    },
    dispose,
  };
}
