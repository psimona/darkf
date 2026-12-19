import { createEffect, createRoot, untrack } from "solid-js";
import { type HerdrReport, herdrReport } from "./herdr-report.ts";
import { herdrSocketWrite } from "./herdr-socket.ts";
import type { LiveStore } from "./store.ts";

// The reactive side of docs/specs/_built/herdr-statusline: turns the poll loop's
// ticks into herdr writes. The pure rule lives in herdr-report.ts and the
// transport in herdr-socket.ts; this module owns only the timing and the
// between-tick state the design names (design.md, "Storage"): the last
// sent report, the previous tick's active run ids, and whether a state was
// ever written.
//
// The three herdr variables are read once, at start (REQ-4): if one is
// missing the reporter never subscribes and never sends — not even at
// unload, since nothing was ever written (REQ-3, REQ-6). Every send rides
// the fire-and-forget socket write, so a dead or slow herdr can neither
// surface an error nor slow the poll loop (REQ-5, D-8).

export interface HerdrReporterHandle {
  /** Stops the tick subscription. Sends the clean-unload report first
   *  (idle, `display_agent` cleared) if the reporter wrote a state before —
   *  otherwise nothing (REQ-3, REQ-6, D-4). */
  stop: () => void;
}

/** Starts the tick subscription the way the plugin runs: a Solid effect on
 *  the store's poll counter. `tick()` is the only tracked read — watcher
 *  updates between ticks must not fire extra passes — and the effect's
 *  creation-time run gives the start-time check (a run already live when
 *  the plugin loads reports at once, REQ-1). Tests replace this seam because
 *  bun test resolves solid-js to its server build, whose effects never
 *  re-fire; the wiring itself is two lines, verified in the TUI at delivery. */
function subscribeToTick(store: LiveStore, onTick: () => void): () => void {
  return createRoot((dispose) => {
    createEffect(() => {
      store.tick();
      untrack(onTick);
    });
    return dispose;
  });
}

/**
 * Starts the reporter against the plugin's one poll loop. It recomputes the
 * report on each tick of `store.tick` and sends only when the state or the
 * message changed (D-6). Returns before anything is sent; `stop` never
 * waits either. The `subscribe` parameter replaces only *when* `onTick`
 * fires — the gates, the change check and the end read are the same code in
 * tests and in the TUI.
 */
export function startHerdrReporter(
  store: LiveStore,
  env: Record<string, string | undefined> = process.env,
  subscribe: (onTick: () => void) => () => void = (onTick) => subscribeToTick(store, onTick),
): HerdrReporterHandle {
  const socketPath = env.HERDR_SOCKET_PATH;
  const paneId = env.HERDR_PANE_ID;
  if (env.HERDR_ENV === undefined || socketPath === undefined || paneId === undefined) {
    return { stop: () => {} }; // REQ-4: outside herdr, the whole session stays silent
  }

  let previousIds: readonly string[] = [];
  let lastSent: HerdrReport | undefined;

  /** Clear herdr's state and sidebar text. Used when the retained end line
   *  is dismissed and at a clean unload — the only two times the band's
   *  line goes away while opencode stays alive or unloads cleanly. */
  const clear = (): void => {
    herdrSocketWrite({ state: "idle", text: "", clearDisplayAgent: true }, paneId, socketPath);
    lastSent = undefined;
  };

  /** One poll tick's work: compute, dedupe, send. Never waits for the
   *  socket — `herdrSocketWrite` returns before the write drains (REQ-5). */
  const onTick = (): void => {
    const activeIds = store
      .pickerCandidates()
      .filter((candidate) => candidate.active)
      .map((candidate) => candidate.entry.runId);
    // The band and herdr share the retained end line (`lastEnded`). When
    // that line is cleared (the statusline's dismiss or command), no live
    // run or retained end line remains, so herdr must clear too instead of
    // keeping the last finished text forever.
    if (lastSent !== undefined && activeIds.length === 0 && store.lastEnded() === undefined) {
      previousIds = activeIds;
      clear();
      return;
    }
    const report = herdrReport(store.views(), activeIds, previousIds);
    previousIds = activeIds; // the end rule reads the last tick's ids, sent or not
    if (report === null) return; // no news: keep the last sent report (D-6)
    if (lastSent !== undefined && lastSent.state === report.state && lastSent.text === report.text)
      return; // unchanged since the last send (D-6)
    herdrSocketWrite({ state: report.state, text: report.text }, paneId, socketPath);
    lastSent = report;
  };

  const unsubscribe = subscribe(onTick);

  return {
    stop: () => {
      unsubscribe(); // no tick reaches the reporter past this point
      if (lastSent === undefined) return; // nothing was ever sent or already cleared (REQ-6)
      // REQ-3, D-4: replace the old state with idle and drop the sidebar
      // text, so a pane no longer shows `working` for a dead opencode.
      clear();
    },
  };
}
