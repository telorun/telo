---
status: done
priority: medium
depends-on: [2026-11-28-viewer-time-zone.md, 2026-11-28-server-clock.md]
packages: [cel/nodejs, cel/rust, analyzer/nodejs, analyzer/rust, kernel/nodejs, sdk, templating/nodejs, templating/rust, cli/nodejs, modules/ui, modules/ui-react, modules/queue, modules/queue-sql, modules/crud-ui, packages/ide-support, apps/studio, examples/ui-showcase, apps/hub, apps/authoring-agent, docs, release, scripts, modules/ui-react-radix, modules/ui-react-conformance, modules/ui-lucide]
refinement: not-started
tracking: feat/ui-browser-cel
---

# Browser-evaluated CEL for ui

## Problem

What a page decides in the browser is written as `!cel` that is never evaluated. An `x-telo-eval: accessor` field holds a plain chain (`data.signedIn`) that `telo check` types, the kernel turns into a path (`{ root, path }`), and the renderer walks. Anything beyond a member read is `ACCESSOR_NOT_PLAIN_CHAIN`, so logic is pushed into a second language. Today a sign-in gate reads:

- `shown: { at: !cel "data.signedIn", matches: { const: false } }`. That is a CEL path plus a JSON Schema to say "is false".
- `enabled: { at: !cel "values.email", matches: { type: string, minLength: 3 }, disabledText: … }`. This gives one reason however many causes there are, drawn as text beside the button.

A tag saying CEL on something no CEL engine runs misleads every reader. A condition that cannot say `row.status != 'archived' && size(row.tags) < variables.maxTags` forces either a server round trip or a schema contortion. The disabled reason sits beside the button as loose text, where every established UI puts it in a tooltip on a focusable control.

## Constraints

- we use `@telorun/cel` in browser and mark which functions are safe to run there, the rest is an analysis error at check. Eg. crypto functions should not pass the check since they can't run in browser (yet).
- a button should not show anything beside it

## Surface

**Added**
- `telo-clock-now`: a response header on every application, page and layout document (304 and 404 included), the kernel's `ctx.now()` as an RFC 3339 instant in milliseconds; never in a body, a digest or `Vary`.
- `Ui.EnablementRule`: the exported shape of one `Ui.Enablement` rule, `{ condition, message }`.
- `ERR_CEL_SYNTAX_ERROR`: a delegated expression that does not parse, refused at creation (the loader's `CEL_SYNTAX_ERROR` comes first).
- `_telo/ui/page/locations?path=…` and `_telo/ui/layout/locations?id=…`: where each expression of that document is written, `{ locations: [{ expression, location }] }`, `private, no-store`, read by the renderer on a document's first failure.
- `<unreleased`: the ceiling of a `restrictions:` entry, the telo release carrying this change; `telo release apply` writes its number.
- `RESTRICTION_CEILING_STRANDED`: `telo release check`'s refusal of a `<unreleased` in a plan that moves no telo version.
- `Telo.CelEnvironment`: a built-in kind declaring what an evaluator outside the kernel supplies.
  - `libraries: { <name>: <version> }` names the catalog libraries it binds. Its schema is generated from the catalog, so an unknown library or version is `SCHEMA_VIOLATION`.
  - `context:` is a JSON Schema whose properties are the bindings it supplies at every site delegated to it, the outermost region there. A property named after a kernel root (`variables`, `secrets`, `resources`, `ports`, `request`, `inputs`, `steps`, `self`, `module`) is `SCHEMA_VIOLATION`. `clock` is the one kernel root an environment may declare, and only as exactly the built-in `Clock` fragment; anything else there is `SCHEMA_VIOLATION`.
- Catalog libraries: every catalog function that is host-backed or non-deterministic belongs to exactly one versioned library, recorded on its entry in the function catalog as `library: { name, version }`. Pure functions carry none. Version 1:
  - `base64`: `base64Encode`, `base64Decode`
  - `json`: `json`
  - `hashing`: `sha256`, `md5`, `sha1`, `sha512`, `hmac`
  - `clock`: `now`, `nowIso`, `today`, `nowMillis`, `nowSeconds`
  - `random`: `uuidv1`, `uuidv4`, `uuidv6`, `uuidv7`
  - `filePath`: `joinPath`

  A released version's membership never changes. A new such function opens a library or joins one at its next version.
- `x-telo-eval: { mode: delegated, environment: <Alias>.<Name> }`: a field whose CEL is type-checked by the kernel and evaluated by whoever consumes the resource's output.
- `x-telo-context-eval: delegated`: a root that exists only at delegated sites.
- `!path`: the tag for a field that names a place. It is a plain chain in CEL member syntax, delivered as `{ root, path }`.
- `Ui.Renderer`: `ui`'s exported `Telo.CelEnvironment`, declaring `libraries: { base64: 1, json: 1 }` and `context: { clock, locale }`. It is the contract every renderer meets.
- `clock` at browser sites: the server-clock plan's built-in `telo://manifest#/$defs/Clock` (`{ now }`). In the browser `clock.now` is the corrected server instant in whole seconds, advancing once per second.
- `locale`: a browser root typed by a new built-in fragment `telo://manifest#/$defs/Locale`, closed, with both members required:
  - `lang`: a `format: language-tag` string, the language the delivered document is drawn in.
  - `timeZone`: a `format: time-zone` string, the application document's `timeZone`, which is the zone the server resolved for the request.

  It is fixed for the life of a document and changes only when the document is revalidated. It holds only how things are shown to the person looking, never identity.
- `modules/ui/conformance/clock.json`: vectors for the clock's cadence, batching, redraw only on a changed result, deferral under hidden content, and the server-offset estimate.
- `{ expression, location?, chain? }` | `{ value }` | `{ map }` | `{ list }`: the delivered value of a delegated field, and, without `location`, its leaf in a served document. An expression is always delivered as `expression`, a value with no tag at any depth as `{ value }` whole, and a map or list holding a tag as `{ map }` / `{ list }` of these.
  - `expression` is canonical CEL source with each read of `variables` replaced by the literal of exactly the value its longest literal path (`.f`, `.?f`, a literal index) reaches; nothing beside that value is written, an optional read becomes `optional.of(…)` / `optional.none()`, and `has(variables.…)` its boolean.
  - `location` is `{ module, file, line, column }`: `module` the module's `metadata.name`, `file` module-root-relative (a partial's own path), so it is the same on every host. Always present on a kernel-delivered value; absent on one `ui` mints itself (default columns, content, failure trees, toasts). It never enters a served document: a renderer's controller takes it out, so a document's `digest` depends on what the viewer sees and not on which line it was written on.
  - `chain: { root, path }` is present exactly when the expression is a plain member chain.
- `ctx.resolveBuiltinBrowserEntry(specifier)`: a controller's handle on a browser entry the running telo release ships. It returns the existing browser-entry files shape.
- `browserEntries`: a section of the `Telo.Builtins` archive (`specifier`, `abi`, `exports`), printed by `telo builtins`. Its first entry is `@telorun/cel`.
- The `browser` layer of `oci://ghcr.io/telorun/telo@<version>`, plus the same file in the CLI package. In a checkout the file is built into `<cache root>/browser-src/`.
- `EVAL_ENVIRONMENT_INVALID` / `ERR_EVAL_ENVIRONMENT_INVALID`: an `environment` naming no `Telo.CelEnvironment`, or written beside another mode.
- `PATH_OUTSIDE_ACCESSOR` / `ERR_PATH_OUTSIDE_ACCESSOR`: a `!path` anywhere but an accessor site.
- `ERR_FUNCTION_CALL_UNBOUND` and `ERR_CEL_UNKNOWN_IDENTIFIER`: the kernel's refusals when it prepares a delegated value at creation.
- The browser ABI `cel-1`, the `@telorun/cel` entry's.
- `modules/ui/conformance/` vectors for delegated outcomes and for integer binding.
- `value-error`: an inline `ui-react` part drawn in place of a delegated value that failed to evaluate. It shows the `ui` keyed text `valueUnavailable` ("Unavailable").
- `modules/ui/conformance/enablement.json`: vectors for rule order and for an evaluation error counting as failing.

**Changed**
- A `list` or table column's `header` defaults to the title or name of the property its value names; a value naming no property draws a blank header.
- `Ui.Condition`: now a boolean `!cel` delegated to `Ui.Renderer`. `visible: !cel "!data.signedIn"`.
- `shown` → `visible`, on:
  - every `Ui.Node` branch, both `list` column forms, `Ui.Field` (so every field kind) and `Ui.FieldGroup`
  - on the wire, every `Ui.SpecNode` branch, both wire column forms, and the wire field and group branches
  - the wire sub-schema `telo:Ui/SpecNode#/$defs/Shown` becomes `#/$defs/Visible`
  - `Ui.TabBarNavigation.visible` (an integer tab count, on a navigation placement) and `Ui.ButtonDisplay`'s `label: shown | hidden` values are other namespaces and stay.
- `Ui.Enablement` (`enabled` on a call, a `Ui.Move` and a form's `onSubmit`) is either one rule `{ condition, message }` or a non-empty list of rules.
  - `condition` is a delegated boolean, and `message` a required, non-empty `Ui.BoundText`.
  - The control can be pressed while every condition holds; otherwise the first failing rule's message is shown.
  - On the wire it is always a list.
- These become delegated (real CEL, evaluated in the browser):
  - the `value` / `time` / `markdown` nodes' `value`, and `markdown.annotations` `rows` / `line` / `count`
  - `list` `rows` and column `value`
  - a style rule's `by`, and `Ui.BoundText` `values`
  - `Ui.Address` / `Ui.RequestTarget` / `Ui.InvalidationTarget` `path` (when not a literal template), `pathParams` and `queryParams`
  - `Ui.OpenPage` `pathParams` / `queryParams`
  - a call's `inputs`, and `Ui.Listing` `filters`
  - `Ui.Query` `input.body` (a map or list of delegated leaves)
  - `Ui.Form` `record.key` and `initialValues`
  - a relation's `label` / `hint`
  - component and layout `props`, and `rowStyle` / column `style`
- These are written `!path` (they name a place):
  - an option source's `value`
  - the `command` node's `command`
  - `Queue.GroupBy`
- Also delegated: `Ui.OptionSource` `label` / `hint`, the `time` node's and the `list` time column's `timeZone`, `Ui.CollectionSource` `basePath.pathParams`, `Ui.CollectionOptions` `filters`, `Ui.MutationPress` `inputs`, `Ui.Form` `onSubmit.inputs` / `autosave.inputs`, `Ui.CollectionPresentation` `relations` (the written-out twin of `Ui.Relations`), and the `destination-kind` fixture's `place`.
- The browser roots `data`, `query`, `params`, `values`, `row`, `result`, `input`, `error`, `form`, `prompt`, `to`, `conversation` and `chat`, and `crud-ui`'s own regions, exist at `delegated`. `accessor` is also marked only on `chat`, on `row` in `OptionSource.value`'s own region, and on `message` in `Queue.GroupBy`.
- `modules/ui/conformance/` `addresses`, `template-bindings`, `invalidations` and `toasts` hold the delivered shape, with null, missing-chain and failure rows.
- `ui`, `ui-react`, `ui-react-radix`, `ui-react-conformance`, `ui-lucide` and `crud-ui` — every module whose published versions, with their own pins, this telo refuses — carry a `restrictions:` entry whose `versions` runs from the first refused version to the last published one and whose ceiling is `<unreleased`. `queue` and its backends carry none: their published versions still read, and a consumer writes `!path` against them.
- A `restrictions:` entry whose `versions` has an explicit upper bound never covers the document holding it, and `telo publish` refuses one whose bound names the version being published.
- `ACCESSOR_NOT_PLAIN_CHAIN` is also raised for `!cel` / `!interpolate` at an accessor field, with a fix rewriting it to `!path`.
- `FUNCTION_CALL_UNBOUND` also covers a delegated site's module call, and a catalog function whose library (or library version) its environment does not supply, naming the library and the environment: *`sha256` belongs to the `hashing` library, which `Ui.Renderer` does not supply.*
- The `time` node's `relative` display and the relative values of a date filter (`now-1day`) read the same corrected clock and tick as `clock`.
- `CEL_UNKNOWN_IDENTIFIER` also covers kernel state read at a delegated site (`secrets`, `resources`, `ports`, `request`, `inputs`, `steps`, `self`), a `variables` read whose type has no CEL literal spelling, and `variables` read as a whole (bare, or with a computed key as its first step): at a delegated site only `variables.<name>` is a name.
- `CEL_NULLABLE_ACCESS` applies at delegated sites. Accessor sites dropped it.
- `@telorun/ui-react-renderer` and `@telorun/ui-react` list `@telorun/cel` under `external`. `UiReact.App` maps it in the page's import map.
- A disabled control in `ui-react` is `aria-disabled="true"` and stays focusable. Its reason is a `Tooltip` linked by `aria-describedby`. A disabled menu entry behaves the same: in `ui_react_controls-5`, which no release has published, every `Menu` entry takes the focus, a disabled one is `aria-disabled` and reports nothing, and an entry's `hint` is a `tooltip` drawn by `Menu` while the entry is highlighted and linked by `aria-describedby`, in place of `title` and `aria-description`. `Tooltip` is held to `aria-describedby` too, by the interpreter's new `describedBy` expectation.

**Removed**
- `Ui.Condition`'s `{ at, matches }`, and `Ui.Enablement`'s `at`, `matches` and `disabledText`.
- The `shown` key, renamed `visible`. Written on any node, field or group, it is `SCHEMA_VIOLATION`.
- `x-telo-match-for`, `MATCH_UNSATISFIABLE` and `MATCH_FOR_INVALID`.
- `!cel` at accessor fields.
- `x-telo-eval: accessor-template`, its reader and its docs section. Writing it is `SCHEMA_VIOLATION` at the kind.
- The `disabled-text` part.

## Solution

**Delegated fields.** A field marked `x-telo-eval: { mode: delegated, environment: Ui.Renderer }` holds real CEL. `telo check` types it against the roots in scope there and against the environment:
- Pure catalog functions are always available, because the evaluator runs the running telo's engine.
- A function of a library the environment does not name, or names at an earlier version, is `FUNCTION_CALL_UNBOUND`, and so is a module call. The message names the library and `Ui.Renderer`. Under `Ui.Renderer`, `json`, `base64Encode` and `base64Decode` pass, while `sha256`, `hmac`, `joinPath`, `now()` and `uuidv4()` fail.
- Kernel state is `CEL_UNKNOWN_IDENTIFIER`. The environment's `context` bindings (`clock`, `locale`) are in scope at every site delegated to it, so a third-party kind delegating to `Ui.Renderer` sees them with no change to its own schema.

`secrets` and `resources` never leave the kernel. That is a rule of the mode, not an environment option, so no environment can admit them. A variable may be read by name and only what is named crosses: the literal path read, or a named variable whole where it is used whole or indexed by a computed key. A step the value does not hold leaves its container empty (`{}.x`), so evaluation answers what it would have and no sibling is disclosed.

At creation the kernel parses and judges each delegated value with the root, variable and function half of the same judgement; member types are judged by `telo check` alone. That covers a dependency's resources, which the load analysis does not judge. It then substitutes variables and writes the expression back with the engine's canonical serializer. The kernel never folds a delegated expression: even one reading no root is delivered as `expression`, so `{ value }` means exactly "written as a literal" (a folded computed path would be expanded as a template, and a computed null would read as a literal one). A `self`-only expression in a template body is expanded first and is a literal by then, as today. Delegated values are forwarded through templates and `base:` children as written, as accessor values are today. `!interpolate` at a delegated site crosses as the CEL it means.

**Structures.** `delegated` is an evaluated mode, so as at a `compile` or `runtime` field its value may be a map or list to any depth its schema admits, with `!cel` / `!interpolate` at any leaf. A list with `!cel` members at `queryParams.<x>` is legal and arrives as `{ list }`. A `!path` field takes a whole value only; structure under one is `ACCESSOR_NOT_PLAIN_CHAIN`.

**The environment document.**
- `Telo.CelEnvironment` has capability `Telo.Template`, like `NeedType` and `KeyedTranslations`: it registers an environment, never a kind. `kind: Ui.Renderer` is `UNDEFINED_KIND` and no reference slot accepts one. Only a top-level document registers one. The name is type-level (`INVALID_TYPE_NAME` if lowercase).
- It is exported through `exports.resources: [Renderer]`, as named shapes are; re-export is transitive.
- `environment:` is an alias-qualified name string, canonicalized to `<Module>.<Name>` on the registered copy in the scope of the module that writes the annotation, by the walk that canonicalizes annotation kinds (named shapes included), so `Self.Renderer` inside `Ui.Condition` is `Ui.Renderer` from any library that `$ref`s or extends it. `Self` and the module's own name are ungated; another alias must export it; anything else is `EVAL_ENVIRONMENT_INVALID`. `EVAL_MODE_BRANCH_CONFLICT` compares canonical names.
- Environment documents cross into a consumer's analysis unconditionally, as kind documents do, and register before their module's definitions whatever the file order.
- The Rust kernel refuses the document up front (`ERR_UNSUPPORTED_MANIFEST_FEATURE`) and refuses `!path` as it refuses `!cel`; the Rust analyzer embeds and validates it.

**Types at a delegated site.**
- A root is typed by its schema's plain form: a `Telo.Timestamp` is its RFC 3339 string there (`timestamp(data.at)`). `clock.now` stays a real timestamp.
- Each root is put in its declared representation once, where it is bound, by the schema it is typed from (carried by the wire node binding it), so an integer node is int64. The exact-only conversion is an export of `@telorun/cel`, with vectors.
- A result leaving the evaluator is plain JSON before it is validated, sent or handed to a component.
- Slot fit judges the non-null part of the type; `optional<T>` stays refused (write `.orValue(null)`).
- `x-telo-context-element-from-item` over a computed `rows` types `row` from the expression's checked element type, untyped only where that is `dyn`.
- `PATH_OUTSIDE_ACCESSOR` is judged where the value ends up: a `!path` in a wrapper's unannotated field is judged at the forward view. A `self`-only `!cel` at an accessor field in a template body stays legal.
- A deprecated clock function at a delegated site reports both `FUNCTION_CALL_UNBOUND` and `DEPRECATED_FUNCTION`.

**What the browser runs.** The renderer evaluates with the running telo's own engine, never a copy fixed when `ui-react` was published. The kernel offers the release's browser entries through `ctx.resolveBuiltinBrowserEntry`, listed as data in the archive's `browserEntries`. `UiReact.App` serves `@telorun/cel` content-addressed by its digest and maps it in the import map. An `abi` it does not accept is `ERR_BROWSER_ENTRY_ABI_UNSUPPORTED`. A future `abi` bump is answered by a `restrictions:` ceiling on `ui-react`.

The renderer compiles each distinct expression once, against `Ui.Renderer`'s libraries, and evaluates it on the closure backend. It binds the handlers of exactly the libraries `Ui.Renderer` names, held to those libraries' conformance rows. It finds which roots an expression reads (does an address read `form`, does a tree read `result`) with the engine's tree query. No list of reads travels beside the expression.

**Paths stay paths.** A field that names a place keeps the accessor mode and its `{ root, path }` delivery, written `!path "row.id"`.
- **The query side of an option source:** its `value` property becomes the lookup filter.
- **A command's handler key.**
- **The queue's group key:** walked over the message body.

Where a server or browser decision reads a binding's root and path today, it reads `chain` off a delegated value whose expression is a plain member chain. Resource rules read it the same way (`UI_MUTATION_INPUT_UNSENT`). Those decisions are:
- a column's header, sort and relation
- an address input bound as exactly `input.<p>`, consumed into the URL
- field placement of write findings (`values.<p>`)
- a record's relation label and current-record marking
- `consumed` input properties

Decisions about which roots are read use the tree query over all leaves instead: a form whose `initialValues` reads `data`, whether layout props are fixed or per record, waiting for `form`, reading `result`. A literal column is not a plain chain, so its default header is blank.

Any other expression gives up what only a chain can give. Its column has no default header (blank unless `header` is written), it is not sortable or presented as a relation, and its input travels in the body. `x-telo-context-item-fills` cycles count every `values.<p>` an expression reads. Format-aware fit, `x-telo-value-schema-from` and the slot checks judge the expression's static type. A computed string is not a `date`.

**Conditions and enablement.** `visible` and each enablement `condition` are delegated booleans. Outcomes follow the rule below. `Ui.Match` stays as the form-validation profile only.

**Outcomes.** A delegated value has one of three outcomes:
1. **A value.**
2. **Nothing**: the result is null, or the expression is a plain chain (it carries `chain`) and a step or root of it is missing. Nothing keeps its meaning of today at each site.
3. **A failure**: any other evaluation error (a missing member inside a larger expression is `no_such_key`), or a result its site cannot use. It fails closed at anything that sends, writes or navigates, and is otherwise visible. Every failure is logged to the console once per document, distinct expression and message, with its `expression` and every `location` the document's locations resource names for it (none when that cannot be read, which the entry says), and the page around it still renders.

A missing chain step is nothing because a plain column over an optional property would otherwise draw "Unavailable" for every record omitting it, and an emptied required form field would fail as an expression instead of showing `required`.

| Site | Nothing | Failure |
|---|---|---|
| `visible` | not drawn | not drawn |
| enablement `condition` | failing | failing |
| `value` / `time` / `markdown` value, column value | empty | `value-error` |
| `Ui.BoundText` values | formatted as an absent value is today | the whole text becomes `value-error` |
| `list.rows` | empty list | `value-error` in place of the list |
| `annotations.rows` / `line` | no control | no control; the text stays |
| `annotations.count` | no badge | `value-error` in the badge |
| `timeZone` | the delivered zone | `value-error` for that time, never another zone |
| relation / option `label` | the value's own text | the text `valueUnavailable` |
| relation / option `hint` | none | the text `valueUnavailable` |
| style rule `by` | `default` | `default` |
| `Ui.Component.props` | prop absent | `value-error` in place of the component |
| `Ui.ComponentLayout.props`, fixed | prop absent | `value-error` in place of the layout |
| `Ui.ComponentLayout.props`, per record | prop absent | that prop absent for that record |
| address `path` / `pathParams` | unresolved, goes nowhere | the same, `ERR_UI_ADDRESS_UNRESOLVED` |
| address `queryParams` | parameter left out | the whole address is unresolved |
| request target, `CollectionSource.basePath` | as an address: not sent | not sent; the existing failure is drawn |
| invalidation target | entry skipped | entry skipped |
| query body leaf | member or item left out | not sent; the query draws `failure` with `ERR_UI_REQUEST_FAILED`, no `status` |
| a whole query body | no body | as above |
| `Listing` / `CollectionOptions` `filters` | reads nothing, silently | reads nothing and draws the existing `error` part, `ERR_UI_ADDRESS_UNRESOLVED`, `data.parameter` the property |
| call, move, toast-call inputs | input left out, record then held to the input model | nothing sent; outcome `ERR_UI_MUTATION_INPUT_INVALID` |
| form `onSubmit.inputs` / `autosave.inputs` | left out, held to the model | nothing sent; the finding is drawn as a `form-error` |
| form `record.key` | existing unresolved error, nothing sent | the same |
| form `initialValues` | address / store / defaults, as today | the form is replaced by its `error` part, `ERR_UI_NODE_INVALID` |

A press always shows a failure: the call's own `failure` tree, or its `confirm` / `prompt` dialog, shows `error.code` with the message "`<input>`: Unavailable"; `onFailure` runs; a toast call's default danger toast appears. Where only text can be drawn (accessible names, option labels, toasts, document titles), `valueUnavailable` stands alone. A literal null is still sent as written; only an expression's null is nothing. A computed `path` is exact: it is never expanded as a template and never a wildcard.

**Time on a page.** A page reads the time from the `clock` root, as the server does, never from `now()`. It reads the viewer's zone and language from `locale`, the browser's counterpart of `request.timeZone` / `request.lang`:

| | Server | Browser |
|---|---|---|
| now | `clock.now` | `clock.now` |
| today, viewer's zone | `dateIn(clock.now, request.timeZone)` | `dateIn(clock.now, locale.timeZone)` |
| the viewer's zone | `request.timeZone` | `locale.timeZone` |
| the viewer's language | `request.lang` | `locale.lang` |

`clock.today` and `clock.timeZone` exist on neither side, `locale` at a server site is `CEL_UNKNOWN_IDENTIFIER`, and so is `request` at a browser site. The renderer keeps `clock` up to date:
- **Ticking.** There is one shared tick per page, on the second boundary of the corrected clock.
- **Re-evaluation follows the read.** A site reading `clock` re-evaluates once per tick and redraws only when its result changes. A redraw is the place's component running, whether or not its DOM would change, and the result is the outcomes of every clock-reading value that place drew, so every place can judge its own: a node, one list or table row, one call's control, one row menu, a form's submit button, a markdown node, a component, a component layout. So `dateIn(clock.now, locale.timeZone)` redraws at midnight. There is no date-granular shortcut, which would need a hard-coded table of functions.
- **Batching.** Every site a tick touches is re-evaluated in one batch inside one animation frame, and redrawn only where its result changed.
- **Hidden content.** A site under content whose `visible` is false is marked stale and evaluated just before it is next drawn. The tick pauses while the document is hidden.
- **Skew correction.** The renderer estimates its offset from the kernel's clock from the `telo-clock-now` header of the documents it already fetches, keeping the sample with the smallest round trip until one disjoint from it arrives. It applies the offset only beyond the measurement's uncertainty (half the round trip plus one millisecond). `Date` is not read: it is real time, and a proxy may replace it.
- **The zone.** `locale.timeZone` is the zone the server resolved for this request (the viewer-time-zone plan), so `dateIn(clock.now, locale.timeZone)` equals a route's `dateIn(clock.now, request.timeZone)`.
- **Press time.** A call's `inputs` read at press time see the current tick, up to a second old. An exact time is the server's to stamp.
- **Never folded.** An expression reading `clock` reads a browser root, so it is never folded into a constant.

On the server `clock.now` is the kernel's clock at full precision, one instant per expansion. In the browser it is the server's clock as the page estimates it, in whole seconds. A browser comparison against `clock.now` is presentation (badges, countdowns, hiding expired content); anything that must hold is enforced by the route.

**Identity stays on the server.** No browser root holds identity: no principal, subject, issuer, `acr`, roles, or signed-in / visitor state, now or later. A page learns who is signed in through a query over a route that answers per person (`data.signedIn`). Whether content is delivered at all is decided on the server, by the route's `authorization:` or a `when` over `request.principal`. Anything a browser root carries has already been delivered, so branching on identity there would hide content without withholding it. It would also force a per-person document wherever a page read it, and go stale at sign-in or sign-out.

**Migration.** There is none. The repo's manifests and tests are rewritten in the same change. An outside manifest writing `{ at, matches }` is refused as `SCHEMA_VIOLATION` at the field, and the changelog fragment shows the CEL form. `!cel` at a `!path` field gets the editor fix.

**Before / after.** Before, a sign-in banner needs `{ at, matches: { const: false } }`, and a two-cause archive button has one vague reason beside it. After, `visible: !cel "!data.signedIn"`. The archive button has two rules with their own messages, shown in a tooltip on the focusable button.

## Decisions

- **`header` is never required.** A rule saying which key must be present by the form of a sibling value is refused by kind design, cannot reach `list` nodes inside every holder of a node tree, and would refuse what a bare `row` column and a `cell` column already draw. AG Grid, Ant Design and PrimeReact leave it optional.
- **The mode is `delegated`.** It names what the kernel does: it hands evaluation to the evaluator the environment names. `browser` and `renderer` would put a host name in core vocabulary, `client` names one topology, `deferred` is what `runtime` already means, and `consumer` is Telo's word for an importer.
- **The environment is a module's declaration (`Telo.CelEnvironment`), not a per-function catalog flag.** The engine holds no host vocabulary. The fact belongs to the module owning the fields ("whoever renders `ui` supplies these"), and a third-party kind references `Ui.Renderer` with no change to `ui`.
- **An environment names versioned libraries, not functions.** An evaluator commits to facilities, and a version keeps a function added later from silently widening what an older declaration admits. This follows cel-go's `extensions: [{ name, version }]`, Kubernetes CEL's versioned libraries and TypeScript's `lib`. The catalog's categories do not fit, because `encoding` holds pure `urlEncode` beside host-backed `base64Encode`, and unversioned groups grow silently. A separate `deterministic` flag merged two facilities a future evaluator may tell apart, so `clock` and `random` are libraries like the rest.
- **The reused codes need no new ones.** "Nothing binds this function here" is already `FUNCTION_CALL_UNBOUND`, and a name out of scope at a mode is already `CEL_UNKNOWN_IDENTIFIER`.
- **Expressions cross the wire as source text.** It is CEL's own interchange, and any Telo engine in any language reads it. A tree as JSON would make the engine's private tree a cross-language contract. An emitted JS module runs only in JavaScript and puts generated code on the wire.
- **The browser engine is the running telo's.** A per-publish copy lets a manifest `telo check` accepted fail in the browser as `unbound_function` or a parse error. A version check could not see grammar or serializer changes.
- **The tag is `!path`.** "Path" is the word dotted key paths converge on (lodash, `FieldMask`, Kubernetes `fieldPath`, jq), and it is already the wire's `{ root, path }`. `!pointer` promises `/a/b` syntax.
- **The drawing key is `visible`, not `shown`.** Visible/Enabled is the pair independent UI toolkits converge on, including Qt, WinForms/WPF, Swing, VCL, Power Apps, Flutter and Compose. It has the same positive polarity, and hiding keeps the control's state. Telo's `desktop` windows already use `visible`. `show` collides with the `show` blocks on `Ui.Listing` and `Ui.Chat`, and `hidden` inverts the polarity.
- **Time is a `clock` root, and the clock functions stay refused.** A bound time value is what CEL hosts converge on (Google IAM conditions and Firebase rules give `request.time`), as do reactive views (Elm `Time.every`, VueUse `useNow`). It keeps evaluation deterministic, so every site in a frame reads the same instant, and the existing rule (re-evaluate when what a site reads changes) covers it. Admitting `now()` with a cadence per function would have several costs:
  - The renderer would need a hard-coded table of functions.
  - Sites in one frame would read the real clock at different moments.
  - `today()` defaults to UTC, so "refresh at local midnight" would be wrong.
  - `clock: 1` would mean the real clock in the kernel and a tick in the renderer.

  `random` stays refused outright. `clock` is declared on the environment's `context`, not per region, so every kind delegating to `Ui.Renderer` sees it. The viewport-conditions plan's `viewport` root belongs on the same seam.
- **One `clock` shape on both sides, and the zone on `locale`.** A name with two shapes lets `telo check` accept a member on one side and refuse it on the other. A zone on the clock would be an ambient zone wherever a clock exists, which the viewer-time-zone plan forbids.
- **The root is `locale`.** Language and zone as one per-request bundle is the converged shape (Spring's `TimeZoneAwareLocaleContext`, BCP 47's `-u-tz-` keyword, ECMA-402's `resolvedOptions()`). Its member names match the server's `request.lang` / `request.timeZone`.
  - `viewer` names the signed-in user in GraphQL APIs (Relay, GitHub, Shopify, Linear). It would invite a browser-side principal, and it sits next to auth's "visitor".
  - `request` in the browser would be the same-name, different-shape trap.
  - `page` would promise the page's own facts.
  - Viewport facts stay a separate root, because they change continuously while `locale` is fixed per document.
- **The hashes and `hmac` are refused for now.** The engine is synchronous and the browser's crypto is asynchronous. `joinPath` is refused always, because it is a server path.
- **Enablement is one rule or a list.** One sentence per cause has to stay a literal `Text` to be translatable, so a ternary over texts cannot pick it. One-or-many is the established form, and `ui` turns one rule into a list so nothing downstream sees two. This is the validation-rule pattern (Kubernetes `x-kubernetes-validations`, Zod `refine`) applied to enablement, not a UI convention; one rule reads like the usual flat pair. The keys are `condition` and `message`, Telo's rule words: `when` is `ui`'s server-side delivery gate, `reason` is a machine code elsewhere, and a `disabled` prefix is redundant under `enabled`.
- **The reason is a tooltip on a focusable `aria-disabled` control.** That is the established pattern, and the `disabled` attribute would hide the tooltip from keyboard and screen readers. Menu entries follow the WAI-ARIA menu pattern, whose disabled items are focusable and not activatable. The contract changes inside `ui_react_controls-5` because a generation may change until the first release publishing it.
- **A failed value shows `value-error`, an inline, quiet marker.** It follows the spreadsheet `#VALUE!` pattern, translated for end users. The existing `error` part is a block alert with a developer code.

## Complete example after the change

```yaml
kind: Ui.Page
metadata: { name: reports }
path: /reports
title: Reports
children:
  - type: query
    query:
      kind: Ui.Query
      model: !ref Session
      url: /api/session
    content:
      - type: text
        text: Sign in to archive reports.
        visible: !cel "!data.signedIn"
      - type: text
        text: { text: "Today is {$today}.", values: { today: !cel "dateIn(clock.now, locale.timeZone)" } }
  - type: composite
    composite:
      kind: Ui.Listing
      model: !ref Report
      presentation: !ref reportPresentation
      layout:
        kind: Ui.TableLayout
        columns:
          - value: !cel "row.title"
          - header: Tags
            value: !cel "size(row.tags) > 0 ? row.tags.join(', ') : '—'"
      rowActions:
        - mutation: !ref archiveReport
          label: Archive
          inputs: { id: !cel "row.id" }
          enabled:
            - condition: !cel "row.month != null"
              message: Choose a month first.
            - condition: !cel "!row.archived && size(row.tags) < variables.maxTags"
              message: { text: "Already archived by {$name}.", values: { name: !cel "row.archivedBy" } }
---
kind: Ui.Form
metadata: { name: inviteForm }
model: !ref Invite
fields:
  - email
  - kind: Ui.PickerField
    property: owner
    options: { kind: Ui.CollectionOptions, source: !ref people, model: !ref Person, value: !path "row.id", label: !cel "row.name" }
onSubmit:
  mutation: !ref sendInvite
  label: Send invite
  inputs: { email: !cel "values.email", owner: !cel "values.owner" }
  enabled: { condition: !cel "has(values.email) && size(values.email) >= 3", message: Enter an address first. }
```

## Verify

- `visible: !cel "sha256(data.x) != ''"` fails `telo check` with `FUNCTION_CALL_UNBOUND` naming `Ui.Renderer`, and `telo run` refuses before serving.
- Each of these at a delegated field has a `tests/check-run-agreement.yaml` row with `runFails:`:
  - `json(data) != ''` passes.
  - `now()` and `today()` fail with `FUNCTION_CALL_UNBOUND`, naming the `clock` library.
  - `hmac(…)`, `joinPath(…)` and `Self.fn(…)` fail with `FUNCTION_CALL_UNBOUND`.
  - `secrets.x` and `resources.x` fail with `CEL_UNKNOWN_IDENTIFIER`.
  - `variables`, `variables[row.k]`, `variables.map(…)` and `'x' in variables` fail with `CEL_UNKNOWN_IDENTIFIER`. `variables["x"]`, `variables.?x` and `has(variables.x)` pass, and no served document holds the value of a variable its expressions do not name.
  - `clock.now` and `dateIn(clock.now, locale.timeZone)` pass. `clock.nwo`, `clock.today` and `clock.timeZone` are `CEL_UNKNOWN_FIELD`, here and in an `Http.Api` route.
  - `locale.timeZone` in a route is `CEL_UNKNOWN_IDENTIFIER`, its message naming `Ui.Renderer`.
  - `locale.subject` is `CEL_UNKNOWN_FIELD`, and `request.principal` is `CEL_UNKNOWN_IDENTIFIER`.
  - `AuthVisitor.isVisitor(data.principal)` is `FUNCTION_CALL_UNBOUND`, naming `Ui.Renderer`.
  - A `Telo.CelEnvironment` whose `context.clock` is typed by anything but the `Clock` fragment is `SCHEMA_VIOLATION`, and so is `context.request`.
  - An environment `context` property named `secrets` is `SCHEMA_VIOLATION`.
- Taking `json` out of `Ui.Renderer.libraries` turns every `ui` site calling `json(…)` into a check error naming the `json` library, with nothing else changed. Taking `clock` or `locale` out of its `context` turns every `clock.*` or `locale.*` read into `CEL_UNKNOWN_IDENTIFIER`.
- `libraries: { crypto: 1 }` and `libraries: { json: 9 }` are `SCHEMA_VIOLATION`.
- A hypothetical `sha384` added to `hashing` at version 2 is still refused under `hashing: 1`, naming the version.
- The catalog's validator fails when a host-backed or non-deterministic function has no library, or a pure one has one. A pinned fixture fails when a released library version's membership changes.
- `clock.json` vectors, on a fake clock:
  - Over 48 hours, a site `dateIn(clock.now, locale.timeZone)` is evaluated on every tick but redrawn exactly twice, at each midnight of the fixture zone.
  - One reading `clock.now` re-evaluates once per second.
  - 500 such sites produce one batch per tick and redraw only where the result changed.
  - Sites under hidden content are not evaluated until shown.
  - The offset triples (sent, received, `telo-clock-now`) give the stated offsets, and a sample disjoint from the kept one replaces it.
- In `ui-react`, over 10 ticks with unchanged outcomes, no row of a list, listing or table, no form, no markdown node and no component layout renders. A row whose outcome flips renders alone, once, and an answer drawn over a computed `rows` survives every tick.
- A relative `time` node and an expression comparing the same instant against `clock.now` change on the same tick. With the device clock an hour wrong, or the kernel's clock shifted by `TELO_HOST_CLOCK_START`, "3 minutes ago" stays correct against the server.
- A page showing `dateIn(clock.now, locale.timeZone)` beside a route answering `dateIn(clock.now, request.timeZone)` shows the same date on first load, with a stored `telo-time-zone` cookie, and when `preferredTimeZones` overrides the browser, and under `TELO_HOST_CLOCK_START`. `locale.lang` equals the delivered document's language.
- An expression reading `clock` is delivered as an expression, never as a constant. A document whose browser expressions read only `clock` and `locale` is still served from the shared per-language copy.
- A repo grep finds no `Ui.Clock`, `ZonedClock`, `clock.today` or `clock.timeZone`.
- A grep of `cel/`, `analyzer/`, `kernel/`, `sdk/` and `templating/` finds no module or host name.
- The served page's import map points `@telorun/cel` at the digest `ctx.resolveBuiltinBrowserEntry("@telorun/cel")` returns. The renderer bundle's metafile holds no `cel/` source. An expression using the newest catalog function evaluates under a `ui-react` published by an older telo.
- `!path "row.id"` delivers `{ root: row, path: [id] }`. `!path "row.id.upperAscii()"` is `ACCESSOR_NOT_PLAIN_CHAIN`. `!path` in a compile field is `PATH_OUTSIDE_ACCESSOR`. `!cel` at an option source's `value` is `ACCESSOR_NOT_PLAIN_CHAIN` with a `!path` fix.
- A union of one rule and a list on `enabled` registers without `EVAL_MODE_BRANCH_CONFLICT`. An empty list, a rule without `message`, or an empty `message` is `SCHEMA_VIOLATION`.
- `enablement.json` holds two cases:
  - Only the second rule fails: its message is shown. Both fail: the first is shown.
  - An erroring rule shows its own message.

  In both cases the button stays focusable with `aria-disabled="true"`, the reason in a tooltip, and nothing drawn beside it. In a row-action menu the entry takes the focus by arrow key with the same attribute, tooltip and link, and Enter and a press report nothing and leave the menu open; the `Menu` and `Tooltip` vectors hold both control sets to it.
- A computed value reading a missing member (`row.a + row.b` with `a` absent) renders `[data-telo-part="value-error"]` with the localized "Unavailable" and no `role="alert"`. The console logs the expression with its file, line and column, read from the document's locations resource, and the rest of the page renders.
- A plain column over an absent optional property draws empty and logs nothing.
- A path expression evaluating to text with `{id}` or `**` is never expanded and never a wildcard.
- `row.count + 1` over an `integer` property draws the sum.
- Two replicas installed at different paths serve equal page digests, and so do two loads of one application differing only by inserted comment lines. No served document holds `location`.
- A wrapper that forwards a text with delegated `values` (`CrudUi.Admin.press`) creates, and a literal map at such a value (`{ expression: x }`) is refused by `telo check` and at creation alike.
- A row action whose input expression fails sends no request and draws its `failure` tree.
- A listing whose filter fails shows the `error` part, not an empty list.
- A third library reaching `Ui.Condition` by `$ref` judges against `Ui.Renderer`.
- Emptying a required form field shows `required` on the field.
- Agreement rows: `x-telo-eval: accessor-template`, an unexported environment, an environment named through a re-export.
- A column `!cel "row.a + row.b"` without `header` draws a blank header and no sort, in a table and in a `list` node at any depth, in `telo check` and at run alike. `!cel "row.title"` gets its header and sort as before.
- No manifest in the repo holds `shown:`, `matches:` under `visible` or `enabled`, `disabledText`, or `!cel` at an accessor field. `modules/ui/telo.yaml` and `modules/ui-react` hold no `shown:` key and no `#/$defs/Shown` reference.
- The `listing` and `chat` wire branches keep their own `show` blocks, and every schema registers with no duplicate key.

## Bookkeeping

- **Docs:**
  - `docs/extend/accessor-fields.md` (delegated fields, `Telo.CelEnvironment`, `!path`)
  - `docs/extend/browser-entries.md` (the third resolution)
  - `kernel/specs/builtin-vocabulary.md` (`browserEntries`)
  - `ui`'s `conditions.md`, `mutation.md`, `form.md`, `listing.md`, `nodes.md` and `texts.md`
  - `ui-react`'s parts and tooltip docs, and `queue`'s group key
  - `ui`'s `filters.md` (relative values follow the page clock); the published CEL function reference listing each function's library and version
  - In the primer and the hub's `build-ui` guide: "current time on a page is `clock.now`; today is `dateIn(clock.now, locale.timeZone)`", and "identity is the server's: decide delivery with `request.principal` in `when`, and read who is signed in through a query"
  - `ui`'s `conditions.md` browser-roots table gains `clock` and `locale`, as do `modules/CLAUDE.md`'s browser-roots list and the shared-fragments list in both `CLAUDE.md` files (`Locale`)
- **Guides:** both `CLAUDE.md` files and `modules/CLAUDE.md`, the authoring-agent primer, and the hub's `build-ui` guide.
- **Ledger:** extend the ledger's screens-follow-their-data entry, since conditions are now full expressions checked before the app runs.
- **Templating:** register `!path` in both templating twins.
- **Translations:** add `valueUnavailable` to `ui`'s keys and its fourteen translations.
- **Theme:** style `value-error` in `UiReact.defaultTheme`.
- **Release:**
  - Ship the CLI `prepack` and the telo artifact's `browser` layer at publish.
  - Add a `ui-react` `restrictions:` floor for `ctx.resolveBuiltinBrowserEntry`; find each ceiling's first refused version by running this telo over the published versions; and run `telo release floor` for every module and example adopting the surface.
  - Add `Added` fragments, with the break described, on `cel`, `analyzer`, `kernel`, `sdk`, `templating`, `cli`, `ui`, `ui-react`, `queue`, `queue-sql` and `crud-ui`.
