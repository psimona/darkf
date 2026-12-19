/** @jsxImportSource @opentui/solid */

import type { PanelInput } from "@opencode/plugin/tui/context";
import { createTextAttributes, type RGBA } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import { createSignal, Show } from "solid-js";
import type { PlanView, TaskListView } from "./digest.ts";
import {
  currentActivityLabel,
  currentNodeLabel,
  elapsedFor,
  progressBar,
  statusGlyph,
  statusLabel,
  statusTone,
  type TaskCounts,
  taskCounts,
  type WorkflowCoverage,
  workflowCoverage,
} from "./insights.ts";
import { runTitle } from "./locate.ts";
import { flipInSet } from "./path-toggle.ts";
import { PlanGraph, TaskPane } from "./run-view.tsx";
import { RunsTab } from "./runs-tab.tsx";
import type { LiveStore } from "./store.ts";
import { TileGrid } from "./tile-grid.tsx";
import { tileRunIds } from "./tiles.ts";

const BOLD = createTextAttributes({ bold: true });
const DIM = createTextAttributes({ dim: true });

function breakdown(counts: TaskCounts): string | undefined {
  const parts: string[] = [];
  if (counts.inProgress > 0) parts.push(`${counts.inProgress} active`);
  if (counts.pending > 0) parts.push(`${counts.pending} pending`);
  if (counts.failed > 0) parts.push(`${counts.failed} failed`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** One run's at-a-glance summary, in reading order: the status line first
 *  (the shared glyph + status word, elapsed after), then the problems — a
 *  crash or stall is why a person opened this view, so it never sits below
 *  the routine facts — then the plan progress, the current node, the
 *  supervisor, and the coverage count last as the dimmest, least urgent
 *  fact. Glyph and tone come from insights.ts, so the detail view, the
 *  sidebar and the band say the same thing about the same run. */
function RunSummary(props: {
  view: PlanView;
  taskView: TaskListView | undefined;
  accent: RGBA;
  errorColor: RGBA;
}): JSX.Element {
  const view = () => props.view;
  const counts = () => taskCounts(props.taskView);
  const coverage = () => workflowCoverage(view());
  const status = () => statusLabel(view());
  const elapsed = () => elapsedFor(view());
  const tone = () => statusTone(view());
  const statusColor = () => {
    if (tone() === "error") return props.errorColor;
    if (tone() === "accent") return props.accent;
    return undefined;
  };
  const nodeLine = () => {
    const node = currentNodeLabel(view());
    const activity = currentActivityLabel(view());
    return activity ? `${node} · ${activity}` : node;
  };
  const supervisorLine = () => {
    const supervisor = view().supervisor;
    if (!supervisor) return undefined;
    return supervisor.lastMessage
      ? `${supervisor.status.type} — ${supervisor.lastMessage}`
      : supervisor.status.type;
  };

  return (
    <box flexDirection="column">
      <text fg={statusColor()} attributes={BOLD}>
        {statusGlyph(view())} {status()}
        {elapsed() !== undefined ? ` · ${elapsed()}` : ""}
      </text>
      <Show when={view().workflowError}>
        <text fg={props.errorColor} wrapMode="word">
          workflow error: {view().workflowError}
        </text>
      </Show>
      <Show when={view().crash}>
        <text fg={props.errorColor} wrapMode="word">
          crashed: {JSON.stringify(view().crash!.reason)} (attempt {view().crash!.attempt})
        </text>
      </Show>
      <Show when={view().stall}>
        <text fg={props.errorColor} wrapMode="word">
          {view().stall}
        </text>
      </Show>
      <Show when={counts()}>
        {(resolved: () => TaskCounts) => (
          <box flexDirection="column">
            <text wrapMode="word">
              tasks {progressBar(resolved().done, resolved().total, 10)} {resolved().done}/
              {resolved().total}
              {breakdown(resolved()) !== undefined ? ` · ${breakdown(resolved())}` : ""}
            </text>
          </box>
        )}
      </Show>
      <text wrapMode="word">node {nodeLine()}</text>
      <Show when={supervisorLine()}>
        <text wrapMode="word">agent {supervisorLine()}</text>
      </Show>
      <Show when={coverage()}>
        {(resolved: () => WorkflowCoverage) => (
          <text attributes={DIM}>
            nodes {resolved().visited}/{resolved().total} visited
          </text>
        )}
      </Show>
    </box>
  );
}

function Section(props: { title: string; accent: RGBA; children: JSX.Element }): JSX.Element {
  return (
    <box flexDirection="column">
      <box flexDirection="row">
        <text attributes={DIM}>─── </text>
        <text fg={props.accent} attributes={BOLD}>
          {props.title}
        </text>
      </box>
      {props.children}
    </box>
  );
}

/** One run's detail body: a single scrollable column with the run summary,
 *  the workflow graph, and the task list. No nested panes, so it stays
 *  readable at narrow and mobile terminal widths. */
export function RunDetailBody(props: {
  view: PlanView | undefined;
  taskView: TaskListView | undefined;
  accent: RGBA;
  errorColor: RGBA;
}): JSX.Element {
  const [manualOpen, setManualOpen] = createSignal<ReadonlySet<string>>(new Set());
  const isOpen = (path: string) => manualOpen().has(path);
  const toggleOpen = (path: string): void => {
    setManualOpen((prev) => flipInSet(prev, path));
  };

  return (
    <scrollbox flexGrow={1} minHeight={0} scrollY focusable={false}>
      <Show when={props.view} fallback={<text attributes={DIM}>loading run…</text>}>
        {(resolved: () => PlanView) => (
          <box flexDirection="column" gap={1}>
            <RunSummary
              view={resolved()}
              taskView={props.taskView}
              accent={props.accent}
              errorColor={props.errorColor}
            />
            <Section title="workflow" accent={props.accent}>
              <PlanGraph
                view={resolved()}
                accent={props.accent}
                errorColor={props.errorColor}
                isOpen={isOpen}
                toggleOpen={toggleOpen}
              />
            </Section>
            <Section title="tasks" accent={props.accent}>
              <Show
                when={props.taskView && props.taskView.state !== "absent"}
                fallback={<text attributes={DIM}>no tasks recorded</text>}
              >
                <TaskPane
                  view={props.taskView}
                  accent={props.accent}
                  errorColor={props.errorColor}
                />
              </Show>
            </Section>
          </box>
        )}
      </Show>
    </scrollbox>
  );
}

/** One run's detail view: a compact header over the single-column body. */
export function RunDetail(props: {
  runId: string;
  store: LiveStore;
  accent: RGBA;
  errorColor: RGBA;
  onBack: () => void;
}): JSX.Element {
  const view = () => props.store.views().get(props.runId);
  const taskView = () => props.store.taskViews().get(props.runId);
  const title = () => {
    const entry = props.store
      .pickerCandidates()
      .find((candidate) => candidate.entry.runId === props.runId)?.entry;
    return entry ? runTitle(entry) : props.runId;
  };

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} gap={1}>
      <box flexDirection="row" gap={2} flexShrink={0}>
        <box onMouseDown={() => props.onBack()}>
          <text attributes={BOLD}>← back</text>
        </box>
        <box flexGrow={1} minWidth={0}>
          <text attributes={DIM} wrapMode="word">
            {title()}
          </text>
        </box>
      </box>
      <RunDetailBody
        view={view()}
        taskView={taskView()}
        accent={props.accent}
        errorColor={props.errorColor}
      />
    </box>
  );
}

/** The `runs` tab's content, in precedence order: the tile grid while any
 *  active run exists, falling back to the plain runs list once no tiles
 *  remain, and from the list into a selected run's detail view. */
export function RunsTabContent(props: {
  store: LiveStore;
  panel: PanelInput;
  selectedRunId: string | undefined;
  contentFocused: boolean;
  onSelectRun: (runId: string | undefined) => void;
  onSelectTile: (runId: string) => void;
  accent: RGBA;
  errorColor: RGBA;
}): JSX.Element {
  const tiles = () => tileRunIds(props.store);
  return (
    <Show
      when={tiles().length > 0}
      fallback={
        <Show
          when={props.selectedRunId}
          fallback={
            <RunsTab
              store={props.store}
              contentFocused={props.contentFocused}
              onSelect={props.onSelectRun}
            />
          }
        >
          {(runId: () => string) => (
            <RunDetail
              runId={runId()}
              store={props.store}
              accent={props.accent}
              errorColor={props.errorColor}
              onBack={() => props.onSelectRun(undefined)}
            />
          )}
        </Show>
      }
    >
      <TileGrid
        store={props.store}
        panel={props.panel}
        onSelectTile={props.onSelectTile}
        accent={props.accent}
        errorColor={props.errorColor}
      />
    </Show>
  );
}
