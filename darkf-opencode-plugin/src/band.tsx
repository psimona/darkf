/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui";
import { createTextAttributes } from "@opentui/core";
import { Show } from "solid-js";
import type { LiveStore } from "./store.ts";
import { type BandStatus, bandStatus } from "./summary.ts";

const DIM = createTextAttributes({ dim: true });

// The compact, always-visible tier (V1's `app_bottom` — the origin spec's
// "one line, visible regardless of what's on screen"). V2 publishes no
// bottom-of-screen slot, so the band claims the `app` slot instead: in the
// host shell (v2.4.5) that slot mounts as the route-content column's last
// child — a full-width strip below the prompt footer and the model info
// line, on the home and session screens alike. Which is V1's `app_bottom`
// position back, one claim instead of the per-screen pair this band carried
// briefly (`session.composer.top` + `home.footer.status`).
//
// The line is glyph-led (summary.ts's `bandStatus`): one fixed-width cell —
// the animated spinner while live, `✓` when the run ended, `✗` on a
// problem, each in the tone insights.ts assigns — then the status fields in
// their display order. No `darkf:` prefix: the six cells bought no
// information the host's own chrome doesn't already carry.
//
// Two facts, because the position is inferred from the host binary, not
// the docs (the docs only document `app` as a keymap-layer mount):
//
// - The glyph stays the strip's fixed first cell (`wrapMode="none"`); the
//   fields wrap (`wrapMode="word"`, the plugin's wrap everywhere else).
//   A long plan step title or problem detail flows onto further lines at
//   the fields' own left edge — a hanging indent, never a truncated
//   status. The wrap-happy history (the footer-row era stretched the
//   whole footer) must still not repeat: only the fields column wraps,
//   the glyph column never does.
// - The strip's height is the content's own — zero rows while idle, one
//   row for a short summary, more only when a long title demands them —
//   and this renders nothing when no run is live.
//
// Pending one live check (the same pending-empirical discipline the sizing
// spec set): confirm the strip really renders at the shell's bottom edge.
// If the host moves or reinterprets `app`-slot JSX, fall back to
// `session.composer.top` (own line above the input) plus a wrap-proof
// `prompt.footer.status` (inline, under the box).
export function registerBand(context: Plugin.Context, store: LiveStore): void {
  const accent = context.theme.text.action.primary.base;
  const errorColor = context.theme.text.feedback.error.base;
  context.ui.slot({
    append: "app",
    render: () => {
      const status = () => bandStatus(store);
      return (
        <Show when={status()}>
          {(resolved: () => BandStatus) => (
            <box paddingX={1} flexDirection="row" flexShrink={0}>
              <text
                fg={
                  resolved().tone === "error"
                    ? errorColor
                    : resolved().tone === "accent"
                      ? accent
                      : undefined
                }
                wrapMode="none"
              >
                {resolved().glyph}
              </text>
              <text wrapMode="word" flexGrow={1} flexShrink={1} minWidth={0}>
                {" "}
                {resolved().fields.join(" · ")}
              </text>
              <Show when={resolved().dismissable}>
                <box
                  onMouseDown={() => store.dismissEnded()}
                  flexShrink={0}
                  width={3}
                  alignItems="center"
                >
                  <text attributes={DIM}>×</text>
                </box>
              </Show>
            </box>
          )}
        </Show>
      );
    },
  });
}
