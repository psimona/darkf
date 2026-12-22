/** @jsxImportSource @opentui/solid */
import { type Plugin, usePlugin } from "@opencode/plugin/tui";
import type { KeymapCommand, PanelInput } from "@opencode/plugin/tui/context";
import { createTextAttributes, type ScrollBoxRenderable } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import { type Accessor, createEffect, createSignal, For, Show } from "solid-js";
import {
  type CurrentRunPanel,
  CurrentRunView,
  panelCrumbs,
  runPanelList,
  selectCurrentRunId,
} from "./current-run.tsx";
import { flipInSet } from "./path-toggle.ts";
import { overviewPanels, RunOverview } from "./run-overview.tsx";
import { visibleTreeRows } from "./run-view.tsx";
import { clampIndex } from "./runs-tab.tsx";
import type { LiveStore } from "./store.ts";
import { bandStatus } from "./summary.ts";
import { setPanelOpen } from "./tiles.ts";
import { ToggleTab } from "./toggle-tab.tsx";

const BOLD = createTextAttributes({ bold: true });
const DIM = createTextAttributes({ dim: true });

// Module-level, not component-local — `openOverlay`/`closeOverlay` are called
// from `toggle.tsx`'s slot handler and `tui.tsx`'s command, none of which sit
// inside this module's own render tree. `undefined` = not initialized (setup
// hasn't run); once set, open state lives entirely in the host (an open panel
// under `PANEL_NAME` — `ui.panel.current()` — is an open overlay). `panel`
// holds the slot input captured at the claim's last render, so `openOverlay`
// can reach the contribution's own `focus` action from outside any render
// tree; `requestedRunId` carries the run the footer toggle asked for, consumed
// when the content mounts.
let registered:
  | {
      context: Plugin.Context;
      store: LiveStore;
      panel?: PanelInput;
      requestedRunId?: string;
    }
  | undefined;

/** Captures the context and store the overlay opens against. Called once
 *  from `setup`; before it runs, `openOverlay`/`closeOverlay` no-op. */
export function initOverlay(context: Plugin.Context, store: LiveStore): void {
  registered = { context, store };
}

/** The one `session.panel` contribution's content name — what `ui.panel.open`
 *  must select for the claim below to render. Plugin-prefixed, mirroring the
 *  existing `darkf.open` command id. */
export const PANEL_NAME = "darkf.panel";

/** Navigation requests made while the panel is already open: the sidebar
 *  click and the footer toggle can target another run without remounting. */
const [navigationRequest, setNavigationRequest] = createSignal<{
  runId?: string;
  seq: number;
}>({ seq: 0 });

/** Registers the overlay's home: one `session.panel` slot claim, added once
 *  from `tui.tsx`'s `setup`. The host owns the panel's layout and input scope,
 *  and `input.name` — set by `ui.panel.open` — selects which contribution
 *  renders, so this renders nothing until the panel is opened under
 *  `PANEL_NAME`. The panel is session-scoped, not a route: opening it never
 *  changes `router.current()`. Each render also captures the live input on
 *  the module state above: its `focus`/`close` actions are the panel-side
 *  half of `openOverlay`/`closeOverlay`. */
export function registerOverlayPanel(context: Plugin.Context, store: LiveStore): void {
  context.ui.slot({
    append: "session.panel",
    render: (input) => {
      const host = registered;
      if (host) host.panel = input;
      const open = () => input.name === PANEL_NAME;
      // Publish open state to the tile reads the sidebar still consults:
      // this claim render is the one place the host tells the plugin the
      // open name flipped.
      setPanelOpen(open());
      // Callback children, not element children: Bun's JSX transform builds
      // JSX children eagerly, so element children would mount OverlayContent
      // — its `usePlugin` read and its keymap layer — even while another name
      // is selected. The callback body runs only when this contribution's
      // name is selected.
      return (
        <Show when={open()}>
          {(_selected: Accessor<boolean>) => (
            <OverlayContent store={store} panel={input} runId={host?.requestedRunId} />
          )}
        </Show>
      );
    },
  });
}

/** Opens the overlay: the one `session.panel` contribution hosting the
 *  current-run view. `runId` — the footer toggle's bound run — seeds the
 *  selection when the content mounts; while the panel is already open, a
 *  newly observed run reaches it through the store's own poll tick. Never
 *  touches the router — the panel is session-scoped, not a route. Safe to
 *  call whether or not the overlay is already open. */
export function openOverlay(runId?: string): void {
  const host = registered;
  if (!host) return;
  host.requestedRunId = runId;
  setNavigationRequest((previous) => ({ runId, seq: previous.seq + 1 }));
  if (host.context.ui.panel.current()?.name === PANEL_NAME) {
    host.panel?.focus();
    return;
  }
  host.context.ui.panel.open(PANEL_NAME);
}

/** Closes the overlay: closes this plugin's active panel — a no-op when
 *  nothing is open, and never another plugin's panel. Closing stays explicit:
 *  the keyboard close is the plugin's own binding (`panelCloseCommand`,
 *  carried by `OverlayContent`'s keymap layer) and the mouse close is the
 *  footer badge's press, both landing on this same `ui.panel.close`. */
export function closeOverlay(): void {
  registered?.context.ui.panel.close();
}

/** The keymap-bound close action. Bound to `escape` to keep the muscle memory
 *  the dialog shipped; ids double as config keybind identifiers, so the
 *  binding is user-rebindable. Callers register it inside a layer whose
 *  lifetime is the panel content's mount, so the command is unreachable while
 *  no panel is open. */
export function panelCloseCommand(close: () => void): KeymapCommand {
  return {
    id: "darkf.panel.close",
    title: "Close darkf panel",
    group: "darkf",
    bind: "escape",
    run: () => close(),
  };
}

/** The overlay's content: the `darkf` run overview or one run's overview
 *  and panel details, with the breadcrumb trail on top, the panel-wide
 *  keymap layer, and the footer controls. */
function OverlayContent(props: {
  store: LiveStore;
  panel: PanelInput;
  runId?: string;
}): JSX.Element {
  const context = usePlugin();
  const accent = context.theme.text.action.primary.base;
  const successColor = context.theme.text.feedback.success.base;
  const warningColor = context.theme.text.feedback.warning.base;
  const errorColor = context.theme.text.feedback.error.base;
  const surfaceColor = context.theme.background.raised.base;

  let body: ScrollBoxRenderable | undefined;
  const [selectedRunId, setSelectedRunId] = createSignal<string | undefined>(
    selectCurrentRunId(props.store, props.panel.sessionID, props.runId),
  );
  const [panel, setPanel] = createSignal<CurrentRunPanel | undefined>(undefined);
  const [query, setQuery] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  const [panelCursor, setPanelCursor] = createSignal(0);
  const [openNodes, setOpenNodes] = createSignal<ReadonlySet<string>>(new Set());
  const [treeCursor, setTreeCursor] = createSignal<string | undefined>(undefined);

  createEffect(() => {
    const request = navigationRequest();
    if (request.seq === 0 || request.runId === undefined) return;
    setSelectedRunId(request.runId);
    setPanel(undefined);
    setPanelCursor(0);
    setOpenNodes(new Set<string>());
    setTreeCursor(undefined);
  });

  const rows = () => overviewPanels(props.store.pickerCandidates(), query()).all;
  const canResetStatus = () => bandStatus(props.store)?.dismissable === true;
  const selectedView = () => {
    const runId = selectedRunId();
    return runId === undefined ? undefined : props.store.views().get(runId);
  };
  const detailPanels = () => runPanelList(selectedView());
  const activePanel = (): CurrentRunPanel | undefined => {
    const list = detailPanels();
    return list[clampIndex(panelCursor(), list.length)];
  };
  const treeRows = () => {
    if (panel() !== "workflow") return [];
    const view = selectedView();
    return view === undefined ? [] : visibleTreeRows(view.root, (path) => openNodes().has(path));
  };
  const activeTreeRow = () => {
    const list = treeRows();
    if (list.length === 0) return undefined;
    const current = treeCursor();
    return list.find((row) => row.path === current) ?? list[0];
  };

  const moveCursor = (delta: -1 | 1): void => {
    const list = rows();
    if (list.length === 0) return;
    const index = clampIndex(cursor(), list.length);
    setCursor(clampIndex(index + delta, list.length));
  };
  const movePanelCursor = (delta: -1 | 1): void => {
    const list = detailPanels();
    if (list.length === 0) return;
    const index = clampIndex(panelCursor(), list.length);
    setPanelCursor(clampIndex(index + delta, list.length));
  };
  const moveTreeCursor = (delta: -1 | 1): void => {
    const list = treeRows();
    if (list.length === 0) return;
    const current = activeTreeRow();
    const index = current === undefined ? 0 : list.findIndex((row) => row.path === current.path);
    const next = list[clampIndex(index === -1 ? 0 : index + delta, list.length)];
    if (next !== undefined) setTreeCursor(next.path);
  };
  const toggleTreeCursor = (): void => {
    const row = activeTreeRow();
    if (row === undefined || row.node.kind !== "composite") return;
    setTreeCursor(row.path);
    setOpenNodes((previous) => flipInSet(previous, row.path));
  };
  const showPanel = (next: CurrentRunPanel | undefined): void => {
    setPanel(next);
    setTreeCursor(undefined);
  };
  const openCursor = (): void => {
    const list = rows();
    const row = list[clampIndex(cursor(), list.length)];
    if (row === undefined) return;
    setSelectedRunId(row.entry.runId);
    showPanel(undefined);
    setPanelCursor(0);
    setOpenNodes(new Set<string>());
  };
  const openSelectedPanel = (): void => {
    const next = activePanel();
    if (next === undefined) return;
    showPanel(next);
  };
  const openRun = (runId: string): void => {
    setSelectedRunId(runId);
    showPanel(undefined);
    setPanelCursor(0);
    setOpenNodes(new Set<string>());
  };
  const goRoot = (): void => {
    setSelectedRunId(undefined);
    showPanel(undefined);
    setPanelCursor(0);
    setOpenNodes(new Set<string>());
  };
  const goBack = (): void => {
    if (panel() !== undefined) {
      showPanel(undefined);
      return;
    }
    if (selectedRunId() !== undefined) goRoot();
  };
  const descend = (): void => {
    if (selectedRunId() === undefined) {
      openCursor();
      return;
    }
    if (panel() === "workflow") {
      toggleTreeCursor();
      return;
    }
    if (panel() === undefined) openSelectedPanel();
  };
  const moveUp = (): void => {
    if (selectedRunId() === undefined) moveCursor(-1);
    else if (panel() === undefined) movePanelCursor(-1);
    else if (panel() === "workflow" && treeRows().length > 0) moveTreeCursor(-1);
    else body?.scrollBy({ x: 0, y: -1 });
  };
  const moveDown = (): void => {
    if (selectedRunId() === undefined) moveCursor(1);
    else if (panel() === undefined) movePanelCursor(1);
    else if (panel() === "workflow" && treeRows().length > 0) moveTreeCursor(1);
    else body?.scrollBy({ x: 0, y: 1 });
  };
  const openPanel = (next: CurrentRunPanel): void => {
    const index = detailPanels().indexOf(next);
    if (index >= 0) setPanelCursor(index);
    showPanel(next);
  };

  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "darkf.panel.up",
        title: "Previous run, panel, or scroll up",
        group: "darkf",
        bind: "up",
        run: moveUp,
      },
      {
        id: "darkf.panel.down",
        title: "Next run, panel, or scroll down",
        group: "darkf",
        bind: "down",
        run: moveDown,
      },
      {
        id: "darkf.panel.open",
        title: "Open selected run or panel",
        group: "darkf",
        bind: "return,right",
        run: descend,
      },
      {
        id: "darkf.panel.back",
        title: "Back to previous view",
        group: "darkf",
        bind: "backspace,left",
        run: goBack,
      },
      panelCloseCommand(() => props.panel.close()),
    ],
    bindings: [
      "darkf.panel.up",
      "darkf.panel.down",
      "darkf.panel.open",
      "darkf.panel.back",
      "darkf.panel.close",
    ],
  }));

  const trail = () => (selectedRunId() === undefined ? [] : panelCrumbs(panel()));
  const footerHint = (): string => {
    if (selectedRunId() === undefined) return "↑↓ select · enter/→ open · esc close";
    if (panel() === "workflow") return "↑↓ select · enter/→ toggle · ←/⌫ back · esc close";
    if (panel() !== undefined) return "↑↓ scroll · ←/⌫ back · esc close";
    return "↑↓ select · enter/→ open · ←/⌫ back · esc close";
  };

  return (
    <box flexDirection="column" height="100%" padding={1} focusable={true}>
      <box flexDirection="row" gap={1} flexShrink={0}>
        <box onMouseDown={goRoot}>
          <text fg={accent} attributes={BOLD}>
            darkf
          </text>
        </box>
        <Show when={selectedRunId() !== undefined}>
          <For each={trail()}>
            {(crumb, i) => {
              const last = () => i() === trail().length - 1;
              return (
                <box flexDirection="row" gap={1}>
                  <text attributes={DIM}>›</text>
                  <box
                    onMouseDown={() => {
                      if (!last()) setPanel(undefined);
                    }}
                  >
                    <text attributes={last() ? undefined : DIM}>{crumb}</text>
                  </box>
                </box>
              );
            }}
          </For>
        </Show>
      </box>
      <scrollbox
        ref={(el: ScrollBoxRenderable) => {
          body = el;
        }}
        flexGrow={1}
        minHeight={0}
        scrollY
        focusable={false}
      >
        <Show
          when={selectedRunId()}
          fallback={
            <RunOverview
              store={props.store}
              query={query()}
              onQuery={(next: string) => {
                setQuery(next);
                setCursor(0);
              }}
              cursor={cursor()}
              onCursor={setCursor}
              onOpen={openRun}
              accent={accent}
              errorColor={errorColor}
              surfaceColor={surfaceColor}
            />
          }
        >
          {(selected: Accessor<string>) => (
            <CurrentRunView
              store={props.store}
              runId={selected()}
              width={props.panel.width}
              panel={panel()}
              focusedPanel={panel() === undefined ? activePanel() : undefined}
              openNodes={openNodes()}
              onToggleNode={(path) => setOpenNodes((previous) => flipInSet(previous, path))}
              treeCursorPath={panel() === "workflow" ? activeTreeRow()?.path : undefined}
              onTreeCursor={setTreeCursor}
              onOpenPanel={openPanel}
              accent={accent}
              successColor={successColor}
              warningColor={warningColor}
              errorColor={errorColor}
              surfaceColor={surfaceColor}
            />
          )}
        </Show>
      </scrollbox>
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <text attributes={DIM}>{footerHint()}</text>
        <box flexDirection="row" gap={2} alignItems="center">
          <Show when={canResetStatus()}>
            <box onMouseDown={() => props.store.dismissEnded()} flexShrink={0}>
              <text>reset status</text>
            </box>
          </Show>
          <ToggleTab
            active={true}
            width={6}
            rows={2}
            accent={accent}
            onPress={() => props.panel.close()}
          />
        </box>
      </box>
    </box>
  );
}
