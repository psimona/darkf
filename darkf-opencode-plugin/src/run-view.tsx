/** @jsxImportSource @opentui/solid */
import { createTextAttributes, type RGBA } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import { DONE, type Task, type TaskStatus } from "@psimona/darkf/src/core/index.ts";
import { For, Show } from "solid-js";
import type { PlanNode, PlanView, TaskListView } from "./digest.ts";
import { BOLD_INVERSE, DIM_INVERSE, INVERSE, rowGutter } from "./row-focus.ts";

const TYPE_LABEL: Record<"agent" | "script", string> = {
  agent: "agent",
  script: "script",
};
const BOLD = createTextAttributes({ bold: true });
const DIM = createTextAttributes({ dim: true });
const TASK_GLYPHS: Record<TaskStatus, string> = {
  pending: "○",
  "in-progress": "●",
  done: "✓",
  failed: "✗",
};

export interface VisibleTreeRow {
  path: string;
  node: PlanNode;
}

/** Every visible row of the workflow tree in render order: a composite is
 *  followed by its children while manually open or active. Keyboard
 *  navigation and rendering share this expansion rule. */
export function visibleTreeRows(
  root: PlanNode[],
  isOpen: (path: string) => boolean,
): VisibleTreeRow[] {
  const rows: VisibleTreeRow[] = [];
  const visit = (nodes: PlanNode[], parentPath: string | undefined): void => {
    for (const node of nodes) {
      const path = parentPath === undefined ? node.id : `${parentPath}/${node.id}`;
      rows.push({ path, node });
      if (node.kind === "composite" && (isOpen(path) || node.active)) {
        visit(node.children ?? [], path);
      }
    }
  };
  visit(root, undefined);
  return rows;
}

/** A composite's expanded state is `isOpen(path) || node.active` — clicking
 *  toggles the manual half, and the active half follows execution on its
 *  own: a composite that was only auto-expanded (never clicked) collapses
 *  again the instant execution leaves it, with no extra bookkeeping.
 *
 *  `prefix` carries the accumulated `│   `/`    ` connectors from ancestor
 *  levels and `isLast` picks this node's own `├─ `/`└─ ` branch, so the
 *  tree reads like a standard directory listing instead of nested boxes. */
function renderNode(
  node: PlanNode,
  path: string,
  prefix: string,
  isLast: boolean,
  accent: RGBA,
  errorColor: RGBA,
  limit: string | null,
  isOpen: (path: string) => boolean,
  toggleOpen: (path: string) => void,
  focusedPath: string | undefined,
  onSelectPath: ((path: string) => void) | undefined,
): JSX.Element {
  const color = node.active ? accent : undefined;
  const branch = prefix + (isLast ? "└─ " : "├─ ");
  const dot = node.active ? "●" : "○";
  const visits = node.visits > 0 ? ` ×${node.visits}` : "";
  const wait = node.isCurrentLeaf && limit !== null ? limit : undefined;
  const focused = focusedPath === path;

  if (node.kind !== "composite") {
    return (
      <box flexDirection="column">
        <box flexDirection="row" onMouseDown={onSelectPath ? () => onSelectPath(path) : undefined}>
          {/* The connectors are structure, not content — dim, so the state id
              carries the row's weight and the eye follows the names, not the
              branches. The dot stays with the id: it is the live marker and
              rides the id's color (accent while active). */}
          <text attributes={focused ? DIM_INVERSE : DIM} wrapMode="none">
            {rowGutter(focused)}
            {branch}
          </text>
          <text
            fg={color}
            attributes={
              focused ? (node.active ? BOLD_INVERSE : INVERSE) : node.active ? BOLD : undefined
            }
            wrapMode="word"
          >
            {dot} {node.id}
          </text>
          <text attributes={focused ? DIM_INVERSE : DIM} wrapMode="none">
            {" · "}
            {TYPE_LABEL[node.kind]}
            {visits}
          </text>
        </box>
        <Show when={wait}>
          <text fg={accent} wrapMode="word">
            {"     "}⏳ {wait}
          </text>
        </Show>
      </box>
    );
  }

  const expanded = () => isOpen(path) || node.active;
  const childPrefix = prefix + (isLast ? "   " : "│  ");
  const children = node.children ?? [];
  return (
    <box flexDirection="column">
      <box
        flexDirection="row"
        onMouseDown={() => {
          onSelectPath?.(path);
          toggleOpen(path);
        }}
      >
        <text attributes={focused ? DIM_INVERSE : DIM} wrapMode="none">
          {rowGutter(focused)}
          {branch}
        </text>
        <text
          fg={color}
          attributes={
            focused ? (node.active ? BOLD_INVERSE : INVERSE) : node.active ? BOLD : undefined
          }
          wrapMode="word"
        >
          {dot} {expanded() ? "▾" : "▸"} {node.id}
        </text>
        <Show when={visits}>
          <text attributes={focused ? DIM_INVERSE : DIM} wrapMode="none">
            {visits}
          </text>
        </Show>
      </box>
      <Show when={expanded()}>
        <For each={children}>
          {(child, i) =>
            renderNode(
              child,
              `${path}/${child.id}`,
              childPrefix,
              i() === children.length - 1,
              accent,
              errorColor,
              limit,
              isOpen,
              toggleOpen,
              focusedPath,
              onSelectPath,
            )
          }
        </For>
      </Show>
    </box>
  );
}

/** The run's workflow graph with the current active node highlighted. The
 *  problems (workflow error, crash, stall) are `RunSummary`'s lines — one
 *  fact, one place, one wording; this graph only marks its own terminal
 *  state. */
export function PlanGraph(props: {
  view: PlanView;
  accent: RGBA;
  errorColor: RGBA;
  isOpen: (path: string) => boolean;
  toggleOpen: (path: string) => void;
  focusedPath?: string;
  onSelectPath?: (path: string) => void;
}): JSX.Element {
  return (
    <box flexDirection="column">
      <Show when={props.view.workflowError}>
        {/* The graph is empty on a broken definition; this names the empty
            state without repeating the error message the summary above
            already carries. */}
        <text attributes={DIM}>graph unavailable — workflow definition error</text>
      </Show>
      <For each={props.view.root}>
        {(node, i) =>
          renderNode(
            node,
            node.id,
            "",
            i() === props.view.root.length - 1,
            props.accent,
            props.errorColor,
            props.view.limit,
            props.isOpen,
            props.toggleOpen,
            props.focusedPath,
            props.onSelectPath,
          )
        }
      </For>
      <Show when={props.view.limit && props.view.root.length === 0}>
        <text fg={props.accent} wrapMode="word">
          ⏳ {props.view.limit}
        </text>
      </Show>
      <Show when={props.view.current?.state === DONE}>
        <text attributes={DIM}>✓ finished</text>
      </Show>
    </box>
  );
}

// One task row: status glyph, id, `must` marker, and title. The active row
// carries an accent left bar and bold text; done rows dim; failed rows use
// the error color. Only the active row adds its satisfies links.
function TaskRow(props: {
  task: Task;
  active: boolean;
  accent: RGBA;
  errorColor: RGBA;
}): JSX.Element {
  const task = props.task;
  const style = (() => {
    switch (task.status) {
      case "in-progress":
        return { fg: props.accent, attributes: BOLD };
      case "done":
        return { fg: undefined, attributes: DIM };
      case "failed":
        return { fg: props.errorColor, attributes: undefined };
      default:
        return { fg: undefined, attributes: undefined };
    }
  })();
  const must = task.priority === "must";
  return (
    <box flexDirection="column">
      <box flexDirection="row">
        <text fg={props.active ? props.accent : undefined}>{props.active ? "▌ " : "  "}</text>
        <text fg={style.fg} attributes={style.attributes} wrapMode="word" flexGrow={1} minWidth={0}>
          {TASK_GLYPHS[task.status]} {task.id}
          {must ? " · must" : ""} {task.title}
        </text>
      </box>
      <Show when={props.active && (task.satisfies?.length ?? 0) > 0}>
        <text attributes={DIM} wrapMode="word">
          {"    "}↳ {(task.satisfies ?? []).join(", ")}
        </text>
      </Show>
    </box>
  );
}

/** The run's plan/task tree, appearing once tasks.json exists. Absent is
 *  normal before the plan phase; invalid shows the parseTaskList error
 *  inline; valid renders the rows plus any stall warning. */
export function TaskPane(props: {
  view: TaskListView | undefined;
  accent: RGBA;
  errorColor: RGBA;
}): JSX.Element {
  const view = () => props.view;
  const valid = () => {
    const v = view();
    return v?.state === "valid" ? v : undefined;
  };
  const invalidError = () => {
    const v = view();
    return v?.state === "invalid" ? v.error : undefined;
  };
  return (
    <box flexDirection="column">
      <Show when={invalidError()}>
        <text fg={props.errorColor} wrapMode="word">
          tasks.json is invalid: {invalidError()}
        </text>
      </Show>
      <For each={valid()?.tasks ?? []}>
        {(task) => (
          <TaskRow
            task={task}
            active={valid()?.current?.id === task.id}
            accent={props.accent}
            errorColor={props.errorColor}
          />
        )}
      </For>
      <Show when={valid()?.stall}>
        <text fg={props.errorColor} wrapMode="word">
          {valid()?.stall}
        </text>
      </Show>
    </box>
  );
}
