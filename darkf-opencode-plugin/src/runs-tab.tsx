/** @jsxImportSource @opentui/solid */

import { basename } from "node:path";
import { usePlugin } from "@opencode/plugin/tui";
import { createTextAttributes } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import type { RegistryEntry as RunEntry } from "@psimona/darkf";
import { createSignal, For, Show } from "solid-js";
import { compactInsight } from "./insights.ts";
import { type PickerEntry, pickerOrder } from "./locate.ts";
import { DIM_INVERSE, INVERSE, rowGutter } from "./row-focus.ts";
import { spinnerFrame } from "./spinner.ts";
import type { LiveStore } from "./store.ts";

// The `runs` tab's list content (docs/specs/opencode-overlay-tabs/spec.md):
// every run — date + title — with its own inline filter input, replacing the
// stacked `pickRun` native select this overlay used to open. The data source
// is the store's `pickerCandidates`: `listEntries` unfiltered, live and past
// runs alike (docs/specs/opencode-search-candidates/spec.md), so the search
// the user asked for actually finds history. Selecting a run into the detail
// view is the tab's own tab-local state (r6/r7) and lives with the detail
// view (`run-detail.tsx`'s `RunsTabContent`), not here — this module is the
// list only; rows just report clicks through `onSelect`.

const DIM = createTextAttributes({ dim: true });

const FILTER_PLACEHOLDER = "search (title or run id)";

/** The run's display title (r12): the free-text `message` passed at
 *  `darkf run <dir> [message]` time when set, else the workflow directory's
 *  basename, else the bare `runId`. Same degrade-gracefully chain as
 *  `supervisorViewFor` — every entry has a title, just not always a human
 *  one. A blank `message`/`workflowDir` counts as unset (an empty string is
 *  no title), so each step falls through to the next. */
export function runTitle(entry: RunEntry): string {
  if (entry.message) return entry.message;
  if (entry.workflowDir) return basename(entry.workflowDir);
  return entry.runId;
}

/** The row's date half (r5): the run's start time, local-time
 *  `YYYY-MM-DD HH:mm`. Fixed shape, no locale dependency — the same string
 *  on every host, newest-first readable at a glance. */
export function formatDate(startedAt: number): string {
  const at = new Date(startedAt);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` +
    ` ${pad(at.getHours())}:${pad(at.getMinutes())}`
  );
}

/** One candidate against the filter (r13): the query matches the title this
 *  row displays — whichever of `message`/workflow name/`runId` resolved —
 *  and always the `runId` too, so a run stays findable by id even when a
 *  message or workflow name is shown instead. Case-insensitive substring; a
 *  blank query matches everything. */
export function runMatches(candidate: PickerEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return (
    runTitle(candidate.entry).toLowerCase().includes(q) ||
    candidate.entry.runId.toLowerCase().includes(q)
  );
}

/** The list's full contents: the unfiltered candidates, active-first then
 *  most-recent-first (`pickerOrder` — r8's `(isActive, startedAt) desc`,
 *  already tested in locate.test.ts), narrowed by the filter. Everything
 *  renders — no paging, no windowing (r15): the scrollbox is what makes an
 *  unbounded history viewable, so no slice ever hides a row. Returns a new
 *  array; the store's signal value is untouched. */
export function runRows(candidates: PickerEntry[], query: string): PickerEntry[] {
  return pickerOrder(candidates).filter((candidate) => runMatches(candidate, query));
}

/** Keeps a cursor index inside `[0, length - 1]`, or `0` for an empty list —
 *  the filter can shrink `rows()` out from under a cursor the user already
 *  moved, so every read clamps instead of trusting the stored index. */
export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(index, 0), length - 1);
}

/** The `runs` tab's default content (r5): the filter input, then every run
 *  — spinner glyph on active rows (r14), `○` not — as `glyph title  date`
 *  rows in a scrollbox of its own. The title leads and the date follows as
 *  dim metadata: a scan looks for names, not timestamps, so the run's
 *  identity carries the row and the timestamp reads second. The input must
 *  stay put while the list scrolls, so the component owns its scroll region
 *  rather than living inside the tab-container's shared one (the `workflows`
 *  tab keeps that one). Active rows carry the ordering too (r8):
 *  `pickerOrder` puts them on top of the list. Reading the store's
 *  `spinTick` here is what animates the rows — each 500ms step advances
 *  the counter, and the active-row glyphs move. Clicking a row reports it through `onSelect`;
 *  the caller — the container-held selection in `run-detail.tsx` — decides
 *  what that shows (r6). `contentFocused` — the panel container's region
 *  focus (decision 6) — is what now drives the input's native focus instead
 *  of a hardcoded `true`: the filter input is the content area's own native
 *  focus holder while the plain list is showing and the content region is
 *  current (the region box itself stands down there — a focusable `Box`
 *  paints its `focusedBorderColor` while a focused descendant holds input,
 *  so the region border still shows). Gating on the region also keeps the
 *  input out of the host's focus while any other region holds it, and while
 *  the panel doesn't own input at all (`panel.focused`) — a hardcoded
 *  `true` would swallow chat typing on a non-modal panel the way
 *  overlay.tsx's root box already documents for the dialog era. */
export function RunsTab(props: {
  store: LiveStore;
  contentFocused: boolean;
  onSelect: (runId: string) => void;
}): JSX.Element {
  const context = usePlugin();
  const [filter, setFilter] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  const rows = () => runRows(props.store.pickerCandidates(), filter());
  const anyRuns = () => props.store.pickerCandidates().length > 0;
  const metaFor = (runId: string): string | undefined => {
    const view = props.store.views().get(runId);
    if (!view) return undefined;
    return compactInsight(view, props.store.taskViews().get(runId));
  };
  // The filter can shrink the list out from under a cursor the user already
  // moved past the new end — every read clamps rather than trusting the
  // stored index (`clampIndex`), so this never indexes past `rows()`.
  const activeIndex = () => clampIndex(cursor(), rows().length);

  const openActive = (): void => {
    const row = rows()[activeIndex()];
    if (row) props.onSelect(row.entry.runId);
  };

  // Up/down move the highlighted row; return opens it. Scoped to this
  // mount — only live while the list (not the detail view or the workflows
  // tab) is showing, same "layer disposes with its owner" shape
  // `OverlayContent`'s own `keymap.layer` call already relies on.
  // `mode: "global"`, not a custom mode name — see overlay.tsx's
  // `OverlayContent` doc comment for why a custom mode never activates
  // from inside dialog/panel-hosted content. No `tab` binding: the panel
  // container owns the region cycle (overlay.tsx's `darkf.region.next`),
  // and this layer participates in the order it defines by carrying only
  // this view's own keys (spec: docs/specs/_built/opencode-overlay-tiles/spec.md
  // — Cross-Component Contracts, keymap-region-participation).
  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "darkf.runs.up",
        title: "Previous run",
        group: "darkf",
        bind: "up",
        run: () => setCursor((i) => clampIndex(i - 1, rows().length)),
      },
      {
        id: "darkf.runs.down",
        title: "Next run",
        group: "darkf",
        bind: "down",
        run: () => setCursor((i) => clampIndex(i + 1, rows().length)),
      },
      {
        id: "darkf.runs.open",
        title: "Open run",
        group: "darkf",
        bind: "return",
        run: openActive,
      },
    ],
    bindings: ["darkf.runs.up", "darkf.runs.down", "darkf.runs.open"],
  }));

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <input placeholder={FILTER_PLACEHOLDER} focused={props.contentFocused} onInput={setFilter} />
      <scrollbox flexGrow={1} minHeight={0} scrollY scrollX>
        <Show
          when={rows().length > 0}
          fallback={
            <text attributes={DIM}>{anyRuns() ? "no runs match the filter" : "no runs yet"}</text>
          }
        >
          <For each={rows()}>
            {(candidate, i) => {
              // The list cursor is row-focus.ts's inverse band + `❯`
              // gutter (decision 5), layered over the row's own dim/plain
              // cells — no color, unlike the accent this row used to paint
              // itself with.
              const active = () => i() === activeIndex();
              const meta = () => metaFor(candidate.entry.runId);
              return (
                <box
                  flexDirection="column"
                  flexShrink={0}
                  onMouseDown={() => {
                    setCursor(i());
                    props.onSelect(candidate.entry.runId);
                  }}
                >
                  <box flexDirection="row">
                    <text attributes={active() ? DIM_INVERSE : DIM} wrapMode="none">
                      {rowGutter(active())}
                      {candidate.active ? spinnerFrame(props.store.spinTick()) : "○"}
                    </text>
                    <text attributes={active() ? INVERSE : undefined} wrapMode="none">
                      {" "}
                      {runTitle(candidate.entry)}
                    </text>
                    <text attributes={active() ? DIM_INVERSE : DIM} wrapMode="none">
                      {"  "}
                      {formatDate(candidate.entry.startedAt)}
                    </text>
                  </box>
                  <Show when={meta()}>
                    <text attributes={active() ? DIM_INVERSE : DIM} wrapMode="word">
                      {"    "}
                      {meta()}
                    </text>
                  </Show>
                </box>
              );
            }}
          </For>
        </Show>
      </scrollbox>
    </box>
  );
}
