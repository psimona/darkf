import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RegistryEntry } from "@psimona/darkf";
import { CrashKind } from "@psimona/darkf/src/core/index.ts";
import type { PlanView } from "./digest.ts";
import { startHerdrReporter } from "./herdr-reporter.ts";
import type { PickerEntry } from "./locate.ts";
import type { LiveStore } from "./store.ts";

// The reporter's checks (docs/specs/_built/herdr-statusline/design.md): it reads
// the three herdr variables once (REQ-4), recomputes on each poll tick and
// sends only on change (D-6), reads a run's end state exactly once
// (REQ-8, REQ-9), and reports idle with a cleared `display_agent` at a
// clean unload after a written state (REQ-3). Ticks are driven through the
// reporter's subscription seam: bun test resolves solid-js to its server
// build, whose effects never re-fire, so the reactive wiring itself is
// verified in the TUI (design.md, delivery step 4). Everything the seam
// calls — the gates, the change check, the end read, the unload — is the
// production code.

interface ParsedRequest {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

interface AgentReport {
  state: string;
  message: unknown;
}

interface MetaReport {
  display_agent: unknown;
  clear_display_agent: unknown;
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** A moment for silence and disposal to prove themselves in. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A real `AF_UNIX` server that collects every JSON line it receives. */
function listen(): {
  path: string;
  lines: string[];
  stop: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), "herdr-reporter-test-"));
  const path = join(dir, "herdr.sock");
  const decoder = new TextDecoder();
  const lines: string[] = [];
  const server = Bun.listen({
    unix: path,
    socket: {
      data(_socket, chunk) {
        for (const line of decoder.decode(chunk).split("\n")) {
          if (line !== "") lines.push(line);
        }
      },
      error() {},
    },
  });
  return {
    path,
    lines,
    stop: () => {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The three variables the reporter gates on, all set for this server. */
function envFor(path: string): Record<string, string | undefined> {
  return { HERDR_ENV: "desktop", HERDR_SOCKET_PATH: path, HERDR_PANE_ID: "pane-1" };
}

function agents(lines: string[]): AgentReport[] {
  return lines
    .map((line) => JSON.parse(line) as ParsedRequest)
    .filter((r) => r.method === "pane.report_agent")
    .map((r) => ({ state: r.params.state as string, message: r.params.message }));
}

function metas(lines: string[]): MetaReport[] {
  return lines
    .map((line) => JSON.parse(line) as ParsedRequest)
    .filter((r) => r.method === "pane.report_metadata")
    .map((r) => ({
      display_agent: r.params.display_agent,
      clear_display_agent: r.params.clear_display_agent,
    }));
}

// A minimal `PlanView`, only the fields the rule reads — same cast style as
// herdr-report.test.ts. `runStartedAt` and `runtimeMs` stay unset so the
// band line carries no elapsed and tick comparisons stay deterministic.
function view(current: PlanView["current"], extra: Partial<PlanView> = {}, runId = "r"): PlanView {
  return {
    runId,
    root: [],
    current,
    crash: undefined,
    stall: null,
    ...extra,
  } as unknown as PlanView;
}

/** A `LiveStore` over plain closures (the accessors are read untracked) plus
 *  the tick seam: `harness.tick()` is one pass of the reporter — in the TUI
 *  the first pass is the subscription effect's creation-time run. */
function harness() {
  let currentViews: ReadonlyMap<string, PlanView> = new Map();
  let picker: PickerEntry[] = [];
  let lastEnded: PlanView | undefined;
  let ticks = 0;
  let driver: (() => void) | undefined;
  const store: LiveStore = {
    views: () => currentViews,
    taskViews: () => new Map(),
    pickerCandidates: () => picker,
    bindingFor: () => undefined,
    lastEnded: () => lastEnded,
    dismissEnded: () => {
      lastEnded = undefined;
    },
    tick: () => ticks,
    spinTick: () => 0,
  };
  return {
    store,
    show: (ids: string[], views: PlanView[], ended?: PlanView) => {
      currentViews = new Map(views.map((v) => [v.runId, v]));
      picker = ids.map((runId) => ({ entry: { runId } as RegistryEntry, active: true }));
      lastEnded = ended;
    },
    bumpTick: () => {
      ticks += 1;
    },
    tick: () => driver?.(),
    start: (env: Record<string, string | undefined>) =>
      startHerdrReporter(store, env, (onTick) => {
        driver = onTick;
        return () => {
          driver = undefined;
        };
      }),
    get subscribed() {
      return driver !== undefined;
    },
  };
}

describe("startHerdrReporter — env gate (REQ-4)", () => {
  for (const missing of ["HERDR_ENV", "HERDR_SOCKET_PATH", "HERDR_PANE_ID"] as const) {
    test(`a missing ${missing} keeps the whole session silent, stop included`, async () => {
      const server = listen();
      try {
        const env = envFor(server.path);
        delete env[missing];
        const h = harness();
        h.show(["r"], [view({ state: "implement", phase: "verify" })]);
        const reporter = h.start(env);
        h.tick();
        await pause(50);
        expect(server.lines).toHaveLength(0);
        expect(h.subscribed).toBe(false); // never subscribed: nothing to tear down
        reporter.stop(); // nothing was ever written: the unload sends nothing too
        await pause(50);
        expect(server.lines).toHaveLength(0);
      } finally {
        server.stop();
      }
    });
  }
});

describe("startHerdrReporter — live runs and the change check (REQ-1, REQ-2, REQ-7, D-6)", () => {
  test("a run live at the first pass reports its band line as working with display_agent (REQ-1, D-3)", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(["r"], [view({ state: "implement", phase: "verify" })]);
      const reporter = h.start(envFor(server.path));
      try {
        h.tick();
        await until(() => server.lines.length >= 2, "the first report");
        expect(agents(server.lines)[0]).toEqual({
          state: "working",
          message: "darkf: implement (verify)",
        });
        expect(metas(server.lines)[0]).toEqual({
          display_agent: "darkf: implement (verify)",
          clear_display_agent: false,
        });
      } finally {
        reporter.stop();
      }
    } finally {
      server.stop();
    }
  });

  test("an unchanged status sends nothing; a change sends again (D-6)", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(["r"], [view({ state: "implement", phase: "run" })]);
      const reporter = h.start(envFor(server.path));
      try {
        h.tick();
        await until(() => server.lines.length >= 2, "the first report");
        h.tick();
        h.tick();
        await pause(50);
        expect(server.lines).toHaveLength(2); // same report twice → silent

        h.show(
          ["r"],
          [view({ state: "implement", phase: "run" }, { stall: "no journal progress for 120s" })],
        );
        h.tick();
        await until(() => server.lines.length >= 4, "the blocked report");
        expect(agents(server.lines)[1]).toEqual({
          state: "blocked",
          message: "darkf: no journal progress for 120s",
        });

        h.show(["r"], [view({ state: "implement", phase: "run" })]);
        h.tick();
        await until(() => server.lines.length >= 6, "the recovered report");
        expect(agents(server.lines)[2]).toEqual({
          state: "working",
          message: "darkf: implement (run)",
        });
        expect(agents(server.lines)).toHaveLength(3);
      } finally {
        reporter.stop();
      }
    } finally {
      server.stop();
    }
  });

  test("two live runs with one stalled report blocked with the count; the survivor then takes over (REQ-7)", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(
        ["a", "b"],
        [
          view({ state: "implement", phase: "run" }, {}, "a"),
          view(null, { stall: "no journal progress for 200s" }, "b"),
        ],
      );
      const reporter = h.start(envFor(server.path));
      try {
        h.tick();
        await until(() => server.lines.length >= 2, "the counted report");
        expect(agents(server.lines)[0]).toEqual({
          state: "blocked",
          message: "2 darkf runs active",
        });

        h.show(["a"], [view({ state: "implement", phase: "run" }, {}, "a")]);
        h.tick();
        await until(() => server.lines.length >= 4, "the live run's report");
        expect(agents(server.lines)[1]).toEqual({
          state: "working",
          message: "darkf: implement (run)",
        });
      } finally {
        reporter.stop();
      }
    } finally {
      server.stop();
    }
  });
});

describe("startHerdrReporter — end of a run (REQ-8, REQ-9)", () => {
  test("a run that ends with success reports idle once (REQ-8)", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(["r"], [view({ state: "implement", phase: "run" })]);
      const reporter = h.start(envFor(server.path));
      try {
        h.tick();
        await until(() => server.lines.length >= 2, "the live report");
        const ended = view(null);
        h.show([], [ended], ended);
        h.tick();
        await until(() => server.lines.length >= 4, "the end report");
        expect(agents(server.lines)[1]).toEqual({ state: "idle", message: "darkf: finished" });
        expect(metas(server.lines)[1]?.display_agent).toBe("darkf: finished");

        h.tick(); // the end read fires once: the next pass has no previous ids
        await pause(50);
        expect(server.lines).toHaveLength(4);
      } finally {
        reporter.stop();
      }
    } finally {
      server.stop();
    }
  });

  test("a run that crashes reports blocked once with the failure text (REQ-9)", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(["r"], [view({ state: "implement", phase: "run" })]);
      const reporter = h.start(envFor(server.path));
      try {
        h.tick();
        await until(() => server.lines.length >= 2, "the live report");
        const ended = view(null, { crash: { reason: CrashKind.MaxSteps, attempt: 3 } });
        h.show([], [ended], ended);
        h.tick();
        await until(() => server.lines.length >= 4, "the failure report");
        expect(agents(server.lines)[1]).toEqual({
          state: "blocked",
          message: 'darkf: crashed — "max-steps" (attempt 3)',
        });

        h.tick();
        await pause(50);
        expect(server.lines).toHaveLength(4);
      } finally {
        reporter.stop();
      }
    } finally {
      server.stop();
    }
  });

  test("a run that ends with a failed exit reports blocked once (REQ-9)", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(["r"], [view({ state: "implement", phase: "run" })]);
      const reporter = h.start(envFor(server.path));
      try {
        h.tick();
        await until(() => server.lines.length >= 2, "the live report");
        // The failed-exit end view: no crash record, no workflow error,
        // `current` null like a success's — only `endOutcome` proves it.
        const ended = view(null, { endOutcome: "failed" });
        h.show([], [ended], ended);
        h.tick();
        await until(() => server.lines.length >= 4, "the failure report");
        expect(agents(server.lines)[1]).toEqual({
          state: "blocked",
          message: "darkf: failed exit",
        });

        h.tick();
        await pause(50);
        expect(server.lines).toHaveLength(4);
      } finally {
        reporter.stop();
      }
    } finally {
      server.stop();
    }
  });
});

describe("startHerdrReporter — dismissed statusline", () => {
  test("dismissing the retained end line clears herdr's state and display_agent", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(["r"], [view({ state: "implement", phase: "run" })]);
      const reporter = h.start(envFor(server.path));
      try {
        h.tick();
        await until(() => server.lines.length >= 2, "the live report");
        const ended = view(null);
        h.show([], [ended], ended);
        h.tick();
        await until(() => server.lines.length >= 4, "the end report");

        h.store.dismissEnded();
        h.tick();
        await until(() => server.lines.length >= 6, "the clear report");
        expect(agents(server.lines)[2]).toEqual({ state: "idle", message: null });
        expect(metas(server.lines)[2]).toEqual({
          display_agent: null,
          clear_display_agent: true,
        });

        h.tick(); // cleared once: no more passes write anything
        await pause(50);
        expect(server.lines).toHaveLength(6);

        reporter.stop(); // already cleared: unload sends nothing more
        await pause(50);
        expect(server.lines).toHaveLength(6);
      } finally {
        reporter.stop();
      }
    } finally {
      server.stop();
    }
  });

  test("a run after dismissal reports again and unload still clears", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(["r"], [view({ state: "implement", phase: "run" })]);
      const reporter = h.start(envFor(server.path));
      try {
        h.tick();
        await until(() => server.lines.length >= 2, "the live report");
        const ended = view(null);
        h.show([], [ended], ended);
        h.tick();
        await until(() => server.lines.length >= 4, "the end report");
        h.store.dismissEnded();
        h.tick();
        await until(() => server.lines.length >= 6, "the clear report");

        h.show(["r"], [view({ state: "implement", phase: "run" })]);
        h.tick();
        await until(() => server.lines.length >= 8, "the next live report");
        expect(agents(server.lines)[3]).toEqual({
          state: "working",
          message: "darkf: implement (run)",
        });

        reporter.stop();
        await until(() => server.lines.length >= 10, "the unload report");
        expect(agents(server.lines)[4]).toEqual({ state: "idle", message: null });
        expect(metas(server.lines)[4]).toEqual({
          display_agent: null,
          clear_display_agent: true,
        });
      } finally {
        reporter.stop();
      }
    } finally {
      server.stop();
    }
  });
});

describe("startHerdrReporter — clean unload (REQ-3, REQ-6)", () => {
  test("after a written state, stop reports idle and clears display_agent, once (REQ-3)", async () => {
    const server = listen();
    try {
      const h = harness();
      h.show(["r"], [view({ state: "implement", phase: "run" })]);
      const reporter = h.start(envFor(server.path));
      h.tick();
      await until(() => server.lines.length >= 2, "the live report");
      reporter.stop();
      await until(() => server.lines.length >= 4, "the unload report");
      expect(agents(server.lines)[1]).toEqual({ state: "idle", message: null });
      expect(metas(server.lines)[1]).toEqual({ display_agent: null, clear_display_agent: true });
      expect(h.subscribed).toBe(false);

      h.tick(); // disposed: no pass reaches the reporter past stop()
      await pause(50);
      expect(server.lines).toHaveLength(4);
    } finally {
      server.stop();
    }
  });

  test("with nothing ever written, stop sends nothing (REQ-6)", async () => {
    const server = listen();
    try {
      const h = harness();
      const reporter = h.start(envFor(server.path));
      h.tick(); // nothing live: no report, no write
      await pause(50);
      reporter.stop();
      await pause(50);
      expect(server.lines).toHaveLength(0);
    } finally {
      server.stop();
    }
  });
});

describe("startHerdrReporter — failures stay silent (REQ-5)", () => {
  test("a socket path that does not exist never throws, on ticks or at unload", async () => {
    const missing = join(tmpdir(), `herdr-reporter-test-missing-${Date.now()}`);
    const h = harness();
    h.show(["r"], [view({ state: "implement", phase: "run" })]);
    const reporter = h.start(envFor(missing));
    expect(() => h.tick()).not.toThrow();
    await pause(50);
    expect(() => reporter.stop()).not.toThrow();
  });
});

test("every state the reporter ever sends is one herdr 0.9.5 accepts (CON-1)", async () => {
  const server = listen();
  try {
    const h = harness();
    h.show(["r"], [view({ state: "implement", phase: "run" })]);
    const reporter = h.start(envFor(server.path));
    h.tick();
    await until(() => server.lines.length >= 2, "the live report");
    h.show(["r"], [view(null, { stall: "no journal progress for 130s" })]);
    h.tick();
    await until(() => server.lines.length >= 4, "the blocked report");
    const ended = view(null);
    h.show([], [ended], ended);
    h.tick();
    await until(() => server.lines.length >= 6, "the end report");
    reporter.stop();
    await until(() => server.lines.length >= 8, "the unload report");
    const states = agents(server.lines).map((a) => a.state);
    expect(states).toEqual(["working", "blocked", "idle", "idle"]);
    const accepted = new Set(["idle", "working", "blocked"]);
    for (const state of states) expect(accepted.has(state)).toBe(true);
  } finally {
    server.stop();
  }
});
