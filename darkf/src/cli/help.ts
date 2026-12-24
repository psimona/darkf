// `darkf --help`, `darkf help <command>`, `darkf <command> --help`
// (docs/specs/_built/cli-help/spec.md). Pure: it turns argv into text and an exit
// code, or returns null when argv is not a help request. `main()` calls it
// before the update gate and the skills probe, so help stays offline and
// writes no state. The dispatch chain in index.ts stays as it is; a test
// compares its command names with this table (REQ-5).

export interface CommandHelp {
  name: string;
  /** One line for the overview. */
  summary: string;
  /** The usage line. */
  usage: string;
  /** Flags and arguments worth naming, one `[token, meaning]` pair each. */
  details?: Array<[string, string]>;
}

export const COMMANDS: CommandHelp[] = [
  {
    name: "run",
    summary: "Run a workflow in the foreground.",
    usage: "darkf run [<ref-or-dir>] [<message>]",
    details: [
      ["<ref-or-dir>", "a workflow name, or a path to a folder with a workflow.ts (default: .)"],
      ["<message>", "a note recorded with the run"],
    ],
  },
  {
    name: "start",
    summary: "Start a workflow detached and return at once.",
    usage: "darkf start [<ref-or-dir>] [<message>] [--allow-dirty-workflow]",
    details: [
      ["<ref-or-dir>", "a workflow name, or a path to a folder with a workflow.ts (default: .)"],
      ["<message>", "a note recorded with the run"],
      ["--allow-dirty-workflow", "start even when the darkf/ folder has uncommitted changes"],
    ],
  },
  {
    name: "status",
    summary: "Show the state of a run (the latest by default).",
    usage: "darkf status [--run <runId>]",
    details: [
      [
        "exit code",
        "0 succeeded, 1 crashed, 2 orphaned, 3 running, 4 failed, 5 host-died, 6 failed-start",
      ],
    ],
  },
  {
    name: "login",
    summary: "Save a backplane login for the daemon.",
    usage: "darkf login <address>",
    details: [
      [
        "<address>",
        "a trusted HTTPS backplane address (HTTP is allowed only for localhost); the CLI runs the latest darkf-daemon from its registry",
      ],
    ],
  },
  {
    name: "logout",
    summary: "Remove the backplane login and stop the daemon.",
    usage: "darkf logout",
  },
  {
    name: "monitor",
    summary: "Wait on a run and print what changes.",
    usage: "darkf monitor [--run <runId>] [--window <seconds>] [--once]",
    details: [
      ["--window <seconds>", "how long to wait before returning (default: 30)"],
      ["--once", "check once and return"],
    ],
  },
  {
    name: "report",
    summary: "Print the report of a run, finished runs included.",
    usage: "darkf report [--run <runId>]",
  },
  {
    name: "render",
    summary: "Print the workflow as a Mermaid diagram.",
    usage: "darkf render [<ref-or-dir>]",
  },
  {
    name: "validate",
    summary: "Check one workflow: it resolves, loads, and is well formed.",
    usage: "darkf validate <ref-or-path>",
  },
  {
    name: "doctor",
    summary: "Check this machine: agent binaries, the folder, the skills, and version skew.",
    usage: "darkf doctor",
  },
  {
    name: "workflows",
    summary: "List the workflows darkf can resolve by name.",
    usage: "darkf workflows",
  },
  {
    name: "changelog",
    summary: "Print what changed in the installed release.",
    usage: "darkf changelog",
  },
  {
    name: "setup",
    summary: "Install or refresh the darkf skills for the agents on this machine.",
    usage: "darkf setup",
  },
  {
    name: "upgrade",
    summary: "Install the latest darkf release and refresh the skills.",
    usage: "darkf upgrade",
  },
];

export interface HelpResult {
  stdout: string;
  stderr: string;
  code: number;
}

const HELP_FLAGS = new Set(["--help", "-h"]);

function overview(): string {
  const width = Math.max(...COMMANDS.map((c) => c.name.length));
  const lines = COMMANDS.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`);
  return [
    "usage: darkf <command> [arguments]",
    "",
    "commands:",
    ...lines,
    "",
    "darkf help <command>   show the usage of one command",
    "",
  ].join("\n");
}

function commandHelp(c: CommandHelp): string {
  const lines = [`usage: ${c.usage}`, "", c.summary];
  if (c.details?.length) {
    const width = Math.max(...c.details.map(([token]) => token.length));
    lines.push("", ...c.details.map(([token, meaning]) => `  ${token.padEnd(width)}  ${meaning}`));
  }
  return `${lines.join("\n")}\n`;
}

/** The help answer for argv, or null when argv is not a help request. */
export function resolveHelp(argv: string[]): HelpResult | null {
  const [cmd, ...rest] = argv;
  if (cmd === undefined) return null; // a bare `darkf` keeps its behavior (NG-3)

  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    const name = cmd === "help" ? rest[0] : undefined;
    if (name === undefined) return { stdout: overview(), stderr: "", code: 0 };
    const found = COMMANDS.find((c) => c.name === name);
    if (!found) {
      return {
        stdout: "",
        stderr: `darkf: unknown command '${name}'. Run: darkf --help\n`,
        code: 1,
      };
    }
    return { stdout: commandHelp(found), stderr: "", code: 0 };
  }

  const found = COMMANDS.find((c) => c.name === cmd);
  if (found && rest.some((a) => HELP_FLAGS.has(a))) {
    return { stdout: commandHelp(found), stderr: "", code: 0 };
  }

  // A leading dash is never a workflow reference (REQ-3).
  if (cmd.startsWith("-")) {
    return {
      stdout: "",
      stderr: `darkf: unknown option '${cmd}'. Run: darkf --help\n`,
      code: 2,
    };
  }
  return null;
}
