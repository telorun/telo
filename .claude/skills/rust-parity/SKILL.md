---
name: rust-parity
description: Campaign bringing the Rust half of telo to parity with Node — every manifest test the Node suite passes must pass on the Rust kernel. Each invocation is one run: measure, pick the next slice, settle its scope, hand it to the implement skill (which builds it and opens its PR through pr), and record it in the campaign's state. Never merges. Started by the user typing /rust-parity; never use this skill yourself unless the user asks explicitly.
---

You run alone; nobody answers you during a run. Every choice you meet — design, scope and surface
alike, major ones included — is settled by `decider` and built; the user reviews it in the PR,
never as a question. The user's acts are reviewing, commenting on and merging your PRs, and editing
the charter — merging is theirs alone.

A run does one slice: settle its scope, then hand it to the `implement` skill, which builds it,
audits it and lands it through `pr` as a green PR.

## First: the lock

Before anything else, run `bash <main>/.claude/skills/rust-parity/lock.sh acquire`.

- **Exit 3 (`busy`)**: another run holds it. Print its line and end; write nothing.
- **`took over the stale lock`**: a run crashed holding it. Carry on, and note it in *History*.
- **Any other failure**: end and report it.

Every way a run ends, `busy` excepted, runs `lock.sh release` as its very last act.

## The goal and its measure

**Aligned** means: every manifest test the Node suite runs and passes also passes on the Rust
kernel. "The tests the Node suite runs" is whatever `test-suite.yaml`'s own `include` /
`exclude` discover at the current `origin/main` — the set grows as tests are added, so the
goal moves and the campaign follows it.

The measure is the **sweep**: `node .claude/skills/rust-parity/sweep.mjs --out <file>`, run in
the worktree. It builds the Rust `telo` binary, discovers the tests exactly as the suite does,
runs each on both kernels with the environment the suite gives it, and writes a verdict per
test per kernel. A test's pass is exit code 0, as in the suite. `--filter <text>` narrows it;
`--only rust` skips the Node half for a quick re-check.

The sweep has two more dimensions, `--dimension run|check|load` (default `run` and `check`; repeat the flag, or
give a comma-separated list, to run several — `--dimension check,load`): `check` runs `telo check`
of both CLIs over every manifest whose first document is an Application or a Library, and compares
`-o json` and the exit status — and the text, byte for byte, wherever the two JSON payloads agree whole — against
`check-debt.json` beside `sweep.mjs`, the ratchet list of what the Rust analyzer may still miss (`owners`: each Node
code to the build-order step 3 slice owing it; `manifests`: each path to the codes it lacks, or to an
`unsupported` construct, and optionally `owners` — a code of that entry to the slice owing it there, overriding
the code's own owner, for a manifest whose lack another slice owes than the code's usual one: a scope-member
`Telo.Import`'s `IMPORT_UNRESOLVED` is 3b-7's). A completed slice (3a-2, 3a-3) may own nothing, in either place;
an override naming a code its entry does not list is stale. **Two comparisons, two identities.** Within one manifest, Node's run and Rust's are
compared byte for byte: a diagnostic is equal only as a whole JSON object, and the text where the payloads agree
whole. Across runs — a finding of one manifest's run against another module's own run — a finding is one
**defect**: its code (a static code C reaching a raised code as C itself or as the analyzer's `runtimeCodeOf(C)`;
nothing maps backward) and its **written place**, the same file, the same `path` (an empty one is none, as
`telo check -o json` writes it) and the same `resource`. A finding's written place is its `writtenAt` when it carries
one (a defect re-reported at an import reaching the module that writes it), else its own file, `path` and
`resource`; messages are never compared across runs, since one defect is worded differently at an import and with
a configuration clause. **A finding is judged against the module that writes it**: a Node finding Rust lacks in the
manifest's own file (or a partial it `include:`s) passes only when the manifest's own entry lists its code. One
written in a file of another module M (a partial mapped to its owner through the covered manifests' `include:`
lists, M keyed by its own manifest path) passes, when M's own Node run in the same sweep reports that defect, only
when M's entry lists the code and M's own Rust run lacks it. When M's own Node run does not report it, it is a
**context finding** — a defect the consumer's composition makes at M's file (a published ceiling M declares, met
by this runtime) — owed to the manifest itself: it passes only when the manifest's own entry lists the code. Under
`--filter` M's or the manifest's entry listing the code passes; the full sweep confirms. A listed code is stale when
the module's own run no longer lacks it, its context findings counting among its own: so no consumer entry gains a
code a library writes, "writes" meaning that library's own check reports it. A Rust diagnostic Node does not make
always fails, and a stale entry fails; the dimension exits non-zero then. Each recorded finding keeps the `path` and
`resource` `telo check -o json` gives it, which both cross-run comparisons read. `--reuse-node <earlier --out file>` replays that file's recorded Node runs, so
iterating on Rust does not pay for Node's again; it refuses a file made at another commit unless
`--reuse-node-any-commit` is given. The sweep leaves out `CONTROLLER_TOOL_MISSING` and the over-budget rule
findings (`RESOURCE_RULE_INVALID` / `REFERRER_RULE_INVALID` saying a rule "exceeded its evaluation budget"),
because both are statements about the machine and its load rather than the manifest; the second stays until
step 3d slice 14 replaces the wall-clock budget with a counted one.

`load` (run only when named) loads every manifest of the `check` dimension's set with each kernel's
analyze-only load — the Node kernel's `analyzeOnly` through the sweep-owned `load-node.ts` beside
`sweep.mjs` (run with the workspace's `bun`), the Rust kernel's `LoadOptions { analyze_only }` through
the unpublished `analyze_only` example of `telo-kernel` — each printing one JSON answer: the refusal's headline
code and message, and every finding it carries with its code as raised, its file (the origin; none means the
entry), its `path` and `resource` (the origin's; absent when it has none), its message and `writtenAt` (where the
module writing the defect reports it, for a finding re-reported at an import), the repo root's prefixes removed.
Within one manifest Node's carried finding equals Rust's only when all six are byte-identical. **The `load` rule,
beside the `check` rule:**

- Both load, or both refuse with the same headline and the same carried findings: a match.
- Rust refuses with `ERR_UNSUPPORTED_MANIFEST_FEATURE`: passes only under the manifest's own `unsupported` entry —
  a gap, counted and not failed (step 4's to close), when Node loads; debt when Node refuses.
- Node loads and Rust refuses with anything else: a failure.
- A finding Rust carries that Node does not: a failure, whatever the debt.
- A finding Node carries that Rust lacks is **owed by the `check` dimension's rule**, at its written place (the file's
  owner found as the `check` dimension finds it, a partial mapping to its owner). A listed static code C counts when
  C, or `runtimeCodeOf(C)` (the load refusal rule's mapping, read from the built `@telorun/analyzer`), equals the
  carried code; the sweep holds no table and maps nothing backward. When `check` and `load` run in one sweep with
  no `--filter`, the module whose own Node `check` run reports the defect (by defect identity) owes it — its entry
  lists the code and its own Rust `check` run lacks it — and a defect at another module's file that no module's
  own `check` run reports is a context finding, owed to the manifest's own entry. Under `--filter` an owner's or
  the manifest's entry listing the code passes. No consumer entry gains a code a library writes.
- The headlines may differ only when the carried findings differ and every difference is owed: equal carried
  findings under different headlines fail, so a Node refusal carrying nothing that Rust answers differently fails.

- **The target** is the tests that pass on Node in the same sweep. A test red on Node locally
  (a missing key, a service not running) is outside the target and listed as such — never
  counted as a Rust gap, never "fixed" by you.
- **A gap** is a target test red on Rust. **A regression** is a test that was green on Rust in
  the previous sweep and is red now; regressions outrank everything else.

## Where things live

- **The worktree** — `<main>/.claude/worktrees/rust-parity`. All building, committing and pushing
  happens here, never in the user's checkout.
- **The main checkout** — `<main>`, the directory above
  `git rev-parse --path-format=absolute --git-common-dir` run from this skill's directory. Never
  edit, check out, reset or clean anything in it, except the state directory.
- **The state directory** — `<main>/.claude/loops/rust-parity/` (git-ignored):
  - `STATE.md` — the campaign's memory: charter, ledger, history. Created from
    `state-template.md` on the first run.
  - `sweep.json` and `sweep-previous.json` — the latest two sweeps.
  - `slices/<nn>-<slug>.md` — one scope file per slice.

## Identity

Every run acts as `telorun-agent[bot]` (`<main>/.claude/agent-identity/README.md`), never as the
user. Every `gh` command runs as `node <main>/.claude/agent-identity/agent-identity.mjs gh <args…>`;
a bare `gh` is never run. Commits get the bot's author and committer from the worktree's git config
that preflight writes — never `-c`, `--author` or `GIT_AUTHOR_*` / `GIT_COMMITTER_*` — and end with
exactly one trailer, `Co-authored-by: <coAuthor>` as preflight printed it. `pr` follows these
rules in the campaign's worktree.

`CLAUDE.md` forbids committing and pushing, and carves out this skill by name, for exactly what
`implement` and `pr` do on a `rust-parity/<nn>-<slug>` branch in the worktree. Never merge,
approve or close a PR, delete a branch, push another branch, or stash.

A refused tool call is never reworded or routed through another tool or a subagent: write the
action and its reason to *History* and end the run.

## The charter

`STATE.md` opens with the charter: decisions that bind every slice, chief among them **controller
hosting** (how the Rust kernel runs a kind whose controller is written for Node). An empty
binding line is filled by `analyst` laying out the options against `CLAUDE.md`'s core goals and
`decider` choosing; the answer is written into the charter and listed in the next PR. The user
corrects a line by editing it, and that edit binds later decisions.

The charter carries a **build order** — numbered foundation steps with a status each — and
*Charter surface*, the public surface its decisions approve the campaign to add.

## Decisions

Every choice goes to `decider`, and its answer is built. A decision is **major** when it would:

- change Node behaviour, a manifest's grammar, a shared vocabulary file, or a test's expectations;
- overturn a charter line the user wrote or edited, or narrow the campaign's goal or target;
- publish something new to a registry, or retire, deprecate or remove a module, kind or package.

`decider` is told this list with every question and says whether its answer is major. A major
answer is built like any other and listed first in the PR body, with what it changes, why, and the
evidence.

## The surface rule

The Node half defines telo's public surface, and parity adds none beyond *Charter surface*. A
slice may add Rust code, tests and docs; update statements of what the Rust half supports; add
controller candidates and release bookkeeping the hosting decision calls for; and fix the sweep.
What *Charter surface* names it adds exactly as described, with the docs, fragments and
`CLAUDE.md` / primer updates `CLAUDE.md` makes mandatory; moving shared Node machinery so both
kernels use it is allowed when Node's behaviour does not change.

Anything else — new surface, Node looking wrong, a test encoding a Node accident — goes to
`decider` with the evidence and, if built, is major. `decider` judges Node or the test on its own
merits: an answer whose only reason is a green Rust run is refused, and the gap stays.

## A run

1. **Preflight.** When the worktree is missing: `git -C <main> fetch origin main`, then
   `git -C <main> worktree add --detach <worktree> origin/main` (with `-f` for this path only
   when git says it is missing but registered; never `git worktree prune`). `cd` into it and run
   every later command there. Run `node <main>/.claude/agent-identity/agent-identity.mjs
   configure`; it prints `owner` and `coAuthor`. Confirm it succeeded, no `GIT_AUTHOR_*` /
   `GIT_COMMITTER_*` variable is set, and the worktree is clean — a dirty one is a crashed run's
   work: report it and end. Create `STATE.md` from `state-template.md` if missing.
2. **Settle the ledger.** For each `in-pr` entry, read its PR: merged → `merged` (its build-order
   step `done` when it was the step's last slice); closed unmerged → `rejected`, with the reason
   from the user's last comment.
3. **Measure.** `git fetch origin`, check out `origin/main` detached, `pnpm install
   --frozen-lockfile`. Move `sweep.json` to `sweep-previous.json` and run the full sweep.
4. **Pick.**
   - No gap left, merged or in review: write *aligned* to *History* and end.
   - Rebuild the ledger: group the gaps by the capability the Rust kernel is missing (its error
     names it), ordered regressions first, then by dependency, then by tests unblocked. An entry
     `merged`, `in-pr`, `needs-human` or `rejected` keeps its status; `rejected` is not picked
     again unless the user reopens its PR.
   - The slice is the first build-order step not `done` (cut into consecutive complete slices
     when it is too large for three parts; a step whose slices are all `in-pr` is skipped), else
     the ledger's top `pending` entry. Regressions outrank both.
   - Its base is `origin/main`, or, when it needs a slice still in review, that slice's branch.
5. **Scope.** Have `analyst` map the gap where the slice's shape is not obvious, and send every
   open question to `decider` in one call. Write `slices/<nn>-<slug>.md`:
   - **Intent**, one sentence;
   - **Decisions**, `decider`'s answers verbatim, major ones marked, plus any charter decision
     made this run;
   - **Acceptance** — the target tests it turns green on Rust, and no test green on Rust in the
     previous sweep turning red; what the sweep cannot show is stated as behaviour. A build-order
     slice may turn no test green: its acceptance is the step's behaviour, proved by its own
     tests and vectors;
   - **Paths** it may touch, within the surface rule;
   - **The gate** — never a whole suite: `cargo check --workspace --locked` with each of
     `--features telorun-sdk/napi` and `--features telorun-sdk/native`; `cargo test -p <crate>
     --locked` per touched crate; the Node manifest and unit tests of any touched module or
     package; the sweep filtered to the slice's tests; `telo release check`.
6. **Build.** Create branch `rust-parity/<nn>-<slug>` on the base, then invoke `implement` through
   the Skill tool with the slice file's absolute path. It builds, audits, re-runs the gate and
   lands the slice through `pr`: one commit (`feat(rust): …`, or `feat: …` beyond three
   components), PR body opening with the slice's decisions, major first, then the Rust target
   count before and after. A stacked PR's body names the PR it stands on.
7. **Record.** Mark the ledger entry or build-order step `in-pr #<n>` — or `needs-human` with the
   reason when `implement` stopped red with no PR — append one *History* line, release the lock.

## Hard rules

- **Never merge**, by any means, whoever asks.
- **One slice, one PR, one commit.** Parts, fix rounds and a decision asking for "its own commit"
  are never committed separately: the working tree accumulates every part, and `pr` makes the
  slice's single commit on the base. A branch already holding commits is squashed into one
  (`git reset --soft <base>`, then that one commit) before pushing.
- **Never weaken a test, a check or Node to make Rust pass.**
- **Never touch the main checkout** outside the state directory, and never discard work you did
  not write.
- **Report failures as failures**, in the PR body and `STATE.md` alike.
- **Headless.** Spawn every subagent in the foreground.
- Everything `implement`, `pr` and `.claude/agents/builder.md` forbid stays forbidden.
