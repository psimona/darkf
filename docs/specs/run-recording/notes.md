# Run recording: notes for the design

Input for the design of `prd.md`. Not a design and not reviewed. It records what
was found about the darkf formats on 2026-11-28.

## Formats of darkf

| Format | Content |
|---|---|
| `journal` | One object per line: `runId`, `state`, `scopePath`, `status`, `timestamp` (epoch ms). An agent node names its session (REQ-4): `succeeded` carries it in `result.agentSessionId`, and `crashed` has an optional `agentSessionId`. `status.phase` is one of `pending`, `running`, `succeeded`, `failed`, `crashed`, each with the fields of `NodeStatus`. `reason` is a `CrashReason` object |
| `registry` | The fields of `RegistryEntry`. Times are epoch ms. `finishedAt` can be null |
| `usage` | Old runs only: `AgentUsage`. `costUsd`, `durationMs`, `numTurns` can be null. Four token counts. New runs hold usage in the journal |
| `handoff` | `NodeResult`: optional `event`, `output`, `agentSessionId` |
| `tasks` | `TaskList` |
| `evidence` | `schemaVersion`, `specId`, `specCommit`, `verdict`, `assertions[]` of `id`, `verdict`, `method`, `evidence`, as in the run-loop contract |
| `opencode-export` | `info`: `id`, `parentID`, `agent`, `model`, `tokens`, `cost`, `time`. `messages[]`: `id`, `type`, `time`. Assistant `content[]` of `text`, `reasoning`, `tool`. A tool has `id`, `name`, `state` with `status`, `input`, `content`, `metadata.sessionID` |
| `local-record` | A file in the run recording: `runId`, `nodeId`, `step`, `attempt`, `dispatch`, harness, version, model, outcome, times, completeness, `sessions[]` with `sessionId`, parent ids, the export `file`, and `messages[]` of `id`, `ordinal` |
| `spec-snapshot` | `specId`, `commit`, `path`, `files[]` of `path`, `sha256`, with container `index.md` files marked |

### Usage in the journal

The status of an agent node holds a running total for the visit (REQ-5). The
engine writes it. Each runner reports the usage of a dispatch to the engine, also
when the dispatch fails.

| Field | Content |
|---|---|
| `durationMs`, `numTurns` | A number or null |
| `models[]` | One entry for each model, subagent models included. It is empty when the harness reports none |
| `models[].model` | The model name that the harness reports |
| `models[].inputTokens`, `outputTokens` | A number or null |
| `models[].cacheReadTokens`, `cacheCreationTokens` | A number or null. `inputTokens` does not include them |
| `models[].estimatedCostUsd` | Optional. The estimate at execution (REQ-6) |

Null means unknown. Old `usage` files stay supported, so that earlier runs on
disk are still indexed.

### Run recording paths

Paths are relative to `.darkf/run/<runId>/`. `--root` uses them to find the
format of a file. The new paths are provisional.

| Path | Format | Writer today |
|---|---|---|
| `journal.jsonl` | `journal` | yes |
| `tasks.json` | `tasks` | yes |
| `handoff/<step>-<nodeId>.json` | `handoff` | yes |
| `usage/<step>-<nodeId>.json` | `usage`, old runs only | Claude Code runner only |
| `registry.json` | `registry`, copied when the run ends (REQ-2) | no |
| `records/<step>-<nodeId>-<attempt>.json` | `local-record` | no |
| `sessions/<sessionId>.json` | `opencode-export` for an OpenCode session | no |
| `supervisor/<sessionId>.*` | No definition. Kept as it is (D-2) | no |
| `spec/snapshot.json`, `spec/files/` | `spec-snapshot` and the copied files | no |

Trajectories are not in the run folder, because the recording is kept as it is
1:1.

## Check

- `status.reason` of a crashed node is a `CrashReason` object. Times are epoch ms.
- Handoff, task, and evidence files are written by agents and workflows. Their
  checks allow unknown fields. Engine-written files do not.
- A sample run uses each runner: each gives its own usage samples, and the
  subagent export comes from OpenCode.
- A check reports pointers and rules, never values.
- The OpenCode field list comes from one 2.3.0 export with one subagent.
