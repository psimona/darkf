# The node-crashed record carries no runner stderr: `claude exited 1: ` and nothing else

## Question

Live evidence from the daemon-hook spec day (2026-12-18, run `128e9322`).
The design lane's `DesignDraft` node crashed twice, both times within
seconds, both times with:

    {"kind":"runner-error","error":"claude exited 1: "}

The error string is empty after the colon. The journal gives no stderr, no
exit diagnostic, no model reply — the lane was undiagnosable from its own
record. The supervisor worked around it by swapping the runner
(`SPEC_WORKFLOW_RUNNER=opencode`); the actual cause of the claude-code
runner's exit 1 was never learned.

Sibling evidence: `opencode-provider-error-lost.md` records the same
defect family for the opencode runner (quota stop, empty error, empty
`worker.log`). Two runners, one gap: the engine keeps the runner's
combined output out of the crash record.

## Proposal

When a runner process dies, the engine's `node-crashed` record carries the
tail of the runner's stderr (and stdout) — bounded (e.g. last 2 KB), and
present even when empty-but-captured says "the runner printed nothing".
That last point matters: `claude exited 1: ` with a captured-empty field
would have told us the process died before printing, which narrows the
cause to startup (auth, binary, model name) instead of a mid-flight
failure.
