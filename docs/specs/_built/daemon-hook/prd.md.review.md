---
document: prd.md
pass: 2
verdict: PASS
findings:
  - id: req5-not-user-observable
    class: not_user_observable
    severity: advisory
    file: prd.md
    line: 44
    message: REQ-5 states a test-suite property. A user does not see it. Move it to a constraint or to the design.
    carry_over: true
fixed:
  - req6-not-singular
---

# Review of prd.md

**VERDICT: PASS** (pass 2)

## Advisory

- [CARRY-OVER] `req5-not-user-observable` (not_user_observable) prd.md:44: REQ-5 states a test-suite property. A user does not see it. Move it to a constraint or to the design.

## Fixed

- `req6-not-singular`
