---
document: prd.md
pass: 2
verdict: PASS
findings:
  - id: ste_unapproved_word-66ef7459
    class: ste_unapproved_word
    severity: advisory
    file: prd.md
    line: 36
    message: "\"decides\" not in the approved core; add to vocab or rephrase"
  - id: ste_unapproved_word-d0fcf701
    class: ste_unapproved_word
    severity: advisory
    file: prd.md
    line: 37
    message: "\"stalled\" not in the approved core; add to vocab or rephrase"
  - id: report-hides-opencode-state
    class: other
    severity: advisory
    file: docs/specs/_built/herdr-statusline/prd.md
    line: 62
    message: "D-7 says that herdr works as before. The PRD does not say what happens to the usual opencode state of the pane after darkf reports a state. A darkf `working` or `idle` can hide an opencode permission prompt. Test this in herdr. Then write the result. Say if the plugin must call `pane.release_agent` when no run stays live and at unload."
    carry_over: true
fixed:
  - multi-run-state-unclear
  - req8-not-singular
  - check-not-user-observable
---

# Review of prd.md

**VERDICT: PASS** (pass 2)

## Advisory

- [NEW] `ste_unapproved_word-66ef7459` (ste_unapproved_word) prd.md:36: "decides" not in the approved core; add to vocab or rephrase
- [NEW] `ste_unapproved_word-d0fcf701` (ste_unapproved_word) prd.md:37: "stalled" not in the approved core; add to vocab or rephrase
- [CARRY-OVER] `report-hides-opencode-state` (other) docs/specs/_built/herdr-statusline/prd.md:62: D-7 says that herdr works as before. The PRD does not say what happens to the usual opencode state of the pane after darkf reports a state. A darkf `working` or `idle` can hide an opencode permission prompt. Test this in herdr. Then write the result. Say if the plugin must call `pane.release_agent` when no run stays live and at unload.

## Fixed

- `multi-run-state-unclear`
- `req8-not-singular`
- `check-not-user-observable`
