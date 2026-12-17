---
title: Quickstart
description: Turn the skills you run by hand into a workflow that takes a spec and hands you a branch to review.
---

You already work with a coding agent. For each feature you run the same
skills, one after the other: plan it, implement it, run the tests, paste
the failures back, review, update the docs. You are the one who knows
what comes next.

darkf takes over that part. You write down the order once, as a workflow,
and it runs the chain for you. You stay in control of the feature: you
write the spec and you review the result. This is your first software
factory.

At the end of this page you type one command:

```sh
darkf run darkf/dev-loop specs/discount.md
```

and get a reviewed commit on a feature branch. Nothing is merged or
pushed.

## Before you start

- [Bun](https://bun.sh).
- Any coding agent, to build the workflow — Claude Code, OpenCode, Codex,
  Cursor, Gemini CLI. `darkf setup` below installs the skills into every
  one it finds.
- One harness darkf can drive during runs: the
  [Claude Code](https://claude.com/claude-code) or
  [OpenCode](../../guides/pick-an-agent-runner/) CLI, the two officially
  supported ones, installed and signed in. Which one is named in the
  prompt below. A different agent harness is a welcome contribution. See
  [Contributing](https://github.com/psimona/darkf/blob/master/CONTRIBUTING.md)
  and
  [writing your own runner](../../guides/pick-an-agent-runner/#writing-your-own).
- A git repository with a command that runs your tests.

Agent steps make real model calls, so they cost money.

## 1. Install darkf

```sh
bun install -g @psimona/darkf
darkf setup
```

`setup` gives your coding agent two skills: one that writes darkf
workflows and one that runs them. You don't write the workflow by hand.

## 2. Write a spec

Take the next feature you actually want done. If nothing is at hand,
begin with something small like the example below. A few lines are
enough, as long as they say what done means:

```md
# Percentage discount

- `total(items, discount_percent=0)` reduces the sum by the percentage.
  The final total is rounded down to whole cents.
- A percentage below 0 or above 100 raises `ValueError`.
- README documents the parameter.
```

## 3. Ask your agent to build the factory

Open your coding agent in your project and paste this:

```text
I run the same skills by hand for every feature. Automate that: build me
a darkf workflow that takes a spec path and hands back a reviewed branch.

Use the darkf-writing-workflows skill. Put it in darkf/dev-loop/, modeled
on the dev-loop workflow that ships with darkf:

1. cut a feature branch
2. plan: turn the spec into a task list
3. for each task: implement, test, fix until green, review
4. update the docs
5. commit on the branch and stop — never merge or push

The spec path arrives as the run message. Use Claude Code. Finish with
`darkf validate` and `darkf render`.
```

Change the steps to match how you work. If OpenCode is the harness you
have signed in, say OpenCode in place of Claude Code. If you have no
skills of your own yet, the agent writes the instructions into each step.

The agent answers with what it found and what it needs to know. Read this
part closely, because it is where the workflow becomes yours. Expect
questions such as:

- **What may the agents do?** darkf's Claude Code runner defaults to
  `bypassPermissions`: agents run commands on your machine without asking.
  Nobody is there to approve a prompt during a run, so a stricter mode can
  stop a step halfway. If that is too much trust, run the factory in a
  container or a virtual machine.
- **When should it give up?** A task that never turns green must end the
  run, not loop.

## 4. Check what you got

The workflow is a few files of TypeScript in your repository. Ask for the
diagram, or print it:

```sh
darkf validate darkf/dev-loop
darkf render darkf/dev-loop
```

Yours should have this shape, with your own skills and commands inside:

```mermaid
flowchart LR
    spec([spec]) --> branch --> plan --> implement
    implement --> test
    test -->|red| fix --> test
    test -->|green| review
    review -->|changes requested| fix
    review -->|approved, next task| implement
    review -->|no tasks left| docs --> commit --> you([you review])
```

Some steps are **agents** and some are **scripts**. Planning, implementing
and reviewing take judgment, so agents do them. Running the tests, cutting
the branch and committing are plain code. An agent saying "the tests pass"
counts for nothing: a script runs them.

Check three things before the first run:

- the test step runs your real test command
- the last step commits, and nothing merges or pushes
- each of your skills sits where you would have run it

To change anything, tell your agent what you want.

## 5. Run it

Commit the workflow and the spec, then start:

```sh
echo ".darkf/" >> .gitignore
git add .gitignore darkf specs
git commit -m "Add dev-loop workflow"
darkf run darkf/dev-loop specs/discount.md
```

Commit `package.json` and your lockfile too, if the agent added darkf
there.

```text
Begin -> event=started
Plan -> event=planned
...
Task > Implement -> event=implemented
Task > Test -> event=passed
Task > Review -> event=approved
...
Commit -> event=committed

status: succeeded
```

The step names are the ones your agent chose. In our test, on a very small
Python project, writing the workflow cost about $0.90 and this run took 75
seconds and $0.64. A real feature takes longer and costs more.

Now do your part:

```sh
git diff main...feature/discount
```

Merge it if it is right.

For a long feature, use `darkf start` in place of `darkf run`. It runs in
the background, and `darkf monitor` shows you where it is. See
[Run detached and monitor it](../../guides/run-detached-and-monitor/).

## When it stops

A run that cannot continue stops and says where. See what happened:

```sh
darkf report
```

The work so far stays on the branch. Ask your agent to read the report and
tell you why the run stopped. The fix is usually in the spec or in the
workflow. There is no resume command, so what a second run does with
half-finished work depends on your workflow. Ask your agent before you
start one.

## Grow it

What you have is a starting point, not a ceiling. The workflow adapts to
your needs, and every change is the same move as step 3: one sentence to
your agent. It wrote the workflow, so it knows it — you never edit the
TypeScript by hand unless you want to.

Asks worth making:

- A result disappoints you? Fix the workflow, not only the code: sharpen
  the instructions of the step that caused it, or put your own skill in.
- "Add a final review node that checks the finished feature against the
  spec before anything is committed."
- "Make planning more sophisticated: requirements with priorities, one
  task per independently testable behavior, a second agent that checks
  the plan before work starts."
- Hand over more as trust grows: let it merge small features itself and
  stop for you only on the risky ones.

Each of these is a one-sentence change and a `darkf validate` away from
the next run. You stay in control of the feature — the spec and the
review. The factory does the rest, and the factory is yours to change.

## Next

- [How a run works](../../guides/how-a-run-works/): handoffs, the journal
  and the report, on a two-step example.
- [Test your workflow](../../guides/test-your-workflow/) without paying for
  agent calls.
