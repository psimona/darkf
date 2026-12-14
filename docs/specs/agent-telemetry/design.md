---
status: approved
---

# Agent telemetry design: the model at dispatch and usage at exit

## Need

The journal records the runner of an agent dispatch but no model. Downstream readers cannot connect token use to a model or compare one model with another across dispatches (REQ-1). The journal adds the effective model to the `node-started` record and keeps usage of the accepted attempt at node exit (REQ-1, REQ-2). `darkf core` owns the record format. The engine owns the write.

## Success Criteria

- The `node-started` body of an agent dispatch with no own `agent.model` holds the workflow default model from `effectiveAgent` (REQ-1).
- The `node-started` body of an agent dispatch with its own `model` pin holds that pin (REQ-1).
- The `node-started` body of a script dispatch holds no `model` field (REQ-2).
- A nudge writes `node-nudge` and adds no second `node-started` record (REQ-1, requirement 3 of the `journal` spec).
- The record registry and `JOURNAL_FORMAT_VERSION` stay unchanged at version `1` (journal REQ-1, decision 12 of the `journal` spec).
- An accepted agent attempt with usage writes one `agent-usage` record at node exit before routing (requirement 16 of the `journal` spec).
- A crashed node and a runner with no usage write no `agent-usage` record (requirement 16 of the `journal` spec).

## Non-Functional Requirements

The PRD defines no NFR.

## Components and Composition

The design changes `darkf core` and `darkf engine`. Core is a leaf. Engine imports core only (`.dependency-cruiser.mjs`).

| Component | Phrase | In | Out |
|---|---|---|---|
| `NodeStartedBody` | Defines the optional `model` field of `node-started` | none | record body type |
| `effectiveAgent` | Computes the effective `agent` settings of a state | `AgentStateDef`, `WorkflowDef.agent` | effective `agent` settings |
| `run()` | Selects the model and opens each visit | state, effective settings | open-visit fields |
| `createNodeRecorder.opened` | Creates the `node-started` record | `DispatchOpenFields` | `node-started` record |
| `createJournalWriter` | Appends a record line to the journal | typed record | line in `record/journal.jsonl` |
| `createUsageReader.record` | Records usage of the accepted attempt | `NodeResult.usage`, tick | `agent-usage` record |

```mermaid
flowchart TD
    subgraph core["darkf core"]
        subgraph core_model["domain.model"]
            NSB["NodeStartedBody (changed: model)"]
            ASD["AgentStateDef and WorkflowDef.agent"]
            NRES["NodeResult.usage"]
            AUB["AgentUsageBody"]
            AGENT["AgentRunner.run"]
            VER["JOURNAL_FORMAT_VERSION (unchanged)"]
            REG["RecordType registry (unchanged)"]
        end
        subgraph core_service["domain.service"]
            EA["effectiveAgent"]
            VW["validateWorkflow"]
            PARSE["parseJournal"]
        end
    end
    subgraph engine["darkf engine"]
        subgraph eng_service["domain.service"]
            RUN["run() dispatch loop (changed)"]
            DOF["DispatchOpenFields (changed: model)"]
            NR["createNodeRecorder.opened (changed)"]
            UR["createUsageReader.record"]
        end
        subgraph eng_out["adapter.outbound"]
            JW["createJournalWriter"]
        end
    end
    subgraph disk["run folder"]
        JRN["record/journal.jsonl (changed: node-started body.model)"]
    end
    ASD -->|"state and default agent bag"| EA
    VW -->|"effective model"| EA
    RUN -->|"workflow and runners"| VW
    EA -->|"effective agent bag with model"| RUN
    RUN -->|"copy of state with effective agent bag"| AGENT
    RUN -->|"model for agent visits only"| DOF
    DOF -->|"open-visit fields"| NR
    REG -->|"closed NodeStarted type"| NR
    NSB -->|"body shape"| NR
    NR -->|"node-started record"| JW
    RUN -->|"accepted attempt usage at node exit"| NRES
    NRES -->|"usage field"| UR
    AUB -->|"agent-usage body"| UR
    UR -->|"agent-usage record"| JW
    JW -->|"JSON line with body.model"| JRN
    JRN -->|"journal text"| PARSE
    PARSE -->|"node-started body"| NSB
    VER -->|"version of registry"| REG
```

## Domain Types

### darkf core owns

Core owns the record format. The engine writes it. Journal readers and outside tools read it through `NodeStartedBody` and `parseJournal`. Core imports no other module.

```ts
interface NodeStartedBody { // changed: adds optional model (REQ-1, REQ-2)
  runner?: string;
  runnerKind?: AgentRunnerKind;
  agentSessionId?: string;
  model?: string; // effective model, agent dispatches only
}
```

- **NodeStartedBody.model.** The field holds the effective model of an agent dispatch (REQ-1). The field stays absent on a script dispatch (REQ-2).
- **Model value.** `darkf core` owns the effective model through `effectiveAgent` (REQ-1). The `per-node-runner` spec owns the default settings rule. This design calls `effectiveAgent` and does not copy that rule.
- **No fallback.** The engine reads no model from runner output (NG-2). `validateWorkflow` still rejects an agent state with no model before dispatch (NG-3).
- **Nudge.** A nudge opens no visit and writes no `node-started` record (REQ-1, requirement 3 of the `journal` spec).

### darkf engine owns

The engine owns `DispatchOpenFields` and the write of every journal line.

```ts
interface DispatchOpenFields { // changed: adds optional model (REQ-1, REQ-2)
  runner?: string;
  runnerKind?: AgentRunnerKind;
  agentSessionId?: string;
  model?: string; // effective model, agent dispatches only
}
```

- **DispatchOpenFields.model.** The engine sets this field only for an agent dispatch (REQ-1). A script dispatch leaves it absent (REQ-2).
- **Readers.** `createNodeRecorder.opened` reads `DispatchOpenFields.model` and copies it into `NodeStartedBody.model` (REQ-1).

## Storage

### Journal `node-started` field

- `record/journal.jsonl` holds the optional field `body.model` on the `node-started` record (REQ-1, REQ-2).
- The field is a plain string on an existing JSONL line. No new record type, file or migration exists.
- `JOURNAL_FORMAT_VERSION` stays `1`. `RecordType` keeps its closed set of values (journal REQ-1, D-6).

### Data Lifecycle

No delete path — lifecycle N/A. The journal is append-only. Retention belongs to a future `darkf clean` (journal NG-5).

## Core Logic

### Recording the model at dispatch (engine)

The engine records the effective model of an agent dispatch on the open visit. The engine writes `node-started` when a visit opens. An agent dispatch writes its effective `model` on that record (REQ-1). A script dispatch writes no `model` field (REQ-2). A nudge writes `node-nudge` and opens no visit (requirement 3 of the `journal` spec). The engine writes the `node-started` line before the runner starts.

**Example:**
A workflow sets `agent: { model: "glm-5.3-flash" }`. State `build` has no own model and records `"glm-5.3-flash"`. State `plan` sets `agent: { model: "claude-sonnet-5-5" }` and records its pin. A script state records no model field.

### Accepted-attempt usage at node exit (engine)

Requirement 16 of the `journal` spec owns `agent-usage`. The engine writes one record for the accepted attempt at node exit, before routing (D-5).

The engine writes one `agent-usage` record at node exit, before routing, for an accepted agent attempt with usage (requirement 16 of the `journal` spec). A crashed node writes no `agent-usage` record. A result with no usage fields writes no `agent-usage` record (requirement 16 of the `journal` spec). A nudge writes no usage record of its own. The engine writes no usage record before node exit and no usage record after routing.

**Move:** none. The call in `run()` stays as the code does it today. D-5 changes the wording of requirement 16 of the `journal` spec only.

## Failure Behavior

| Condition | Result |
|---|---|
| An agent state has no effective model | `validateWorkflow` rejects it before dispatch, as `per-node-runner` defines (NG-3) |
| A script dispatch opens | Its `node-started` body carries no `model` field (REQ-2) |
| A nudge re-enters an open visit | The engine writes `node-nudge` and no second `node-started` (REQ-1) |
| A journal write fails or passes 15 seconds | The journal writer writes `record-rejected`, and the run outcome stays the same (non-functional requirement 1 of the `journal` spec) |
| A runner reports no usage fields | The engine writes no `agent-usage` record (requirement 16 of the `journal` spec) |
| A crashed node | The engine writes no `agent-usage` record (requirement 16 of the `journal` spec) |

Security facts:

- The model value comes from workflow settings, not from runner output (NG-2).
- The value is a model id. It carries no secret and no private data.
- `createJournalWriter` writes the value with `JSON.stringify`. A line break or quote in the value cannot break the JSONL line.
- The engine owns the journal write. A workflow never writes the record (journal REQ-1, D-7).

## Delivery Order

1. Core: add optional `model` to `NodeStartedBody` (REQ-1, REQ-2).
2. Engine: add `model` to `DispatchOpenFields` and `createNodeRecorder.opened` (REQ-1, REQ-2).
3. Engine: compute the effective `agent` settings once per visit in `run()` and pass its `model` to the open fields for agent visits (REQ-1).
4. Update the `journal` spec: add `model` to `NodeStartedBody` and change requirement 16 of the `journal` spec to the accepted attempt at node exit.

Steps 1 to 4 ship in one release.

## Dependencies and Risks

- **journal:** requirement 3 of the `journal` spec owns `node-started`. `NodeStartedBody` gains optional `model`. Requirement 16 of the `journal` spec changes wording to the accepted attempt at node exit before routing. The engine call in `run()` stays.
- **per-node-runner:** This spec owns the default `agent` settings rule and the model pin rule. The design calls `effectiveAgent` and keeps `validateWorkflow` unchanged (NG-3).
- **Risk:** The recorded model could not match the runner settings if the engine computed the model again. The design computes the model once and gives the same settings to the runner and the record.
- **Risk:** A future reader that counts a record for each attempt could count too many records. The new requirement 16 wording of the `journal` spec and the existing call define one record for the accepted attempt.
- The feature has one part. This design does not split into more than one spec.

## Open items

none
