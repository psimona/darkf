---
document: prd.md
pass: 1
verdict: PASS
findings:
  - id: req_count-d3f00a6e
    class: req_count
    severity: advisory
    file: prd.md
    message: 36 Must and Should requirements (> 20); consider a split
  - id: req-9-not-user-observable
    class: not_user_observable
    severity: advisory
    file: prd.md
    line: 64
    message: "REQ-9 and REQ-22 make the system edit other spec documents. These are documentation tasks, not behavior of the system. D-2 and D-30 already state the same facts."
    resolution: Remove REQ-9 and REQ-22. Keep D-2 and D-30 as the record of the spec changes.
    carry_over: true
  - id: kept-req-range-includes-new-req-25
    class: other
    severity: advisory
    file: prd.md
    line: 16
    message: The Context says that REQ-23 to REQ-31 come from the earlier draft. REQ-25 (header on a run that fails at start) is new in this spec. The earlier draft has no such rule.
    resolution: "Change the kept range to REQ-23, REQ-24 and REQ-26 to REQ-31."
    carry_over: true
  - id: changed-rules-list-incomplete
    class: other
    severity: advisory
    file: prd.md
    line: 16
    message: "The Context says that this spec changes three rules of the earlier draft. It changes more. The earlier REQ-8 said that a journal write never delays a run. REQ-15 now lets a write block for up to 15 seconds. The earlier header type `run-header` is now `workflow-start` (REQ-1). The earlier REQ-6 (a complete journal needs no change to a workflow) is gone."
    resolution: "Add the change of the write delay rule, the new header type name and the removal of the earlier REQ-6 to the list of changed rules."
  - id: timeout-of-required-record-open
    class: other
    severity: advisory
    file: prd.md
    line: 78
    message: "REQ-15 stops any record write after 15 seconds. REQ-24 drops only an optional record. The PRD does not say which records are optional, or what happens when a write of a header or a node event times out."
    resolution: State which record types are optional. State what the system does when a write of a required record fails or times out.
    carry_over: true
  - id: heartbeat-interval-shall-contradicts-default
    class: requirement_form
    severity: advisory
    file: prd.md
    line: 75
    message: REQ-26 says that the workflow shall set the interval. The same requirement gives a default of 30 for a workflow that sets no interval. REQ-27 also expects a workflow with no heartbeat setting. The subject and the obligation are ambiguous.
    resolution: "Make the system the subject: the system shall use the heartbeat interval that the workflow sets, with a floor of 1 second and a default of 30 seconds."
    carry_over: true
  - id: spec-workflow-skills-unnamed
    class: other
    severity: advisory
    file: prd.md
    line: 67
    message: "REQ-11 names `the spec workflow skills` but does not list the skill files. The repository holds only `darkf/skills/darkf-usage` and `darkf/skills/darkf-writing-workflows`. A tester cannot tell which files the check covers."
    resolution: List each skill file that REQ-11 covers by its name or path.
  - id: agent-prompt-requirement-not-singular
    class: requirement_form
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 66
    message: "REQ-10 holds two obligations with two 'shall'. One names the folders. The other states the placement rule. The check tests only the first one."
    proof: docs/specs/_built/journal/prd.md:66
    resolution: "Split REQ-10 into two requirements: one for the folder names in the prompt and one for the placement rule, each with its own check."
fixed: []
---

# Review of prd.md

**VERDICT: PASS** (pass 1)

## Advisory

- [NEW] `req_count-d3f00a6e` (req_count) prd.md: 36 Must and Should requirements (> 20); consider a split
- [CARRY-OVER] `req-9-not-user-observable` (not_user_observable) prd.md:64: REQ-9 and REQ-22 make the system edit other spec documents. These are documentation tasks, not behavior of the system. D-2 and D-30 already state the same facts.
  - Fix: Remove REQ-9 and REQ-22. Keep D-2 and D-30 as the record of the spec changes.
- [CARRY-OVER] `kept-req-range-includes-new-req-25` (other) prd.md:16: The Context says that REQ-23 to REQ-31 come from the earlier draft. REQ-25 (header on a run that fails at start) is new in this spec. The earlier draft has no such rule.
  - Fix: Change the kept range to REQ-23, REQ-24 and REQ-26 to REQ-31.
- [NEW] `changed-rules-list-incomplete` (other) prd.md:16: The Context says that this spec changes three rules of the earlier draft. It changes more. The earlier REQ-8 said that a journal write never delays a run. REQ-15 now lets a write block for up to 15 seconds. The earlier header type `run-header` is now `workflow-start` (REQ-1). The earlier REQ-6 (a complete journal needs no change to a workflow) is gone.
  - Fix: Add the change of the write delay rule, the new header type name and the removal of the earlier REQ-6 to the list of changed rules.
- [CARRY-OVER] `timeout-of-required-record-open` (other) prd.md:78: REQ-15 stops any record write after 15 seconds. REQ-24 drops only an optional record. The PRD does not say which records are optional, or what happens when a write of a header or a node event times out.
  - Fix: State which record types are optional. State what the system does when a write of a required record fails or times out.
- [CARRY-OVER] `heartbeat-interval-shall-contradicts-default` (requirement_form) prd.md:75: REQ-26 says that the workflow shall set the interval. The same requirement gives a default of 30 for a workflow that sets no interval. REQ-27 also expects a workflow with no heartbeat setting. The subject and the obligation are ambiguous.
  - Fix: Make the system the subject: the system shall use the heartbeat interval that the workflow sets, with a floor of 1 second and a default of 30 seconds.
- [NEW] `spec-workflow-skills-unnamed` (other) prd.md:67: REQ-11 names `the spec workflow skills` but does not list the skill files. The repository holds only `darkf/skills/darkf-usage` and `darkf/skills/darkf-writing-workflows`. A tester cannot tell which files the check covers.
  - Fix: List each skill file that REQ-11 covers by its name or path.
- [NEW] `agent-prompt-requirement-not-singular` (requirement_form) docs/specs/_built/journal/prd.md:66: REQ-10 holds two obligations with two 'shall'. One names the folders. The other states the placement rule. The check tests only the first one.
  - Proof: docs/specs/_built/journal/prd.md:66
  - Fix: Split REQ-10 into two requirements: one for the folder names in the prompt and one for the placement rule, each with its own check.
