/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui";
import { createTextAttributes, type RGBA } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import { Show } from "solid-js";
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
import type { LiveStore } from "./store.ts";
import { tileRunIds } from "./tiles.ts";

const BOLD = createTextAttributes({ bold: true });
const DIM = createTextAttributes({ dim: true });

/** The run's compact summary — the detail view's `RunSummary` order at
 *  sidebar density: status line (shared glyph + status word, elapsed), then
 *  the problems, then plan progress, current node, supervisor, and coverage
 *  last as the dimmest fact. Shared by the sidebar and the tile grid so
 *  every overview surface reads the same. */
export function CompactRunView(props: {
  view: PlanView;
  taskView?: TaskListView;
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
          <text wrapMode="word">
            tasks {progressBar(resolved().done, resolved().total, 8)} {resolved().done}/
            {resolved().total}
            {resolved().failed > 0 ? ` · ${resolved().failed} failed` : ""}
          </text>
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

// The run bound to this session, if any — never ambiguous at this tier,
// since the slot input already carries the session (see spec: Multiple
// live runs). Returns the `runId` alongside the view: suppression below
// checks tile membership by `runId`, and the view alone can't answer it.
function runForSession(
  store: LiveStore,
  sessionID: string,
): { runId: string; view: PlanView } | undefined {
  for (const [runId, view] of store.views()) {
    if (store.bindingFor(runId)?.supervisorSessionID === sessionID) return { runId, view };
  }
  return undefined;
}

/** What the `sidebar.content` slot renders for this session, after decision
 *  12's duplication suppression: the run bound to the session, unless the
 *  open panel currently shows that same run as a tile — then `undefined`,
 *  the same render-nothing the no-bound-run case gets. */
export function sidebarRunForSession(store: LiveStore, sessionID: string): PlanView | undefined {
  const resolved = runForSession(store, sessionID);
  if (resolved === undefined) return undefined;
  if (tileRunIds(store).includes(resolved.runId)) return undefined;
  return resolved.view;
}

/** The `sidebar.content` slot — detailed, per-session (see spec: Three
 *  tiers, not one). Renders nothing when this session has no bound run, and
 *  nothing when that run is currently shown as a tile in the open panel —
 *  decision 12's suppression of the duplicate, via `sidebarRunForSession`. */
export function registerSidebar(context: Plugin.Context, store: LiveStore): void {
  context.ui.slot({
    append: "sidebar.content",
    render: (props: { readonly sessionID: string }) => {
      const view = () => sidebarRunForSession(store, props.sessionID);
      const accent = () => context.theme.text.action.primary.base;
      const errorColor = () => context.theme.text.feedback.error.base;

      return (
        <Show when={view() !== undefined}>
          <box flexDirection="column" title="darkf">
            <CompactRunView
              view={view()!}
              taskView={store.taskViews().get(view()!.runId)}
              accent={accent()}
              errorColor={errorColor()}
            />
          </box>
        </Show>
      );
    },
  });
}
