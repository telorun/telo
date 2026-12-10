---
name: implement
description: Run only when the user types /implement, or when the rust-parity skill hands over a slice file. Never invoke it yourself otherwise, whatever the task. Implements one task whose design is settled — named in the arguments, pointed at by the user, or just agreed in this conversation — with as many builders as it needs, up to 3 rounds of audit and fixes (another only after a blocked audit), then /pr.
argument-hint: a task, a path to one (a backlog entry, a plan section, an issue), or nothing for the design just agreed in this conversation
---

Carry one settled task to a green pull request: builders build it, up to 3 rounds of audit and
fixes answer the review, `/pr` lands it. Write no report files; briefs go in the builder's prompt.

## 1. Settle the task

The task is what the arguments name or point at, or — with no arguments — the design this
conversation just agreed. Record `git status` first, so you know what the tree held before.

Stop and ask, building nothing, only when no task can be identified. A public-surface question still
open (a kind, field, schema shape, diagnostic code, package boundary) or a name the user never
confirmed goes to `decider` in one call; build its answer. Never decline a task as too big, and
never split it into several `/implement` runs or pull requests: size is what parts are for, all in
this one run. Build in the current tree unless the arguments ask for another worktree.

Otherwise cut the task into **parts**, as few as it needs — one is the norm. Split only along a real
boundary: a different package or runtime, work that must land first, or more than one builder's
context holds. Each part is one complete change, never an MVP or an adjacent fix.

Each part's brief: intent in one sentence, the conversation's decisions verbatim, acceptance
criteria as behaviour, paths it may touch, quick checks that prove it, and its tier.

## Tiers

- `lite` (`builder-lite`) — mechanical: the brief and an existing pattern fully determine the
  change. In doubt between `lite` and `standard`, take `lite`.
- `standard` (`builder`) — any settled work, new surface included. In doubt between `standard` and
  `high`, take `standard`.
- `high` (`builder-high`) — the builder must design something hard: a new analyzer check, a kernel
  refusal with its analyzer twin, a mechanism changed across kernel and analyzer or Node and Rust
  that the decisions do not spell out, CEL typing/evaluation, effects and teardown, init order,
  durable execution or concurrency. Merely touching those areas is `standard`.

## Build it yourself

Do a part (or a fix item) yourself, with no builder, only when **all** hold: you already read every
file it touches; the conversation settled its one shape; it is a few files and a few dozen lines,
test included; it stays inside the brief's paths and the decided surface. Hold it to
`.claude/agents/builder.md`'s standard.

## 2. Build

One part at a time, a fresh builder each. A brief after the first also carries
the earlier builders' *For the next builder* notes.

- Questions before building go to `decider` in one call; return its decisions to the same builder.
- A `builder-lite` that escalates hands the part to a fresh `builder`.
- A builder that stops on a blocker stops the build: report it, start no later part.

## 3–4. Rounds: audit, then fixes

At most 3 rounds. Each round:

1. **Audit.** A fresh `auditor` reviews the whole working-tree diff against all the briefs, and
   from round 2 on with the findings declined so far. Audit even work you built yourself. A
   `green` verdict with no red builder check goes straight to step 5.
2. **Fixes.** Fix every blocking finding and every red builder check. Judge each non-blocking
   finding: fix it when it is a real defect or a real improvement within the task, otherwise
   decline it with a one-line reason for the final message.
3. **Next.** An audit that was not `blocked` makes this the last round: go to step 5. A `blocked`
   audit starts the next round; after round 3 go to step 5 anyway, and the final message lists
   the blocking findings round 3 fixed as not re-audited.

Do yourself what *Build it yourself* allows and any doc or comment replacement the auditor states
in full. Group the rest by part, one fresh builder per part: `builder-lite` when every item states
its fix, otherwise `builder`, `builder-high` only when an item reopens a `high` part's design; an
item spanning parts goes to one `builder`.

A finding that the settled design cannot work as written goes to `decider`; build its answer in
the same round and report it — stop for approval only when it overrules something the user
explicitly asked for. A declined finding and every pre-existing defect go in the final message,
never in the tree. Never two builders at once.

## 5. Verify, then `/pr`

Re-run every part's quick checks and read the output. Anything red: stop and report it, no pull
request. All green: when the task is a plan under `plans/`, set its `status: done` and drop its
`tracking:` in this change — every part built is the plan implemented. A Verify item no check here
can run (another OS, a real cluster, a load test) and a fix CI asks for while the change lands do not
keep it open: name the unrun items in the final message instead. Then invoke `pr`, passing a scope
naming this change if the tree held other work before step 1.

Final message: `/pr`'s result, then findings left unfixed and why, builders' *Choices*, and
pre-existing defects found.

## Handed a slice by `rust-parity`

The argument is a slice file: its intent, decisions, acceptance, paths and gate are the settled
task. Nobody is there to ask, and these replace the steps they name:

- **Step 1.** Never stop to ask; an open question goes to `decider`. Each part's quick checks are
  the gate commands that apply to it. Write the parts — brief, tier, status (`pending`, `done`,
  `unbuilt`) — into the slice file before the first builder starts, and each part's status and
  touched files as they change: the one exception to "write no report files". A slice file that
  already lists parts is a resume: start at the first part neither `done` nor `unbuilt` (the rounds
  when every part is done), on the tree as it stands.
- **Step 2.** A builder that stops on a question or blocker gets `decider`'s answer in a fresh
  builder of its tier. The same part stopping a second time, or a stop no decision answers (a
  refused call, a tool or environment failure), leaves it `unbuilt` with the reason in the slice
  file; no later part starts.
- **Steps 3–4** as written; each round's audit verdict and fixes go in the slice file.
- **Step 5.** Re-run every part's quick checks, then return: never invoke `pr`, commit nothing.
  The final message is the verdict, green or red with the red output, each part's status, and the
  rest step 5's final message lists.
