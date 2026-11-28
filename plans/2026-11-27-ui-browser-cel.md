---
status: draft
priority: medium
depends-on: [2026-11-28-viewer-time-zone.md, 2026-11-28-server-clock.md]
packages: [cel/nodejs, cel/rust, analyzer/nodejs, analyzer/rust, kernel/nodejs, sdk, templating/nodejs, templating/rust, cli/nodejs, modules/ui, modules/ui-react, modules/queue, modules/queue-sql, modules/crud-ui, packages/ide-support, apps/studio, examples/ui-showcase, apps/hub, apps/authoring-agent, docs]
refinement: not-started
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
- `{ expression, location, chain? }`: the delivered value of a delegated field and its wire leaf.
  - `expression` is canonical CEL source with `variables` substituted.
  - `location` is `{ module, file, line, column }`.
  - `chain: { root, path }` is present exactly when the expression is a plain member chain.
- `ctx.resolveBuiltinBrowserEntry(specifier)`: a controller's handle on a browser entry the running telo release ships. It returns the existing browser-entry files shape.
- `browserEntries`: a section of the `Telo.Builtins` archive (`specifier`, `abi`, `exports`), printed by `telo builtins`. Its first entry is `@telorun/cel`.
- The `browser` layer of `oci://ghcr.io/telorun/telo@<version>`, plus the same file in the CLI package. In a checkout the file is built into `<cache root>/browser-src/`.
- `EVAL_ENVIRONMENT_INVALID` / `ERR_EVAL_ENVIRONMENT_INVALID`: an `environment` naming no `Telo.CelEnvironment`, or written beside another mode.
- `PATH_OUTSIDE_ACCESSOR` / `ERR_PATH_OUTSIDE_ACCESSOR`: a `!path` anywhere but an accessor site.
- `ERR_FUNCTION_CALL_UNBOUND` and `ERR_CEL_UNKNOWN_IDENTIFIER`: the kernel's refusals when it prepares a delegated value at creation.
- `UI_COLUMN_HEADER_REQUIRED` / `ERR_UI_COLUMN_HEADER_REQUIRED`: a `list` or table column whose value is not a plain chain and that writes no `header`.
- `value-error`: an inline `ui-react` part drawn in place of a delegated value that failed to evaluate. It shows the `ui` keyed text `valueUnavailable` ("Unavailable").
- `modules/ui/conformance/enablement.json`: vectors for rule order and for an evaluation error counting as failing.

**Changed**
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
  - `Ui.Query` `input.body` (`accessor-template` leaves)
  - `Ui.Form` `record.key` and `initialValues`
  - a relation's `label` / `hint`
  - component and layout `props`, and `rowStyle` / column `style`
- These are written `!path` (they name a place):
  - an option source's `value`
  - the `command` node's `command`
  - `Queue.GroupBy`
- The browser roots `data`, `query`, `params`, `values`, `row`, `result`, `input`, `error`, `form` and `prompt` exist at `delegated`, and also at `accessor` where a `!path` field reads them.
- `ACCESSOR_NOT_PLAIN_CHAIN` is also raised for `!cel` / `!interpolate` at an accessor field, with a fix rewriting it to `!path`.
- `FUNCTION_CALL_UNBOUND` also covers a delegated site's module call, and a catalog function whose library (or library version) its environment does not supply, naming the library and the environment: *`sha256` belongs to the `hashing` library, which `Ui.Renderer` does not supply.*
- The `time` node's `relative` display and the relative values of a date filter (`now-1day`) read the same corrected clock and tick as `clock`.
- `CEL_UNKNOWN_IDENTIFIER` also covers kernel state read at a delegated site (`secrets`, `resources`, `ports`, `request`, `inputs`, `steps`, `self`), and a `variables` read whose type has no CEL literal spelling.
- `CEL_NULLABLE_ACCESS` applies at delegated sites. Accessor sites dropped it.
- `@telorun/ui-react-renderer` and `@telorun/ui-react` list `@telorun/cel` under `external`. `UiReact.App` maps it in the page's import map.
- A disabled control in `ui-react` is `aria-disabled="true"` and stays focusable. Its reason is a `Tooltip` linked by `aria-describedby`, and a disabled row-action menu item behaves the same.

**Removed**
- `Ui.Condition`'s `{ at, matches }`, and `Ui.Enablement`'s `at`, `matches` and `disabledText`.
- The `shown` key, renamed `visible`. Written on any node, field or group, it is `SCHEMA_VIOLATION`.
- `x-telo-match-for`, `MATCH_UNSATISFIABLE` and `MATCH_FOR_INVALID`.
- `!cel` at accessor fields.
- The `disabled-text` part.

## Solution

**Delegated fields.** A field marked `x-telo-eval: { mode: delegated, environment: Ui.Renderer }` holds real CEL. `telo check` types it against the roots in scope there and against the environment:
- Pure catalog functions are always available, because the evaluator runs the running telo's engine.
- A function of a library the environment does not name, or names at an earlier version, is `FUNCTION_CALL_UNBOUND`, and so is a module call. The message names the library and `Ui.Renderer`. Under `Ui.Renderer`, `json`, `base64Encode` and `base64Decode` pass, while `sha256`, `hmac`, `joinPath`, `now()` and `uuidv4()` fail.
- Kernel state is `CEL_UNKNOWN_IDENTIFIER`. The environment's `context` bindings (`clock`, `locale`) are in scope at every site delegated to it, so a third-party kind delegating to `Ui.Renderer` sees them with no change to its own schema.

`secrets` and `resources` never leave the kernel. That is a rule of the mode, not an environment option, so no environment can admit them. `variables` may be read and is substituted as a literal.

At creation the kernel parses and judges each delegated value with the same judgement. That covers a dependency's resources, which the load analysis does not judge. It then substitutes variables and writes the expression back with the engine's canonical serializer. An expression that reads no browser root after substitution is evaluated there and delivered as `{ value }`. Delegated values are forwarded through templates and `base:` children as written, as accessor values are today. `!interpolate` at a delegated site crosses as the CEL it means.

**What the browser runs.** The renderer evaluates with the running telo's own engine, never a copy fixed when `ui-react` was published. The kernel offers the release's browser entries through `ctx.resolveBuiltinBrowserEntry`, listed as data in the archive's `browserEntries`. `UiReact.App` serves `@telorun/cel` content-addressed by its digest and maps it in the import map. An `abi` it does not accept is `ERR_BROWSER_ENTRY_ABI_UNSUPPORTED`. A future `abi` bump is answered by a `restrictions:` ceiling on `ui-react`.

The renderer compiles each distinct expression once, against `Ui.Renderer`'s libraries, and evaluates it on the closure backend. It binds the handlers of exactly the libraries `Ui.Renderer` names, held to those libraries' conformance rows. It finds which roots an expression reads (does an address read `form`, does a tree read `result`) with the engine's tree query. No list of reads travels beside the expression.

**Paths stay paths.** A field that names a place keeps the accessor mode and its `{ root, path }` delivery, written `!path "row.id"`.
- **The query side of an option source:** its `value` property becomes the lookup filter.
- **A command's handler key.**
- **The queue's group key:** walked over the message body.

Where a server or browser decision reads a binding's root and path today, it reads `chain` off a delegated value whose expression is a plain member chain. Resource rules read it the same way (`UI_MUTATION_INPUT_UNSENT`). Those decisions are:
- a column's header, sort and relation
- an address input bound as exactly `input.<p>`, consumed into the URL
- a form whose `initialValues` reads `data`

Any other expression gives up what only a chain can give. Its column must write `header` (`UI_COLUMN_HEADER_REQUIRED`), it is not sortable or presented as a relation, and its input travels in the body. `x-telo-context-item-fills` cycles count every `values.<p>` an expression reads. Format-aware fit, `x-telo-value-schema-from` and the slot checks judge the expression's static type. A computed string is not a `date`.

**Conditions and enablement.** `visible` and each enablement `condition` are delegated booleans. A missing member is CEL's `no_such_key` unless guarded (`has()`, `.?`, `!= null`). An evaluation error in `visible` draws nothing. In an enablement rule it counts as failing, so the control fails closed. In a value it draws `value-error`. Each error goes to the console with its `expression` and `location`, and the page around it still renders. `Ui.Match` stays as the form-validation profile only.

**Time on a page.** A page reads the time from the `clock` root, as the server does, never from `now()`. It reads the viewer's zone and language from `locale`, the browser's counterpart of `request.timeZone` / `request.lang`:

| | Server | Browser |
|---|---|---|
| now | `clock.now` | `clock.now` |
| today, viewer's zone | `dateIn(clock.now, request.timeZone)` | `dateIn(clock.now, locale.timeZone)` |
| the viewer's zone | `request.timeZone` | `locale.timeZone` |
| the viewer's language | `request.lang` | `locale.lang` |

`clock.today` and `clock.timeZone` exist on neither side, `locale` at a server site is `CEL_UNKNOWN_IDENTIFIER`, and so is `request` at a browser site. The renderer keeps `clock` up to date:
- **Ticking.** There is one shared tick per page, on the second boundary of the corrected clock.
- **Re-evaluation follows the read.** A site reading `clock` re-evaluates once per tick and redraws only when its result changes, so `dateIn(clock.now, locale.timeZone)` redraws at midnight. There is no date-granular shortcut, which would need a hard-coded table of functions.
- **Batching.** Every site a tick touches is re-evaluated in one batch inside one animation frame, and redrawn only where its result changed.
- **Hidden content.** A site under content whose `visible` is false is marked stale and evaluated just before it is next drawn. The tick pauses while the document is hidden.
- **Skew correction.** The renderer estimates its offset from the server's clock from the `Date` header of the documents it already fetches, keeping the sample with the smallest round trip. It applies the offset only beyond the measurement's uncertainty.
- **The zone.** `locale.timeZone` is the zone the server resolved for this request (the viewer-time-zone plan), so `dateIn(clock.now, locale.timeZone)` equals a route's `dateIn(clock.now, request.timeZone)`.
- **Press time.** A call's `inputs` read at press time see the current tick, up to a second old. An exact time is the server's to stamp.
- **Never folded.** An expression reading `clock` reads a browser root, so it is never folded into a constant.

On the server `clock.now` is the kernel's clock at full precision, one instant per expansion. In the browser it is the server's clock as the page estimates it, in whole seconds. A browser comparison against `clock.now` is presentation (badges, countdowns, hiding expired content); anything that must hold is enforced by the route.

**Identity stays on the server.** No browser root holds identity: no principal, subject, issuer, `acr`, roles, or signed-in / visitor state, now or later. A page learns who is signed in through a query over a route that answers per person (`data.signedIn`). Whether content is delivered at all is decided on the server, by the route's `authorization:` or a `when` over `request.principal`. Anything a browser root carries has already been delivered, so branching on identity there would hide content without withholding it. It would also force a per-person document wherever a page read it, and go stale at sign-in or sign-out.

**Migration.** There is none. The repo's manifests and tests are rewritten in the same change. An outside manifest writing `{ at, matches }` is refused as `SCHEMA_VIOLATION` at the field, and the changelog fragment shows the CEL form. `!cel` at a `!path` field gets the editor fix.

**Before / after.** Before, a sign-in banner needs `{ at, matches: { const: false } }`, and a two-cause archive button has one vague reason beside it. After, `visible: !cel "!data.signedIn"`. The archive button has two rules with their own messages, shown in a tooltip on the focusable button.

## Decisions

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
- **The reason is a tooltip on a focusable `aria-disabled` control.** That is the established pattern, and the `disabled` attribute would hide the tooltip from keyboard and screen readers.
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
  - kind: Ui.Listing
    presentation: !ref reportPresentation
    layout:
      kind: Ui.TableLayout
      columns:
        - !cel "row.title"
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
    options: { kind: Ui.CollectionOptions, presentation: !ref people, value: !path "row.id" }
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
  - The offset triples (sent, received, `Date`) give the stated offsets.
- A relative `time` node and an expression comparing the same instant against `clock.now` change on the same tick. With the device clock an hour wrong and a correct server `Date`, "3 minutes ago" stays correct.
- A page showing `dateIn(clock.now, locale.timeZone)` beside a route answering `dateIn(clock.now, request.timeZone)` shows the same date on first load, with a stored `telo-time-zone` cookie, and when `preferredTimeZones` overrides the browser. `locale.lang` equals the delivered document's language.
- An expression reading `clock` is delivered as an expression, never as a constant. A document whose browser expressions read only `clock` and `locale` is still served from the shared per-language copy.
- A repo grep finds no `Ui.Clock`, `ZonedClock`, `clock.today` or `clock.timeZone`.
- A grep of `cel/`, `analyzer/`, `kernel/`, `sdk/` and `templating/` finds no module or host name.
- The served page's import map points `@telorun/cel` at the digest `ctx.resolveBuiltinBrowserEntry("@telorun/cel")` returns. The renderer bundle's metafile holds no `cel/` source. An expression using the newest catalog function evaluates under a `ui-react` published by an older telo.
- `!path "row.id"` delivers `{ root: row, path: [id] }`. `!path "row.id.upperAscii()"` is `ACCESSOR_NOT_PLAIN_CHAIN`. `!path` in a compile field is `PATH_OUTSIDE_ACCESSOR`. `!cel` at an option source's `value` is `ACCESSOR_NOT_PLAIN_CHAIN` with a `!path` fix.
- A union of one rule and a list on `enabled` registers without `EVAL_MODE_BRANCH_CONFLICT`. An empty list, a rule without `message`, or an empty `message` is `SCHEMA_VIOLATION`.
- `enablement.json` holds two cases:
  - Only the second rule fails: its message is shown. Both fail: the first is shown.
  - An erroring rule shows its own message.

  In both cases the button stays focusable with `aria-disabled="true"`, the reason in a tooltip, and nothing drawn beside it.
- A value reading a missing member renders `[data-telo-part="value-error"]` with the localized "Unavailable" and no `role="alert"`. The console logs the expression with its file, line and column, and the rest of the page renders.
- A column `!cel "row.a + row.b"` without `header` is `UI_COLUMN_HEADER_REQUIRED`. `!cel "row.title"` gets its header and sort as before.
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
  - Add a `ui-react` `restrictions:` floor for `ctx.resolveBuiltinBrowserEntry`, and run `telo release floor` for every module and example adopting the surface.
  - Add `Added` fragments, with the break described, on `cel`, `analyzer`, `kernel`, `sdk`, `templating`, `cli`, `ui`, `ui-react`, `queue`, `queue-sql` and `crud-ui`.
