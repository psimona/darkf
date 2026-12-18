// The spinner glyph set (r14): braille dots, one frame per spinner step.
// Small on purpose — the step is 250ms (`SPIN_MS` in store.ts), so this set
// loops in 2.5s. Its own module, not `runs-tab.tsx`: the status band animates
// with the same frames, and the band must not pull a JSX view module into
// its import graph to get ten strings. Every frame is exactly one terminal
// cell wide, which is what keeps every surface that animates with it at a
// fixed width.

/** The frames, in walk order. */
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** The glyph for one spinner step: `tick` is the store's monotonic counter
 *  (`spinTick`), advancing once per `SPIN_MS`, so consecutive steps walk
 *  the set in order, wrapping at the end. Every consumer reading the same
 *  counter spins in step — the frame comes from the store's own timer,
 *  never a timer of its own. */
export function spinnerFrame(tick: number): string {
  return SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
}
