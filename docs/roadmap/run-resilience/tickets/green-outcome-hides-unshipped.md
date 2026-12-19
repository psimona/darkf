# A run that ships nothing ends green: branch_failed and unrepaired route to outcome `succeeded`

## Question

The journal's `run-end` outcome says `succeeded` for runs that shipped
nothing. Live evidence from the daemon-hook build day (2026-12-18, this
repo):

- `6f1a11c6` — `Begin` pre-flight refused (no `node_modules`), event
  `branch_failed`, `run-end outcome: succeeded`.
- `6a95875f` — same refusal (unformatted `concepts.json`), same green end.
- `ea559989` — built and reviewed the whole feature, then Landing ended
  `MergeRepair unrepaired`: master never received the work. Same green end.

A supervisor reading only the outcome — or an aggregator counting green
runs — cannot tell these three apart from a run that landed. The
daemon-hook retro's actionable 4. This is the "green signal through a run
that shipped nothing" family the map's Destination names.

## Proposal

The engine (or the workflow) records shipped vs. not in the terminal
state. Two shapes, smallest first:

1. dev-loop routes a `branch_failed` end and an `unrepaired` end to a
   distinct DONE-carrying event (e.g. `outcome: failed` or
   `event: not_shipped`), so `run-end` stops lying. Workflow-side only, no
   engine change.
2. The engine's `run-end` record gains an `outcome` value beyond
   `succeeded`/`crashed` (e.g. `stopped`), and workflows that stop early
   on purpose use it. Engine change; every workflow benefits.

Either way, the definition to write down: a run is `shipped` only when a
Landing-equivalent node reports the work reached its target ref.
