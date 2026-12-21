/** @jsxImportSource @opentui/solid */
import { createTextAttributes, type RGBA } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import { For, Show } from "solid-js";
import type { PlanView, TaskListView } from "./digest.ts";
import {
  compactInsight,
  elapsedFor,
  formatDuration,
  statusGlyph,
  statusLabel,
} from "./insights.ts";
import { type PickerEntry, runTitle } from "./locate.ts";
import { clampIndex, formatDate, runRows } from "./runs-tab.tsx";
import { spinnerFrame } from "./spinner.ts";
import type { LiveStore } from "./store.ts";

const BOLD = createTextAttributes({ bold: true });
const DIM = createTextAttributes({ dim: true });

const GUTTER_WIDTH = 2;
const STATUS_WIDTH = 11;
const NAME_WIDTH = 18;
const TIME_WIDTH = 16;
const ROW_INDENT = "    ";

export type OverviewTone = "accent" | "error" | undefined;

export interface OverviewPanels {
  running: PickerEntry[];
  finished: PickerEntry[];
  all: PickerEntry[];
}

/** Split the filtered run list into the two overview panels. Order is the
 *  shared picker order (active first, newest first), so each panel keeps
 *  most-recent-first without a second sort. */
export function overviewPanels(candidates: PickerEntry[], query: string): OverviewPanels {
  const matches = runRows(candidates, query);
  const running = matches.filter((candidate) => candidate.active);
  const finished = matches.filter((candidate) => !candidate.active);
  return { running, finished, all: [...running, ...finished] };
}

/** One run's duration text: frozen span for a finished run, live elapsed
 *  for an active one, falling back to the registry timestamps. */
export function overviewDuration(
  entry: PickerEntry["entry"],
  view: PlanView | undefined,
  now: number = Date.now(),
): string {
  const elapsed = view === undefined ? undefined : elapsedFor(view, now);
  if (elapsed !== undefined) return elapsed;
  const end = entry.finishedAt ?? now;
  return formatDuration(Math.max(0, end - entry.startedAt));
}

/** The overview status column's glyph: animated spinner while live,
 *  problem mark on failure, shared status glyph otherwise. */
export function overviewStatusGlyph(
  active: boolean,
  view: PlanView | undefined,
  spinTick: number,
): string {
  if (active) return spinnerFrame(spinTick);
  if (view === undefined) return "○";
  if (
    view.endOutcome === "failed" ||
    view.endOutcome === "crashed" ||
    view.workflowError !== undefined ||
    view.crash !== undefined
  ) {
    return "✗";
  }
  return statusGlyph(view);
}

/** The overview status column's word. Kept short so the column stays a
 *  fixed width. */
export function overviewStatusLabel(
  entry: PickerEntry["entry"],
  active: boolean,
  view: PlanView | undefined,
): string {
  if (active) {
    if (view?.workflowError !== undefined) return "error";
    if (view?.crash !== undefined) return "crashed";
    if (view?.stall !== null && view?.stall !== undefined) return "stalled";
    if (view?.endOutcome === "failed") return "failed";
    if (view?.endOutcome === "crashed") return "crashed";
    if (view !== undefined) {
      const label = statusLabel(view);
      if (label !== "starting" && label !== "ended" && label !== "finished") return label;
    }
    return "running";
  }
  if (view !== undefined) {
    if (view.endOutcome === "failed") return "failed";
    if (view.endOutcome === "crashed") return "crashed";
    if (view.workflowError !== undefined) return "error";
    if (view.crash !== undefined) return "crashed";
    if (view.stall !== null && view.stall !== undefined) return "stalled";
    return statusLabel(view);
  }
  if (entry.status === "succeeded") return "finished";
  if (entry.status === "failed-start") return "failed";
  if (entry.status === "running") return "orphaned";
  return entry.status;
}

export function overviewStatusTone(
  entry: PickerEntry["entry"],
  active: boolean,
  view: PlanView | undefined,
): OverviewTone {
  if (active) {
    if (
      view !== undefined &&
      (view.workflowError !== undefined ||
        view.crash !== undefined ||
        (view.stall !== null && view.stall !== undefined))
    ) {
      return "error";
    }
    return "accent";
  }
  if (view !== undefined) {
    if (
      view.endOutcome === "failed" ||
      view.endOutcome === "crashed" ||
      view.workflowError !== undefined ||
      view.crash !== undefined ||
      (view.stall !== null && view.stall !== undefined)
    ) {
      return "error";
    }
    return undefined;
  }
  if (entry.status === "failed" || entry.status === "crashed" || entry.status === "failed-start") {
    return "error";
  }
  return undefined;
}

/** The status line under each overview row: the existing compact insight
 *  for a live run, with a failed exit named as such for finished runs. */
export function overviewStatusLine(
  candidate: PickerEntry,
  view: PlanView | undefined,
  taskView: TaskListView | undefined,
  now: number = Date.now(),
): string {
  if (view === undefined) return candidate.active ? "running" : "";
  let line = compactInsight(view, taskView, now);
  if (!candidate.active && view.endOutcome === "failed") {
    line = line.replace(/^finished/, "failed exit");
  } else if (!candidate.active && view.endOutcome === "crashed") {
    line = line.replace(/^finished/, "crashed");
  }
  return line;
}

function OverviewPanel(props: {
  title: string;
  accent: RGBA;
  surfaceColor: RGBA;
  isEmpty: boolean;
  empty: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <box
      border
      borderColor={props.accent}
      title={props.title}
      titleColor={props.accent}
      backgroundColor={props.surfaceColor}
      flexDirection="column"
      flexShrink={0}
    >
      <Show when={props.isEmpty}>
        <text attributes={DIM}>{props.empty}</text>
      </Show>
      {props.children}
    </box>
  );
}

function OverviewRow(props: {
  store: LiveStore;
  candidate: PickerEntry;
  selected: boolean;
  onOpen: () => void;
  accent: RGBA;
  errorColor: RGBA;
}): JSX.Element {
  const entry = props.candidate.entry;
  const view = () => props.store.views().get(entry.runId);
  const taskView = () => props.store.taskViews().get(entry.runId);
  const glyph = () => overviewStatusGlyph(props.candidate.active, view(), props.store.spinTick());
  const label = () => overviewStatusLabel(entry, props.candidate.active, view());
  const tone = () => overviewStatusTone(entry, props.candidate.active, view());
  const toneColor = () =>
    tone() === "accent" ? props.accent : tone() === "error" ? props.errorColor : undefined;
  const statusLine = () => overviewStatusLine(props.candidate, view(), taskView());
  const duration = () => overviewDuration(entry, view());
  const ended = () =>
    entry.finishedAt !== null && entry.finishedAt !== undefined
      ? formatDate(entry.finishedAt)
      : "—";

  return (
    <box flexDirection="column" onMouseDown={() => props.onOpen()}>
      <box flexDirection="row">
        <box width={GUTTER_WIDTH} flexShrink={0}>
          <text
            fg={props.selected ? props.accent : undefined}
            attributes={props.selected ? BOLD : undefined}
            wrapMode="none"
          >
            {props.selected ? "❯ " : "  "}
          </text>
        </box>
        <box width={STATUS_WIDTH} flexShrink={0}>
          <text fg={toneColor()} wrapMode="none">
            {glyph()} {label()}
          </text>
        </box>
        <box width={NAME_WIDTH} flexShrink={0}>
          <text attributes={props.selected ? BOLD : undefined} wrapMode="none">
            {runTitle(entry)}
          </text>
        </box>
        <box width={TIME_WIDTH} flexShrink={0}>
          <text attributes={DIM} wrapMode="none">
            {formatDate(entry.startedAt)}
          </text>
        </box>
        <box width={TIME_WIDTH} flexShrink={0}>
          <text attributes={DIM} wrapMode="none">
            {ended()}
          </text>
        </box>
        <box flexGrow={1} minWidth={0}>
          <text wrapMode="none">{duration()}</text>
        </box>
      </box>
      <Show when={statusLine() !== ""}>
        <text attributes={DIM} wrapMode="word">
          {ROW_INDENT}
          {statusLine()}
        </text>
      </Show>
    </box>
  );
}

function OverviewTableHeader(): JSX.Element {
  return (
    <box flexDirection="row">
      <box width={GUTTER_WIDTH} flexShrink={0} />
      <box width={STATUS_WIDTH} flexShrink={0}>
        <text attributes={DIM} wrapMode="none">
          STATUS
        </text>
      </box>
      <box width={NAME_WIDTH} flexShrink={0}>
        <text attributes={DIM} wrapMode="none">
          NAME
        </text>
      </box>
      <box width={TIME_WIDTH} flexShrink={0}>
        <text attributes={DIM} wrapMode="none">
          STARTED
        </text>
      </box>
      <box width={TIME_WIDTH} flexShrink={0}>
        <text attributes={DIM} wrapMode="none">
          ENDED
        </text>
      </box>
      <box flexGrow={1} minWidth={0}>
        <text attributes={DIM} wrapMode="none">
          DURATION
        </text>
      </box>
    </box>
  );
}

/** The `darkf` overview: filter box over RUNNING and FINISHED panels, one
 *  selector walking both panels in order. */
export function RunOverview(props: {
  store: LiveStore;
  query: string;
  onQuery: (query: string) => void;
  cursor: number;
  onCursor: (cursor: number) => void;
  onOpen: (runId: string) => void;
  accent: RGBA;
  errorColor: RGBA;
  surfaceColor: RGBA;
}): JSX.Element {
  const panels = () => overviewPanels(props.store.pickerCandidates(), props.query);
  const rows = () => panels().all;
  const activeIndex = () => clampIndex(props.cursor, rows().length);
  const rowProps = (candidate: PickerEntry) => {
    const index = () => rows().findIndex((row) => row.entry.runId === candidate.entry.runId);
    return {
      selected: activeIndex() === index(),
      onOpen: () => {
        props.onCursor(Math.max(0, index()));
        props.onOpen(candidate.entry.runId);
      },
    };
  };
  return (
    <box flexDirection="column" gap={1}>
      <input
        placeholder="search (title or run id)"
        focused={true}
        onInput={(value: string) => props.onQuery(value)}
      />
      <Show
        when={rows().length > 0}
        fallback={
          <text attributes={DIM}>
            {props.store.pickerCandidates().length > 0 ? "no runs match the filter" : "no runs yet"}
          </text>
        }
      >
        <OverviewPanel
          title="RUNNING"
          accent={props.accent}
          surfaceColor={props.surfaceColor}
          isEmpty={panels().running.length === 0}
          empty="no running runs"
        >
          <Show when={panels().running.length > 0}>
            <OverviewTableHeader />
          </Show>
          <For each={panels().running}>
            {(candidate) => (
              <OverviewRow
                store={props.store}
                candidate={candidate}
                selected={rowProps(candidate).selected}
                onOpen={rowProps(candidate).onOpen}
                accent={props.accent}
                errorColor={props.errorColor}
              />
            )}
          </For>
        </OverviewPanel>
        <OverviewPanel
          title="FINISHED"
          accent={props.accent}
          surfaceColor={props.surfaceColor}
          isEmpty={panels().finished.length === 0}
          empty="no finished runs"
        >
          <Show when={panels().finished.length > 0}>
            <OverviewTableHeader />
          </Show>
          <For each={panels().finished}>
            {(candidate) => (
              <OverviewRow
                store={props.store}
                candidate={candidate}
                selected={rowProps(candidate).selected}
                onOpen={rowProps(candidate).onOpen}
                accent={props.accent}
                errorColor={props.errorColor}
              />
            )}
          </For>
        </OverviewPanel>
      </Show>
    </box>
  );
}
