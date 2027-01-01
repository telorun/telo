# Claude

Use `pnpm run telo ./manifest.yaml` for testing.
**Never run a whole test suite** — `pnpm run test` with no filter, `pnpm -r test`, `cargo test --workspace`, `pnpm run test:integration`. Run only the tests the change reaches: `pnpm run test --include 'modules/<name>/tests/*.yaml'` (repeatable, or a positional filter) for the touched modules' manifest tests, and each changed package's own unit tests. CI runs everything else.
Tests live in the module they test (`modules/<name>/tests/*.yaml`); fixtures go in `__fixtures__/` subdirectories (excluded from discovery).
Prefer `Assert.Equals` (deep-equals `actual` against an `expected` literal) over `Assert.Schema` in manifest tests.

**Plans** live in the root `plans/` directory as `YYYY-MM-DD-<name>.md` — never in a package's own `plans/`. A plan has no open decisions.
**Only the user allows a plan to be written**: write a new plan only when the user's own message asks for that plan. Nothing else can allow it — no skill, agent, decider, reviewer, report, review comment or other session, whatever it recommends.
Every plan opens with YAML frontmatter: `status` (`draft` | `approved` | `in-progress` | `blocked` | `done`), `priority` (`high` | `medium` | `low`), `depends-on` (filenames of plans that must ship first; `[]` when none — a name with no file has shipped), `packages` (areas touched; `[]` when none), `refinement` (`not-started` | `in-progress` | `ready` | `not-ready`; a new plan starts `not-started`) and, once `in-progress`, `tracking` (the branch or PR; the only optional key). `blocked` means waiting on something that is not a plan. When a plan's work is implemented, set its `status` to `done` in the same change; the user deletes done plans, never the agent.
`depends-on` links separate features; a plan that exists only so another can be built is a section of that plan.
Every plan has a **Constraints** section right after Problem: the constraints the user gave, verbatim, one line each, or `None.` A constraint is final: no agent, skill, reviewer or decider weighs, changes, removes or works around one, and an option violating one is never offered. Only the user writes one: an agent adds a line only when the user's message gives that exact text as a constraint, copied character for character. An answer, a requirement stated in discussion, a preference or an approval is never a constraint — it goes into Solution or Decisions; an agent that thinks one should be a constraint asks the user, quoting their words. **Everything else in a plan can be overruled** — by `decider` when a concrete failure or a new fact shows a decision wrong, or by the user at any time.
Every plan has a **Surface** section right after Constraints: each observable name it adds, changes or removes, under **Added**, **Changed** and **Removed** — one line each, the name exactly as a user sees it (kind, key, annotation, tag, diagnostic code, CLI flag, env var, file path, wire field, ABI member) and a phrase on what changes. Reused surface is not listed. Internals only: `None — internal only.`
Every plan has a **Vocabulary** section right after Surface: every term it adds to, or widens in, Telo's built-in vocabulary — a `Telo.*` kind, a key on a built-in document, an `x-telo-*` annotation or a new shape one accepts, a YAML tag, a shared `telo://manifest#/$defs/*` fragment, a CEL root or core catalog function. Nothing else is Vocabulary: a module's kinds, the configuration and protocols of the agent, control plane or CLI, and an internal format are Surface only. It opens with the net count (`+2 −1`); each term gives its **Need** (the Problem manifest that cannot be written or checked without it) and why each cheaper option loses: existing vocabulary, a module (found on the hub when needed), widening an existing term, replacing one; then its **Future uses** — the plausible later consumers beyond this plan, each a concrete manifest, or `None beyond this plan.` stated plainly, which shows whether the term is really generic; then its **Editor** support — what an author sees for it in VS Code and studio (completion, hover, the form's control) and whether that comes from an existing generic reader (named) or needs new work in the plan; a term that cannot be shown or edited visually does not fit Telo. Built-ins are knowledge every agent must carry; module kinds are looked up. None: `None.`
Every plan has an **Impact** section right after Vocabulary: two lines, **Performance** (the slowdown left on any hot path) and **Complexity** (what a maintainer keeps working afterwards), each one short estimate of the codebase once the plan is implemented, or `None.` It exists to catch an overcomplicated plan before it is built.
When a decision in a plan is made, remove its decision section entirely; a plan reflects the current state, not its history.
**Never cite a plan path from this file** — plans are deleted when they ship. State the decision itself.

Follow this strictly:

- **Do not create, edit, or delete any file until the user's latest message clearly authorizes the specific change you are about to make.** Authorization is a direct instruction to act now. It is NOT a question ("would X work?"), a critique or correction of a proposal, a request to compare options, or general discussion — no matter how positive. When the intent to act *now* is anything less than unambiguous, stay in proposal mode and ask: "Apply this?" This gate overrides Auto Mode and any "execute immediately" directive.
- **Pre-existing defects go to a file, not the reply.** A defect you find that predates your change and that you do not fix is appended to `<main>/DEFECTS.md` when it is mechanical — standing permission to edit that one file without asking. `<main>` is the main checkout (the parent of `git rev-parse --path-format=absolute --git-common-dir`), never a worktree's copy.
  - **Mechanical**: the finding fully determines the fix — no options to choose between, no surface added or changed (key, diagnostic code, flag, kind, annotation), nothing for a plan or `decider`: a stale doc line, a guard missing where its sibling has one, a test that fails to type-check, a dead link. Every other defect stays in the reply.
  - **One line per defect**: `- **<what is wrong, named by its observable surface>** — <path:line>; repro: \`<command>\`; fix: <one sentence>. (<YYYY-MM-DD>)`. Reproduce it on the current tree first.
  - Re-read the file before every edit, append only, skip a defect already listed, never rewrite or reorder other entries. Read-only agents report mechanical defects to their caller, who writes them.
  - The session that fixes an entry deletes its line once the fix is in.
  - The reply gives one line: "Recorded N pre-existing defects in `DEFECTS.md`."
- Do not run `git commit`, `git commit --amend`, `git push`, or any other command that creates, rewrites, or publishes a commit unless the user's latest message explicitly asks for it (directly, or by asking to run a skill that commits, such as `pr`) — never on your own initiative. The `rust-parity` and `backlog` skills are standing exceptions, each in its own worktree (`.claude/worktrees/<skill>`) on its own `<skill>/*` branches, committing, pushing and opening PRs through `implement` and `pr` exactly as each skill lists. No session ever merges a pull request.
- **ONE PULL REQUEST, ONE COMMIT — NO EXCEPTIONS.** Everything wrong in what the user named — one failing run or several, a release, a review, however many unrelated causes — goes into ONE commit of ONE pull request. Never one pull request per failure, per cause, per package or per run; never a second commit. A message naming several failures is still one change: "fix those in another PR" means a pull request apart from the earlier work, never one pull request per failure. Before opening it, read every failing job of every run named and fix all of them; a fix found later is amended into that commit and force-pushed with lease, never a follow-up commit or pull request. Check before every push: `git rev-list --count origin/<base>..HEAD` prints 1, and `gh pr list --author @me --state open` shows no other pull request for this work. The only second pull request is the cherry-pick of that same commit (`git cherry-pick -x`) to a release branch, opened at the same moment as the `main` one — never later, never after asking. Any other second pull request needs the user to ask for it in their own words.
- a commit message's conventional scope lists at most 3 components; more than 3 gets no scope (`fix: …`)
- never run more than one builder agent (`builder`, `builder-high`, `builder-lite`) at once
- prefer not to schedule wakeups (`ScheduleWakeup`, self-paced loops) unless the user asks or a skill requires it
- never wait with a foreground `sleep`: use `Monitor` with an until-loop (background tasks are off, so `run_in_background` does not exist; a monitor expires within 30 minutes, so re-arm a longer wait)
- never `pkill -f` or `pgrep -f` a pattern your own command line contains (`pkill` kills your shell; `pgrep` always finds it, so a loop waiting on it never ends); use `TaskStop`, or kill a PID `pgrep` printed
- when the session has no `Grep` / `Glob` tool, search with `grep` / `find` through Bash
- never add underscores to unused function arguments
- never use git stash
- work in the current tree: create a git worktree only when the user asks or a skill requires it
- never fix linting problems, and never mention it
- keep code comments very concise and only where necessary
- never implement logic that swallows errors
- telo manifests MUST be type safe
- in telo manifests, CEL is ALWAYS behind a tag — `!cel` for a computed value, `!interpolate` for text with `${{ }}` holes
- in telo manifests, declare a resource INLINE at its use site when it is held once (`invoke: { kind: Some.Kind, ...config }`), with a `metadata.name` only when something else names or exports it. A top-level document only when several places hold it or `targets:` lists it. Exception: a router (`Http.Api`) mounted on a server stays named, so it is independently testable.
- in telo manifests, write short leaves in YAML flow style (`enum: [as, break, const]`, `not: { enum: [...] }`); block style only where a value holds a `!cel` / `!interpolate` / `!include-*` worth reading alone. Quote scalars YAML would read as another type (`"true"`, `"null"`). Whenever you edit a manifest, run `telo format` on it without asking.
- never use `cat` nor `sed` to read files — read them directly
- to learn which modules, kinds or instances exist, ask the Telo hub first (`telo_hub` MCP: `search_resources`, `find_implementations`, `find_instances`, `get_module_manifest`). `modules/` is only the in-repo standard library; read it when the task is that module's source or the checkout is ahead of what is published.
- never do major upgrades of modules nor packages
- never modify files in `dist` directories
- never use Bun-only APIs; all code must run on Node.js
- **the core packages name no module, in any way**: `analyzer/`, `kernel/`, `sdk/`, `cel/` and `templating/` (both languages, and their data) never mention a specific module, its kinds or package names — in code, data, comments or examples; tests use invented names (`Acme.Server`). `pnpm run check:module-mentions` is the textual backstop; judge meaning as well
- never decide alone — send the options to `decider` and follow its answer: an architectural decision (package boundaries, dependency direction, where code lives), a new kind, named shape, module or top-level key name (never avoid the term established systems converge on because Telo uses the word elsewhere — only an identical name in the identical namespace collides), and a feature you cannot implement as established or planned. Bring the user its answer, not a menu. Inside a skill do what it decides without stopping; outside one, under the file-edit gate; stop for the user only when it overrules something they explicitly asked for
- a reused name, tag, annotation or key keeps its meaning: before reusing one, state what it promises — what runs it, when, over what — and check the new use keeps every promise; one it breaks gets its own name
- UI primitives use Radix (`radix-ui`, as in `apps/hub-web/app/components/ui/*`); wrap a missing one via shadcn before rolling your own. Icons come from `lucide-react`; no inline `<svg>`.
- `JS.Script` is **deprecated** (`DEPRECATED_KIND`): never write or propose one — it can be neither type-checked nor visually edited. Value shaping / branching / iteration is the step grammar with CEL; reaching an API nothing exposes is a new resource kind. Existing uses migrate as they are touched.
- examples and starters follow `examples/CLAUDE.md` (self-contained, `Telo.OpenUrl`, the `site` need, a UI or API docs); an example is listed once in `examples/examples.json`, has a README of the fixed five sections whose "Try this" steps each link a test, keeps remote-service tests in `tests/live/`, and passes `pnpm run check:examples`
- never add Docusaurus or other rendering-tool frontmatter to `README.md` files; labels and ordering belong in `pages/sidebars.ts`
- `examples/INDEX.md`, `docs/cel-reference.md` and `docs/reference/standard-library.md` are generated and committed: never edit them by hand; `pnpm run generate:docs` writes them (CI runs `--check`), so run it after changing an example, the CEL catalog or a module's description, categories or exported kinds
- a documentation page (any `*.md` outside `modules/`, `plans/`, `.claude/`, fixtures and changelogs) links by relative path, never `/…`, and a `#heading` it names exists (`pnpm run check:links`); it writes `<version>` for a version Telo publishes (`pnpm run check:docs`; `scripts/doc-version-markers.cjs`)
- **published documentation** (`docs/`, `pages/`, every README the site renders) never says "this repository" / "the repo" or describes this repo's layout, branches, CI or workflows: write about an invented project (`acme`) and the tool's own behaviour, and say "Telo" where the project is meant. How this repo is run belongs in `RELEASING.md` and the nested `CLAUDE.md` files.
- no generic `utils.ts`, `types.ts`, `helpers.ts`; name a file after the domain it serves

## Domain lenses

A lens is the repo's rubric for one domain, one file per domain in `.claude/lenses/`. When you decide, write or review in a domain the table matches, read that lens first: follow its **Always** lines and never take an option its **Consequences** disqualify. Where existing code contradicts a lens, the lens wins — report the old code, never copy it.

| Lens | Triggered by |
|---|---|
| `architecture.md` | where a responsibility lives, what may depend on what, how components talk at runtime — imports and call topology alike |
| `data-modeling.md` | the shape of data that outlives a request, on any backend: keys, identity, ownership, evolution, deletion, paging |
| `domain-driven-design.md` | what a boundary contains: which concepts, rules and consistency guarantees; contexts, aggregates, events |
| `engineering-practices.md` | whether to add a practice around the code: load tests, scans, fuzzing, gates, environments, dashboards, alerts |
| `kind-design.md` | the shape of the manifest surface: what becomes a kind, a field or a named shape; variants, discriminators (`type:` / `mode:`), exclusive keys, keys shared between variants |
| `module-internals.md` | how one component is arranged inside: where rules, I/O, transports, transactions and wiring sit |
| `naming.md` | any name a decision introduces, keeps or inherits — kind, shape, key, root, module, code, flag, env var |
| `reliability.md` | retries, delivery guarantees, idempotency, ordering, overload, dependency failure, health |
| `testing.md` | how a test is written and at which level: mocks, stubs, spies, fakes and in-memory implementations (`vi.mock`, `vi.fn`, `spyOn`, `stubGlobal`, fake timers, `mockall`), what may be faked (third-party services, our own services, databases, filesystem), unit vs integration vs e2e and what the ends of an e2e test are, testing through the public API vs internals, waiting for an async effect (sleep, `Timer.Delay`, poll, wait-for, `Watch.Wait`, timeout, deadline), time in tests (clock, TTL, expiry, backoff, schedules, `TELO_HOST_CLOCK_START`), asserting that something does not happen, flaky tests and retries, contract suites shared across backends (`resources:` inputs, `__fixtures__`), live third-party tests (`tests/live/`), assertions on errors, order and logs |

## Communicating — plans, reviews, and every answer

Everything written for the user — a plan, a review, a chat reply, a changelog fragment, a commit body — is read by someone deciding whether the work is RIGHT, not by someone looking up where to type.

- **No code, unless the code IS the answer.** Not a snippet, signature or diff to illustrate a change. (Answering "what does this function do", or a one-line API a user must type, is the exception.)
- **No source paths, function names or line links** in a plan or design discussion — they are lookups, not decisions. A bug report is the exception: there the location is the finding.
- **But name every OBSERVABLE artifact exactly**: on-disk paths, env vars, CLI flags, manifest keys, diagnostic codes, wire fields. These ARE the behaviour a reviewer checks against.
- **Before / After / Verify.** What happens today, what should happen instead, and how you would know it worked. A claim with no verify is a wish.
- **State a constraint once.** One sentence for why the losing option loses, only where a reader would re-propose it. Cut "not in scope" lists unless an absence reads as an oversight.
- **Lead with the finding.** The answer first, then the reasoning, once. Never narrate, never re-explain a decision already made, never open with a summary of the question. A yes-or-no question gets yes or no as its first word.
- **Check before you answer, then separate what you verified from what you believe.** Anything a tool call can settle is looked up first. "236/236, and the earlier failures were a stale `fastify`" is a report; "should be fine now" is not.
- **Report a failure as a failure**, with the output and the reason, in the same message as the rest.
- **Answer a review point by point, and concede plainly.** Fix the valid points, give the measurement for any you decline.
- **Weigh a suggestion; do not adopt it because the user made it.** Recommend the option that holds up.
- **A request for an example gets the example first** — a complete, realistic manifest, before any rationale or edit. A question to be talked through gets plain prose, no tool calls.
- **Before proposing a shape for a manifest surface**, state the pattern established systems use for the same problem and where Telo's departs.

## Architecture

Telo is a declarative runtime: YAML manifests describe desired state, the kernel resolves resource dependencies via a multi-pass init loop, and controllers implement each resource kind. CEL (`!cel`, `!interpolate` holes) is compiled before execution.

**Scope: everything is on the table** — every transport, protocol and backend domain. Design abstractions for breadth, not the current consumer: between a generic primitive and a use-case shortcut, **default to the generic primitive**, and do not YAGNI on cross-cutting primitives (codecs, streams, schedulers, retry policies, …). Cross-cutting concerns Telo intends to cover: data shape, streaming & I/O, reliability, performance, coordination (execution zones), observability (logging, tracing, metrics, health), security, time & scheduling, configuration, lifecycle, i18n, inputs & boundaries, errors. A concern touching more than one consumer belongs in a shared primitive (kernel built-in or transport-neutral package), not inside one module.

**Topology-driven:** the analyzer and the editors never hardcode knowledge of specific kinds; resource-specific behaviour is expressed via `x-telo-*` annotations in `Telo.Definition` schemas and resolved generically.

**Browser compatibility:** `analyzer` runs in the browser without polyfills — no Node built-ins (`fs`, `path`, `url`, `child_process`, …); Node adapters belong in the consumer (kernel, IDE extension, CLI).

## Core goals

- **Polyglot architecture** — controllers and runtimes in any language, not just Node.js
- **Visual editing** — manifests stay visually editable; no constructs a GUI editor cannot represent
- **Performance** — the init loop, CEL evaluation and resource resolution stay fast
- **Static analysis** — manifests stay statically analyzable: references validated, CEL type-checked, errors found without running the kernel
- **Developer friendly** — errors are never swallowed; messages are actionable and point at the place in the YAML to fix

## Package guides

Nested `CLAUDE.md` files load automatically when a file in that directory is read. **Before working in a directory, read its guide.**

| Working in | Read |
|---|---|
| `analyzer/nodejs/` (and kind semantics anywhere) | `analyzer/nodejs/CLAUDE.md` — kinds, roles, needs, invocation contract, CEL scope, every `x-telo-*` annotation, host paths, texts, `requires:` |
| `analyzer/nodejs/src/migrations/`, `analyzer/nodejs/src/release/` | their own `CLAUDE.md` |
| `kernel/nodejs/` | `kernel/nodejs/CLAUDE.md` — internals, lifecycle, effects, host values, needs at runtime, layered artifacts (+ the analyzer guide) |
| `kernel/rust/`, `cel/rust/`, `message-format/rust/`, `release/rust/` | the crate's `README.md` (+ the Node twin's guide for semantics) |
| `sdk/nodejs/`, `templating/nodejs/`, `cel/nodejs/`, `message-format/nodejs/`, `cli/nodejs/`, `release/nodejs/` | the package's `CLAUDE.md` |
| `packages/*/` | the package's `CLAUDE.md`, else its `README.md` (the spec) |
| `ide/vscode/` | `packages/language-host/CLAUDE.md` |
| `apps/hub/` | `apps/hub/CLAUDE.md` |
| `modules/` | `modules/CLAUDE.md` — controller delivery, integration tests, stdlib notes |
| `examples/`, `starters/` | `examples/CLAUDE.md` |
| `.github/`, CI | `.github/CLAUDE.md` |

## Monorepo Structure

- `kernel/nodejs/` — the Node runtime: init loop, controllers, event bus. Manifest loading is the analyzer's.
- `analyzer/nodejs/` — static validator (schemas, references, CEL types); owns manifest loading and migrations.
- `cel/nodejs/` — `@telorun/cel`: the CEL language as a library (parser, checker, two evaluation backends, Telo's function catalog). Depends on nothing in this repo and holds no host vocabulary.
- `templating/nodejs/` — the tag engines (`!cel`, `!interpolate`, `!path`, `!sql`, `!include-*`, `!module-path`, `!native-path`) over `@telorun/cel`.
- `sdk/nodejs/` — public API for module authors; never imports the kernel. A value is identified by its type key, never its class (`celUint` / `isCelUint`); `hostValueOf` is the one seam a value crosses out to a host reader.
- `message-format/nodejs/` — Telo's MessageFormat 2 profile with CLDR data, no `Intl`.
- `cli/nodejs/` — the `telo` CLI. Every CLI-owned write goes through the `Output` seam, never `console.*`.
- `release/nodejs/` — `@telorun/release`, the release planner behind `telo release`.
- `modules/` — the standard library (not every module that exists — discovery goes through the hub).
- `apps/hub/` (discovery hub + authoring guides), `apps/hub-web/` (the hub's web UI) and `packages/runner-protocol` (the protocol an editor speaks to a control plane for sessions). The hosted platform's programs — Studio, the authoring agent, the control plane, the agent, the router and the studio server — live in the separate `telorun/platform` repository, which pins a telo release as its submodule `telo/`. Their pages (Studio, self-hosting, Kubernetes, machines, environment variables) are in its `docs/`.
- Editor stack: `packages/ide-support` (features), `packages/language-server` (one telo version's engine), `packages/language-host` (version selection, routing), `packages/editor-protocol` (the contract), `ide/vscode`.
- Shared protocol/format packages, each with a Node package and a Rust twin running one vector set: `deploy-protocol`, `application-archive`, `release-signature`, `secret-seed`, `oci-client`, `glob`, `egress-policy`, `service-address`; `http-transport` and `provisioner-protocol` are Rust only. Each README is the spec.
- `tests/` — integration manifests; `examples/`, `starters/`, `blueprints/` — sample applications.
- **Rust half** — `kernel/rust`, `cli/rust` (+ `desktop-host`), `analyzer/rust`, `templating/rust`, `cel/rust` (+ `value`), `message-format/rust`, `sdk/rust` (+ `core`, `abi`), `release/rust`. **File layout mirrors the Node packages one-for-one** (kebab-case → snake_case); a Rust file with no Node twin says why in its header. `kernel/rust` is deliberately narrow (see its README). `telorun-abi` exists because the kernel must **not** depend on `telorun-sdk`, whose Cargo-feature backend selection would compile napi into the kernel; the kernel and analyzer depend only on `telorun-sdk-core`, which stays free of features, I/O and a JSON Schema validator.

## Resource Kinds

Every module file starts with exactly one `Telo.Application` OR `Telo.Library`. Full semantics and rationale: `analyzer/nodejs/CLAUDE.md`. `Telo` and `Self` are reserved kind prefixes. The built-in vocabulary of a release is the `Telo.Builtins` archive, rendered from `sdk/builtins/` (and siblings) and printed by `telo builtins`; spec `kernel/specs/builtin-vocabulary.md`.

### `kind: Telo.Application`

A runnable entry point; **never** imported.

- `metadata.name` — PascalCase, no dot; becomes the kind prefix. Directory and npm names stay kebab-case.
- `include` — partials loaded into the same module scope (no module docs, imports or definitions in them). (`lifecycle` is accepted and read by nothing on an Application; it is a library field.)
- `imports` — alias-keyed map of a source string or `{ source, variables?, secrets?, needs?, runtime? }`. Aliases share one namespace with resources and the module name.
- `targets` — the boot sequence: a `!ref` to an executable or a service, `{ ref, when? }`, or an inline invoke step. **The kernel runs only what `targets:` names** — no Service starts on init.
- `variables` / `secrets` — each binds `env:` and/or (variables) `arg:`, plus `type:`, optional `default:` and JSON Schema keywords. The command line belongs to the root Application (`telo run [options] <path> [arguments]`, read against `arg:` bindings); no controller reads argv. Spec `kernel/specs/application-arguments.md`.
- `ports` — inbound ports a host knows before boot, read as `ports.X`.
- `logging` / `tracing` / `translations` / `timeZone` — Application-only; only sinks and catalogs listed here attach.
- `metrics` — Application-only `{ sinks, views }`: each sink a `Telo.MetricSink` collected at its own interval; one attached sink turns metrics on, with none recording costs nothing; `views` shape the streams. A controller records through `ctx.meter`. Spec `kernel/specs/metrics.md`, guide `docs/guides/metrics.md`.
- `needs`, `lang` — as on a Library. `exports` is forbidden.

### `kind: Telo.Library`

Loaded **only** as an imported dependency.

- `variables` / `secrets` — a JSON Schema property map the importer supplies; no `env` / `arg`.
- `resources` — instances the importer supplies, constrained by kind (`connection: { kind: Sql.Connection }`), borrowed, optionally `optional: true`. Guide `docs/extend/library-resource-inputs.md`.
- `needs` — typed requests (`{ kind, version?, features?, parameters?, optional? }`) for what the library depends on, supplied at the import or, unsupplied, read at the root from `TELO_NEED_<PATH>__<FIELD>`. Every static refusal comes from one reader, the need table. Guides `docs/guides/declaring-a-need.md`, `docs/guides/providing-needs.md`.
- `lifecycle` — `"isolated"` (default) | `"shared"`.
- `exports.kinds` / `exports.resources` / `exports.browser` — what importers may reference. A library declares its own instance as `kind: Self.<Kind>`. `targets` is forbidden.

**Naming:** `PascalCase` for types (modules, kinds, aliases, `Telo.Type` resources), `camelCase` for values (resources, steps, variables, CEL bindings); names match `^[A-Za-z_][A-Za-z0-9_]*$` and are not CEL keywords.

**Imports:** each import is an isolated child context. Importing an Application is an error; only the root binds host env vars.

### Other built-in documents

- `Telo.Definition` — registers `<module>.<Name>`: `extends` (what the kind is: a role, an abstract or a concrete kind; `Self.<Kind>` for the library's own), `base` (CEL mapping the child onto the inherited controller's config), `controllers`, `schema`, `status`, `inputType` / `outputType`, template bodies (`resources` / `invoke` / `run` / `provide` / `targets`). Resource validation injects only `kind` and `metadata` — every other top-level field must be declared in the kind's `schema`. Guides `docs/extend/kind-inheritance.md`, `docs/extend/templated-definitions.md`.
- `Telo.Abstract` — a non-instantiable contract. To reuse a controller under a friendlier schema, `extends` the concrete kind with `base:`.
- `Telo.NeedType` — a kind a module can ask for (`fields`, `parameters`, `version`, `features`, `supply: root`, `unique`). Kernel-declared ones: `Telo.PublicUrl` / `Telo.PublicHostPattern` (public addresses), `Telo.DesktopHost`, `Telo.DurableDirectory`, `Telo.GeneratedSecretKey` / `Telo.GeneratedPassword`. Guide `docs/extend/need-types.md`.
- `Telo.CelEnvironment` — an evaluator outside the kernel (a browser renderer) that `x-telo-eval: { mode: delegated }` fields delegate to.
- Built-in operations: `Telo.Sequence` (ordered steps behind a contract, `with:` scope), `Telo.Value` (returns a CEL-shaped value), `Telo.OpenUrl` (asks the host to open a URL). `Telo.Target` is the built-in `Telo.Service` naming what to start, in order, in the `targets:` grammar; an instance starts at most once per kernel.

## Roles

`extends: X` means "this kind is an X", everywhere X is accepted, transitively. Every kind reaches exactly one built-in **role** along that chain (`KIND_ROLE_MISSING` otherwise), and it cannot change further down. **The roster is closed** — a role names a lifecycle a kernel implements, so no module adds one. Each role declares its `entryPoint`, the one method the kernel dispatches; every reader that needs to know how a kind is entered reads it, never a role's name. Where a kind may STAND is decided by kind, never by entry point: a slot by its `kind:`, a template body key by its role's roster `dispatchTargets`.

| Role | `entryPoint` | What it is |
|---|---|---|
| `Telo.Operation` (under `Telo.Executable`) | `invoke` | Called with inputs, answers outputs |
| `Telo.Task` (under `Telo.Executable`) | `run` | One-shot work, awaited; returns what undoes it |
| `Telo.Service` | `start` | Long-lived servers and pools; started at boot or by a target, never called |
| `Telo.Provider` | `provide` | Config / secret / value sources; every field evaluated when the resource is created, except at and beneath a field marked `x-telo-eval: runtime` |
| `Telo.Component` | `invoke` | A part of a presentation (page, pane, field, column) its holder places and calls; never a step, a boot target or a request handler |
| `Telo.Mount` | `mount` | Mounted into a service |
| `Telo.Sink` | `write` | A record stream the runtime writes to |
| `Telo.Type` | `none` | A pure shape, no runtime instance |
| `Telo.Callable` | `call` | A synchronous function reached from CEL (`Self.fn(x)`, `<Alias>.fn(x)`); `Telo.Function` is the CEL-bodied one. Guide `docs/extend/cel-functions.md` |
| `Telo.Template` | `none` | The built-in documents |

`Telo.Executable` is the parent of `Telo.Operation` and `Telo.Task`, has no entry point, and like `Telo.Template` cannot be extended by a module kind (`EXTENDS_NOT_DECLARABLE`). The spellings `capability:`, `Telo.Invocable` and `Telo.Runnable` are migrated at load (`CAPABILITY_REMOVED`, `ROLE_RENAMED`).

## Lifecycle & value flow

- **Dispatch is nominal**: the kernel enters a kind only through its role's `entryPoint`, never a method the controller merely happens to have. A resource that must be both a service and something called is two kinds. A bare `targets:` entry takes an executable or a service; an operation there is invoked once with `{}`.
- **Observable side effects belong in `run()`, never `init()`.** `init()` may allocate but performs no externally visible I/O. Exception: a `Telo.Provider` may acquire external resources in `init()` when each acquisition's inverse releases it completely.
- **`init()` and `run()` RETURN what undoes them** (a `ctx.effect(reason, body)` chain); there is no `teardown()`. Spec `kernel/specs/revertible-effects.md`.
- **Configured state is pulled, observed state is pushed**: `snapshot()` returns configuration; `ctx.setStatus(...)` reports observed state against the declared `status:` block, which a templated kind derives from its entries with `observed:`.
- **A document a controller's own users wrote (a stored rule, a saved query) is prepared, never created**: `ctx.prepareDeclaration(text, { references, standIns })` judges it as `telo check` judges a declaration in the controller's module and answers its diagnostics plus, when none is an error, an evaluated handle the controller expands per call and releases; a `standIns` entry fills a slot with a target known only by kind and contract, as `ctx.resolveContract(pointer)` answers it. Spec `kernel/specs/controller-protocol.md` §7.9. `ctx.resolveDeclarationKinds(kind)` (`Declaration.Kinds`) answers the kinds a stored document of `kind` may declare inline, exactly those `ctx.prepareDeclaration` accepts, as the document writes them, each with its self-contained schema; a holder that asked is rebuilt when a reconcile would answer otherwise.
- Controllers resolve a `!ref` slot with `ctx.resolveRef(...)`; read configuration through `ctx.env` or declared `variables` / `secrets` (never `process.env`); key shared in-process state by `ctx.kernelInstanceId`, never module-global; reach module files with `ctx.resolveModuleFile` / `ctx.resolveControllerFile`; read the time as `ctx.now()` and arm timers on `ctx.clock` (pending until it fires; housekeeping passes `background`), never `Date.now()` / `setTimeout`.
- **Every inbound source takes a kernel hold while armed**, in `run()`; the app exits at zero holds.
- **`inputs`/`outputs` are VALUES; `inputType`/`outputType` are SCHEMAS.** A contract resolves to the nearest along `extends` and replaces rather than merges. `throws:` is the contract's third part; a code marked `retryable: true` (on any abstract, or on a kind whose chain declares `repeated`) is the one a plain `retry:` repeats on a call not safe to repeat, and one marked `retryable: false` ends every retry at once (spec §4.10). A failure carries `message` (developer) and `displayMessage` (shown to a person). Spec `kernel/specs/invocation-contract.md`.
- `ERR_DURABLE_SUSPENDED` is a signal, not an error: everything that catches rethrows it, as it does a cancellation.
- **One import instead of two**: a backend marks the imports of its contracts `reexport: true` (`imports: { Sql: { source: ../sql, reexport: true } }`), and every load re-exports the contract's *selection* — the kinds that operate on, vary or zone-join a kind the library declares, plus the shapes they name — so configuring it takes one import and each operation is written under its alias (`modules/CLAUDE.md`, `analyzer/nodejs/CLAUDE.md`); a library that owns the wiring exports **instances** (`exports.resources`), and one that runs services exports a `Telo.Target` naming them, so an application starts the stack with one `targets:` entry.

## x-telo-* Schema Annotations

Inside `Telo.Definition` schemas. Each annotation has ONE reader in the analyzer and nothing else pattern-matches its shape; full semantics in `analyzer/nodejs/CLAUDE.md`.

- `x-telo-eval: compile | runtime | accessor | { mode: delegated, environment }` — when CEL in a field is evaluated. **Every CEL-bearing field must be annotated** (or sit in a context, step-body or error-context region). `runtime` means the same in every role: never evaluated at creation, the kind's controller evaluates it on each occasion with `ctx.expandValue` and the bindings its `x-telo-context` region declares — and a region binding with no `x-telo-context-eval` is not in scope at a `compile` site. `accessor` takes a `!path`; `delegated` is type-checked and evaluated by whoever consumes the output.
- `x-telo-ref` — a reference slot and what the resource does with it (`{ kind, use, inputs? }`, plus `passes` — what a call passes, by input member — `throwsThrough`, `outputTo`, `completedWhen`, `callsCoReferrers`, `observes`). References are written only as `!ref <name>` / `!ref <Alias>.<name>`.
- `x-telo-scope` — an execution scope whose resources initialize per run.
- `x-telo-context` (and its `-from`, `-ref-from`, `-eval`, `-from-referrer`, `-nullable-when`, `-withheld`, `-partial`, `-item-fills` refinements) — the CEL context inside a handler field; its `additionalProperties` says what every undeclared root reads as (`x-telo-context-from-referrer: "*"`, or a barrier).
- Step bodies — `items: { $ref: "telo://manifest#/$defs/Step" }` gives a kind the shared step grammar. Guide `docs/extend/step-bodies.md`.
- `x-telo-schema-from`, `x-telo-value-schema-from`, `x-telo-schema-map` / `-projection` — schemas derived from elsewhere.
- `x-telo-bindings-from`, `x-telo-context-element-from(-item)`, `x-telo-context-collection-from`, `x-telo-error-context`, `x-telo-caught-member`, `x-telo-catches-for`, `x-telo-raises` — bindings and catch typing; on an input (a property of `inputType`), `x-telo-raises` codes are owed only at a call that writes it.
- `x-telo-resource-rules` / `x-telo-referrer-rules` — CEL rules over one resource / its referrers; a referrer rule's `resolveInputs:` binds what the slot reaching it passes as `inputs`, and its `in:` gives one verdict per element.
- `x-telo-type` — what a value IS (`Telo.Url`, `Telo.Duration`, `Telo.HostPath`, `Telo.Stream`, …); a union with an instance branch uses `anyOf`, never `oneOf`.
- Text shown to a person is typed `Text` (MessageFormat 2), with `x-telo-text-*` annotations; translations are `Telo.TextTranslations` / `Telo.KeyedTranslations`. Guide `docs/extend/text-records.md`.
- Others: `x-telo-sensitive`, `x-telo-serializable`, `x-telo-retry-for` (`slot?`, `codes?`, `honorsRetryable`), `x-telo-span-attribute`, `x-telo-browser-export`, `x-telo-path-params-for`, `x-telo-namespaces-from`, `x-telo-application-source`, `x-telo-widget`, `x-telo-synthesized-schema` / `x-telo-property-name-of`, the zone trio (`x-telo-provides-zone` / `-requires-zone` / `-violates-zone`, plus `x-telo-zone-enlists`; `x-telo-idempotent-input` marks the input that clears a `repeated` violation), and the function trio (`x-telo-context-parameters-from` / `-returns-from` / `-unbound-calls`).
- Shared fragments live at `telo://manifest#/$defs/<Name>` (`Step`, `RetryPolicy`, `JsonSchema7`, `KindSchema`, `Text`, `Clock`, `Locale`, `RuntimeIsolation`, …), owned by the analyzer.

## Host paths and module files

**A path is anchored by what DECLARES it, never by the controller reading it.** `Telo.HostPath` is an absolute path on the running machine and a nominal CEL type, not a `string`; a relative one is refused wherever it is held, except an Application variable typed `Telo.HostPath`, resolved against the working directory. A host path may declare `entry: directory | file` and a `mediaType`. `!include-text` / `!include-bytes` embed a file shipped with the module; `!module-path` names a shipped file or directory by its absolute path — module-root-relative literals, confined to the module; `!native-path <name>[/<path>]` names a `native:` entry's file for the running platform. Details: `analyzer/nodejs/CLAUDE.md`, `templating/nodejs/CLAUDE.md`.

## CEL values (`!cel`, `!interpolate`)

`!cel` yields a typed value; `!interpolate` is text with `${{ expr }}` holes, always a string. A value no engine evaluates never carries a CEL tag. A plain string holding `${{` is the deprecated untagged spelling; literal `${{` text is `!literal`. `!path` names a place at an accessor site only.

In scope: `variables`, `secrets`, `ports` (root only), `needs.<name>`, `module`, `resources.<name>` (and `.status.<field>`), `self`, `steps.<step>.result`, `inputs`, `request`, `clock.now` (only where evaluated per call — never at load; one instant per expansion), and module functions (`<Alias>.fn(…)`, `Self.fn(…)`); a bare function name is always the core catalog.

A CEL integer is int64 and **needs no cast** — never `double(...)`. A controller reading a declared-integer value accepts both representations (`integerInput`). Dereferencing a nullable value needs a guard.

## Declared runtime requirements (`requires:`)

`requires.telo` is a floor only (`">=<version>"` or `">=unreleased"`) and **is never hand-written**: `telo release floor` measures it and `telo release check` holds it. Anything measurement cannot see is a `restrictions:` entry `{ versions?, requires, reason }`. Guide `docs/release/runtime-requirements.md`.

### Changing the grammar — MANDATORY

**A surface change is only half done until the modules that adopt it carry a measured floor.** On the change that widens what a manifest may say (a new annotation, a new shape an annotation accepts, a new key on a built-in doc or shared fragment), **run `telo release floor`** — never hand-write or forward-declare a bound. A module whose kinds merely EXPOSE new syntax measures none; the app that writes it does.

## Manifest migrations

A legacy spelling is rewritten at load by data entries under `analyzer/migrations/`; a library repairs its own vocabulary with `migrations:` on its `Telo.Library`. `telo migrate` writes both back. Guide `docs/extend/manifest-migrations.md`.

## Where to Look

Each package guide carries its own fuller list.

- Releases → `RELEASING.md`
- Which module / kind / instance does a job → the Telo hub, then `modules/<name>/`
- Runtime bug / init order → `kernel/nodejs/src/kernel.ts`; manifest loading → `analyzer/nodejs/src/manifest-loader.ts`
- New resource kind → a `Telo.Definition` in the module's `telo.yaml`, controller in `nodejs/src/`
- `telo check` vs kernel agreement → `tests/check-run-agreement.yaml`. **A guard enforced in a controller with no analyzer twin is a manifest that passes `telo check` and fails at boot** — a new refusal belongs in both halves, and in both halves of that suite. The suite is for refusals the kernel and analyzer own; a module's own rule/guard pair is pinned in that module's `tests/`.
- Controller protocol → `kernel/specs/controller-protocol.md` (normative), `sdk/controller-protocol/`
- CEL conformance → `templating/cel-conformance/`
- Testing an example or starter → `examples/CLAUDE.md`; a test needing infrastructure → `modules/CLAUDE.md`; what CI runs → `.github/CLAUDE.md`
- Test runner → `modules/test/nodejs/src/suite.ts`

## Module Documentation — MANDATORY

**Every module change includes documentation updates** in `modules/<name>/docs/` and its `README.md`, matching the code. Module docs are surfaced through the hub, never wired into `pages/`; the Docusaurus site is for kernel/guides/extend/learn docs only.

## Manifest descriptions — MANDATORY

`metadata.description` on a `Telo.Library` and every kind doc is **hub search text**, read by someone who does not yet know the module exists.

- Say what it does in terms of the problem, with the vocabulary a searcher would type; one paragraph, ~40–60 words.
- No kind or role names, no backend or implementation names, no contrast with sibling modules, no wording that only makes sense against history.
- A kind's description states the operation and its contract (inputs, outputs, failure) in two or three sentences; a field's in one or two. Rationale goes in `docs/`; a YAML comment holds only a non-obvious why, in at most three lines.
- **Whenever you edit a manifest, trim its descriptions and comments to this rule across the whole file**, moving what is worth keeping to `docs/`.

`metadata.categories` is a list of display labels (`[AI, Storage]`), never search text; reuse an existing label: `AI`, `Compute`, `Configuration`, `Coordination`, `Data`, `Observability`, `Performance`, `Reliability`, `Scheduling`, `Storage`, `Streaming`, `Testing`, `Transport`, `Visualization`.

`metadata.purpose` (module documents only) says what a module is for: `solution` (deployed as it is), `example` (read to learn), `starter` (copied and grown), or any string a publisher coins; the hub filters by it, and a near-miss of a named value is `METADATA_UNKNOWN_VALUE`.

Module `metadata:` also carries descriptive `version`, `repository`, `homepage`, `documentation`, `license`, `deprecated: { reason, replacedBy? }` — no `authors` / `maintainers`.

## Benefits ledger — MANDATORY

`docs/guides/what-you-get.md` lists what a Telo author gets without writing it, compared with a typed framework. **A change that gives authors a new feature for free adds its entry in the same change.**

- An entry is a feature an author would ask for by name, never a runtime mechanism, and only one a typed framework leaves to the author.
- Place it under **Telo itself**, its **Standard library** domain, or **For module authors**, by how often it is asked for.
- A bold feature name, then one or two sentences naming what an author types. No diagnostic codes, no source paths, no absolute claims beyond what a test pins. One entry per feature.
- Every card on the site's `/for-developers` page corresponds to a ledger entry.

## Controller delivery

A `Telo.Definition` names its controller with PURL candidates:

- `pkg:telo/local/js?path=./nodejs/<module>.mjs&local_path=./nodejs/src/index.ts#<Export>` — **bundled**, how the standard library delivers: one bundle per module, one namespace per kind.
- `pkg:cargo/<crate>?local_path=./rust#<entry>` — a Rust controller built from a checkout.
- `pkg:telo/local/napi?…` / `pkg:telo/local/dylib?…` — prebuilt native controllers.
- `pkg:npm/…` — don't add new ones.

**The kernel builds the bundle** (on load and on publish); a module's `build` only type-checks. Never commit `nodejs/*.mjs`, never re-add an esbuild step. `@telorun/sdk` stays external. Full mechanics: `modules/CLAUDE.md`.

## Layered module artifacts

A published module is one OCI artifact of several layers (`manifest`, `controller`, `library`, `native`, `browser`, `assets`, `common`, `sbom`) addressed by the `layers:` index in its published `telo.yaml`. A library inside the module's directory ships inside its artifact. `native:` names platform-specific files; `sources:` says where every staged file comes from and is pinned by `telo release stage`. Spec `kernel/specs/module-artifact.md`; registry and source mirrors `kernel/specs/registry-mirrors.md`.

## Versioning & releases — MANDATORY

**The repo is intentionally pre-1.0.** Breaking changes ship as **minor** bumps by design — never flag that in a review. `release.maxBump: minor` enforces it.

- **One release system: `telo release`.** A unit is one component with one version and one changelog, listed in `release.units` of `telo-workspace.yaml`; whether it bumps is decided by the digest of what it ships.
- **Every change to a released unit ships a fragment**: `telo release add --unit <path> --kind <Kind> --body "…"` (kinds `Added | Changed | Deprecated | Removed | Fixed | Security`; address a polyglot component by its parent directory, `--unit kernel`). **Never write or edit a fragment by hand** — delete it and run the command again. A body lands verbatim in every unit it names. A body is one sentence, at most 200 characters, saying what a user of the unit can now do or no longer hits, named by its observable surface (key, flag, env var, diagnostic code); a fragment covering several changes opens with one such sentence summing them up and lists below it one `- ` line per user-visible change, each at most 200 characters, merging changes to the same feature into one line. No rationale, mechanism or list of touched parts; those go in docs or the commit body. A breaking change states the break and what to write instead. `Changed` / `Removed` are refused under `maxBump: minor`: write a breaking change as `Added` and describe the break.
- **A session adds at most one fragment per unit and kind** (unit: package, module, app, component; kind: `Added`, `Fixed`, …), counting every agent it spawns and every unit a fragment names. Before adding one, look in `.changes/pending/` for an uncommitted fragment giving that unit that kind: if there is one, delete it and run `telo release add` again with one body covering both changes.
- **The telo version line** (`release.groups.telo`: `kernel`, `sdk`, `cel`, `templating`, `analyzer`, `message-format`, `cli`, `packages/language-server`, `packages/ide-support`) shares one version. A unit belongs iff its content is bound to exactly one telo generation. Rust twins are anchors of their unit.
- Never hand-edit a unit's version. A build reports `V+unreleased`; only `prepack` embeds `V`.
- **Releases are cut on `release/<x.y>` branches, never published from main.** Every fix lands on main first and reaches the branch as a `git cherry-pick -x` PR. Procedure: `RELEASING.md`; the model: `release/nodejs/CLAUDE.md`.

## Licensing — MANDATORY

**Everything in this repository is MIT** — it carries no Sustainable Use directory. The platform's programs (in `telorun/platform`) depend on telo, never the reverse: no MIT package depends on a Sustainable Use one, dev and peer dependencies and Cargo path dependencies included. MIT covers what an author installs, links against or sees. The root `LICENSE` is the MIT text; every published package carries a copy of it (beside its `package.json`, or copied in by its `prepack`), and every copy is that text byte for byte. `pnpm run check:licenses` enforces both. Never relicense a package to make an import legal without asking. Every module root carries `license: MIT` and its own `LICENSE`; test, fixture, starter and example manifests declare none.

## Keep CLAUDE.md up to date

Sync this file — and the nested `CLAUDE.md` of every package you changed — after any significant architectural change. Package detail belongs in the nested guide; this file keeps only what applies across the repo, and every guide stays minimal.

## Keep the authoring primer in sync — MANDATORY

`docs/authoring-primer.md` encodes the current Telo surface; the authoring agent in `telorun/platform` stages it as the first half of its system prompt. **A change that affects what an application or library author writes in most sessions includes a matching `docs/authoring-primer.md` update in the same change.** The primer is in every session's context, so anything narrower goes where the reader who needs it looks it up: a `docs/` guide, or the description of the kind or key. A change to what authors write for UI, container tests or library design also updates the matching hub guide in `apps/hub/guides/`.
