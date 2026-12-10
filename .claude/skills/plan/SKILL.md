---
name: plan
description: Collaboratively plan a new feature. Gather context, ask questions, analyze together, then write a short high-level plan to ./plans only after explicit user approval.
argument-hint: Feature idea or description (optional)
---

Collaboratively plan a new feature with the user. Do NOT write the plan file until the user explicitly approves.
When planning architecture is literally all that matters - effort is not a driver, backwards compatibility is not a driver.
Plan must deliver complete, production ready feature. Delivering "v1" or "MVP" is not acceptable. The plan must be complete and production ready.
Complete means the feature asked for — its whole surface, its static analysis, docs and release bookkeeping — not every adjacent gap planning uncovers. A pre-existing defect found along the way is raised with the user as its own item; it enters the plan only if the feature cannot be complete without it and the user agrees.

## Phase 0 — Make sure you know what feature to plan

Before doing anything else, check whether the user has given enough detail to understand **what** they want to build. A bare invocation like `/plan-new-feature` with no description, or a one-word topic, is not enough.

If the feature is unclear or under-specified:

- Do NOT start scanning the codebase yet.
- Do NOT make assumptions about scope.
- Ask the user to describe the feature: what it does, who it's for, what problem it solves.

Only proceed to Phase 1 once you have a workable description.

## Phase 1 — Gather context (silent)

Before asking anything, read enough of the codebase to ask informed questions:

- Scan top-level structure, relevant modules, existing patterns the feature would touch.
- Check `./plans/` for related prior plans and reuse their conventions.
- Note constraints from `CLAUDE.md` and any module-level conventions.

A constraint is a line the user gives as one, and it is final: never weigh it, and never offer or
let `decider` pick an option that violates it. **Never write a constraint for the user.** Record one
only when the user's message gives that exact text as a constraint, copied character for character
— never paraphrased, split, merged or reworded. An answer to one of your questions ("4. no",
"yes, would be nice"), a requirement stated while discussing, a preference or an approval is never
a constraint; it goes into Solution or Decisions. When you think a statement should be a
constraint, ask "Record "<the user's exact words>" as a constraint?" and add it only on a yes.

Do not dump findings — use them to shape better questions.

## Phase 2 — Ask the user questions

Ask focused questions to remove ambiguity. Cover, as relevant:

- **Goal & scope** — what problem this solves, who the user is, what's explicitly out of scope.
- **Behavior** — inputs, outputs, edge cases, failure modes, idempotency, concurrency.
- **Integration points** — which existing modules/tables/APIs are touched or reused.
- **Non-functional** — performance, security, observability, migration/rollback.
- **Open decisions** — when multiple reasonable approaches exist, send them with their trade-offs to `decider` (all of them in one call) and bring the user its pick to confirm or overrule, not a menu.

Batch related questions. Don't ask things you can answer from the code yourself.

## Phase 3 — User asks questions, joint analysis

Let the user probe your understanding and challenge assumptions. Iterate until you both agree on:

- The shape of the solution at a high level.
- Which existing pieces are reused vs. new.
- Key risks and how the plan addresses them.
- Examples of before and after the change, if relevant.

## Phase 4 — Resolve every open question

Before asking for go-ahead, make sure **every** decision is settled. No item is left for "later" or "TBD". For each open question either:

- Get the user to decide, or
- Have `decider` decide and confirm its choice, with its rationale, with the user.

Every new or widened built-in term (see **Vocabulary** below) is a decision: send it to `decider` with the module option and the replace-an-existing-term option.

If anything is still uncertain, go back to Phase 2 or 3. The plan will be refined further by the user afterwards, but it must not ship with open questions.

## Phase 5 — Get explicit go-ahead

Do NOT write the plan until the user explicitly says to write it (e.g. "write the plan", "go ahead", "looks good, save it"). If unsure, ask.

## Phase 6 — Write the plan

Write to `./plans/YYYY-MM-DD-<kebab-case-name>.md`, opening with the frontmatter the root `CLAUDE.md` requires. The plan must be:

- **As short as the feature allows** — no length limit; cut redundant text, never scope.
- **One feature, one plan** — packages, layers, build order and size never justify a second plan, because `implement` cuts the work. Write a second only for an outcome the user would approve or drop on its own, and ask first. When an open draft already covers the feature, propose extending it.
- **High-level** — architecture, module boundaries, data flow, key decisions and their rationale.
- **No code** — no TypeScript, SQL, YAML, or pseudocode blocks. File paths and module names are fine; implementation snippets are not.
- **Decision-focused** — capture _why_ choices were made (especially rejected alternatives) so future readers understand the trade-offs.
- **Complete** — no open questions, no "TBD", no "to be decided later". Every decision is made.

Structure:

1. **Problem** — what we're solving and why it matters, together with examples of the current behavior and its shortcomings.
2. **Constraints** — the lines the user gave as constraints for this plan, copied exactly, one per line; `None.` when there are none. Nothing you worded goes here. Only the user adds, changes or removes one.
3. **Surface** — a scan list of every observable name the plan adds, changes or removes, under **Added**, **Changed** and **Removed**: one line each, the name exactly as a user sees it (kind, key, annotation, tag, diagnostic code, CLI flag, env var, file path, wire field, ABI member) and a phrase on what it is or what changes. Existing surface the plan only reuses is not listed — check the codebase before listing a name as Added. An internals-only plan writes `None — internal only.`
4. **Vocabulary** — every term the plan adds to, or widens in, the built-in vocabulary an author must know up front: a `Telo.*` kind, a key on a built-in document, an `x-telo-*` annotation or a new shape one accepts, a YAML tag, a shared `telo://manifest#/$defs/*` fragment, a CEL root or core catalog function. Opens with the net count (`+2 −1`). Each term: its **Need** — the Problem manifest that cannot be written or checked without it — and one sentence per losing option, in order: existing vocabulary expresses it; a module provides it (found on the hub when needed); it widens an existing term; it replaces an existing term (net zero). Then its **Future uses**: the plausible later consumers beyond this plan, each a concrete manifest, or `None beyond this plan.` — a term with none is a sign it is not generic. Then its **Editor** support: what an author sees for it in VS Code and studio (completion, hover, the form's control), and whether that comes from an existing generic reader (name it) or needs new work — new work is a step of the plan and a Verify line. None: `None.`
5. **Impact** — two lines, each one short estimate of the codebase once the plan is implemented, or `None.`: **Performance** (the slowdown left on any hot path) and **Complexity** (the mechanisms a maintainer keeps working and the packages they spread across). No more than a sentence each.
6. **Solution** — the chosen approach in prose, with module/file references with examples of how the new feature will be used. Include only public API/manifest surface; internal implementation details are not relevant.
7. **Decisions** — bullet list of the non-obvious choices made, each with a one-line rationale (and rejected alternative where relevant).
8. **Complete example after the change** (if relevant) — show how a user would use the new feature (eg. YAML manifest), to clarify the intended behavior.

After writing, report the path and stop. Do not start implementing.

Do not change the plan until the user explicitly says to update it.
