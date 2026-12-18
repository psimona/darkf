/** @jsxImportSource @opentui/solid */

import { createTextAttributes, type RGBA } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import { EXIT } from "@psimona/darkf/src/core/index.ts";
import { Show } from "solid-js";
import type { PlanNode, PlanView, SupervisorStatus, TaskListView } from "./digest.ts";
import {
  currentActivityLabel,
  hasProblem,
  progressBar,
  statusGlyph,
  statusLabel,
  type TaskCounts,
  taskCounts,
  workflowCoverage,
} from "./insights.ts";
import { pickerOrder, runTitle } from "./locate.ts";
import { TaskPane } from "./run-view.tsx";
import type { LiveStore } from "./store.ts";

const BOLD = createTextAttributes({ bold: true });
const DIM = createTextAttributes({ dim: true });

/** Picks the run the single-run overlay shows: the requested live run, then
 *  the run bound to this panel's session, then the newest active run, then
 *  the retained ended run. `undefined` means there is nothing to show. */
export function selectCurrentRunId(
  store: LiveStore,
  sessionID: string,
  requestedRunId?: string,
): string | undefined {
  const activeIds = pickerOrder(
    store.pickerCandidates().filter((candidate) => candidate.active),
  ).map((candidate) => candidate.entry.runId);
  if (activeIds.length > 0) {
    if (requestedRunId !== undefined && activeIds.includes(requestedRunId)) return requestedRunId;
    const bound = activeIds.find(
      (runId) => store.bindingFor(runId)?.supervisorSessionID === sessionID,
    );
    if (bound !== undefined) return bound;
    return activeIds[0];
  }
  const ended = store.lastEnded();
  return ended !== undefined && store.views().has(ended.runId) ? ended.runId : undefined;
}

function formatDate(startedAt: number): string {
  const at = new Date(startedAt);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` +
    ` ${pad(at.getHours())}:${pad(at.getMinutes())}`
  );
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
  if (view.hasEnd || view.current?.state === EXIT) {
    return { glyph: "✓", label: "finished", color: "success" };
  }
  if (statusLabel(view) === "running") {
    return { glyph: statusGlyph(view), label: "running", color: "accent" };
  }
  return { glyph: statusGlyph(view), label: statusLabel(view), color: undefined };
}

function supervisorLabel(status: SupervisorStatus): string {
  if (status.type === "retry") {
    return `retrying (attempt ${status.attempt}) — ${status.message}`;
  }
  return status.type;
}

function breakdown(counts: TaskCounts): string | undefined {
  const parts: string[] = [];
  if (counts.inProgress > 0) parts.push(`${counts.inProgress} active`);
  if (counts.pending > 0) parts.push(`${counts.pending} pending`);
  if (counts.failed > 0) parts.push(`${counts.failed} failed`);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function Section(props: { title: string; color: RGBA; children: JSX.Element }): JSX.Element {
  return (
    <box flexDirection="column">
      <box flexDirection="row" gap={1}>
        <text fg={props.color}>▸</text>
        <text attributes={BOLD}>{props.title.toUpperCase()}</text>
      </box>
      {props.children}
    </box>
  );
}

function planBreakdown(counts: TaskCounts): string | undefined {
  if (counts.total > 0 && counts.done === counts.total) return "all done";
  return breakdown(counts);
}

/** One run's full detail, in one scrollable column. The panel answers three
 *  questions in order: what is this run, is anything wrong, and what is it
 *  doing now and what remains. */
export function CurrentRunView(props: {
  store: LiveStore;
  runId: string;
  accent: RGBA;
  successColor: RGBA;
  warningColor: RGBA;
  errorColor: RGBA;
  surfaceColor: RGBA;
}): JSX.Element {
  const view = () => props.store.views().get(props.runId);
  const taskView = (): TaskListView | undefined => props.store.taskViews().get(props.runId);
  const entry = () =>
    props.store.pickerCandidates().find((candidate) => candidate.entry.runId === props.runId)
      ?.entry;
  const title = () => {
    const resolved = view();
    if (resolved?.title) return resolved.title;
    const found = entry();
    return found ? runTitle(found) : props.runId;
  };
  const startedAt = () => {
    const started = entry()?.startedAt;
    return started !== undefined && started > 0 ? formatDate(started) : undefined;
  };
  const status = () => {
    const resolved = view();
    return resolved ? runStatus(resolved) : undefined;
  };
  const statusColor = () => {
    switch (status()?.color) {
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
  const counts = () => taskCounts(taskView());
  const coverage = () => {
    const resolved = view();
    return resolved ? workflowCoverage(resolved) : undefined;
  };
  const nodeLine = () => {
    const resolved = view();
    if (!resolved?.current) return undefined;
    const node = findNode(resolved.root, resolved.current.state);
    if (node === undefined) return undefined;
    const visits = node.visits > 0 ? ` · visit ${node.visits}` : "";
    return `${node.kind}${visits}`;
  };
  const activity = () => {
    const resolved = view();
    return resolved ? currentActivityLabel(resolved) : undefined;
  };
  const hasNow = () =>
    nodeLine() !== undefined || activity() !== undefined || view()?.supervisor !== undefined;

  return (
    <Show when={view()} fallback={<text attributes={DIM}>loading run…</text>}>
      {(resolved: () => PlanView) => (
        <box flexDirection="column" gap={1}>
          <box
            border
            borderColor={statusColor()}
            title={` ${status()?.glyph ?? ""} ${status()?.label.toUpperCase() ?? ""} `}
            titleColor={statusColor()}
            backgroundColor={props.surfaceColor}
            paddingX={1}
            paddingY={1}
            flexDirection="column"
            flexShrink={0}
          >
            <text attributes={BOLD} wrapMode="word">
              {title()}
            </text>
            <text attributes={DIM} wrapMode="word">
              run {props.runId}
              {startedAt() !== undefined ? ` · started ${startedAt()}` : ""}
            </text>
          </box>

          <Show when={hasProblem(resolved())}>
            <box
              flexDirection="column"
              border={["left"]}
              borderColor={props.errorColor}
              paddingLeft={1}
            >
              <text fg={props.errorColor} attributes={BOLD}>
                ✗ NEEDS ATTENTION
              </text>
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
            </box>
          </Show>

          <Show when={hasNow()}>
            <Section title="now" color={props.accent}>
              <Show when={nodeLine()}>
                <box flexDirection="row" gap={1}>
                  <text attributes={DIM}>node</text>
                  <text wrapMode="word" flexGrow={1} minWidth={0}>
                    {nodeLine()}
                  </text>
                </box>
              </Show>
              <Show when={activity()}>
                <box flexDirection="row" gap={1}>
                  <text attributes={DIM}>activity</text>
                  <text wrapMode="word" flexGrow={1} minWidth={0}>
                    {activity()}
                  </text>
                </box>
              </Show>
              <Show when={resolved().supervisor}>
                {(supervisor: () => NonNullable<PlanView["supervisor"]>) => (
                  <box flexDirection="column">
                    <box flexDirection="row" gap={1}>
                      <text attributes={DIM}>agent</text>
                      <text wrapMode="word" flexGrow={1} minWidth={0}>
                        {supervisorLabel(supervisor().status)}
                      </text>
                    </box>
                    <Show when={supervisor().lastMessage}>
                      <box flexDirection="row" gap={1}>
                        <text attributes={DIM}>│</text>
                        <text attributes={DIM} wrapMode="word" flexGrow={1} minWidth={0}>
                          {supervisor().lastMessage}
                        </text>
                      </box>
                    </Show>
                  </box>
                )}
              </Show>
            </Section>
          </Show>

          <Section title="plan" color={props.accent}>
            <Show when={counts()}>
              {(resolvedCounts: () => TaskCounts) => (
                <text wrapMode="word">
                  {progressBar(resolvedCounts().done, resolvedCounts().total, 10)}
                  {planBreakdown(resolvedCounts()) !== undefined
                    ? `  ${planBreakdown(resolvedCounts())}`
                    : ""}
                </text>
              )}
            </Show>
            <Show
              when={taskView() && taskView()!.state !== "absent"}
              fallback={<text attributes={DIM}>no tasks recorded</text>}
            >
              <TaskPane view={taskView()} accent={props.accent} errorColor={props.errorColor} />
            </Show>
          </Section>

          <Show when={coverage()}>
            {(resolvedCoverage: () => NonNullable<ReturnType<typeof workflowCoverage>>) => (
              <box flexDirection="row" gap={1}>
                <text attributes={DIM}>workflow</text>
                <text attributes={DIM} wrapMode="word" flexGrow={1} minWidth={0}>
                  {resolvedCoverage().visited} of {resolvedCoverage().total} nodes visited
                </text>
              </box>
            )}
          </Show>
        </box>
      )}
    </Show>
  );
}
