# Contributing to darkf

darkf is a small engine. The principles in `PHILOSOPHY.md` decide what it
accepts. This page is the path from idea to merged change, for humans and
coding agents alike.

## Ground rules

**The philosophy is load-bearing.** We reject a proposal that needs an
exception to `PHILOSOPHY.md`, however useful it looks. Changing the
philosophy itself is a valid contribution. Open an issue and argue the
case: the tradeoff, the cost of the current rule, what the new rule buys.

**Every change starts with an issue.** Describe the problem before you
write code. A feature then needs a spec under `docs/specs/<slug>/` before
code: what it does, the constraints, the explicit non-goals. The issue
discussion shapes the spec. A documentation fix goes straight to a PR
once the issue exists.

**You own the change, however you produce it.** We welcome agent-authored
work. Agents built much of darkf. Run `darkf setup`, let the
`darkf-*` skills drive, and stay responsible for the result: the tests
pass because you ran them, the claims hold because you verified them.

You need no sign-off. The MIT license covers a pull request.

## Local setup

- Install [Bun](https://bun.sh) 1.2 or newer. Run `bun install`.
- `bun run check` is the gate: biome (lint and format), typecheck,
  dependency-cruiser (arch direction), tests with coverage thresholds,
  gitleaks. CI runs the same sequence on every push. A green local check
  saves a round trip.
- For the OpenCode plugin, run `bun install` in
  `darkf-opencode-plugin/`, then `bun run check:plugin` (its typecheck and
  tests). CI runs both.

## What we want now

Harness adapters: pi, codex, deepseek. A harness with a headless CLI
implements the same `AgentRunner` interface. Read the
[Writing your own](https://psimona.github.io/darkf/guides/pick-an-agent-runner/#writing-your-own)
section of the runner guide.

## Commits and merges

Write conventional commits, in the style of the history: `feat(scope):`,
`fix:`, `docs:`. Features arrive as one squashed commit. A maintainer
does the squash.

## Releases

Maintainers cut releases. A `v*` tag stages the package, and a
maintainer approves the publish on npmjs.com. Contributors never publish
and never bump versions.
