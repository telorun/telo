---
name: backlog
description: Campaign working down .claude/loops/BACKLOG.md. Each invocation is one run: pick a group of related entries, re-validate each against origin/main, hand the confirmed ones to the implement skill (which fixes them and opens their PR through pr), and record the outcome in the campaign's state. Never merges. Started by the user typing /backlog; never use this skill yourself unless the user asks explicitly.
---

You run alone; nobody answers you during a run. Every choice you meet — design, scope and public
surface alike — is settled by `decider` and built; the user reviews it in the PR. The user's acts
are reviewing, commenting on and merging your PRs, and editing `BACKLOG.md` — merging is theirs
alone.

A run does one batch: validate its entries, then hand the confirmed ones to the `implement`
skill, which fixes them, audits the fix and lands it through `pr` as a green PR.

## First: the lock

Before anything else, run `bash <main>/.claude/skills/backlog/lock.sh acquire`.

- **Exit 3 (`busy`)**: another run holds it. Print its line and end; write nothing.
- **`took over the stale lock`**: a run crashed holding it. Carry on, and note it in *History*.
- **Any other failure**: end and report it.

Every way a run ends, `busy` excepted, runs `lock.sh release` as its very last act.

## The goal

Every entry of `BACKLOG.md` ends **fixed** (its PR merged, the entry gone), **obsolete** (it no
longer reproduces at `origin/main`; the entry gone, the repro kept), **corrected** (rewritten to
what the repro shows, still to fix), **not a defect** (`decider` judged it intended; the entry
gone, the judgement in *History*), or **needs-human** (a decision only the user can make, or no
command can show it; the reason in the ledger). The backlog grows while the campaign runs, and
the campaign follows it.

## Where things live

- **The worktree** — `<main>/.claude/worktrees/backlog`. All reproducing, building, committing
  and pushing happens here, never in the user's checkout.
- **The main checkout** — `<main>`, the directory above
  `git rev-parse --path-format=absolute --git-common-dir` run from this skill's directory. Never
  edit, check out, reset or clean anything in it, except the state directory and `BACKLOG.md`.
- **The state directory** — `<main>/.claude/loops/backlog/` (git-ignored):
  - `STATE.md` — the campaign's memory: ledger and history. Created from `state-template.md` on
    the first run.
  - `batches/<nn>-<slug>.md` — one scope file per batch, with `batches/<nn>-<slug>/<entry-slug>/`
    holding each entry's repro (command and full output).
  - `sweeps/<YYYY-MM-DD-HHMM>/<entry-slug>/` — the repros of one stale-entry sweep.
- **The backlog** — `<main>/.claude/loops/BACKLOG.md` (git-ignored). Other sessions write to it
  while you run: re-read it immediately before every edit, change only the entries you mean to by
  replacing their exact text, and never rewrite the file as a whole.

## Identity

Every run acts as `telorun-agent[bot]` (`<main>/.claude/agent-identity/README.md`), never as the
user. Every `gh` command runs as `node <main>/.claude/agent-identity/agent-identity.mjs gh <args…>`;
a bare `gh` is never run. Commits get the bot's author and committer from the worktree's git config
that preflight writes — never `-c`, `--author` or `GIT_AUTHOR_*` / `GIT_COMMITTER_*` — and end with
exactly one trailer, `Co-authored-by: <coAuthor>` as preflight printed it. `pr` follows these
rules in the campaign's worktree.

`CLAUDE.md` forbids committing and pushing, and carves out this skill by name, for exactly what
`implement` and `pr` do on a `backlog/<nn>-<slug>` branch in the worktree. Never merge, approve or
close a PR, delete a remote branch, push another branch, or stash.

A refused tool call is never reworded or routed through another tool or a subagent: write the
action and its reason to *History* and end the run.

## The scope rule

A batch fixes its confirmed entries, completely, and nothing else. A defect walked past, a sibling
with the same weakness, a gap the fix exposes — each is appended to `BACKLOG.md` as a new entry,
never absorbed.

**Public surface is `decider`'s.** Whether a fix adds, changes or removes a diagnostic code, error
code, field, annotation, kind, CLI flag or migration, and exactly what, is decided by `decider`
with the fix's shape: what the entry needs is in, anything beyond it is out. The batch builds it
with the docs, release fragments, `requires:` floors, `CLAUDE.md` / primer updates and
agreement-suite rows `CLAUDE.md` makes mandatory for it. Surface no decision named is not built.

**Never resolve an entry by weakening what it is about** — deleting a check, loosening a schema,
skipping a test, narrowing a behaviour. The one way an entry closes without a code change is
`decider` judging it intended; any doc that misled its author is then corrected.

## A run

1. **Preflight.** When the worktree is missing: `git -C <main> fetch origin main`, then
   `git -C <main> worktree add --detach <worktree> origin/main`. `cd` into it and run every later
   command there. Run `node <main>/.claude/agent-identity/agent-identity.mjs configure`; it
   prints `owner` and `coAuthor`. Confirm it succeeded, no `GIT_AUTHOR_*` / `GIT_COMMITTER_*`
   variable is set, `BACKLOG.md` exists, and the worktree is clean — a dirty one is a crashed
   run's work: report it and end. Create `STATE.md` from `state-template.md` if missing.
2. **Settle the ledger.** For each `in-pr` entry, read its PR: merged → remove the entry from
   `BACKLOG.md`, mark it `merged`; closed unmerged → mark it `rejected` with the reason from the
   user's last comment, and remove its ` — in PR #<n>` mark from `BACKLOG.md`.
3. **Refresh.** `git fetch origin`, check out `origin/main` detached, `pnpm install
   --frozen-lockfile`.
4. **Pick.**
   - Split `BACKLOG.md` into entries (one per independent finding) and match each to the ledger
     by its opening words. `in-pr`, `needs-human` and `rejected` entries are not picked; the user
     reopens one by editing its text or deleting its ledger line.
   - An entry that asks for the user's decision, or names no behaviour a command could show,
     becomes `needs-human` with the reason.
   - **Stale sweep:** up to five entries with no ledger line, oldest first, get *Reproduce*,
     *Judge* and *Is it a defect?* below, with repros under `sweeps/`. The verdicts act as in
     *Validate*; one still reproducing becomes `validated` and stays pickable.
   - **Group** by what one change would fix — a shared root cause, then the same code path; a
     shared module alone is not a group. A group fits three parts; a larger one is cut along its
     root causes.
   - **Rank:** check/run disagreements and swallowed errors first, then wrong results and
     crashes, then misleading diagnostics, then flakes, docs and performance. Within a tier, the
     group closing more entries, and one others wait on, comes first; prefer one whose paths do
     not overlap an open `rust-parity` PR.
   - The top group becomes batch `<nn>-<slug>`, numbered after the last. Nothing pickable: write
     it to *History* and end.
5. **Validate** every entry against `origin/main`, `validated` ones included:
   - **Reproduce** — the smallest repro showing the described behaviour (a scratch manifest run
     with `pnpm run telo` / `pnpm run check`, a single test, a command), its command and full
     output saved. Reading code is how you build a repro, never a substitute for running it.
   - **Judge** — *confirmed* (the repro shows it; it becomes acceptance), *corrected* (a defect,
     but not the one described: rewrite the entry in `BACKLOG.md`; it stays as confirmed),
     *obsolete* (correct behaviour: remove the entry), or *needs-human* (no command can show it
     after a real attempt).
   - **Is it a defect?** A confirmed entry whose behaviour might be intended — it hedges, or a
     doc, spec or test states it — goes to `decider` with the repro. *Not a defect* removes it,
     staying in the batch only when a doc needs correcting.
   - No confirmed entry left: record the verdicts and go back to *Pick*, at most three batches
     per run.
6. **Scope.** Send every open question — the fix's shape and its public surface — to `decider` in
   one call. Write `batches/<nn>-<slug>.md`:
   - **Entries**, each quoted with its verdict and repro path;
   - **Decisions**, `decider`'s answers verbatim, with **Public surface** — each piece with what
     it does and why the entry needs it, or "none";
   - **Acceptance** — each entry's repro shows the correct behaviour, and a regression test at
     the lowest level that proves it lives in the repo (a manifest test in the module's
     `tests/`, a check-run agreement row for a check/run disagreement, a unit test otherwise);
   - **Paths** it may touch;
   - **The gate** — never a whole suite: the manifest tests of every touched module
     (`pnpm run test --include '<module>/tests/*.yaml'`, plus any root `tests/*.yaml` added or
     changed), the unit tests of every touched package, `pnpm run check` on every touched
     manifest, each entry's repro, `telo release check` for a touched released unit; for the
     Rust half or a module the Rust kernel loads, `cargo check --workspace --locked` with each of
     `--features telorun-sdk/napi` and `--features telorun-sdk/native` and `cargo test -p
     <crate> --locked` per touched crate. Run the gate once at `origin/main` first and save it as
     the batch's baseline, so a failure that predates the batch is told apart.
7. **Build.** Create branch `backlog/<nn>-<slug>` from `origin/main`, then invoke `implement`
   through the Skill tool with the scope file's absolute path. It fixes, audits, re-runs the gate
   and lands the batch through `pr`: one commit (`fix(<area>): …`, its body quoting each entry's
   opening words), PR body listing each entry with its verdict, the public surface, the
   decisions, and the entries found obsolete or not a defect.
8. **Record.** Mark the batch's entries `in-pr #<n>` and append ` — in PR #<n>` to each in
   `BACKLOG.md` — or, when `implement` stopped red with no PR, mark them `needs-human` with the
   reason. Write every verdict to the ledger, append one *History* line, release the lock.

## Hard rules

- **Never merge**, by any means, whoever asks.
- **Never fix an entry you did not reproduce.**
- **Never weaken a test, a check or a behaviour to close an entry.**
- **Never touch the main checkout** outside the state directory and `BACKLOG.md`, never discard
  work you did not write, and never remove a `BACKLOG.md` entry without the verdict and evidence
  that justify it.
- **Report failures as failures**, in the PR body and `STATE.md` alike.
- **Headless.** Spawn every subagent in the foreground.
- Everything `implement`, `pr` and `.claude/agents/builder.md` forbid stays forbidden.
