/** @jsxImportSource @opentui/solid */
import { type Plugin, usePlugin } from "@opencode/plugin/tui";
import type { KeymapCommand, PanelInput } from "@opencode/plugin/tui/context";
import { createTextAttributes, type ScrollBoxRenderable } from "@opentui/core";
import type { JSX } from "@opentui/solid/jsx-runtime";
import { type Accessor, createSignal, For, Show } from "solid-js";
import {
  type CurrentRunPanel,
  CurrentRunView,
  panelCrumbs,
  selectCurrentRunId,
} from "./current-run.tsx";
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

/** The overlay's content: one current-run view inside the panel, with the
 *  panel-wide keymap layer (close on Escape, scroll with up/down) and the
 *  footer controls (reset statusline when an ended line is retained and
 *  close badge). */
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
  const [panel, setPanel] = createSignal<CurrentRunPanel | undefined>(undefined);

  const runId = () => selectCurrentRunId(props.store, props.panel.sessionID, props.runId);
  const canResetStatus = () => bandStatus(props.store)?.dismissable === true;

  context.keymap.layer(() => ({
    mode: "global",
    commands: [
      {
        id: "darkf.panel.scroll.up",
        title: "Scroll run detail up",
        group: "darkf",
        bind: "up",
        run: () => body?.scrollBy({ x: 0, y: -1 }),
      },
      {
        id: "darkf.panel.scroll.down",
        title: "Scroll run detail down",
        group: "darkf",
        bind: "down",
        run: () => body?.scrollBy({ x: 0, y: 1 }),
      },
      {
        id: "darkf.panel.back",
        title: "Back to current run",
        group: "darkf",
        bind: "backspace",
        run: () => setPanel(undefined),
      },
      panelCloseCommand(() => props.panel.close()),
    ],
    bindings: [
      "darkf.panel.scroll.up",
      "darkf.panel.scroll.down",
      "darkf.panel.back",
      "darkf.panel.close",
    ],
  }));

  return (
    <box flexDirection="column" height="100%" padding={1} focusable={true}>
      <box flexDirection="row" gap={1} flexShrink={0}>
        <box onMouseDown={() => setPanel(undefined)}>
          <text fg={accent} attributes={BOLD}>
            darkf
          </text>
        </box>
        <Show when={runId() !== undefined}>
          <For each={panelCrumbs(panel())}>
            {(crumb, i) => (
              <box flexDirection="row" gap={1}>
                <text attributes={DIM}>›</text>
                <box
                  onMouseDown={() => {
                    if (i() < panelCrumbs(panel()).length - 1) setPanel(undefined);
                  }}
                >
                  <text attributes={i() === panelCrumbs(panel()).length - 1 ? undefined : DIM}>
                    {crumb}
                  </text>
                </box>
              </box>
            )}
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
        <CurrentRunView
          store={props.store}
          runId={runId()}
          width={props.panel.width}
          panel={panel()}
          onOpenPanel={setPanel}
          accent={accent}
          successColor={successColor}
          warningColor={warningColor}
          errorColor={errorColor}
          surfaceColor={surfaceColor}
        />
      </scrollbox>
      <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <text attributes={DIM}>
          ↑↓ scroll
          {panel() === undefined ? "" : " · ⌫ back"}
        </text>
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
