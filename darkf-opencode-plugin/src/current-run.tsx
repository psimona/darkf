/** @jsxImportSource @opentui/solid */

import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import { createTextAttributes, type RGBA } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import { DONE, type Task } from "@psimona/darkf/src/core/index.ts";
import { For, Show } from "solid-js";
import type { PlanNode, PlanView, TaskListView } from "./digest.ts";
import {
  currentActivityLabel,
  elapsedFor,
  formatDuration,
  hasProblem,
  progressMeter,
  statusGlyph,
  statusLabel,
  type TaskCounts,
  taskCounts,
} from "./insights.ts";
import { type PickerEntry, pickerOrder, runTitle } from "./locate.ts";
import { CURSOR_GLYPH } from "./row-focus.ts";
import { PlanGraph, TaskPane } from "./run-view.tsx";
import type { LiveStore } from "./store.ts";

const BOLD = createTextAttributes({ bold: true });
const DIM = createTextAttributes({ dim: true });
const PROMPT_PREVIEW_MAX = 160;

/** The panels a run overview can open into a detail view. */
export type CurrentRunPanel = "workflow" | "node" | "plan";

/** Display label for one panel — shared by section titles and the
 *  breadcrumb trail so both name it the same way. */
export function panelLabel(panel: CurrentRunPanel): string {
  if (panel === "workflow") return "workflow";
  if (panel === "node") return "current node";
  return "plan";
}

/** Breadcrumb trail under `darkf`: the `run` overview, plus the open panel
 *  when drilled into one. Every entry before the last navigates back. */
export function panelCrumbs(panel: CurrentRunPanel | undefined): string[] {
  return panel === undefined ? ["run"] : ["run", panelLabel(panel)];
}

/** Whether the run overview shows the current-node panel: a current node
 *  resolves in the graph, or the journal carries live activity details. */
export function runHasCurrentNode(view: PlanView): boolean {
  const current = view.current;
  const node = current === null ? undefined : findNode(view.root, current.state);
  return node !== undefined || currentActivityLabel(view) !== undefined;
}

/** Selectable panels on a run's overview, in cursor order. */
export function runPanelList(view: PlanView | undefined): CurrentRunPanel[] {
  if (view === undefined) return ["workflow"];
  const panels: CurrentRunPanel[] = ["workflow"];
  if (runHasCurrentNode(view)) panels.push("node");
  panels.push("plan");
  return panels;
}

/** Picks the run the single-run overlay shows: the requested live run, then
 *  the run bound to this panel's session, then the newest active run, then
 *  the retained ended run. `undefined` means there is nothing to show. */
export function selectCurrentRunId(
  store: LiveStore,
  sessionID: string,
  requestedRunId?: string,
): string | undefined {
  const candidates = store.pickerCandidates();
  if (
    requestedRunId !== undefined &&
    candidates.some((candidate) => candidate.entry.runId === requestedRunId)
  ) {
    return requestedRunId;
  }
  const activeIds = pickerOrder(candidates.filter((candidate) => candidate.active)).map(
    (candidate) => candidate.entry.runId,
  );
  if (activeIds.length > 0) {
    const bound = activeIds.find((runId) => store.bindingFor(runId)?.sessionID === sessionID);
    if (bound !== undefined) return bound;
    if (activeIds.length === 1) return activeIds[0];
    return undefined;
  }
  const ended = store.lastEnded();
  return ended !== undefined && store.views().has(ended.runId) ? ended.runId : undefined;
}

/** Local-time `YYYY-MM-DD HH:mm`, no seconds — compact and fixed-shape. */
export function formatRunTimestamp(at: number): string {
  const d = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    ` ${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

function pathLabel(entry: PickerEntry["entry"], file: string): string {
  const rel = relative(entry.gitRoot, file);
  if (!rel.startsWith("..")) return rel;
  const home = homedir();
  if (file === home) return "~";
  if (file.startsWith(home + sep)) return `~${file.slice(home.length)}`;
  return file;
}

/** The workflow's `workflow.ts`, relative to the run's git root (the
 *  worktree the run belongs to, path-model REQ-15). Workflows outside that
 *  root have no meaningful root-relative path; they use `~` for a home path
 *  and the absolute path otherwise. */
export function workflowFileLabel(entry: PickerEntry["entry"] | undefined): string {
  if (entry === undefined || !entry.workflowDir) return "";
  return pathLabel(entry, join(entry.workflowDir, "workflow.ts"));
}

/** A script node's file, resolved under the workflow's `scripts/` folder and
 *  shown relative to the run's git root when possible. */
export function scriptFileLabel(entry: PickerEntry["entry"] | undefined, file: string): string {
  if (entry?.workflowDir === undefined) return file;
  return pathLabel(entry, join(entry.workflowDir, "scripts", file));
}

const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;
const HEADING = /^#{1,6}\s/;
const FENCE = /^(```|~~~)/;

/** Reflow a prompt's source text so hard wraps at the file's own line width
 *  disappear: prose paragraphs and list-item continuations join into single
 *  lines, while blank lines, headings, separate list items, tables and
 *  fenced code blocks keep their structure. The panel's own width then
 *  decides where the text wraps. */
export function reflowPrompt(prompt: string): string {
  const lines = prompt.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence: string | undefined;
  const startsBlock = (trimmed: string): boolean =>
    trimmed === "" ||
    HEADING.test(trimmed) ||
    LIST_ITEM.test(trimmed) ||
    /^\|/.test(trimmed) ||
    FENCE.test(trimmed);

  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (fence !== undefined) {
      out.push(line.replace(/\s+$/, ""));
      if (trimmed.startsWith(fence)) fence = undefined;
      i++;
      continue;
    }
    if (trimmed === "") {
      out.push("");
      i++;
      continue;
    }
    const fenceMatch = FENCE.exec(trimmed);
    if (fenceMatch) {
      fence = fenceMatch[1]!;
      out.push(trimmed);
      i++;
      continue;
    }
    if (HEADING.test(trimmed) || /^\|/.test(trimmed)) {
      out.push(trimmed);
      i++;
      continue;
    }

    const listItem = LIST_ITEM.test(trimmed);
    let joined = trimmed.replace(/\s+/g, " ");
    i++;
    while (i < lines.length) {
      const next = lines[i]!;
      const nt = next.trim();
      if (startsBlock(nt) || (LIST_ITEM.test(nt) && !listItem)) break;
      if (listItem && LIST_ITEM.test(nt)) break;
      joined += ` ${nt.replace(/\s+/g, " ")}`;
      i++;
    }
    out.push(joined);
  }

  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Compact one-line prompt preview: the reflowed text flattened to one
 *  flowing line and cut at a word boundary with a trailing `...` when more
 *  text remains. Undefined when blank. */
export function promptPreview(prompt: string | undefined): string | undefined {
  if (prompt === undefined) return undefined;
  const flat = reflowPrompt(prompt).replace(/\s+/g, " ").trim();
  if (flat === "") return undefined;
  if (flat.length <= PROMPT_PREVIEW_MAX) return flat;
  const cut = flat.slice(0, PROMPT_PREVIEW_MAX);
  const lastSpace = cut.lastIndexOf(" ");
  const trimmed = (lastSpace > PROMPT_PREVIEW_MAX * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd();
  return `${trimmed}...`;
}

function findNode(nodes: PlanNode[], id: string): PlanNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    const child = node.children ? findNode(node.children, id) : undefined;
    if (child !== undefined) return child;
  }
  return undefined;
}

type StatusColorKey = "accent" | "success" | "warning" | "error" | undefined;

function runStatus(view: PlanView): {
  glyph: string;
  label: string;
  color: StatusColorKey;
} {
  if (view.endOutcome === "failed" || view.endOutcome === "crashed") {
    return {
      glyph: "✗",
      label: view.endOutcome === "failed" ? "failed" : "crashed",
      color: "error",
    };
  }
  if (view.workflowError !== undefined || view.crash !== undefined) {
    return { glyph: "✗", label: statusLabel(view), color: "error" };
  }
  if (view.stall !== null && view.stall !== undefined) {
    return { glyph: "✗", label: statusLabel(view), color: "warning" };
  }
  if (view.hasEnd || view.current?.state === DONE) {
    return { glyph: "✓", label: "finished", color: "success" };
  }
  if (statusLabel(view) === "running") {
    return { glyph: statusGlyph(view), label: "running", color: "accent" };
  }
  return { glyph: statusGlyph(view), label: statusLabel(view), color: undefined };
}

function runCardStatus(
  view: PlanView | undefined,
  hasRun: boolean,
): { glyph: string; label: string; color: StatusColorKey } {
  if (!hasRun) return { glyph: "○", label: "no active run", color: undefined };
  if (view === undefined) return { glyph: "○", label: "loading", color: undefined };
  return runStatus(view);
}

export interface RunCardRow {
  label: string;
  value: string;
}

/** Width of every card label column, so all values (and both aligned times)
 *  begin at the same cell. Fits the longest shortened label, `workflow`. */
export const RUN_CARD_LABEL_WIDTH = 9;

/** The workflow card's metadata rows, in display order: where the workflow lives
 *  and what the run is called, then its timestamps and durations, and finally
 *  the input parameter that started it. A missing live-run end leaves the end
 *  cell empty; a retained ended run fills it from its registry finish time. */
export function runCardRows(input: {
  view?: PlanView;
  entry?: PickerEntry["entry"];
  runId?: string;
  now?: number;
}): RunCardRow[] {
  const now = input.now ?? Date.now();
  const { view, entry, runId } = input;
  const startedAt = entry?.startedAt;
  const endedAt = entry?.finishedAt ?? undefined;
  const title =
    view?.title ?? (entry !== undefined ? runTitle(entry) : runId !== undefined ? runId : "");
  const elapsed = view !== undefined ? elapsedFor(view, now) : undefined;
  const sinceEnded = endedAt !== undefined ? formatDuration(Math.max(0, now - endedAt)) : undefined;
  const started = [startedAt !== undefined ? formatRunTimestamp(startedAt) : undefined, elapsed]
    .filter((part): part is string => part !== undefined && part.length > 0)
    .join(" · ");
  return [
    { label: "workflow", value: workflowFileLabel(entry) },
    { label: "title", value: title },
    { label: "started", value: started },
    {
      label: "ended",
      value:
        endedAt !== undefined
          ? `${formatRunTimestamp(endedAt)} · ${sinceEnded ?? formatDuration(0)} ago`
          : "",
    },
    { label: "input", value: entry?.message ?? "" },
  ];
}

function Section(props: {
  title: string;
  color: RGBA;
  surfaceColor: RGBA;
  focused?: boolean;
  onMouseDown?: () => void;
  children: JSX.Element;
}): JSX.Element {
  const title = () => `${props.focused ? `${CURSOR_GLYPH} ` : ""}${props.title.toUpperCase()}`;
  return (
    <box
      border
      borderColor={props.color}
      title={title()}
      titleColor={props.color}
      backgroundColor={props.surfaceColor}
      onMouseDown={props.onMouseDown}
      flexDirection="column"
      flexShrink={0}
    >
      {props.children}
    </box>
  );
}

const PLAN_VISIBLE_TASKS = 5;
const PLAN_COUNT_WIDTH = 7;
const PLAN_BAR_CHROME = 13; // outer padding 2 + box border 2 + box padding 2 + count column 7

export function formatPlanCount(count: number): string {
  return String(count).padStart(2, "0");
}

/** One run's compact plan list: done tasks collapse into a count; the next
 *  few unfinished tasks keep their sequential number (`x+1`, `x+2`, ...). */
export interface PlanListRow {
  number: string;
  id: string;
  title: string;
  status: Task["status"];
}

export interface PlanListModel {
  doneCount: number;
  toGo: number;
  rows: PlanListRow[];
}

export function planListModel(taskView: TaskListView | undefined): PlanListModel | undefined {
  if (taskView?.state !== "valid") return undefined;
  const tasks = taskView.tasks;
  const doneCount = tasks.filter((task) => task.status === "done").length;
  const remaining = tasks.filter((task) => task.status !== "done");
  const rows = remaining.slice(0, PLAN_VISIBLE_TASKS).map((task, index) => ({
    number: formatPlanCount(doneCount + index + 1),
    id: task.id,
    title: task.title,
    status: task.status,
  }));
  const toGo = Math.max(0, remaining.length - rows.length);
  return { doneCount, toGo, rows };
}

/** Bar cells left after the box chrome and the left `done/total` column. */
export function planBarWidth(panelWidth: number): number {
  return Math.max(1, panelWidth - PLAN_BAR_CHROME);
}

const PLAN_NUMBER_WIDTH = 3; // "02:"

function PlanListTaskRow(props: { row: PlanListRow; accent: RGBA; errorColor: RGBA }): JSX.Element {
  const { row } = props;
  const active = row.status === "in-progress";
  const failed = row.status === "failed";
  const color = failed ? props.errorColor : active ? props.accent : undefined;
  return (
    <box flexDirection="column">
      <box flexDirection="row" gap={1}>
        <box width={PLAN_NUMBER_WIDTH} flexShrink={0}>
          <text attributes={DIM} wrapMode="none">
            {row.number}:
          </text>
        </box>
        <text
          fg={color}
          attributes={active ? BOLD : undefined}
          wrapMode="word"
          flexGrow={1}
          minWidth={0}
        >
          {row.id}
        </text>
      </box>
      <box flexDirection="row" gap={1}>
        <box width={PLAN_NUMBER_WIDTH} flexShrink={0} />
        <text wrapMode="word" flexGrow={1} minWidth={0}>
          {row.title}
        </text>
      </box>
    </box>
  );
}

function WorkflowCard(props: {
  rows: RunCardRow[];
  status: { glyph: string; label: string; color: StatusColorKey };
  borderColor?: RGBA;
  surfaceColor: RGBA;
  focused?: boolean;
  onMouseDown?: () => void;
}): JSX.Element {
  const suffix = props.onMouseDown === undefined ? "" : " ›";
  const title = () =>
    `${props.focused ? `${CURSOR_GLYPH} ` : ""}WORKFLOW · ${props.status.glyph} ${props.status.label.toUpperCase()}${suffix}`;
  return (
    <box
      border
      borderColor={props.borderColor}
      title={title()}
      titleColor={props.borderColor}
      backgroundColor={props.surfaceColor}
      onMouseDown={props.onMouseDown}
      flexDirection="column"
      flexShrink={0}
    >
      <For each={props.rows}>
        {(row) => (
          <box flexDirection="row">
            <box width={RUN_CARD_LABEL_WIDTH} flexShrink={0}>
              <text attributes={DIM} wrapMode="none">
                {row.label}
              </text>
            </box>
            <text wrapMode="word" flexGrow={1} minWidth={0}>
              {row.value}
            </text>
          </box>
        )}
      </For>
    </box>
  );
}

/** One labelled detail field: every label shares the workflow card's
 *  fixed label column, so values align across all panels. */
function FieldRow(props: { label: string; value: string | undefined }): JSX.Element {
  return (
    <box flexDirection="row">
      <box width={RUN_CARD_LABEL_WIDTH} flexShrink={0}>
        <text attributes={DIM} wrapMode="none">
          {props.label}
        </text>
      </box>
      <text wrapMode="word" flexGrow={1} minWidth={0}>
        {props.value ?? ""}
      </text>
    </box>
  );
}

/** One run's full detail, in one scrollable column. The panel shows either
 *  the overview of the run's panels or one panel's detail view, picked by
 *  `panel`; the overlay keeps the breadcrumb trail above it. */
export function CurrentRunView(props: {
  store: LiveStore;
  runId?: string;
  width?: number;
  panel?: CurrentRunPanel;
  focusedPanel?: CurrentRunPanel;
  openNodes: ReadonlySet<string>;
  onToggleNode: (path: string) => void;
  treeCursorPath?: string;
  onTreeCursor: (path: string) => void;
  onOpenPanel?: (panel: CurrentRunPanel) => void;
  accent: RGBA;
  successColor: RGBA;
  warningColor: RGBA;
  errorColor: RGBA;
  surfaceColor: RGBA;
}): JSX.Element {
  const view = () => (props.runId === undefined ? undefined : props.store.views().get(props.runId));
  const taskView = (): TaskListView | undefined =>
    props.runId === undefined ? undefined : props.store.taskViews().get(props.runId);
  const entry = () =>
    props.runId === undefined
      ? undefined
      : props.store.pickerCandidates().find((candidate) => candidate.entry.runId === props.runId)
          ?.entry;
  const status = () => runCardStatus(view(), props.runId !== undefined);
  const statusColor = () => {
    switch (status().color) {
      case "accent":
        return props.accent;
      case "success":
        return props.successColor;
      case "warning":
        return props.warningColor;
      case "error":
        return props.errorColor;
      default:
        return undefined;
    }
  };
  const rows = () => runCardRows({ view: view(), entry: entry(), runId: props.runId });
  const counts = () => taskCounts(taskView());
  const plan = () => planListModel(taskView());
  const invalidError = () => {
    const resolved = taskView();
    return resolved?.state === "invalid" ? resolved.error : undefined;
  };
  const noTasks = () => taskView() === undefined || taskView()?.state === "absent";
  const planStall = () => {
    const resolved = taskView();
    return resolved?.state === "valid" ? resolved.stall : null;
  };
  const currentNode = () => {
    const resolved = view();
    if (!resolved?.current) return undefined;
    return findNode(resolved.root, resolved.current.state);
  };
  const nodeLine = () => {
    const node = currentNode();
    if (node === undefined) return undefined;
    const visits = node.visits > 0 ? ` · visit ${node.visits}` : "";
    return `${node.title ?? node.id} · ${node.kind}${visits}`;
  };
  const nodeScript = () => {
    const node = currentNode();
    if (node?.kind !== "script" || node.file === undefined) return undefined;
    return scriptFileLabel(entry(), node.file);
  };
  const nodePrompt = () => {
    const node = currentNode();
    if (node?.kind !== "agent") return undefined;
    return promptPreview(node.prompt);
  };
  const nodeFullPrompt = () => {
    const node = currentNode();
    if (node?.kind !== "agent" || node.prompt === undefined) return undefined;
    const reflowed = reflowPrompt(node.prompt);
    return reflowed === "" ? undefined : reflowed;
  };
  const activity = () => {
    const resolved = view();
    return resolved ? currentActivityLabel(resolved) : undefined;
  };
  const hasNow = () => {
    const resolved = view();
    return resolved !== undefined && runHasCurrentNode(resolved);
  };
  const openPanel = (panel: CurrentRunPanel) => () => props.onOpenPanel?.(panel);

  return (
    <box flexDirection="column">
      <Show when={props.panel === undefined}>
        <box flexDirection="column">
          <WorkflowCard
            rows={rows()}
            status={status()}
            borderColor={statusColor()}
            surfaceColor={props.surfaceColor}
            focused={props.focusedPanel === "workflow"}
            onMouseDown={props.onOpenPanel ? openPanel("workflow") : undefined}
          />

          <Show when={view()}>
            {(resolved: () => PlanView) => (
              <box flexDirection="column">
                <Show when={hasProblem(resolved())}>
                  <Section
                    title="✗ needs attention"
                    color={props.errorColor}
                    surfaceColor={props.surfaceColor}
                  >
                    <Show when={resolved().workflowError}>
                      <text fg={props.errorColor} wrapMode="word">
                        workflow error: {resolved().workflowError}
                      </text>
                    </Show>
                    <Show when={resolved().crash}>
                      <text fg={props.errorColor} wrapMode="word">
                        crashed: {JSON.stringify(resolved().crash!.reason)} (attempt{" "}
                        {resolved().crash!.attempt})
                      </text>
                    </Show>
                    <Show when={resolved().stall}>
                      <text fg={props.errorColor} wrapMode="word">
                        {resolved().stall}
                      </text>
                    </Show>
                  </Section>
                </Show>

                <Show when={hasNow()}>
                  <Section
                    title={`current node${props.onOpenPanel ? " ›" : ""}`}
                    color={props.accent}
                    surfaceColor={props.surfaceColor}
                    focused={props.focusedPanel === "node"}
                    onMouseDown={props.onOpenPanel ? openPanel("node") : undefined}
                  >
                    <Show when={nodeLine()}>
                      <FieldRow label="node" value={nodeLine()} />
                    </Show>
                    <Show when={nodeScript()}>
                      <FieldRow label="script" value={nodeScript()} />
                    </Show>
                    <Show when={nodePrompt()}>
                      <FieldRow label="prompt" value={nodePrompt()} />
                    </Show>
                    <Show when={activity()}>
                      <FieldRow label="activity" value={activity()} />
                    </Show>
                  </Section>
                </Show>

                <Section
                  title={`plan${props.onOpenPanel ? " ›" : ""}`}
                  color={props.accent}
                  surfaceColor={props.surfaceColor}
                  focused={props.focusedPanel === "plan"}
                  onMouseDown={props.onOpenPanel ? openPanel("plan") : undefined}
                >
                  <Show when={counts()}>
                    {(resolvedCounts: () => TaskCounts) => {
                      const meter = () =>
                        progressMeter(
                          resolvedCounts().done,
                          resolvedCounts().total,
                          planBarWidth(props.width ?? 90),
                        );
                      return (
                        <box flexDirection="column">
                          <box flexDirection="row">
                            <box width={PLAN_COUNT_WIDTH} flexShrink={0}>
                              <text wrapMode="none">
                                {resolvedCounts().done}/{resolvedCounts().total}
                              </text>
                            </box>
                            <text fg={props.accent} wrapMode="none">
                              {meter().filled}
                            </text>
                            <text attributes={DIM} wrapMode="none">
                              {meter().empty}
                            </text>
                          </box>
                        </box>
                      );
                    }}
                  </Show>

                  <Show when={noTasks()}>
                    <text attributes={DIM}>no tasks recorded</text>
                  </Show>
                  <Show when={invalidError()}>
                    <text fg={props.errorColor} wrapMode="word">
                      tasks.json is invalid: {invalidError()}
                    </text>
                  </Show>
                  <Show when={plan()}>
                    {(resolvedPlan: () => PlanListModel) => (
                      <box flexDirection="column">
                        <text attributes={DIM}>
                          ... {formatPlanCount(resolvedPlan().doneCount)} done
                        </text>
                        <For each={resolvedPlan().rows}>
                          {(row) => (
                            <PlanListTaskRow
                              row={row}
                              accent={props.accent}
                              errorColor={props.errorColor}
                            />
                          )}
                        </For>
                        <Show when={resolvedPlan().toGo > 0}>
                          <text attributes={DIM}>
                            ... {formatPlanCount(resolvedPlan().toGo)} to go
                          </text>
                        </Show>
                      </box>
                    )}
                  </Show>
                  <Show when={planStall()}>
                    <text fg={props.errorColor} wrapMode="word">
                      {planStall()}
                    </text>
                  </Show>
                </Section>
              </box>
            )}
          </Show>
        </box>
      </Show>

      <Show when={props.panel === "workflow"}>
        <box flexDirection="column">
          <WorkflowCard
            rows={rows()}
            status={status()}
            borderColor={statusColor()}
            surfaceColor={props.surfaceColor}
          />
          <Show when={view()} fallback={<text attributes={DIM}>loading run…</text>}>
            {(resolved: () => PlanView) => (
              <Section title="workflow tree" color={props.accent} surfaceColor={props.surfaceColor}>
                <PlanGraph
                  view={resolved()}
                  accent={props.accent}
                  errorColor={props.errorColor}
                  isOpen={(path) => props.openNodes.has(path)}
                  toggleOpen={props.onToggleNode}
                  focusedPath={props.treeCursorPath}
                  onSelectPath={props.onTreeCursor}
                />
              </Section>
            )}
          </Show>
        </box>
      </Show>

      <Show when={props.panel === "node"}>
        <Section title="current node" color={props.accent} surfaceColor={props.surfaceColor}>
          <Show
            when={currentNode() !== undefined}
            fallback={<text attributes={DIM}>no active node</text>}
          >
            <Show when={nodeLine()}>
              <FieldRow label="node" value={nodeLine()} />
            </Show>
            <Show when={nodeScript()}>
              <FieldRow label="script" value={nodeScript()} />
            </Show>
            <Show when={nodeFullPrompt()}>
              <FieldRow label="prompt" value={nodeFullPrompt()} />
            </Show>
            <Show when={activity()}>
              <FieldRow label="activity" value={activity()} />
            </Show>
          </Show>
        </Section>
      </Show>

      <Show when={props.panel === "plan"}>
        <Section title="plan" color={props.accent} surfaceColor={props.surfaceColor}>
          <Show when={counts()}>
            {(resolvedCounts: () => TaskCounts) => {
              const meter = () =>
                progressMeter(
                  resolvedCounts().done,
                  resolvedCounts().total,
                  planBarWidth(props.width ?? 90),
                );
              return (
                <box flexDirection="row">
                  <box width={PLAN_COUNT_WIDTH} flexShrink={0}>
                    <text wrapMode="none">
                      {resolvedCounts().done}/{resolvedCounts().total}
                    </text>
                  </box>
                  <text fg={props.accent} wrapMode="none">
                    {meter().filled}
                  </text>
                  <text attributes={DIM} wrapMode="none">
                    {meter().empty}
                  </text>
                </box>
              );
            }}
          </Show>
          <Show when={noTasks()}>
            <text attributes={DIM}>no tasks recorded</text>
          </Show>
          <Show when={invalidError()}>
            <text fg={props.errorColor} wrapMode="word">
              tasks.json is invalid: {invalidError()}
            </text>
          </Show>
          <Show when={taskView()?.state === "valid"}>
            <TaskPane view={taskView()} accent={props.accent} errorColor={props.errorColor} />
          </Show>
        </Section>
      </Show>
    </box>
  );
}
