---
status: approved
---

# Herdr Statusline Design Document

## Need

The owner runs darkf workflows in opencode panes under herdr. Only the band in opencode shows the run status. The herdr sidebar shows only the general agent state. This design adds a reporter to `darkf-opencode-plugin`. It sends the band line and a matching state to herdr for the own pane (REQ-1, REQ-2). It also covers two or more runs, run ends, unload, and the cases with no herdr (REQ-3 to REQ-9). Herdr stays unchanged. The owner is the only user.

## Success Criteria

- With one live run, the agent row of the herdr sidebar shows the band line, such as `darkf: implement (verify, 120s)` (REQ-1).
- A start or running run gives `working`. A stall, a crash or a workflow error gives `blocked` (REQ-2).
- With two live runs, one with a stall, the pane reports `blocked` and the line `2 darkf runs active`. After the run with the stall ends, the pane reports `working` (REQ-7).
- A run with a report that ends with success gives `idle` and `darkf: finished`, once (REQ-8).
- A run with a report that ends with a crash or failed exit gives `blocked` and the failure text, once (REQ-9).
- If no run was live since opencode started, the plugin sends nothing (REQ-6).
- A clean unload after a written state gives `idle` (REQ-3).
- With a missing herdr variable, the plugin sends nothing (REQ-4).
- With a bad socket path, the band still shows the new status and no error shows (REQ-5).

## Non-Functional Requirements

The PRD has no NFR ids. The limits CON-1 and CON-2 shape the design as follows.

| NFR ID | Requirement Summary | Design Response | Verification Approach |
|--------|---------------------|-----------------|-----------------------|
| CON-1 | herdr 0.9.5 accepts only `idle`, `working`, `blocked`, `unknown` | The reporter maps to these three states only. It never sends `done`. | Unit test: every output state is one of `idle`, `working`, `blocked`. |
| CON-2 | Only the expanded `desktop` sidebar shows the row text | The reporter sends the same text in all layouts. The design adds no layout rule. | Manual check in the `desktop` sidebar. |

## Components and Composition

| Component | Phrase | In | Out |
|---|---|---|---|
| `herdrReport` (new, in `src/herdr-report.ts`) | Rule with no side effect: turns the run views into one report, or none | `PlanView` list, active run ids, previous active run ids | `HerdrReport` or none |
| `HerdrReporter` (new, in `src/herdr-reporter.ts`) | Runs on each poll tick. Keeps the last sent report. Sends only on change. | `LiveStore` signals, process environment | one socket write per change |
| `herdrSocketWrite` (new, in `src/herdr-socket.ts`) | Sends the `pane.report_agent` and `pane.report_metadata` requests to the herdr socket. Ignores any failure. | `HerdrReport`, pane id, socket path | none |
| `runLine` (new, `src/summary.ts`) | Gives the band line and the signal of one run view | `PlanView` | line text and signal |
| `summaryLine` (changed, `src/summary.ts`) | Gives the band line of the runs. Calls `runLine` for each run. | `PlanView` list | line text |
| `startStore` (existing, `src/store.ts`) | Poll loop. Holds `views` and `pickerCandidates`. | journals | `LiveStore` |
| `tui.tsx` (changed) | Starts the reporter next to the band. Stops it at unload. | `LiveStore` | stop hook |

Connections:

- `startStore` gives `LiveStore` to `HerdrReporter` and to the band.
- `HerdrReporter` reads `views` and `pickerCandidates` on each tick of `tick`.
- `HerdrReporter` gives the views to `herdrReport`. It gets a `HerdrReport` or none.
- `herdrReport` calls the new per-run line function in `summary.ts`. The band uses the same function.
- `HerdrReporter` gives a changed `HerdrReport` to `herdrSocketWrite`.
- `tui.tsx` stops the reporter at unload. The reporter sends `idle` and removes the `display_agent` text when it wrote a state.

```mermaid
flowchart TD
    subgraph plugin_application["darkf-opencode-plugin: application"]
        TUI["tui.tsx (changed)<br>starts and stops the reporter"]
    end
    subgraph plugin_inbound["darkf-opencode-plugin: adapter.inbound"]
        BAND["band.tsx registerBand"]
        STORE["store.ts startStore"]
    end
    subgraph plugin_service["darkf-opencode-plugin: domain.service"]
        SUM["summary.ts summaryLine (changed), runLine (new)<br>per-run line"]
        RULE["herdr-report.ts herdrReport (new)<br>state and text rule"]
        REP["herdr-reporter.ts HerdrReporter (new)<br>tick, change check, end read"]
    end
    subgraph plugin_model["darkf-opencode-plugin: domain.model"]
        VIEW["digest.ts PlanView"]
        HR["HerdrReport (new)"]
    end
    subgraph plugin_outbound["darkf-opencode-plugin: adapter.outbound"]
        SOCK["herdr-socket.ts herdrSocketWrite (new)"]
    end
    subgraph ext["herdr"]
        HERDR["herdr socket pane.report_agent"]
    end
    ENV["HERDR_ENV, HERDR_SOCKET_PATH, HERDR_PANE_ID"]
    TUI -->|"LiveStore"| REP
    TUI -->|"LiveStore"| BAND
    TUI -->|"context, directory"| STORE
    STORE -->|"views, pickerCandidates, tick"| REP
    STORE -->|"views, pickerCandidates"| BAND
    BAND -->|"LiveStore"| SUM
    REP -->|"PlanView list, run ids"| RULE
    RULE -->|"PlanView"| SUM
    RULE -->|"HerdrReport"| REP
    VIEW -.->|"read by"| SUM
    HR -.->|"returned by"| RULE
    ENV -->|"three variables"| REP
    REP -->|"HerdrReport"| SOCK
    SOCK -->|"JSON request, once"| HERDR
```

## Domain Types

### darkf-opencode-plugin owns

The plugin owns `HerdrReport`. Only `HerdrReporter` and `herdrSocketWrite` read it. The reporter depends on `LiveStore` and `PlanView`. Nothing in the store or the views depends on the reporter.

```ts
type HerdrState = "idle" | "working" | "blocked"; // new
interface HerdrReport { state: HerdrState; text: string } // new
type RunLine = { signal: "working" | "blocked"; text: string }; // new: the per-run line and its signal
```

- **HerdrState.** Has three values. `done` and `unknown` are never sent (CON-1).
- **HerdrReport.** The reporter sends `text` as the `display_agent` field (D-3, REQ-1). The reporter sends no other metadata (NG-3).
- **RunLine.** `signal` is `blocked` when the view has a stall, a crash or a workflow error. It is `working` in all other cases (REQ-2). `text` is the band line of that run.

### herdr socket requests

The plugin owns the values and sends them in the shapes of the herdr 0.9.5 socket API schema (`herdr api schema --json`, protocol 22). The module `herdr-socket.ts` writes each request as one JSON line that ends with `\n` to the `AF_UNIX` socket and ignores the answer.

```json
{
  "id": "string, unique per request",
  "method": "pane.report_agent",
  "params": {
    "pane_id": "string, from HERDR_PANE_ID (required)",
    "source": "string, always \"darkf-opencode-plugin\" (required)",
    "agent": "string, always \"darkf\" (required)",
    "state": "\"idle\" | \"working\" | \"blocked\" | \"unknown\" (required, CON-1)",
    "message": "string | null, the band line text",
    "seq": "uint64 | null, a counter for the order of reports"
  }
}
```

```json
{
  "id": "string, unique per request",
  "method": "pane.report_metadata",
  "params": {
    "pane_id": "string, from HERDR_PANE_ID (required)",
    "source": "string, always \"darkf-opencode-plugin\" (required)",
    "applies_to_source": "string, \"darkf-opencode-plugin\"",
    "display_agent": "string | null, the band line text (D-3)",
    "clear_display_agent": "boolean, true only at the clean unload (REQ-3)",
    "seq": "uint64 | null"
  }
}
```

The pass 1 tests sent both requests to a live herdr 0.9.5 socket. The server accepted them and stored `state` and `display_agent`.

## Storage

No persistent storage. The reporter keeps in memory only the last sent `HerdrReport`, the active run ids of the last tick, and a flag that marks a written state. No delete path: lifecycle N/A. This is design-originated: the change check of D-6 needs this state.

## Core Logic

All rules below belong to the plugin. The module `herdr-report.ts` owns them.

### Run line

`summaryLine` moves its body into a new per-run function, `runLine`. That function returns the band line and the signal of one `PlanView`. The band keeps its output and its count text for two or more runs (D-5, NG-4). The reporter calls `runLine`, so the two never give different text.

### Report of the live runs (REQ-1, REQ-2, REQ-7)

**Steps:**
1. Take the active run ids from `pickerCandidates`.
2. If no run is live, go to the end rule.
3. If one run is live, take its `RunLine`. The report is that signal and that text.
4. If two or more runs are live, the text is `N darkf runs active`. The state is `blocked` when any live run has the signal `blocked`. Otherwise it is `working`.

**Example:** Run A has a stall and run B runs. The text is `2 darkf runs active` and the state is `blocked`. Run A ends. The report is `working` with the line of run B.

### End of a run (REQ-8, REQ-9)

A run with a report is a run that was live on an earlier tick. When it leaves the active set and no other run is live, the reporter reads its end `PlanView` once from `views`.

**Steps:**
1. If the end view has a crash or a workflow error, report `blocked` with the failure text of the band line. A failed exit records neither: the run's own `run-end` outcome is the only proof, so `PlanView` carries it as `endOutcome`, threaded from the `JournalDigest` of the same journal read. An `endOutcome` of `failed` — a failed exit — or of `crashed` with no crash record (a guard crash, whose `run-end` body carries no reason kind) reports `blocked` with the outcome as the failure text: `darkf: failed exit` or `darkf: crashed` (REQ-9).
2. If the current state is `EXIT`, report `idle` with `darkf: finished`.
3. Keep that report until another run goes live. The reporter reads the end state only once.

If another run stays live, the live report of step 3 of the previous rule wins (REQ-7). A run that was never live since opencode started gives no report (REQ-6).

### Change check and gates (REQ-3, REQ-4, REQ-5, REQ-6)

**Steps:**
1. At start, read `HERDR_ENV`, `HERDR_SOCKET_PATH` and `HERDR_PANE_ID`. If one is not set, the reporter does nothing for the whole session (REQ-4).
2. On each `tick`, compute the report. If it is none, or equal to the last sent report, send nothing (D-6).
3. Otherwise send once through `herdrSocketWrite`, and keep it as the last sent report.
4. At a clean unload, send `idle` and clear `display_agent` if the reporter wrote a state before. Otherwise send nothing (REQ-3, REQ-6).

The reporter does not send `idle` after a crash of opencode. The old state stays (D-4).

## Failure Behavior

| Condition | Result |
|---|---|
| A herdr variable is not set | The plugin starts no reporter and writes nothing. |
| The socket path does not exist or refuses | The write fails and the reporter ignores it, so the band does not change (REQ-5). |
| The socket write is slow | The write never blocks the poll tick, and the reporter never waits for it. |
| The write raises an error | The reporter catches the error, and no error shows in opencode. |
| herdr rejects the request | The reporter ignores the answer and sends no second try (D-8). |

- The socket path comes from the `HERDR_SOCKET_PATH` variable. The plugin uses it as given.
- The text sent holds run ids, state names and failure reasons from the journal. It holds no secret by design. The reporter sends no file content.
- The reporter sends no data when it runs outside herdr.

## Delivery Order

1. Move the per-run line out of `summaryLine` into `runLine`. Run the band tests again.
   Add a test that checks `views` keeps an ended run. It guards the end read (REQ-8, REQ-9).
2. Add `herdrReport` with unit tests for each rule above.
3. Add `herdrSocketWrite` and `HerdrReporter`. Wire them in `tui.tsx`.
4. Run a manual check in a herdr pane for each `Check` line of the PRD.

All steps ship in one release.

## Dependencies and Risks

- **opencode-visualizer:** `summaryLine` and the band text rules move. The design adds `runLine`. It changes no band text (D-5).
- Risk: the store removes a run view before the reporter reads the end state. The store keeps every run in `views` today, so the read works. A change to that rule breaks REQ-8 and REQ-9.
- Risk: a new herdr version can change the accepted states. The reporter then shows no state and gives no error (CON-1).
- Risk: a slow socket write stays open. The tick path does not wait for it.

## Open items

None.
