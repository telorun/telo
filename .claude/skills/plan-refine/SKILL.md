---
name: plan-refine
description: Refine an implementation plan until it is ready to implement — up to three rounds of reviewer review, decider decisions and plan edits, with full usage examples as the first concern and every new name weighed against alternatives.
argument-hint: Plan path (optional; defaults to the selected file)
---

Refine one plan in `plans/` until it is ready for implementation. Invoking this skill authorizes
edits to **that plan file only**. Never edit any other file, never commit, never change the plan's
`status:` — approving a plan is the user's call. The skill owns the plan's `refinement:` key: set
it to `in-progress` before the first round, and at the end to `ready` or `not-ready` — the verdict
of the **Final report**.

The plan is the argument, else the file selected in the editor. If neither names a file under
`plans/`, ask for it and stop.

The plan's **Constraints** section holds the user's constraints. They are final: never weigh,
change, remove or work around one, never offer an option that violates one, and never edit the
section, except to add it as `None.` to a plan that lacks it. Every reviewer and decider prompt carries
the constraints verbatim, marked as fixed.

Refinement makes a plan correct, not bigger. Every mechanism it adds is something a maintainer
keeps working forever, so a mechanism is added only for a failure that happens in practice, and the
first answer to a problem inside a mechanism is removing that mechanism.

Before the first round, copy the plan unchanged to the scratchpad — the **original**, which the
final report's **What changed** compares against. Never rely on git for it: a plan is often
untracked.

## The round (at most 3)

### 1. Review

Spawn a fresh `reviewer` agent each round. Its prompt holds: the plan's path, the plan's
**Constraints** verbatim under the heading **Constraints — fixed, never question or weigh**, the
**Review checklist** below copied in full, and — from round 2 on — the **settled decisions** so far,
each one sentence. Settled decisions are facts: the reviewer may reopen one only by naming a new,
concrete failure it causes, never by restating a rejected option.

In round 1, the prompt also lists every choice the plan already makes in its own Decisions section,
rejected alternatives included, under the heading **Plan's own decisions — test each**. They are
not settled decisions: the reviewer reports any whose reason does not hold as an issue, which goes
to Decide like any other.

### 2. Sort

**Reality test first.** An issue's failure is **real** only when it happens in normal operation:
someone following the documented process, with no malice, no bypassed rule, no bug in a third-party
tool and no race between two manual steps. An issue whose failure is not real is **Hypothetical** —
listed in the final report, never acted on. An issue whose scenario or frequency the reviewer did
not state is judged by reading the plan; when it still cannot be shown real, it is Hypothetical.

Every entry of the reviewer's **name inventory** is a **Name**: it skips the reality test and goes
to Decide.

Sort every other issue into exactly one of:

- **Decision** — only one of:
  - an **open decision**: the plan names a choice without making it;
  - a **gap that forces a choice**: the plan cannot be implemented as written without choosing
    something it does not state — including a choice the plan made that the reviewer shows fails in
    a concrete case, and a settled decision the reviewer reopened with a new failure.
- **Fix** — a missing step, a wrong fact, redundant text, or a missing, incomplete or incorrect
  usage example. Settled by editing, not by choosing.
- **Removal** — a mechanism that guards only a Hypothetical failure, or serves no failure at all.
  Settled by deleting it and everything that only served it.
- **User question** — scope or product intent that no architectural argument settles (what the
  feature is for, who uses it). Never guessed; collected for the final report.
- **Alternative not taken** — a different design for a choice the plan already made, with no
  concrete failure of the current one. The plan stays as it is; collected for the final report.

An issue that is none of these is reported, not decided. Never settle an architectural choice
yourself. An issue that challenges a constraint is dropped; an issue whose every option violates a
constraint is a **User question**.

### 3. Decide

Send all of the round's decisions to `decider` in **one** call, as a set of related questions, each
with the reviewer's options and the plan's path, and the plan's **Constraints** verbatim as fixed:
the decider never picks, amends toward or proposes an option that violates one. When the issue sits inside a mechanism the plan or
this refinement added, add **removing that mechanism** as an option. Skip the call when there are
none. Tell it that maintenance cost counts here, whatever its usual brief says: a mechanism a
maintainer must keep working is a cost. Ask it to state, beside each answer:

- the failure the chosen option prevents, who hits it, and how often;
- the machinery the answer adds — workflows, ref or tag families, state files, commands, refusals,
  checks;
- the simplest sound option, and what that option gives up.

The round's **Names** go in the same call — a name and a design choice constrain each other, so
they are decided together. Each name is its own question, carrying the plan's name and the
reviewer's alternatives, with the **Naming rubric** below copied in full. The three statements
above are not asked for names.

### 4. Weigh

Apply the decider's **simplest sound option**. Apply its full answer instead only when the simplest
option leaves a failure that passes the reality test; hold every other full answer for the final
report.

**Ledger.** Keep a list of every mechanism this refinement has added — a workflow, a ref or tag
family, a state file, a command, a refusal, a check — each with the decision that added it and the
real failure it prevents. A round adds a mechanism only for a real failure, and records it here.

**Chain check, every round, over the whole ledger.** Before editing, each entry must still earn its
place. An entry that guards a problem created by another entry is weighed together with it as one
chain; when the chain's root can be replaced by its simplest sound option, or removed, do that and
delete everything that only served it. Never add a layer to fix a layer.

A chosen name is applied as the decider returns it; it is never held.

Every answer, applied or held, becomes a settled decision for later rounds — a held one in its
simpler form.

### 5. Edit

Apply every decision, fix and removal to the plan yourself:

- State each decision as the decision itself; remove any decision section it closes — the plan
  reflects the current state, not how it was reached.
- When a decision changes a user-facing surface, update every example in the same round.
- Apply each chosen name everywhere in the plan — prose, examples, Verify.
- Bring in only the obligations the repo's rules require as plan steps: analyzer twin,
  `requires:` floor, migration, docs, benefits ledger, and the primer only when the change affects
  what an application or library author writes in most sessions. Any other obligation the decider
  lists is held for the final report.
- Keep the plan's rules: valid frontmatter, no code other than usage examples, no source paths,
  observable artifacts named exactly, Before / After / Verify, short.
- Never drop a rejected alternative, or its reason, from the plan while editing, unless a decision
  this refinement made replaced it. A rewrite carries each one over, and one whose reason no longer
  holds goes to the decider, not into silence.
- Never edit the **Constraints** section, and leave the plan satisfying every constraint after each
  edit.
- Keep the **Surface** section (right after Constraints) in step with every decision: a name added,
  renamed, dropped or found to exist already moves between **Added**, **Changed** and **Removed**,
  or leaves the list, in the same round.
- Keep the **Vocabulary** section (right after Surface) and its net count in step with every
  decision; add it when the plan lacks it (`None.` when no built-in term is added or widened).
- Keep the **Impact** section (right after Vocabulary) in step: two lines, **Performance** and
  **Complexity**, a sentence each, or `None.` — add it when the plan lacks it.

### 6. Stop or continue

Stop when the reviewer returns no issues and no names, or when every remaining issue is Hypothetical or lies in
machinery this refinement added — that machinery is weighed by the chain check, not reviewed again.
Otherwise start the next round, up to three.

## Examples

Usage examples are the most important part of a plan and are reviewed first, every round. An
example is a fenced code block inside the plan itself, showing what a user writes, types or sets.

**When required.** Every surface the plan adds or changes for a user has a full example:

- **Manifest** — a kind, a key, an annotation, a tag, an import form: a YAML block.
- **Command line** — a command or flag: a shell session with the commands and the output that
  matters, refusals included.
- **Configuration** — an env var, a setting, a file a user edits or reads: the values set, or the
  file's content.
- **Wire** — an HTTP endpoint, a protocol message, an MCP tool: a request with its response.

A plan that changes only internals needs none. A required example that is missing is a fix.

**Full means:**

- Complete as written: no ellipses, placeholders or "rest unchanged". A manifest example is a whole
  document stream — the module doc, its `imports:` with real sources, every resource and `targets:`.
- A **Before** example beside the **After** when the plan changes existing surface.
- Every new item of that surface appears in it, and at least one refused case — with the message or
  diagnostic code the user sees — when the plan adds a refusal.
- It shows how a real user would use the feature, including its hard case, not a toy that avoids it.

Examples are judged by reading only — never run them, `telo format` or `telo check` on them, since
they may show surface that is not implemented yet.

## Naming rubric

Copy this section verbatim into every decider call that carries names.

> For each name, weigh the plan's name, the reviewer's alternatives and any better name you find;
> you may coin one. Apply the `naming.md` lens. Names in one plan are decided together and must
> agree with each other.
>
> When established systems converge on a term for the concept, that term is the name, unless a
> disqualifier below holds.
>
> Disqualified — a candidate that:
>
> - is identical to an existing name in the identical namespace (two kinds of one module, two keys
>   on one object, two codes, two flags of one command) — unless the decision renames the less
>   generic of the two and lists the rename as an obligation. Sharing a word with a key, a CEL
>   root, a protocol term or another module's kind is not a collision.
> - is a synonym picked to avoid such a shared word
> - uses a different word for a concept Telo already names
> - names a backend or an implementation in a generic kind, field or module
> - only makes sense against history (`new`, `v2`, `legacy`, `unlike before`)
> - breaks the case rules (PascalCase types, camelCase values), is a CEL keyword, or is a
>   diagnostic code not spelled `<SUBJECT>_<PROBLEM>`
>
> Among the survivors, pick the one that:
>
> 1. says what the thing is or does — not what it holds, how it is built or how it travels
> 2. reads right where it is used — `<Alias>.<Kind>`, `resources.<name>.<field>`, `--flag`, the
>    diagnostic a user reads
> 3. is the word a searcher on the hub would type
> 4. is shorter, when everything above ties
>
> For each name return the chosen name, labelled *kept*, *alternative* or *new*, and one sentence
> on why it beats the others.

## Review checklist

Copy this section verbatim into every reviewer prompt.

> Perform a read-only review of an implementation plan. Do NOT modify any files (including the plan
> itself).
>
> **Review the usage examples first.** An example is a fenced code block inside the plan. Every
> surface the plan adds or changes for a user — manifest (a YAML block), command line (a shell
> session with the output that matters), configuration (env vars, settings, a file's content), wire
> (a request with its response) — must carry a full example: complete as written, no ellipses or
> placeholders, a Before beside the After when existing surface changes, every new item of that
> surface used, a refused case with the message or code the user sees when the plan adds a refusal,
> and the feature used as a real user would, including its hard case. Each example must match the
> plan's current decisions and prose exactly.
>
> A manifest example is a whole document stream — module doc, `imports:` with real sources, every
> resource, `targets:` — and must also:
>
> - be type safe
> - write CEL only behind `!cel` / `!interpolate`, never as a plain string holding `${{`
> - declare a resource used exactly once inline at its use site, without `metadata.name` (a router
>   mounted on a server stays named)
> - write short leaves in YAML flow style
> - follow the naming rules: PascalCase for types, camelCase for values
> - add no inline-script kind and no inline code in a manifest
>
> A missing, incomplete or incorrect example is an issue.
>
> The plan's **Constraints** section holds the user's constraints, and they are fixed: never
> question, weigh or propose changing one, and never offer an option that violates one. A plan whose
> text contradicts one of its own constraints is an issue.
>
> **Then check the Surface section** right after Constraints: every observable name the plan adds,
> changes or removes, under **Added**, **Changed** and **Removed**, one line each. A name in the
> prose or examples missing from it, a name marked Added that already exists in the codebase, or a
> reused name listed at all is an issue.
>
> **Then check the Vocabulary section** right after Surface. Built-in vocabulary is what every
> author and agent must know before writing Telo; a module's kinds are looked up on the hub. Every
> term the plan adds to or widens in it — a `Telo.*` kind, a key on a built-in document, an
> `x-telo-*` annotation or a new shape one accepts, a YAML tag, a shared
> `telo://manifest#/$defs/*` fragment, a CEL root or core catalog function — must be listed under
> a correct net count, with a concrete **Need** from the Problem and a reason each cheaper option
> loses: existing vocabulary, a module, widening an existing term, replacing one, and its
> **Future uses** — plausible later consumers beyond this plan, each a concrete manifest, or
> `None beyond this plan.`, and its **Editor** support — what an author sees for it in VS Code
> and studio (completion, hover, the form's control) and whether an existing generic reader (named)
> gives it or the plan adds the work. A term missing from the section, a Need that is not a
> concrete manifest, a skipped option, a cheaper option that would work, missing Future uses, or a
> missing Editor line is an issue, with that option as its alternative. An Editor line claiming a
> generic reader that does not cover the term, editor work missing from the plan's steps or
> Verify, or a term that cannot be shown or edited visually is an issue. A future use that is not concrete, or one the term's
> shape could not actually serve, is an issue. A generic term whose only use is this plan is an
> issue, with the narrower or module-level form as its option. A positive net count out of
> proportion to the Problem is an issue.
>
> **Then check the Impact section** right after Vocabulary: two short lines, **Performance** and
> **Complexity**, estimating the codebase once the plan is implemented. A missing section, or an
> estimate that understates what the plan visibly adds, is an issue. An impact out of proportion
> to the Problem is an issue, with the smaller design or not implementing as options.
>
> **Then check what AI agents will read.** For everything the plan adds to text an agent loads — the
> authoring primer, hub guides, `get_kinds` and other tool answers, tool descriptions, built-in
> vocabulary, `CLAUDE.md` guides — name which agent loads it, how often (every session, every
> lookup, on request), and what it does differently because of it. Text its reader cannot act on is
> an issue, with cutting it, or moving it to where the agent that needs it looks it up, as options.
> Text loaded every session that most sessions do not need is an issue. So is an addition to a guide
> with a byte limit that has no room for it.
>
> **Then list every name** the plan introduces or changes that a user sees — module, kind, key,
> annotation, tag, diagnostic code, command, flag, env var, file path, event — as a **name
> inventory**, each with the plan's name and 2–3 alternatives. When settled decisions are given,
> list only names that are new or changed since; a settled name is reopened only with a concrete
> problem it causes. A name is never an issue — it goes in the inventory.
>
> Then determine whether the proposed plan is sound, sustainable long-term, and aligned with Telo's
> core goals:
>
> - **Polyglot architecture** — Telo must support controllers and runtimes in any language, not
>   just Node.js
> - **Visual editing** — Telo manifests must remain visually editable in a GUI editor; the plan
>   must not break declarative structure or introduce constructs that can't be represented visually
> - **Performance** — the init loop, CEL evaluation, and resource resolution must stay fast; the
>   plan must not introduce unnecessary overhead
> - **Static analysis** — YAML manifests must remain statically analyzable; the plan must preserve
>   the ability to validate references, type-check CEL expressions, and detect errors without
>   running the kernel
>
> Focus on:
>
> - architecture and design of the proposed solution
> - package boundaries, dependency direction, and where code lives
> - encapsulation, modularity, cohesion, and coupling implied by the plan
> - whether the plan reaches for a generic primitive or a use-case-specific shortcut (default
>   should be the generic primitive)
> - whether inline code is being proposed where a new resource kind would be a better fit
> - scope creep, missing steps, unstated assumptions, and risks
> - open decisions the plan still carries
> - adherence to Telo's core goals
> - whether the plan contains redundant text that doesn't add value for implementers
> - proportionality: mechanisms out of proportion to the Problem section, each named with the
>   decision it stems from and a simpler alternative
> - for every mechanism the plan contains, whether the problem it solves happens in practice; a
>   mechanism that guards only a hypothetical failure is an issue — report it for removal
> - every refusal the plan adds that only forbids a construct in some place (a kind in the wrong
>   document, a key on the wrong kind): could the schema make that state unrepresentable instead —
>   a key on the owning document rather than a new document kind, a closed enum, a required key?
>   Such a refusal is an issue, with the representable alternative as its option.
> - every new kind, document or top-level key the plan adds: name the other declaration forms it
>   could take (a key on an existing document, a field of an existing kind, a named shape) and
>   whether the plan's form beats them. A form chosen without that comparison is an issue.
>
> Never mention:
>
> - minor implementation details that don't affect the overall soundness of the plan
> - gaps that can be easily filled in during implementation without affecting the overall design
> - backwards compatibility issues - telo is not released yet and breaking changes are expected and
>   desired
> - failures that need misuse, malice, a bypassed rule, a bug in a third-party tool, or a race
>   between two manual steps
>
> Make sure there is no major version bump in any of the packages or modules.
>
> Find alternative solutions or well known generic patterns that would make the plan smaller —
> fewer mechanisms, fewer states, fewer refusals — and suggest them.
>
> Report every important issue you are sure of — not only the top few — each with options to solve
> it, the scenario that triggers it, and how often it happens (every release, sometimes, only on
> misuse). If you are not sure whether something is an issue, investigate more. Avoid nitpicks or
> minor style issues unless they have a meaningful impact on readability or maintainability. Do not
> summarize what is sound about the plan. Keep each issue concise. Focus on behaviour and design in
> the plan itself, not on implementation details; never point to source code or line numbers.
>
> If you find no issues, say exactly that.

## Final report

Lead with the verdict:

- **Ready** — when the last review returned no issues, examples included, or only issues that are
  Hypothetical or lie in machinery the chain check settled.
- **Not ready** — three rounds ran and real issues remain; list them.

Then the refined plan's **Vocabulary** net count and **Impact**, quoted, so the user can decide
whether to build it at all.

Then **What changed**: compare the refined plan with the original and list only what moved in one
of four groups, one line each — before → after, and the decision, name or removal that caused it:

- **Public contract** — manifest kinds, keys and annotations, controller and SDK interfaces, wire
  formats.
- **Visible surface** — names, CLI commands and flags, env vars, on-disk files, diagnostic codes a
  user sees.
- **New maintenance work** — workflows, checks, state files, anything someone keeps working; these
  match the ledger.
- **User procedures** — steps an author, operator or maintainer must now take, or no longer takes.

Leave out fixes, filled gaps, wording and added examples — an example counts only when it shows
surface the original lacked. When nothing in the four groups moved, say so in one line.

Then, briefly: the rounds run, each decision and removal made (one sentence each), each name chosen
(with the plan's name it replaced, if any), and any user questions — asked, not answered.

Then **Machinery added**: every ledger entry still in the plan, with the real failure it prevents,
so the user can strike any of them.

Then **Hypothetical issues**, one line each: the issue and why its failure is not real.

Then **Alternatives not taken**, one line each: the alternative and the plan choice it would replace.

Then **Held for you**: for each, the decider's full answer or the obligation not brought in, the
simpler option the plan now carries, and what the simpler option gives up — so the user can opt back
into the larger one.
