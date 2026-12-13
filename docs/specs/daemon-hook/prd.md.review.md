---
document: prd.md
pass: 1
verdict: PASS
findings:
  - id: closed-oq-still-listed
    class: other
    severity: advisory
    file: docs/specs/daemon-hook/prd.md
    line: 157
    message: "The changelog says OQ-1 is closed and REQ-5 is deleted. OQ-1 is still open in the list, and REQ-5 now holds the login start. Remove OQ-1 or update the changelog."
fixed:
  - logout-stops-process-contradiction
  - version-req-not-singular
---

# Review of prd.md

**VERDICT: PASS** (pass 1)

## Advisory

- [NEW] `closed-oq-still-listed` (other) docs/specs/daemon-hook/prd.md:157: The changelog says OQ-1 is closed and REQ-5 is deleted. OQ-1 is still open in the list, and REQ-5 now holds the login start. Remove OQ-1 or update the changelog.

## Fixed

- `logout-stops-process-contradiction`
- `version-req-not-singular`
