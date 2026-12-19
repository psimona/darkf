import { Plugin } from "@opencode/plugin/tui";
import { registerBand } from "./band.tsx";
import { startHerdrReporter } from "./herdr-reporter.ts";
import { initOverlay, openOverlay, registerOverlayPanel } from "./overlay.tsx";
import { registerSidebar } from "./sidebar.tsx";
import { startStore } from "./store.ts";
import { registerPromptToggle } from "./toggle.tsx";

export default Plugin.define({
  id: "darkf.visualizer",
  async setup(context) {
    // The location this TUI instance opened. `context.location` is optional in
    // the type; the location data cache's default is the same directory.
    const directory = () =>
      context.location?.directory ?? context.data.location.default().directory;

    // Detecting a new run only binds it and starts the statusline; the
    // overlay opens when the user asks for it.
    const { store, dispose } = startStore(context, directory);

    initOverlay(context, store);
    registerOverlayPanel(context, store);
    registerBand(context, store);
    // The herdr reporter (spec: docs/specs/_built/herdr-statusline): same store,
    // started next to the band. The env gate lives inside the reporter, so
    // outside herdr this is a silent no-op for the whole session (REQ-4).
    const herdr = startHerdrReporter(store);
    registerSidebar(context, store);
    registerPromptToggle(context, store);

    // The command path to the overlay: the same registered panel contribution
    // as the footer toggle (see `openOverlay`), so opening never navigates.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "darkf.open",
          title: "Open darkf plan view",
          group: "darkf",
          palette: true,
          slash: { name: "darkf" },
          run() {
            openOverlay();
          },
        },
        {
          id: "darkf.status.dismiss",
          title: "Dismiss darkf statusline",
          group: "darkf",
          palette: true,
          run() {
            store.dismissEnded();
          },
        },
      ],
    }));

    // Clean unload (REQ-3, D-4): stop the reporter before the store, so no
    // tick fires during teardown. `stop` sends the idle + clear write only
    // if the reporter sent a state before; otherwise it stays silent.
    return () => {
      herdr.stop();
      dispose();
    };
  },
});
