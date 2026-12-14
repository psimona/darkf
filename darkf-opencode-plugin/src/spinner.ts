// The spinner glyph set (r14): braille dots, one frame per store poll tick.
// Small on purpose — the tick is 1s, so this set loops in 10s. Its own
// module, not `runs-tab.tsx`: the status band animates with the same frames,
// and the band must not pull a JSX view module into its import graph to get
// ten strings. Every frame is exactly one terminal cell wide, which is what
// keeps every surface that animates with it at a fixed width.

/** The frames, in walk order. */
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** How many frames one poll tick advances. The tick is 1s, and one frame
 *  per second reads as stuck; each tick skips this many frames around the
 *  circle instead — three steps a second, the full loop in ~3.3s. One dial
 *  for every surface that spins, so they all speed up together. Tune here. */
const FRAMES_PER_TICK = 3;

/** The glyph for one poll tick: `tick` is the store's monotonic 1s counter,
 *  so consecutive ticks walk the set in order, wrapping at the end. Every
 *  consumer reading the same counter spins in step — the frame comes from
 *  the existing poll loop, never a timer of its own. */
export function spinnerFrame(tick: number): string {
  return SPINNER_FRAMES[Math.floor(tick * FRAMES_PER_TICK) % SPINNER_FRAMES.length];
}
