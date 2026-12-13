/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui";
import { Show } from "solid-js";
import type { LiveStore } from "./store.ts";
import { summaryLine } from "./summary.ts";

// The compact, always-visible tier (V1's `app_bottom` — the origin spec's
// "one line, visible regardless of what's on screen"). V2 publishes no
// bottom-of-screen slot, so the band claims the `app` slot instead: in the
// host shell (v2.4.5) that slot mounts as the route-content column's last
// child — a full-width strip below the prompt footer and the model info
// line, on the home and session screens alike. Which is V1's `app_bottom`
// position back, one claim instead of the per-screen pair this band carried
// briefly (`session.composer.top` + `home.footer.status`).
//
// Two guards, because the position is inferred from the host binary, not
// the docs (the docs only document `app` as a keymap-layer mount):
//
// - `wrapMode="none"` + `truncate` pin the summary to one row at any width.
//   The wrap-happy history (the footer-row era stretched the whole footer
//   over several lines) must not repeat wherever the host puts this strip.
// - The strip's height is the content's own, and this renders nothing when
//   no run is live — zero rows while idle.
//
// Pending one live check (the same pending-empirical discipline the sizing
// spec set): confirm the strip really renders at the shell's bottom edge.
// If the host moves or reinterprets `app`-slot JSX, fall back to
// `session.composer.top` (own line above the input) plus a wrap-proof
// `prompt.footer.status` (inline, under the box).
export function registerBand(context: Plugin.Context, store: LiveStore): void {
  context.ui.slot({
    append: "app",
    render: () => {
      const summary = () => summaryLine(store);
      return (
        <Show when={summary().length > 0}>
          <box paddingX={1} flexShrink={0}>
            <text wrapMode="none" truncate>
              {summary()}
            </text>
          </box>
        </Show>
      );
    },
  });
}
