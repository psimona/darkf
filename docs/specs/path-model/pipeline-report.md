---
spec: path-model
mode: pipeline
verdict: PASS
reviewed: true
review_passes: 2
repair_passes: 1
mechanical_passes: 1
deslop_edits: 0
---

# Spec pipeline report: path-model

**VERDICT: PASS**

- Mode: pipeline
- Reviewed: yes
- Review passes: 2
- Repair passes: 1
- Mechanical repair passes: 1
- Deslop edits: 0
- Fixed: `nfr_unmeasurable-0cb58d52`, `unknown_id-37f88de9`, `unknown_id-05c2201d`, `unknown_id-a98e834b`, `unknown_id-28c82c37`, `unsupported-version-error-missing`, `req12-rejects-only-higher`

## Assumptions

- A-1: A registry entry with old field names is skipped, not repaired. A test seeds an old-shape file and expects the run list to omit it.
- A-2: No version check exists today. This spec adds it. The journal reader rejects a journal whose `formatVersion` differs from `JOURNAL_FORMAT_VERSION`, including version 1. A test reads a version 1 journal and expects the new `UnsupportedJournalVersionError`.
- A-3: `darkfRoot` falls back to `gitRoot` when `.git` is a directory, and falls back to `cwd` when no `.git` exists, as the current code does. A test runs outside any repository.

## Auto-repairs

- `frontmatter_status` docs/specs/path-model/design.md:1: added the missing draft frontmatter

## Reviewer notes

- Everything else I checked agrees: the spec is internally consistent, matches idea.md, and the registry and root-resolution behavior matches kit/registry.ts.
- Both previous findings are resolved in the diff. REQ-12, A-2 and the design failure row now agree. The design defines the journal.ts version check and UnsupportedJournalVersionError in Components and the diagram, and the delivery plan replaces the old test.
