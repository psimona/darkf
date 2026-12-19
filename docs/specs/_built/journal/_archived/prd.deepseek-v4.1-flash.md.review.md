---
document: prd.md
pass: 1
verdict: FAIL
findings:
  - id: crashed-visit-has-no-terminal
    class: contradiction
    severity: blocking
    file: docs/specs/_built/journal/prd.md
    line: 61
    message: "REQ-6 allows only `node-succeeded` or `node-failed` as the terminal record of a visit. The lifecycle in `idea.md` holds `node-crashed` as a record type. A visit that crashes then has no terminal record under REQ-6."
    proof: docs/specs/_built/journal/prd.md:61 docs/specs/_built/journal/idea.md:146
    resolution: "Add `node-crashed` to the terminal record types in REQ-6. State that a crashed attempt writes it."
  - id: agent-not-allowed-to-write-handoff
    class: contradiction
    severity: blocking
    file: docs/specs/_built/journal/prd.md
    line: 199
    message: "REQ-15 says that an agent node writes its handoff file. D-15 says that a run writes files in the run directory only through the kit functions, and that nothing else writes into `.darkf/`. REQ-16 also names the agent and the workflow as writers of files."
    proof: docs/specs/_built/journal/prd.md:104 docs/specs/_built/journal/prd.md:199
    resolution: Change D-15 to name the agent and the workflow as writers of their own files. Keep the journal with the engine and the kit log function.
  - id: heartbeat-fields-not-always-present
    class: unverifiable_must
    severity: blocking
    file: docs/specs/_built/journal/prd.md
    line: 64
    message: "REQ-7 requires both heartbeat values in every heartbeat. The producer spec makes `agentStepCount` and `agentIdleMs` optional (`docs/specs/_built/agent-liveness/spec.md:68`), because a runner without a progress callback has neither. The check has no pass or fail for that case."
    proof: REQ-7 docs/specs/_built/journal/prd.md:64
    resolution: Make the two fields optional. Require them only when the runner reports progress.
  - id: render-input-not-stated
    class: section_gap
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 77
    message: "REQ-10 changes `darkf render` to read the journal. It does not say how the user names the run. Today the command takes a workflow directory (`darkf/src/cli/index.ts:534`)."
    resolution: "State the input of `darkf render`: the run id, the run folder, or a default run."
  - id: composite-initial-child-missing
    class: section_gap
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 74
    message: "REQ-9 lists the shape of each node: id, title, kind and parent, and the transitions. It leaves out the first child of a composite. REQ-10 cannot draw the entry edge of a composite from the shape."
    resolution: Add the first child of each composite to the shape in REQ-9.
  - id: run-end-has-no-writer
    class: section_gap
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 122
    message: "REQ-19 requires the run folder alone to state how the run ended. No requirement writes a `run-end` record or a run outcome. D-4 names the body of `run-end` but no producer."
    resolution: Add a requirement for the record that ends the run. Or state how the fold finds the end from the visit records.
  - id: handoff-artifact-record-missing
    class: section_gap
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 205
    message: "D-17 says that the journal names each detail file and gives its hash. REQ-15 and REQ-17 define the handoff and artifact files. No record carries their reference, so a reader cannot check the hash from the journal."
    resolution: "Name the record that carries the handoff reference and the record that carries the artifact references. Give each one a `FileRef`."
  - id: handoff-names-sort-wrong
    class: requirement_form
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 105
    message: "REQ-15 gives the name `<step>-<node>.<attempt>.json` and requires the names to sort by step. With no fixed width, step 10 sorts before step 9. The check fails after 9 steps."
    resolution: "State a fixed width for the step, as `agent-handoff` does with four digits."
  - id: req-20-is-doc-work
    class: not_user_observable
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 128
    message: "REQ-20 makes the system edit other spec documents. It is documentation work, not behavior of the system. D-8 already states the same rule."
    resolution: Remove REQ-20. Keep D-8 as the record of the spec changes.
  - id: writer-provenance-not-testable
    class: not_user_observable
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 107
    message: REQ-16 checks which writer made a file. No file records its writer. A user cannot see or measure the writer after a run.
    resolution: State the writer of each folder in REQ-12. Then a test can check each folder.
  - id: related-specs-omit-readers
    class: section_gap
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 3
    message: "The `related` list and the mapping leave out the specs that read the journal: `journal-readers`, `resume-from-journal`, `run-recording`, `report-nodes`, `plan-loop`, `stale-running-pointer` and `healthy-run-exit-status`. The earlier draft named them. REQ-20 covers them."
    resolution: "Add these specs to the mapping and to `related`. State the part of each spec that this spec changes."
  - id: cutline-cites-wrong-non-goal
    class: other
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 152
    message: "The cut-line sends the bodies of `wait-marker` and `run-end` to NG-3. NG-3 covers the plan, spec and usage records only. D-4 sends these bodies to their producer specs."
    resolution: Cite D-4 in the cut-line. Or add the two records to NG-3.
  - id: writer-check-unmeasurable
    class: not_user_observable
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 107
    message: The check of REQ-16 is not observable. A reader cannot tell which writer made a file in the run folder. The check gives no evidence that a run can produce.
    proof: "docs/specs/_built/journal/prd.md:107, docs/specs/_built/journal/prd.md:108, docs/specs/_built/journal/prd.md:109, docs/specs/_built/journal/prd.md:110"
    owner_question:
      question: "Does the rule 'one writer per file' stay a requirement, or become a decision?"
      options:
        - Keep REQ-16 as a requirement. State that its check is a review of the write calls in the code.
        - "Move REQ-16 to the decisions. Extend D-15 with the four writers, because the run folder cannot show who wrote a file."
      recommendation: "Option 2. D-15 already forbids writes into the run folder outside the kit functions, and the run folder cannot show provenance."
  - id: utf8-boundary-in-prd
    class: planner_detail
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 143
    message: NFR-2 states how to cut the message at the byte limit. The cut at a UTF-8 boundary is data-boundary handling. The build plan derives it.
    proof: "docs/specs/_built/journal/prd.md:143, docs/specs/_built/journal/prd.md:144"
    resolution: "Delete the words 'cut at a UTF-8 boundary' from NFR-2. Keep the 512-byte limit. State the cut rule in the design."
  - id: truncation-discard-unspecified
    class: requirement_form
    severity: advisory
    file: docs/specs/_built/journal/prd.md
    line: 145
    message: "NFR-3 says the system discards 'more records' and never names which records. REQ-6 requires a started and a terminal record for each visit. A reader cannot tell if truncation removes them."
    proof: "docs/specs/_built/journal/prd.md:61, docs/specs/_built/journal/prd.md:62, docs/specs/_built/journal/prd.md:145, docs/specs/_built/journal/prd.md:146, docs/specs/_built/journal/prd.md:147"
    owner_question:
      question: Which records does NFR-3 discard when a limit is exceeded?
      options:
        - Discard the oldest records of the visit or the run. Keep the started and the terminal record of each visit.
        - "Discard any record past the limit, including a started or terminal record."
      recommendation: Option 1. REQ-6 and REQ-19 need the started and terminal records to state each visit.
  - id: fixer_removed_id-7503c8ae
    class: fixer_removed_id
    severity: blocking
    file: docs/specs/_built/journal/prd.md
    message: the fixer removed REQ-20; the script restored the document
fixed: []
---

# Review of prd.md

**VERDICT: FAIL, 4 blocking** (pass 1)

## Blocking

- [NEW] `crashed-visit-has-no-terminal` (contradiction) docs/specs/_built/journal/prd.md:61: REQ-6 allows only `node-succeeded` or `node-failed` as the terminal record of a visit. The lifecycle in `idea.md` holds `node-crashed` as a record type. A visit that crashes then has no terminal record under REQ-6.
  - Proof: docs/specs/_built/journal/prd.md:61 docs/specs/_built/journal/idea.md:146
  - Fix: Add `node-crashed` to the terminal record types in REQ-6. State that a crashed attempt writes it.
- [NEW] `agent-not-allowed-to-write-handoff` (contradiction) docs/specs/_built/journal/prd.md:199: REQ-15 says that an agent node writes its handoff file. D-15 says that a run writes files in the run directory only through the kit functions, and that nothing else writes into `.darkf/`. REQ-16 also names the agent and the workflow as writers of files.
  - Proof: docs/specs/_built/journal/prd.md:104 docs/specs/_built/journal/prd.md:199
  - Fix: Change D-15 to name the agent and the workflow as writers of their own files. Keep the journal with the engine and the kit log function.
- [NEW] `heartbeat-fields-not-always-present` (unverifiable_must) docs/specs/_built/journal/prd.md:64: REQ-7 requires both heartbeat values in every heartbeat. The producer spec makes `agentStepCount` and `agentIdleMs` optional (`docs/specs/_built/agent-liveness/spec.md:68`), because a runner without a progress callback has neither. The check has no pass or fail for that case.
  - Proof: REQ-7 docs/specs/_built/journal/prd.md:64
  - Fix: Make the two fields optional. Require them only when the runner reports progress.
- [NEW] `fixer_removed_id-7503c8ae` (fixer_removed_id) docs/specs/_built/journal/prd.md: the fixer removed REQ-20; the script restored the document

## Owner questions

- `writer-check-unmeasurable`: Does the rule 'one writer per file' stay a requirement, or become a decision?
  - Options: Keep REQ-16 as a requirement. State that its check is a review of the write calls in the code. | Move REQ-16 to the decisions. Extend D-15 with the four writers, because the run folder cannot show who wrote a file.
  - Recommendation: Option 2. D-15 already forbids writes into the run folder outside the kit functions, and the run folder cannot show provenance.
- `truncation-discard-unspecified`: Which records does NFR-3 discard when a limit is exceeded?
  - Options: Discard the oldest records of the visit or the run. Keep the started and the terminal record of each visit. | Discard any record past the limit, including a started or terminal record.
  - Recommendation: Option 1. REQ-6 and REQ-19 need the started and terminal records to state each visit.

## Advisory

- [NEW] `render-input-not-stated` (section_gap) docs/specs/_built/journal/prd.md:77: REQ-10 changes `darkf render` to read the journal. It does not say how the user names the run. Today the command takes a workflow directory (`darkf/src/cli/index.ts:534`).
  - Fix: State the input of `darkf render`: the run id, the run folder, or a default run.
- [NEW] `composite-initial-child-missing` (section_gap) docs/specs/_built/journal/prd.md:74: REQ-9 lists the shape of each node: id, title, kind and parent, and the transitions. It leaves out the first child of a composite. REQ-10 cannot draw the entry edge of a composite from the shape.
  - Fix: Add the first child of each composite to the shape in REQ-9.
- [NEW] `run-end-has-no-writer` (section_gap) docs/specs/_built/journal/prd.md:122: REQ-19 requires the run folder alone to state how the run ended. No requirement writes a `run-end` record or a run outcome. D-4 names the body of `run-end` but no producer.
  - Fix: Add a requirement for the record that ends the run. Or state how the fold finds the end from the visit records.
- [NEW] `handoff-artifact-record-missing` (section_gap) docs/specs/_built/journal/prd.md:205: D-17 says that the journal names each detail file and gives its hash. REQ-15 and REQ-17 define the handoff and artifact files. No record carries their reference, so a reader cannot check the hash from the journal.
  - Fix: Name the record that carries the handoff reference and the record that carries the artifact references. Give each one a `FileRef`.
- [NEW] `handoff-names-sort-wrong` (requirement_form) docs/specs/_built/journal/prd.md:105: REQ-15 gives the name `<step>-<node>.<attempt>.json` and requires the names to sort by step. With no fixed width, step 10 sorts before step 9. The check fails after 9 steps.
  - Fix: State a fixed width for the step, as `agent-handoff` does with four digits.
- [NEW] `req-20-is-doc-work` (not_user_observable) docs/specs/_built/journal/prd.md:128: REQ-20 makes the system edit other spec documents. It is documentation work, not behavior of the system. D-8 already states the same rule.
  - Fix: Remove REQ-20. Keep D-8 as the record of the spec changes.
- [NEW] `writer-provenance-not-testable` (not_user_observable) docs/specs/_built/journal/prd.md:107: REQ-16 checks which writer made a file. No file records its writer. A user cannot see or measure the writer after a run.
  - Fix: State the writer of each folder in REQ-12. Then a test can check each folder.
- [NEW] `related-specs-omit-readers` (section_gap) docs/specs/_built/journal/prd.md:3: The `related` list and the mapping leave out the specs that read the journal: `journal-readers`, `resume-from-journal`, `run-recording`, `report-nodes`, `plan-loop`, `stale-running-pointer` and `healthy-run-exit-status`. The earlier draft named them. REQ-20 covers them.
  - Fix: Add these specs to the mapping and to `related`. State the part of each spec that this spec changes.
- [NEW] `cutline-cites-wrong-non-goal` (other) docs/specs/_built/journal/prd.md:152: The cut-line sends the bodies of `wait-marker` and `run-end` to NG-3. NG-3 covers the plan, spec and usage records only. D-4 sends these bodies to their producer specs.
  - Fix: Cite D-4 in the cut-line. Or add the two records to NG-3.
- [NEW] `writer-check-unmeasurable` (not_user_observable) docs/specs/_built/journal/prd.md:107: The check of REQ-16 is not observable. A reader cannot tell which writer made a file in the run folder. The check gives no evidence that a run can produce.
  - Proof: docs/specs/_built/journal/prd.md:107, docs/specs/_built/journal/prd.md:108, docs/specs/_built/journal/prd.md:109, docs/specs/_built/journal/prd.md:110
- [NEW] `utf8-boundary-in-prd` (planner_detail) docs/specs/_built/journal/prd.md:143: NFR-2 states how to cut the message at the byte limit. The cut at a UTF-8 boundary is data-boundary handling. The build plan derives it.
  - Proof: docs/specs/_built/journal/prd.md:143, docs/specs/_built/journal/prd.md:144
  - Fix: Delete the words 'cut at a UTF-8 boundary' from NFR-2. Keep the 512-byte limit. State the cut rule in the design.
- [NEW] `truncation-discard-unspecified` (requirement_form) docs/specs/_built/journal/prd.md:145: NFR-3 says the system discards 'more records' and never names which records. REQ-6 requires a started and a terminal record for each visit. A reader cannot tell if truncation removes them.
  - Proof: docs/specs/_built/journal/prd.md:61, docs/specs/_built/journal/prd.md:62, docs/specs/_built/journal/prd.md:145, docs/specs/_built/journal/prd.md:146, docs/specs/_built/journal/prd.md:147
