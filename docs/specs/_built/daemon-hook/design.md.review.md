---
document: design.md
pass: 1
verdict: PASS
findings:
  - id: view-marks-existing-spawn-and-fetch-as-new-use
    class: section_gap
    severity: advisory
    file: design.md
    line: 64
    message: "The view marks `Detached Bun.spawn with unref` and `Package registry fetch` as `(new use)`. Both exist today and stay, so they need no mark."
    proof: docs/specs/_built/daemon-hook/design.md:64 docs/specs/_built/daemon-hook/design.md:65 darkf/src/cli/index.ts:711 darkf/src/cli/update.ts:102
  - id: view-omits-environment-interface
    class: section_gap
    severity: advisory
    file: design.md
    line: 34
    message: "The view has no node for the process environment. The login source reads the environment address and token, and the tests set `HOME` and `XDG_STATE_HOME` through the environment."
    proof: docs/specs/_built/daemon-hook/design.md:34 docs/specs/_built/daemon-hook/design.md:181 docs/specs/_built/daemon-hook/design.md:249
  - id: missing-login-forward-failure
    class: missing_failure_behavior
    severity: advisory
    file: design.md
    line: 193
    message: "`darkf login` and `darkf logout` forward to `darkf-daemon`, but the design states no behavior when that call fails. The failure table covers only the start spawn."
    proof: "docs/specs/_built/daemon-hook/design.md:193, docs/specs/_built/daemon-hook/design.md:194"
    owner_question:
      question: "What should `darkf login` and `darkf logout` do when the `darkf-daemon login` or `darkf-daemon logout` call fails?"
      options:
        - Print the daemon error and return the non-zero exit code of the daemon call.
        - Print a fixed error message and return a non-zero exit code.
        - Ignore the failure and continue the local command.
      recommendation: Print the daemon error and return the non-zero exit code of the daemon call. This keeps the thin pass-through and shows the cause to the user.
fixed:
  - stopped-daemon-prints-starting-vs-no-socket
  - version-step-caller-disagrees
  - login-state-undefined
  - spawn-failure-daemon-line-precedence
  - cli-stores-other-data-claim
  - call-sequence-in-status-rule
---

# Review of design.md

**VERDICT: PASS** (pass 1)

## Owner questions

- `missing-login-forward-failure`: What should `darkf login` and `darkf logout` do when the `darkf-daemon login` or `darkf-daemon logout` call fails?
  - Options: Print the daemon error and return the non-zero exit code of the daemon call. | Print a fixed error message and return a non-zero exit code. | Ignore the failure and continue the local command.
  - Recommendation: Print the daemon error and return the non-zero exit code of the daemon call. This keeps the thin pass-through and shows the cause to the user.

## Advisory

- [NEW] `view-marks-existing-spawn-and-fetch-as-new-use` (section_gap) design.md:64: The view marks `Detached Bun.spawn with unref` and `Package registry fetch` as `(new use)`. Both exist today and stay, so they need no mark.
  - Proof: docs/specs/_built/daemon-hook/design.md:64 docs/specs/_built/daemon-hook/design.md:65 darkf/src/cli/index.ts:711 darkf/src/cli/update.ts:102
- [NEW] `view-omits-environment-interface` (section_gap) design.md:34: The view has no node for the process environment. The login source reads the environment address and token, and the tests set `HOME` and `XDG_STATE_HOME` through the environment.
  - Proof: docs/specs/_built/daemon-hook/design.md:34 docs/specs/_built/daemon-hook/design.md:181 docs/specs/_built/daemon-hook/design.md:249
- [NEW] `missing-login-forward-failure` (missing_failure_behavior) design.md:193: `darkf login` and `darkf logout` forward to `darkf-daemon`, but the design states no behavior when that call fails. The failure table covers only the start spawn.
  - Proof: docs/specs/_built/daemon-hook/design.md:193, docs/specs/_built/daemon-hook/design.md:194

## Fixed

- `stopped-daemon-prints-starting-vs-no-socket`
- `version-step-caller-disagrees`
- `login-state-undefined`
- `spawn-failure-daemon-line-precedence`
- `cli-stores-other-data-claim`
- `call-sequence-in-status-rule`
