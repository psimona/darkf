# Changelog

## 0.8.1

### Changed

- The bundled `darkf-usage` skill warns that `darkf start` and `darkf run` record
  the calling session as the supervisor, and shows how to keep it out. Run
  `darkf setup` to update an installed copy.

## 0.8.0

### Breaking: every agent state needs a model

An agent state with no effective `model` now fails `darkf validate` and
`run()` with `missing-model`, before any dispatch. This applies to every agent
runner, custom runners included. `claudeCodeRunner` also rejects a dispatch
with no model instead of using the CLI's default.

Workflows that already pin a model on every agent state run unchanged.

**Fix:** pin a default on the workflow, or a model on the state:

```ts
export const workflow: WorkflowDef = {
  initial: "plan",
  agent: { model: "claude-sonnet-5-5" }, // default for states with no `runner`
  states: {
    // ...
  },
};
```

A state that sets `runner` does not receive the workflow's `agent` bag. Give it
its own `agent: { model }`.

### Breaking: `validateWorkflow` takes the workflow

The second argument is now the `WorkflowDef`, not its `initial` id:
`validateWorkflow(registry, workflow, runners?)`. It reads both `initial` and
the default `agent` bag from it.

### Added

- Agent states can select a harness with `runner`, a key into the workflow's
  `agentRunners` export. `run()` accepts `agentRunners`.
- `WorkflowDef.agent` sets a default `agent` bag for states on the default
  runner. A state's own keys replace the default's.
- An unknown runner name, or a state with no runner and no default
  `agentRunner`, fails `darkf validate` and run start.
- The journal's `running` status records `runner` and `runnerKind`, and
  `darkf report` prints them.
- `darkf validate` warns about a model its runner does not recognize, without
  changing the exit code. A custom runner can opt in with
  `AgentRunner.checkModels`.
