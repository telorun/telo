# Changelog

## 0.153.0 - 2027-01-02
### Added
* A call refused at run time for a missing input names the place in the target that asks for it.
* A manifest that cannot be read is refused as `ERR_MANIFEST_READ_FAILED`, and a contract whose validation nests past the engine as `ERR_SCHEMA_NESTING_EXCEEDED`.
  - `telo run`, a child's `failure.code` and the test report show `ERR_MANIFEST_READ_FAILED` for a missing or unreadable entry; the Rust kernel's `ERR_MANIFEST_LOAD_FAILED` is gone.
  - **Breaking:** such a contract was `ERR_INPUT_INVALID` or `ERR_OUTPUT_INVALID`; a `catches:` entry relying on that names `ERR_SCHEMA_NESTING_EXCEEDED` instead.
* Breaking: a module reads its own needs as `needs.<name>`, not `resources.<name>`; rewrite those reads and run `telo upgrade` for imported modules that declare needs.
  - An import's `variables:` and `secrets:` can now read `needs.<name>`.
  - A need's dimension key is `needs.<need path>` in the needs report, `telo describe`, module manifest JSON and `telo check` labels.
  - A binding or a `Telo.CelEnvironment` context entry named `needs` is now refused.
### Fixed
* A library's `!if` / `!switch`, in an exported declaration or a template body, is now decided by what each import binds for its variables, secrets and needs.

  - A need supplied by a literal (`needs: { db: { url: "sqlite://…" } }`) or a fulfilment of literals decides the choices reading it, which gave `BRANCH_UNDECIDABLE` where the kind was used.
  - A computed variable, secret or need is `BRANCH_UNDECIDABLE` once, at the import, where a choice that is reached needs it; a choice another operand settles, or in a branch not taken, accepts it.
  - Breaking: such a choice in a kind another kind's body creates was accepted silently and is now refused; bind a literal or `!cel "secrets.databaseUrl"` at the import.
  - Testing whether an input is set (`secrets.token != null`) no longer gives `BRANCH_UNDECIDABLE` where the kind is used.
  - Two imports of one library binding different literals, or expressions such as `!cel "!variables.banner"`, decide apart, a scoped import's included.
  - A body choosing by `secrets.url.scheme` only where the secret is set no longer makes `telo check` fail without a diagnostic.
  - A library finding in a branch no import's supplied need takes is no longer reported.
* An application no longer ends too early or hangs at its end.
  - One whose only server listens on a port supplied 0 keeps running until it is stopped, instead of exiting with "the process ran out of work".
  - A child application started with `isolation: process` whose process hangs in its own exit is killed after 5 s, its reported result kept.
* An application run from `oci://` that embeds a file starts every time, no longer refused from its second start with `INCLUDE_FILE_NOT_FOUND` or `MODULE_PATH_NOT_FOUND`.
* An HTTP request, message or tick that writes a log record costs about half the CPU to log, and a Buffer in a log attribute is written as base64.

  - Opening, settling and logging a unit of work costs about half the CPU it did.
  - A Node `Buffer` in a log attribute is written as base64 in the `json` encoding, as other bytes are, instead of a list of numbers.
* Secrets a contract marks beside a `$ref` are redacted, and long chains of schema references are read to their end.

  - A stream declared behind more than 32 schema references is recognised.

  - Compiling many schemas that reference each other no longer recompiles once per schema, so a first start is faster.

  - A missing `!include-text` file or `!module-path` whose directory cannot be listed refuses the load as the missing file, not with a bare `scandir` error.

  - The Rust kernel loads an `!include-text` in a declaration written inline in a `targets:` step.
* The Rust kernel creates the resources of each module in the order the Node kernel does, one set per import.

  - It creates unnamed inline declarations and runs a step written inline in `targets:`.

  - It refuses a library whose resources wait for each other with `ERR_CIRCULAR_DEPENDENCY`, and a kind giving one field two evaluation modes with `ERR_EVAL_MODE_BRANCH_CONFLICT`.

  - It refuses a resource whose inline declarations it cannot read with `ERR_UNSUPPORTED_MANIFEST_FEATURE`, where it silently left them out.

## 0.152.1 - 2026-12-31
### Fixed
* On Windows, applications starting at once over one `.telo/cache` no longer warn that the parsed YAML or emitted CEL cache cannot be written, and go on using it.

## 0.152.0 - 2026-12-31
### Added
* A document a user stored can no longer keep an application busy or fail it, and a controller can ask what a stored text holds and which kinds it may hold.

  - Every expression of a document read by `ctx.prepareDeclaration` has a cost limit; past it, it is stopped with `ERR_EVALUATION_LIMIT_EXCEEDED`, a diagnostic while the document is prepared.
  - A creation-time expression that fails, such as `string(1 / 0)`, is the diagnostic `ERR_EVALUATION_FAILED` at the expression, one for each failing declaration, where the call used to throw.
  - A document past 256 KiB, 30,000 values, 5,000 expressions or 1,000 declarations is `PREPARED_LIMIT_EXCEEDED`, with `data` naming the limit, and one past 100 levels `SCHEMA_NESTING_EXCEEDED`.
  - `ctx.readDeclaration(text)` answers the document a stored text writes, nothing of it judged, by the reading `ctx.prepareDeclaration` judges.
  - `ctx.resolveDeclarationKinds(kind)` answers the kinds a stored document of `kind` may declare inline, exactly the ones `ctx.prepareDeclaration` accepts, each with its schema.
  - A diagnostic `ctx.prepareDeclaration` or `ctx.runtime.check` answers about a rule of a kind names its code as `rule`, and so does one a refused load raises.
  - A `.js` browser entry a controller resolved imports in Node beneath a `package.json` that says `"type": "commonjs"`, where it failed with `Unexpected token 'export'`.
* A log line written while a request or message is handled names it in `telo.unit.id`, with tracing on or off, once the transport opens its work with `ctx.openUnit`.
  - `ctx.openUnit` and its `settle` write one completion record per unit of work, with `telo.unit.outcome`, `telo.unit.duration` and `error.type`, and close its span with the same attributes.
  - `ctx.setUnitAttributes` adds attributes to the completion record and span of the current unit; `error.type` and `telo.*` names are refused with `ERR_INVALID_VALUE`.
  - `ctx.bindStream` keeps a stream read after its call returned in that call's context, so what its source logs or calls belongs to it.
  - Breaking: `error.type` on spans, records and `telo.dispatch.duration` names the failure beneath `ERR_EXECUTION_FAILED`, such as `TypeError`; match on that type instead.
  - Two kernels in one process, such as a test suite and its child applications, no longer export equal span ids.
* An unbound or unused path variable in a value typed by `x-telo-value-schema-from` is refused, and so is a value a library types from a resource input that the resource supplied does not take.

  - The path variable is refused at creation with `ERR_PATH_PARAMETER_UNBOUND` or `ERR_PATH_PARAMETER_UNUSED`.
  - The import supplying the resource refuses the load with `ERR_MANIFEST_VALIDATION_FAILED`, as `telo check` reports it.
  - `ctx.prepareDeclaration` reads which input raises a code from the contract a stand-in target holds, so a target writing its own `inputType` owes the code at every call.
* Breaking: a manifest holding a tag Telo does not read, or bytes that are not UTF-8 text, is refused with the reason and the place.

  - An unknown tag such as `!celll`, once read as plain text, is `TAG_UNKNOWN`, with the tags Telo reads or the closest one; it replaces `UNKNOWN_ENGINE`. Correct or remove the tag.
  - YAML tags such as `!!set`, `!!binary` and `!!timestamp` are `TAG_UNKNOWN` too; write the plain value.
  - A tag written where it cannot stand, such as `!cel` on a mapping or `!!int abc`, is `TAG_SHAPE_INVALID`.
  - A manifest in UTF-16 or Latin-1, or holding a raw character below U+0020 other than tab and line breaks, cannot be read; save it as UTF-8.
### Fixed
* A part a kind writes inline runs by its own kind's rules, and a diagnostic of `ctx.prepareDeclaration` is one plain sentence.

  - A part written inline in a body or `base:`, such as a mark of a chart, is evaluated as its kind says, where an expression over `row` used to fail at start with `no such variable`.
  - A `message` of `ctx.prepareDeclaration` is the sentence true at its `pointer`, without the kind, name or tag `telo check` puts before it.
  - A mapping of thousands of texts, empty ones too, takes a resource or stored document time in step with their number, where 4,000 took ten seconds.
* An application run in a process of its own no longer fails at random on a busy machine with "The application that started this one closed its runtime link".
* Applications sharing one module cache download a module once and no longer fail over it:

  - An application started by another one (`App.Instance`, `Test.Suite`) saves the modules it fetched to the shared cache, and children starting at once share one download.
  - On Windows, processes writing one cache entry at once no longer fail with `EPERM`.
* One YAML mistake gives one `MANIFEST_PARSE_FAILED` at the mistake, where a stray space or bracket gave dozens.

  - An over-indented first entry and a stray closing bracket are named as such; separate mistakes, such as two repeated keys, are still all reported.
  - An import of a library that does not parse says so, with the file, line and column of the cause.
* Text and bytes reach an application and leave it whole, and log lines its closed output lost are counted.
  - A child application run with `isolation: none` reads bytes from its standard input, as one run with `isolation: process` does, so an MCP stdio server in it no longer hangs.
  - A character split over two writes to a child application's input, or over two chunks of its output, arrives whole.
  - A `Telo.ConsoleSink` counts the records its closed stream lost, in `telo.log.dropped` and `telo.sink.dropped`.
  - `telo.sink.dropped` also counts the records a log sink failed to take by throwing.
  - A child application run with `isolation: process` runs on when nobody reads its stdout or stderr, and logs `telo.stdout.reader_gone` once.
  - A log sink whose destination stays down is reported in `telo.log.dropped` once per run of lost records, no longer every second.

## 0.151.0 - 2026-12-29
### Added
* A `retry:` raises a failure of a code marked `retryable: false` at once, `self.name` in a kind's own CEL is its declared `name` field, and `transportFetch` is exported.

  - The failure stops every retry it passes through unchanged, one around a sequence included; a failure raised in its place is retried as before.
  - One code marked both ways along `extends` is refused with `ERR_THROWS_RETRYABLE_INVALID`.
  - `transportFetch` is a `fetch` following `TELO_EGRESS`. It replaces `assertPublicEgress`, which is gone: send the request with it instead of asserting its URL first.
  - Breaking: `self.name` in a kind's template, `base:`, `inputs:` or `result:` is now the kind's own `name` field; write `self.metadata.name` for the resource's name.
  - A definition reading an undeclared `self.name` is refused as `ERR_CEL_UNKNOWN_FIELD`; `dyn(self).name` and `'name' in self` no longer see the resource's name.
* The Rust kernel refuses a broken reference at load with the findings `telo check` reports, and a `!ref` only it cannot resolve as `ERR_UNSUPPORTED_MANIFEST_FEATURE`, naming its field.
### Fixed
* A controller installed from npm shares the running kernel's SDK however telo was installed, and its cached install is reused wherever the workspace is mounted or copied.
* A load refuses a schema nested past 100 levels at that schema, and a chain of references no longer makes a schema fail to compile.

  - A schema that nests too deep refuses the load with `ERR_SCHEMA_NESTING_EXCEEDED`, naming the schema.
  - A chain or ring of references no longer makes a schema fail to compile because of its length.
  - Named shapes extending each other in a cycle read alike whichever is read first.
  - The Rust kernel no longer aborts on a long chain of references.
* A running application takes less memory: no parsed YAML, no generated validator source and no comments are kept, and a response `schema` is compiled once per schema, not once per request.

  - A warm start of an application reaching a library with `migrations:` parses no YAML.
  - `ctx.validateSchema` compiles each schema object once; a route with a response `schema` serves about 40 times the requests per second.
  - Compiled validators keep no generated source: a cold start writes the cache and loads from the text it wrote.
  - The published JavaScript holds no comment and is ASCII, so Node keeps it at one byte per character; no source maps ship.
  - `buildControllerBundle` with `portable: true` cuts comments, escapes characters beyond ASCII and answers the license notices of the inlined code as `notices`.
  - A module that exports code builds in a directory reached through a symbolic link, instead of failing with `ERR_CONTROLLER_BUILD_FAILED`.
* `telo run` no longer fails on four manifests `telo check` accepted, boots a page of many elements in far less time, and points more failures at their line.

  - A declaration written inline in a kind's `base:`, in a list or nested, is created for each resource of the kind.
  - An inline declaration an `!if` or `!switch` chooses inside a template body is created, nested and list entries included.
  - At shutdown, what the template body or `base:` of an imported kind declares goes down after the resource holding it, not before.
  - `ctx.resolveContract` and `ctx.prepareDeclaration` follow a reference handed down through `base:`.
  - They also follow one an `!if` or `!switch` chose inside an imported library, each import by its own inputs.
  - `ctx.resolveContract` and `ctx.prepareDeclaration` read the application once, not again on every call.
  - A failure at an inline declaration in a list, at any depth or beside an `!if`, is reported with its file and line.
* Two processes staging one native file of a module at once no longer fail on Windows with `staging it failed: EPERM`: the copy already in place stands when it matches its pin.
### Security
* `TELO_EGRESS=public-only` judges the address each module and artifact fetch connects to, so a redirect or a name that resolves again to a private address is refused with no connection to it.

  - It refuses every non-public range, and a private address written as IPv4-mapped, NAT64 or IPv4-compatible IPv6.
  - Fetches under it connect directly, ignoring `HTTP_PROXY` and `HTTPS_PROXY`.
  - `telo publish` judges the repository of a `vcs:` revision the same way.

## 0.150.0 - 2026-12-26
### Added
* A named inline declaration is created under its own name, for `!ref` and `resources.<name>`; break: two of one name are `ERR_DUPLICATE_RESOURCE`, so rename or delete the inline name.
  - `ctx.declarationHandle(target)` answers one handle for a declaration and for the live instance created from it, and `Ref.Declaration` takes a `target` beside `name`
* A plain `retry:` around a send that may have gone out re-attempts only after a failure its kind marks `retryable`, and logs `telo.retry.withheld` when it stops with budget left.

  - A guard with a stable key that completed clears what ran inside it, so a retry around it repeats and replays the result

  - A definition marking `retryable: true` without a `repeated` hazard fails to register with `ERR_THROWS_RETRYABLE_INVALID`

  - The controller protocol defines `Attempt.Open` and `Attempt.Close` for a retry loop outside the process; no carrier speaks them yet
* Breaking: the Rust kernel refuses a resource that does not match its kind's schema as `ERR_MANIFEST_VALIDATION_FAILED`, listing every finding, before it creates anything, as the Node kernel does.

  - Match that code instead of `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`, or of a value type's code such as `ERR_URL_INVALID`, for a resource of the entry.
* `Kernel.reconcile()` replaces only the resources an edit reaches, in the application, its local libraries, kinds, controller sources and child applications.
  - `reconcile()` names what it rebuilt as `<Kind>/<name>` and asks for a restart only when the `Telo.Application` document changed or is affected.
  - A service no `targets:` entry starts any more stops on reload.
  - `Kernel.Reconciled` is emitted after every successful reload with `reinitialized` and `removed`.
  - A holder whose `x-telo-ref` `use` only dispatches receives a handle; a read beyond dispatch still works and logs `telo.ref.use_undeclared` at `debug`.
* `!native-path` resolves to what a `native:` entry ships for the running platform, whole directories included, and a program can bind a port supplied `0` itself.

  - `!native-path <name>[/<path>]` answers an absolute path on both kernels; nothing there is `ERR_NATIVE_FILE_UNAVAILABLE`.
  - `ctx.resolveNativeFile` answers a `native:` directory whole, staged again when it no longer matches its pin.
  - A `ports:` entry supplied `0` that no listen endpoint reads gets a free number the kernel does not hold.
  - `ERR_PORT_LISTENER_UNDECLARED` remains only for a socket the host or a parent application holds.
### Fixed
* A run holds every list to its whole schema, and the Rust kernel creates a resource whose slot values and `inputs:` maps each nest within 100 levels.

  - `contains` refuses an empty list that follows a list holding a match, which the Node kernel accepted.
  - A list shorter than a list-form `items` is still held to the keywords beside it, such as `contains`, on both kernels.
  - The Rust kernel no longer refuses such a nested resource as `ERR_SCHEMA_NESTING_EXCEEDED`; where it cannot tell which values those are, it answers `ERR_UNSUPPORTED_MANIFEST_FEATURE`.
  - The Rust kernel holds a host path a field declares through `allOf` to being absolute and to its `entry`, `mediaType` and `contains`.
  - A variable or secret whose defaults fill themselves again without end is refused saying it nests too deeply, not `Maximum call stack size exceeded`.
* An application reaching two versions of a library runs as if every reference named the version it loads, in both kernels.

  - A replaced version's unparsable file or malformed owner fields no longer refuse the run.
  - A scoped `Telo.Import` at an older version runs the newer one; two majors refuse the load at the member with `MODULE_VERSION_CONFLICT`.
  - `telo run --watch` reloads when a file of a replaced version changes.
  - The Rust kernel refuses a scoped `Telo.Import` whose source is missing at the member, as `telo check` reports it.

## 0.149.0 - 2026-12-23
### Added
* The Rust kernel resolves `!ref` as the Node kernel does.
  - A `!ref` resolves through the `x-telo-scope` members of the declarations enclosing it and through the exports of the import instance an alias reaches.
  - A `!ref` it cannot resolve yet, beneath a declaration whose scopes it cannot read or naming a scoped `Telo.Import`, is refused as `ERR_UNSUPPORTED_MANIFEST_FEATURE`.
### Fixed
* A route handler declared inline inside a templated kind's !for-each emit works when its kind builds its instance as a plain object, as the built-in Telo.Value does, instead of failing at startup with "Resource must have 'kind' property".

## 0.148.0 - 2026-12-21
### Added
* A kind is dispatched only through the role its `extends:` chain reaches; `capability:`, `Telo.Invocable` and `Telo.Runnable` are gone.

  - Breaking: write `extends: Telo.Operation` / `Telo.Task`; published modules in the old spelling load with CAPABILITY_REMOVED / ROLE_RENAMED warnings, except as the next line says.
  - Breaking: a module whose kind reaches a role only by `capability:` (KIND_ROLE_MISSING), or writes a body key its role does not dispatch, is refused; a migrated artifact names `telo upgrade`.
  - Breaking: only the role's entry point is ever called, and a controller lacking that method fails at creation with ERR_CONTROLLER_ENTRY_POINT_MISSING.
  - Breaking: `Telo.Sequence` has no `run()`; a bare `targets:` entry takes an executable or a service, and an operation there is invoked once with `{}`.
  - Breaking: non-empty arguments sent to a task are refused with ERR_REFERENCE_KIND_MISMATCH.
  - A load is refused with ERR_KIND_ROLE_MISSING, ERR_EXTENDS_NOT_DECLARABLE, ERR_TEMPLATE_DISPATCH_ROLE_MISMATCH or ERR_KIND_IMPLEMENTATION_MISSING.
  - Breaking: a slot admitting a task while declaring `passes`, `restInputs`, `inputType`, `outputType` or `outputTo` is refused at load under ERR_X_TELO_REF_INVALID_*.
  - Breaking: the Rust kernel refuses a role it does not host with ERR_ROLE_UNSUPPORTED, replacing ERR_CAPABILITY_UNSUPPORTED.
  - A zone requirement naming a role accepts the same entry kinds as `telo check`.
  - `Telo.Mount` is entered through `mount`: a template `mount:` target that is no mount is refused with ERR_REFERENCE_KIND_MISMATCH.
* `Telo.Component` is a new role for a drawn piece of interface: whatever holds it calls it, and it is refused as a step, boot target or route (REFERENCE_KIND_MISMATCH).

  - Breaking: a template body accepts targets by kind, so an operation or provider body naming a component is refused: name it only from a component's `invoke:` or the slot of its holder.
  - Breaking: a template's `targets:` refuses a `!ref` to a mount or a provider (REFERENCE_KIND_MISMATCH): list tasks, services or operations there.
* The kernel runs what the analyzer now accepts.
  - ctx.resolveContract, prepareDeclaration({ standIns }) and the Ref.Contract message are served to controllers.
  - x-telo-eval: runtime is decided per place: a runtime mark covers exactly its subtree, and ERR_RUNTIME_EVAL_WITHOUT_INVOKE is removed.
  - An inline invoke step runs from the root Application's targets:.
  - Request and input parts are read into their declared types by readPlainEncoded({ from }), with richer inbound issues.
  - CEL two-variable comprehensions and mergePatch evaluate.
### Fixed
* A forwarded shape resolves in the right scope and the kernel root no longer over-narrows a kind, so an app that passes telo check no longer fails at boot on either.

## 0.147.0 - 2026-12-20
### Added
* A `capability:` is no longer read as an `extends:` parent when a manifest runs.

  - A zone requirement naming a role accepts the same entry kinds as `telo check`.
* A step's or boot entry's timeout and retry policy accept !cel, and the Rust kernel refuses them on a boot entry.
  - A step's or boot entry's timeout and retry policy fields holding !cel are evaluated once, when the step's holder is created; an Application boot entry's at load.
  - The Rust kernel refuses retry: and timeout: on a boot entry with ERR_UNSUPPORTED_MANIFEST_FEATURE instead of running the entry once, unbounded.
### Fixed
* telo run waits for pending timers, targets: durations are read, and dotted keys are named by quoted paths.
  - A Telo.Application targets: entry's literal durations (timeout: 5s, retry delays) are read as durations instead of being refused with ERR_INVALID_VALUE.
  - An x-telo-eval property whose name holds a dot or a * is evaluated at that key alone, never at a nested key spelled the same.
  - telo run no longer ends with "ran out of work" while a step retry backoff, a step timeout: or a ctx.clock timer is pending, and work left armed past Kernel.Stopped keeps nothing alive.
  - The Rust kernel names a place under a key holding a dot or another reserved character by its quoted concrete path (tokens["font.body"]) in a load refusal.
  - A boot entry's own `timeout:` now cancels its target and fails the run with ERR_STEP_TIMEOUT, instead of waiting on the target past the deadline.
  - A load refused with `X_TELO_REF_INVALID_PASSES` names a dotted key quoted (`schema.properties["a.b"]`), and lists an `INVALID_REFERENCE_FORM` under such a key once.
* Two imported libraries sharing a metadata.name now each run their own kinds and instances at telo run; errors, spans, logs, events, the startup profile and meter scopes still show the name.

## 0.146.0 - 2026-12-16
### Fixed
* A read-only or missing cache root no longer fails telo module sbom or telo sbom: the layer is read from memory, and a failed write is the warning TELO_CACHE_WRITE_FAILED.

## 0.145.0 - 2026-12-13
### Added
* A child application's failure reaches its caller as data: `ctx.runtime.run(...)` answers `failure` beside `exitCode`, settled with it, holding the failure that ended the child (`code`, `message`, `details`, a `location` with the manifest's URL and 1-based `line` and `column`, and nested `diagnostics`), or `undefined` for a clean exit or a bare non-zero exit request. The child's stderr text is rendered from that same failure by the SDK's `formatRuntimeFailure(failure, display)`, its layout unchanged, and `runtimeFailureCause(failure)` gives its one-line cause: `[<code>] <first line>` of the first failure, with `(+N more)` for the rest. The controller protocol's `Runtime.Exited` gains the optional `failure`, within generation `telo-11`.
* A kind whose `x-telo-ref` `passes` names a location that is malformed, climbs above the kind, reaches nothing the kind's schema or `inputType` declares, or a member key a slot kind's closed `inputType` lacks is refused when it registers, as `ERR_X_TELO_REF_INVALID_PASSES`.
* A `reexport: true` import also brings what its contract's kinds reach through the named shapes they take: a reference slot inside a shape a kind's schema names counts as the kind's own (single-valued only when its whole path is), a kind brought for a slot brings the kinds its own slots declare, every `$ref` or `!ref` in a brought kind's schema, status, contract and template bodies brings that shape or instance, and an instance the contract exports comes with its kind, whether or not that kind is exported.
* An embedding host can pass `KernelOptions.clock`, a `VirtualClock` from `@telorun/sdk` — a `Clock` (`now()`, `monotonicNow()`, `schedule(ms, fire)`) that stands still between the moves it announces through `onMoved(listener)` — to choose where the kernel reads the time and arms its timers: `clock.now`, `ctx.now()` and metric point stamps follow it, and so do step `timeout:` and retry backoff, a `ctx.createCancellationSource()` deadline, the metric export and file sink flush intervals, the log pipeline's windows, `telo.dispatch.*` durations and the bounds on child processes. Log records and spans keep the host's real time. `ManualClock` moves only when advanced, for a host that steps an application's time, tests among them, and `timerCount()` answers how many of its timers are still armed; `HOST_CLOCK` is the host's real time. A kernel given a clock serves it to every child application it starts, and a grandchild in turn, so their `ctx.now()`, step `timeout:`s and timers follow the parent's advances. A controller reads the kernel's clock as `ctx.clock` and arms its timers there; an armed timer never holds the kernel. Breaking: `createCancellationSource(clock)` and `InvokeStepContext.clock` now require their clock and nothing falls back to host time — a call without one fails to type-check, and a controller bundled against an earlier SDK that calls it with none is refused with ERR_INVALID_VALUE: a controller passes `ctx.clock`, a host outside any kernel `HOST_CLOCK`.
* An embedding host serves isolation: process by passing KernelOptions.childCommand and calling runChildProcess when TELO_CHILD_LINK_ADDRESS is set.
* An oci:// ref naming a loopback registry (localhost, a name under .localhost, 127.0.0.0/8, [::1]) is read and published over plain HTTP; any other registry is still asked over HTTPS, and TELO_EGRESS=public-only still refuses a loopback one.
* ctx.runtime.run and ctx.runtime.check accept isolation: process, running the child or check in an OS process of its own via KernelOptions.childCommand; the default, none, stays in-process.
* ctx.runtime.run takes an explicit traceParent (a W3C carrier); omitted, the child continues the span current where run is called. A Telo.Service starting a child from run() passes the carrier of the context run() received, since its run has no ambient span. Runtime.Run carries it as a top-level optional traceParent member, and a kernel starting a child process always writes the one it resolved.
* Deploy contract generation 2: telo deploy build --contract 2 builds a source tree, reading each package where it is installed and fetching the ones its committed package-lock.json, npm-shrinkwrap.json or pnpm-lock.yaml fixes and nothing installed, by resolved URL and integrity, through TELO_SOURCE_MIRROR when it is set. Fetching runs no lifecycle script; an import no lockfile fixes, or a lockfile this telo cannot read, is an error at the module's manifest naming the file. A portable controller or browser bundle now names a dependency's file as package@version/path, so a hoisted install, a pnpm store and fetched packages build one archive digest.
* Diagnostics and runtime refusals name a kind as the manifest spells it, followed once by its owner's canonical name in parentheses where the two differ (`Eng.Query (AcmeStore.Query)`, `Self.Thing (Acme.Thing)`); a kind the file did not write — the kind a slot expects, an implementation, a zone — is spelled through the first import in `imports:` order that exports it, and canonically when none does. This replaces the `(resolved: …)` and `(resolved to …)` wordings, so a test pinning such a message text changes with it; `data.resource` keeps the kind as written.
* Every runtime resolves `localhost` and every name beneath it (`api.localhost`) to 127.0.0.1 and ::1 itself, never asking the operating system's resolver, as RFC 6761 prescribes: the Node runtime for every connection in its process — HTTP, `fetch`, TCP and database clients, WebSockets — and the Rust runtime for its registry, mirror and `sources:` downloads and its egress check. An app's `*.localhost` address now works server-side on every OS. Specified in `kernel/specs/localhost-names.md`, pinned by one vector set both kernels run.
* TELO_HOST_HEALTH_LISTEN accepts a host-less :<port>, which listens on every address family the machine has: IPv6 dual-stack, and IPv4 only where the machine refuses IPv6 sockets. <host>:<port> is unchanged, and the Rust kernel still refuses the value.
* The desktop host spec states that TELO_HOST_DESKTOP_STATE_DIR stands for the per-user application directory as a whole: the host files live in desktop-host/ beneath it and the default kernel state in state/.
* The kernel honours `reexport: true` on a library's import: the kinds and shapes it re-exports resolve under the library's alias with their owner's identity, and a name two marked imports both bring refuses the import as `ERR_EXPORT_KIND_DUPLICATE` / `ERR_EXPORT_RESOURCE_DUPLICATE`.
* When the dynamic linker cannot open a native file a controller was handed, the failure is ERR_NATIVE_FILE_UNAVAILABLE naming the module, the native: entry's platform and the library the linker reported missing, on glibc and musl alike: the file is the one the failing resource was handed, not one found in the linker's message.
### Fixed
* A client that ends its side of a connection to a port the host or the kernel holds now receives the server's answer, rather than a connection closed unanswered.
* A library re-exporting a kind of an import that declares no `exports.kinds` (`exports.kinds: [Alias.Kind]`) now runs, as `telo check` already accepted it, instead of failing with `ERR_INVALID_REEXPORT`: every kind such an import declares is reachable.
* A native library the Rust kernel built for a crate is no longer kept forever: each crate's last build is recorded in an index entry of `cargo/native/libraries/`, and a library no crate's last build names is reclaimed once unused for 24 hours (a running kernel renews its use every hour), as the Node kernel does.
* Running Telo from a source checkout no longer reuses an analysis verdict or a parsed manifest after Telo's own code is edited: the caches under `.telo/cache` are now also keyed by the code of the linked Telo packages, not only by their versions, which a checkout never changes.
* Several telo processes now fill one .telo/cache with no lock, so a killed process no longer stalls the next start; a cache from an earlier version is not read — run telo install again to warm one.
* Several telo processes or containers sharing one cache no longer collide on a temporary file while writing a bundled controller or a generated package beside it.
* The controllers of the kinds an application uses are loaded up to four at a time as their definitions register, instead of one by one as startup reaches each resource, and telo deploy prepares controllers four at a time.
* The manifest cache writes every directory or file name it takes from a ref — the host, each repository or URL path segment, a tag, a URL's file name — the same way on every operating system: a byte outside `a-z 0-9 - . _` becomes `%XX`, a trailing dot `%2E`, an empty segment `%`, a leading dot, a digest-folder spelling or a Windows device name has its first character escaped, and a name longer than 128 bytes is shortened with a hash. A registry with a port (`localhost:5000`), an IPv6 host or an uppercase tag can now be cached on Windows, and a cache filled on one OS is read on another; such modules are fetched again once into their new place.
* The Rust kernel reads and writes the shared `.telo/cache` in the layout the Node kernel uses, with no lock: a tag is reached through its `manifests/index/` entry and its copy filed under the OCI manifest digest, a module's layers are one tree per set at `<module dir>/.trees/<name>`, staged files are fetched under a temporary name and renamed into place, and a `pkg:cargo` library is loaded from `cargo/native/libraries/sha256-<hex>/`. A cache warmed by `telo install` of either kernel now boots the other offline.
* The Rust kernel resolves a kind an imported library re-exports — an `exports.kinds` entry `<Alias>.<Kind>`, or one a `reexport: true` import brings — to its owner's definition, where it refused it as undeclared; a re-export naming nothing is `ERR_INVALID_REEXPORT`, and an instance or shape a marked import brings is refused as `ERR_UNSUPPORTED_MANIFEST_FEATURE`, as a written resource re-export is.
* The shared cache no longer changes an entry another process may be using. A stored layer that fails its integrity check is left in place with a warning naming it, and the run uses a verified copy of its own; a superseded controller or browser build is reclaimed only after no index names it and it has gone unused for 24 hours (a running kernel renews its use every hour), instead of being deleted at once or after ten minutes; a published bundle is imported from a linked entry under `<cache root>/linked/` holding it with the packages it imports, rather than having them written into a module's layer tree or a build, and libraries that import each other are now each loaded once and run as one module scope instead of a second copy with a warning; and a napi controller is loaded from `cargo/napi/libraries/sha256-<digest of its bytes>/`, so a rebuilt crate loads its new library instead of the old one, while a library no crate's last build names is reclaimed once unused for 24 hours.
* Under Bun, a run that listens for per-resource timing events — telo run --startup-profile, --debug, --inspect, or a test asserting on the event stream — no longer blocks the whole process for tens to hundreds of milliseconds at every resource creation and initialization, which stalled every other application sharing that process.

## 0.144.0 - 2026-12-07
### Added
* A child application started through the runtime seam reports its ports to its parent: every port it declares, by name, as soon as its load succeeds and before its targets run. A declared port it left unresolved reads `null`. `Kernel.portsByName()` returns that map for a kernel, and the entries of `getResolvedPorts()` are now the SDK's `ResolvedPort` plus `name`.
* A controller can have a document its own users stored — an alert rule, a saved query — judged and evaluated as a declaration of its module without creating a resource: `ctx.prepareDeclaration(text, { references })` reads one YAML document, fills each reference slot from a pointer into the controller's own declaration, checks it as `telo check` checks a declaration written there (its CEL reading only its kind's bindings and `clock`, any tag but `!cel`, `!interpolate` and `!literal` refused as `PREPARED_TAG_UNSUPPORTED`, a written loader stamp, `metadata.xTeloJudged` included, as `METADATA_RESERVED_FIELD`), and answers its diagnostics and, when none is an error, a handle the controller expands per call and releases (protocol messages `Declaration.Prepare` / `Declaration.Release`). A declaration judged in a library now joins the co-referrer and co-declared groups of that library's own declarations.
* A controller reads the JSON Schema a place in its own declaration synthesizes through `ctx.resolveSynthesizedSchema(pointer)` (controller protocol message `Schema.Synthesized`), computed by the reader `telo check` types with.
* A declaration of a Telo.Type kind whose schema root carries x-telo-synthesized-schema registers the shape the root computes under <module>.<name>, <name> and telo:<module>/<name> when it is created, as a Telo.JsonSchema registers its schema, so ctx.lookupSchema answers it and a contract naming it validates against it; such a kind needs no controller.
* A desktop app can say what it shows while it starts: the Telo.DesktopHost need takes a splashScreen parameter — false, a drawn screen ({ image, text, background, size }, image a PNG !module-path or { light, dark } of two, background #rrggbb or { light, dark }) or a page of the module ({ page, size }, page a directory holding index.html) — checked by telo check and at load: a page beside a drawn screen's key is NEED_PARAMETERS_INVALID at that key, and a missing file MODULE_PATH_NOT_FOUND. A Telo.HostPath may say what its directory holds, x-telo-type: { name: Telo.HostPath, contains: [index.html] }: a !module-path directory missing an entry, at a resource field, a need parameter at any depth or an import's input, is HOST_PATH_CHILD_MISSING, and an existing path that is a file or lacks an entry is refused when the resource is created (ERR_HOST_PATH_CHILD_MISSING). A manifest writing either needs a telo of this release.
* A held `udp` socket's datagram API keeps the same promises in every SDK. `send(data, peer)` resolves once the datagram is taken and rejects only for what is refused before the socket: after the release, a `peer` that is not numeric (a name such as `localhost:53` is refused, never resolved; an IPv6 address is written in brackets, `[::1]:53`) or a datagram over 65535 bytes. A datagram the socket itself refuses to send is dropped rather than rejected, and logged once per claim for each OS error code as `telo.listener.send_refused` (`server.socket.supplied_by`, `error.type`, `network.peer.address`, `network.peer.port`). The SDK exports the grammar and bound as `PEER_PATTERN`, `readPeer` and `MAX_DATAGRAM_BYTES`, and `listenerClaimAnswerForm` refuses a `Listener.Claim` answer in the other transport's form. In the controller protocol, `peer` on `Channel.Data` and `Listener.Accept` gains that numeric pattern, a `datagram` chunk is at most 65535 bytes, a datagram channel's first credit is at least 65535, and the inbound channel closes with an error when the held socket fails.
* A host rebuilding its kernel (telo run --watch) can share an AssignedPortCarry through KernelOptions.carriedPorts, so a port supplied 0 keeps its socket and number across generations. With an input resolver, a root port whose value is its default: and is in use reaches the resolver as a refused input (port N is in use), and an unanswered one keeps the default.
* A metrics signal with no SDK: a root Application's metrics.sinks lists Telo.MetricSink sinks (Telo.LogMetricSink built in), each collected at its own interval as cumulative totals or deltas from the kernel's in-process aggregation (sums, last values, explicit and base-2 exponential histograms). Every application records telo.dispatch.duration and telo.dispatch.active per resource and outcome, telo.sink.dropped and the OpenTelemetry process metrics; a controller records its own counters, histograms, gauges and observable instruments through ctx.meter, whose types @telorun/sdk exports with the batch shapes a metric sink receives. metrics.views rename, filter, re-aggregate or drop streams and bound their series (2000 by default, the rest in one otel.metric.overflow series); a measurement inside a traced span carries it as an exemplar. A view the kernel cannot apply is refused at load (ERR_METRIC_VIEW_INVALID), and an instrument reusing a name with another kind or unit, or under the reserved telo. prefix, is ERR_METRIC_INSTRUMENT_CONFLICT. Nothing is recorded while no metric sink is listed.
* A name exported twice by one `exports.kinds` or `exports.resources` list is refused: `telo check` reports `EXPORT_KIND_DUPLICATE` / `EXPORT_RESOURCE_DUPLICATE` at the later entry, naming both, and both kernels refuse the import with `ERR_EXPORT_KIND_DUPLICATE` / `ERR_EXPORT_RESOURCE_DUPLICATE`, even when the two entries lead to one owner. A kind and a shape may still share a name. A library that exported one name twice no longer loads; remove one of the two entries.
* A port supplied `0` — its `default:`, its environment variable or argument, or an `App.Instance` `ports:` value — asks for any free port: the kernel resolving it binds a socket on `127.0.0.1` with a number the OS assigns, holds it while the application runs and serves it to the server configured with that number, so two copies of one application never collide and `ports.<name>` is never `0`. The port is announced on `Kernel.PortsResolved` with `address: 127.0.0.1` and `suppliedBy: kernel`. A child application handed a number its parent holds serves the parent's socket; one handed `0` is assigned its own. A connection no server claimed by the end of startup is closed. The OS refusing is `ERR_PORT_ASSIGNMENT_FAILED`, naming the port's key, its environment variable and the reason. `telo check` and the kernel now accept 0–65535 where a port is supplied (was 1–65535). `ctx.claimListener`'s claim and the protocol's `Listener.Claim` answer say who holds the socket (`suppliedBy`: `host` or `kernel`). Breaking for log consumers: the unclaimed-socket warning's event is renamed from `telo.host_listener.unclaimed` to `telo.listener.unclaimed`, carrying `server.socket.supplied_by`.
* A reference slot may declare `restInputs: data` on `x-telo-ref`: the target inputs its holder does not pass and its `inputs:` map does not fill arrive per call as data the holder judges itself, so a required one is no `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`. Each such input must be serializable — one holding a live value is `SCHEMA_NOT_SERIALIZABLE` at the slot and `ERR_SCHEMA_NOT_SERIALIZABLE` when the holder is created — and any other value is `X_TELO_REF_INVALID_REST_INPUTS` at the kind, `ERR_X_TELO_REF_INVALID_REST_INPUTS` at registration.
* A reference slot's holder may hand its target only the members that target declares: every member a slot's `x-telo-ref` `inputType` names, and the member a sibling's `outputTo` fills, must be declared by the target's resolved input contract, whether it is closed, open or absent — `CONTRACT_SLOT_INPUTS_UNDECLARED` at the slot, refused at load too. So a slot may accept any kind (`Telo.Executable`) and still have every flow checked at the declaration. Breaking: `X_TELO_REF_INVALID_OUTPUT_TO` no longer reads a target kind's input contract — it refuses only a value that is not `{ slot, member }` and a pointer naming no sibling reference slot, now also in an imported library (at the `imports:` entry) and when the kernel registers the kind (`ERR_X_TELO_REF_INVALID_OUTPUT_TO`); an `inputType` member a closed contract lacks moves from `CONTRACT_INPUTS_MISMATCH` to the new code, and one sent to an open contract that does not declare it is now refused.
* A root `ports:` entry no listen endpoint reaches — no `Telo.ListenAddress` port reads it directly, through a library input fed from `ports.*`, or as a child application's port — is the warning `PORT_LISTENER_UNDECLARED`. The kernel refuses each such entry whose socket is held (supplied `0`, or held by the host or an ancestor application) at load, before any controller runs, as `ERR_PORT_LISTENER_UNDECLARED`, naming the entry, its env var and the fix; a port supplied as a concrete number boots as before. An application with `!if` / `!switch` choices gets no mark yet.
* A stored document handed to `ctx.prepareDeclaration` may declare inline what its kind only reads — a rule group its rules, at a reference slot whose every `use` is `dependency` or `schema`, at any depth — and is then judged with them as one unit, its own rules over them included, each finding at the pointer where it is written; the handle's `manifest` holds each one in place, prepared by its own kind and never created, and `expandValue` evaluates a field inside one. An inline declaration at a slot that dispatches is refused as `INVALID_REFERENCE`.
* A templated kind derives its observed state from its body with `observed:` beside `status:`: a `!cel`, or a map of leaves, over `self` and `resources.<entry>` (the body's own entries alone), re-evaluated each time an entry it reads reports, publishing nothing until every entry it reads has (every member of a family; a family whose loop yields nothing reads as an empty map at once), held until the instance starts (a provider template's until `init()` returns, an invocable template's until its first invocation), and checked against `status:` statically (`CEL_TYPE_ERROR`) and at run (`ERR_OBSERVED_STATE_INVALID`, failing the publication of the entry that set it off). A computed integer is published as the integer `status:` declares. An invocable template dispatches its `invoke:` entry, and the invocable branch of `provide:`, through the kernel's invoke path, so the entry is traced and may report from the call. A status read there of an entry the kind's dispatch never starts is `OBSERVED_STATE_NEVER_RUN`. Breaking: a templated kind declaring `status:`, its own or through `extends`, with no `observed:` is now refused (`OBSERVED_STATE_UNREPORTED`, `ERR_OBSERVED_STATE_UNREPORTED` when the definition registers), as is `observed:` with no `status:` along `extends` (`OBSERVED_STATE_UNDECLARED` / `ERR_OBSERVED_STATE_UNDECLARED`); `observed:` on a kind with a controller or no body is a schema violation.
* A `udp` port supplied `0` is now held and served like a `tcp` one: the kernel hands the datagrams arriving on its socket to the server configured with that number, which answers from the same socket, so a datagram server never collides with another copy of itself. A controller claims it with `ctx.claimDatagramListener(port, receive)`, receiving each datagram as a `HandedDatagram` (`peer`, `data`) and sending with the `ClaimedDatagramListener`'s `send(data, peer)`; `null` means no socket is held and the server binds as usual. A child application handed a `udp` number its parent holds serves the parent's socket. An embedding host lists a `udp` socket in `HostListeners` with `transport: udp` and a `send`, and hands each datagram it receives to `listeners.admitDatagram(port, { data, peer })`. Datagrams arriving before a claim are kept up to 256 KiB and dropped beyond it; a socket no server claimed by the end of startup drops its datagrams and is logged once as `telo.listener.unclaimed`. The controller protocol's `Listener.Claim` gains a datagram form: `transport: udp` on the claim, whose answer names two channels of the new purpose `datagram`, each `Channel.Data` on them one whole datagram carrying its `peer`.
* An `x-telo-ref` `outputTo` may name the part of the source's output it hands over with `from`, a JSON Pointer into that output (`from: /items`); `telo check` holds the value there to the target's member, refuses a pointer the output does not declare or may lack where the member is required, and refuses a `from` that is no JSON Pointer at the kind, as the kernel does at registration. A text's placeholder now takes a value typed as a union, `enum` or `const` of strings and numbers — in `x-telo-text-values`, `x-telo-text-values-from` and a throws code's `displayMessage` over its `data` — so `anyOf: [{ type: number }, { enum: [NaN, +Inf, -Inf] }]` fills one; a plural selection still selects over numbers only.
* Bind checks on a `Telo.ListenAddress` endpoint whose port reads a root `ports:` entry, directly or through a library input an import feeds from `ports.*`: `PORT_LOOPBACK_BIND` for a loopback address written on a `network` port, `PORT_LOCAL_BIND_EXPOSED` for a non-loopback address (written, a variable's `default:`, or the unset default `0.0.0.0`) on a `local` port; a value from the environment is never judged. The kernel refuses the same at load as `ERR_PORT_LOOPBACK_BIND` / `ERR_PORT_LOCAL_BIND_EXPOSED`. A port on a TLS endpoint carrying the clear protocol, or the reverse, is `CEL_TYPE_ARGUMENT_MISMATCH` at the port. An Application's imports may now read `ports` in their `variables:` / `secrets:`.
* `ctx.invoke` takes `holderInputs`, the arguments a reference slot's holder passes its target itself, merged with the author's inputs before the dispatch; a member both write is refused as `ERR_INPUT_INVALID`. A kind whose `x-telo-text-values-from` names a binding no covering `x-telo-context` region declares is refused at registration (`ERR_TEXT_VALUES_INVALID`).
* `ctx.meter` now creates instruments under the scope of the module that declares the resource, not the one declaring its kind, so two libraries declaring an instrument of one name export two streams; the new `ctx.controllerMeter` creates them under the module declaring the kind, for what a controller records about itself. Breaking for a controller that relied on `ctx.meter` reporting under its kind's module.
* ctx.readPlainEncoded reads a named shape the schema references ($ref: "telo://<Alias>/<Shape>") in the resource's module scope, decoding the instance types beneath it, and ctx.lookupSchema accepts such a reference. plainSchemaWithShapes answers a schema's plain encoding together with every named shape it reaches, each as a document of its own, so a validator outside Telo can register them.
* ctx.readPlainEncoded takes { validated: false } from a caller whose own validator refused the value: the value is validated whatever its schema holds, and every union in the refusal is judged as telo check judges it.
* Each `Kernel.PortsResolved` entry carries `transport` (`tcp` | `udp`) and `exposure` (`network` | `local`), and its `protocol` is the port's application protocol (`http`, `dns`) rather than its transport — breaking for a host that read `protocol` as the transport. Port values are resolved from the application contract's port entries.
* Every capability role of the built-in vocabulary states when a resource of it reports observed state, as `observedState` (printed by `telo builtins`): `dispatch` for `Telo.Service`, `Telo.Runnable` and `Telo.Invocable`, `init` for `Telo.Provider`, `none` for `Telo.Mount`, `Telo.Sink`, `Telo.Type`, `Telo.Callable` and `Telo.Template`. An Invocable now reports observed state from `invoke()`: every resource starts before the kernel first dispatches it through the invoke path and completes when such a dispatch returns, so its status is readable after the call. `ERR_OBSERVED_STATE_BEFORE_START` and the three `ERR_OBSERVED_STATE_UNAVAILABLE` messages are reworded to say a resource is started or invoked (nothing has dispatched it yet / dispatched but not reported yet / returned from a run or an invocation without reporting), and a kind declaring no `status:` is refused with `ERR_OBSERVED_STATE_UNDECLARED` whenever it reports. Breaking: `status:` on a kind whose role is never dispatched — a `Telo.Mount`, `Telo.Sink`, `Telo.Type` or `Telo.Callable` kind, its own or inherited — is now refused as `OBSERVED_STATE_UNREPORTED` (`ERR_OBSERVED_STATE_UNREPORTED` when the definition registers, a dependency's included), and `CALLABLE_DEFINITION_INVALID` no longer reports a callable's `status:`, which this refusal reports in its place.
* `Telo.Target`, a built-in service naming what to start, in order, in the application's `targets:` grammar, so a library exports one target an application boots its whole stack with. An instance now starts at most once per run: a boot entry reaching one an earlier entry started continues without starting it again, and `telo check` warns `TARGET_DUPLICATE` at the second entry, naming the first (not where both pass through a target of a `lifecycle: shared` library). What a target on a boot path starts counts as started for `OBSERVED_STATE_NEVER_RUN`, across imports. The Rust kernel refuses the kind.
* `Telo.Url` holds any URL: its text follows the WHATWG URL Standard and is kept exactly as read — `string(url)` returns it — while its members are derived from it, now including `fragment` (unescaped) and a `query` that maps each key to the list of its values in the order read. A value type may declare `functions`, CEL methods every runtime registers from the entry alone, and `Telo.Url` declares `resolve(string)`, which resolves a link against the URL as a browser does and answers null when the reference names no URL. Breaking: an object-form query writes each value as a list (`query: { sslmode: [require] }`), `url.query.k` reads a list, a port may be `0`, a scheme's default port is no member, and a URL value's text is what was written rather than a canonical form. The SDK exports `readUrlText`, `writeUrlText`, `composeUrl`, `resolveUrl` and `isUrlValue`; `CelEnvironment.typeExpression` reads a type expression against an environment's registered types.
* The kernel navigates a template body's indexed forward (`self.labels[src.key]`, `self.titles[n.index]`) off the loop binding the expression was closed over, handing the entry the member — references included — that `telo check` judged, and nothing where it is absent.
* The kernel refuses a name a kind holds to a computed schema (x-telo-property-name-of) that the schema does not declare as ERR_PROPERTY_NAME_UNDECLARED when it creates the resource, and a malformed x-telo-synthesized-schema or x-telo-property-name-of as ERR_SYNTHESIZED_SCHEMA_INVALID / ERR_PROPERTY_NAME_OF_INVALID when a kind or a Telo.JsonSchema is registered; an output contract typed by x-telo-value-schema-from from a synthesizing node is validated against the synthesized schema.
* The kernel refuses `x-telo-serializable: multipart/form-data` slots when it creates a resource, as `telo check` does: `ERR_SCHEMA_NOT_SERIALIZABLE` for a shape holding a live value anywhere but a top-level byte stream or a top-level list of them, read through the same walk.
* The napi controller loader starts a Rust controller's `run`, handing it the resource context `create` received, so a `Telo.Service` built on the Rust SDK runs under the Node kernel and serves the sockets the kernel holds for its ports.
* The Rust kernel refuses an application's `metrics:` block with `ERR_UNSUPPORTED_MANIFEST_FEATURE`, as it refuses `tracing:`, rather than run with every metric it asked for silently absent.
* Under telo run --watch, every open page of an application reloads by itself after each edit. Each kernel the watch session builds carries an opaque watchGeneration (ctx.watchGeneration, inherited by child applications); an Http.Server under one answers /_telo/live-reload/events and /_telo/live-reload/client.js at its root and appends a script tag to the HTML a document navigation gets (see docs/live-reload.md), and ui-react cancels the page's telo:live-reload event and revalidates its documents in place, so mounted state and unsaved input survive. It also reopens its event stream when the browser gave up on it. Nothing changes outside a watch run.
* Zone enlistment: a kind declaring `x-telo-zone-enlists` at its schema root — one self-relative pointer or an ordered list, starting at one of its reference properties, followed transitively — makes a zone keyed on its instance also keyed on every resource the pointers reach, so a module generic over a store keys its zone on the store and a statement on the store's connection still joins it. `x-telo-requires-zone` may name only `attributes` in place of a `zone`, met by any zone keyed on its target that declares them. Breaking for controllers: a zone entry carries `keys`, the ordered handles it is keyed on, in place of `key` (controller protocol generation `telo-11`). A malformed enlistment, or a requirement naming neither `zone` nor `attributes`, is `ZONE_ANNOTATION_INVALID` at check and refused at registration as `ERR_ZONE_ANNOTATION_INVALID`, a dependency's kind included.
### Fixed
* A kind whose schema references a named shape of a library its own library imports, varying under that library's inputs, is validated at creation against the shape as that import binds them; before, the binding was ignored and a value fitting it could be refused at boot.
* A process importing one library twice under different inputs validates each resource against the named shape its own import selects, where it validated every import's resources against whichever import registered the shape first, including across runs reading the validator cache.
* A reference is resolved where it was written, across modules: an execution zone's key pointer crossing `!ref <Alias>.<name>` now correlates on what that module names (a mismatched transaction is refused before the app runs, and two isolated imports of one library are two targets), and a template body forwarding a reference read off another module's declaration hands its entry the instance that module meant.
* A resource instance a template body forwards with a bare `self.<path>` keeps its identity when the receiving resource's fields are evaluated at creation, also for an instance its controller created as a plain object (a `Telo.Value`). It was copied, so a reader of the declaration behind it found nothing: a derived `Telo.Type` declaration whose source was forwarded that way stood for an empty shape at boot.
* A shape a library re-exports through `exports.resources` now resolves to the module that declares it: `!ref <Alias>.<Shape>` and `telo://<Alias>/<Shape>`, with or without a JSON Pointer and through any number of re-exporting hops, check and run as they do against the owner, where they failed because no shape of the re-exporter's name existed.
* A stored document prepared through ctx.prepareDeclaration has each call's plain-encoded inputs read against the target its reference resolves to — a target a mapping fills is the declaration the caller's own reference reaches — so a duration written as text reaches the target as a duration, and text its contract cannot read is reported at its place. A target that resolves to nothing after a clean judgement fails the preparation instead of leaving its inputs unread.
* A templated instance declared inside an imported library whose body reads past a reference — a repeat's `in:` (`self.api.ruler.sources`) or a choice — now reads the declaration the reference names in that library, and for one of its `resources:` inputs the declaration its importer supplied, so it is no longer refused as `REPEAT_COMPUTED` / `BRANCH_UNDECIDABLE` at the import by `telo check` and at boot. An input supplied from another library is left to the run.
* A templated kind declared as a `with:` scope member can prepare a stored document through `ctx.prepareDeclaration` from its body: the body entry's declaration of record is found beneath the scope member, where before the call failed with ERR_FATAL "its declaration is not one the load's analysis holds".
* At teardown every metric sink receives and flushes its last interval before any resource is unwound, so a sink writing into a store no longer fails against a connection already closed; ctx.controllerMeter's scope is the module whose registered definition declares the kind, ERR_FATAL when none does, never a guess from the kind's spelling.
* In a templated kind's body, an inline declaration held by another inline declaration inside an emitted item — an option source inside a choice field a `!for-each` emits — is now extracted per element like the one holding it. Before, it reached its controller as a raw declaration and the resource failed at boot ("must be a `!ref` …"), though `telo check` passed.
* In a templated kind's body, an expression an emitted item holds at a delegated field (`x-telo-eval: { mode: delegated }`) now reads the bindings of the loops around it, as the documentation promised: `telo check` types `src.key`, `src.index` and `src.value.<member>` there, and at creation each read is written into the expression handed to the evaluator as that element's literal. Reading a binding whole, or a resource or reference its value holds, is `CEL_UNKNOWN_IDENTIFIER` / `ERR_CEL_UNKNOWN_IDENTIFIER`; before, every read of the binding was refused as an unknown identifier.
* Metric points and exemplars are stamped on the kernel clock, the one `clock.now` reads, so an instant query at `clock.now` sees a point just exported; under `TELO_HOST_CLOCK_START` metric points shift with the clock, and a clock set before 1970 is refused while metrics are on.

## 0.143.0 - 2026-12-05
### Added
* A host can learn when an application has finished starting without the application declaring a route: set TELO_HOST_HEALTH_LISTEN=<host>:<port> and the root kernel answers GET /readyz there, 503 while it starts and while it stops and 200 once its boot targets have run, so an application with no port is ready too. An invalid value is ERR_HEALTH_LISTEN_INVALID and an address that cannot be bound ERR_HEALTH_LISTEN_UNAVAILABLE; the value is hidden from controllers, a child application never listens, and the Rust kernel refuses it.
* A remote entry (oci:// or http(s)://) now has a cache root of its own, the per-user remote directory ($XDG_CACHE_HOME/telo/remote, else ~/.cache/telo/remote; ~/Library/Caches/telo/remote on macOS, %LOCALAPPDATA%\telo\remote on Windows), shared by every remote entry and holding the controllers' npm tree too, unless TELO_CACHE_DIR names one. An oci:// entry's own manifest is kept with its closure, so a warmed ref starts with its registry unreachable, a digest or a pin never being re-resolved and a version being read from the cache first, and a copy already holding the bytes is no longer rewritten, so a warmed read-only cache is read and never written. TELO_NPM_CACHE_DIR is removed: the remote cache root holds what it named. The Rust kernel has no remote entry and is unchanged.
* A template body's `self` now holds the `default:` values of the kind's schema at every position resource validation fills one: beneath `properties` and both forms of `items` (a tuple position's own default included), `additionalItems`, `additionalProperties`, `patternProperties`, a `dependencies` schema whose key is present, and `then` or `else` as the schema's `if` decides on the instance — through `$ref` and `allOf`, never inside `anyOf`, `oneOf`, `not`, `contains` or `propertyNames` — and beneath a default it has just filled. An `if` reading a value the body still holds as an expression fills neither branch. A `Telo.Duration` or `Telo.Url` default at any of those positions is filled decoded before a resource is validated, rather than refused as text. A body that read such a field as absent now reads its default.
* prepareControllers makes a tree's bundled controllers loadable on a named platform without importing any, and a controller or browser build can be portable: the same bytes from any checkout and working directory, with no build path in its text.
* Registry and source mirrors, in both kernels: TELO_OCI_MIRRORS is a whitespace-separated list of <registry>=<mirror>,<mirror>[,direct] that sends every oci:// read to mirrors, the next one asked after a 404 or 410 only and nothing but the mirrors without direct, and TELO_SOURCE_MIRROR is the base URL every sources: download is asked of instead of its upstream. Pins and identities are unchanged, a failure names the mirror, a mirror's credentials are read under its own host, both settings come from the environment the process started with and never from an env file, and a malformed one refuses the load with ERR_OCI_MIRRORS_INVALID or ERR_SOURCE_MIRROR_INVALID. Publishing ignores the mirrors. A registry asking for basic authentication is now answered with its Docker credentials by the Node kernel, and the Rust kernel refuses a manifest layer, or a manifest asked by digest, whose bytes are not the digest's.
### Fixed
* A cache root that exists and cannot be written (a read-only mount, another user's directory) is read as it is: no write is attempted and one INFO record says so, where each cache warned. A child application started by App.Instance or a test no longer writes to the cache when its parent was started with --no-cache-write. An analyze-only load writes the compiled CEL expressions of the entry and its libraries, so a tree installed once starts read-only without emitting them.
* A load refused for an imported library's need problem now keeps the place the library writes it (file, path and resource) on the failure's diagnostic, so the run points where `telo check` does.
* Load-time CEL emitted into the cache is imported from the text the cache verified rather than by its file's URL, so a cache directory whose path holds `~`, `%`, `#` or a space — a Windows 8.3 short path such as `RUNNER~1` — loads under a module loader that reads a file URL without decoding it, as Vitest's does. A stack names the stored file as before.
### Security
* Listing the tags of a registry sends the registry's credentials to that registry alone: a further page is asked of the registry itself, whatever host its Link header names. Before, a registry could name another host and it was sent the credentials.

## 0.142.0 - 2026-11-29
### Added
* A delegated field reads `variables` by name only, and each read is written into the expression as exactly the value its literal path reaches (`variables.config.limit` ships that member alone, `has(variables.x)` ships none); `variables` as a whole or with a computed first key is refused (`CEL_UNKNOWN_IDENTIFIER`), and an unspellable value (a `Telo.Url`) is refused only where a path reaches, ends above or goes beneath it, so the variables beside it stay readable. `telo check` and the kernel judge the same reads.
* A delegated field (`x-telo-eval: { mode: delegated, environment }`) is judged and prepared when its resource is created, a dependency's included: a root the evaluator does not hold, a function it does not supply, a module call or an unregistered environment is refused (`ERR_CEL_UNKNOWN_IDENTIFIER`, `ERR_FUNCTION_CALL_UNBOUND`, `ERR_EVAL_ENVIRONMENT_INVALID`), and the controller receives `{ expression, location, chain? }` / `{ value }` / `{ map }` / `{ list }` — the canonical expression with the module's `variables` written in, never folded, never evaluated, with where it was written (`{ module, file, line, column }`, the same on every host); nothing but `variables` is written in, so no secret or resource reading can reach it. A `Telo.CelEnvironment` document is registered by the analysis and never created; the Rust kernel refuses it. A `!path` outside an accessor field is `ERR_PATH_OUTSIDE_ACCESSOR`. **Breaking:** a `!cel` or `!interpolate` at an accessor field is `ERR_ACCESSOR_NOT_PLAIN_CHAIN` (write `!path`), and `x-telo-eval: accessor-template` is refused when its kind registers.
* ctx.resolveBuiltinBrowserEntry(specifier) hands a controller a browser entry the running telo release itself ships, in the shape of resolveBrowserEntry: the built file, its siblings, a content digest, the entry's abi and exports. An unknown specifier is refused naming the ones the release ships. The Node kernel serves it from the file its distribution carries, or builds it from the sources into <cache root>/browser-src/ in a checkout; the Rust kernel serves no browser code.
* The Application's `timeZone:` is resolved at load, `UTC` without it; a value that names no time zone refuses the run with `ERR_TIME_ZONE_UNKNOWN`, naming the key, the value and the variable it was read from. A controller resolves a viewer's zone with `ctx.resolveTimeZone(candidates)`: the first candidate naming a zone, else the Application's zone. A candidate naming none is skipped and logged as `telo.time_zone.candidate_rejected` (`time_zone.source`, `time_zone.candidate`), at `warn` when the application supplied it and `debug` when the client did. The Rust kernel refuses `timeZone:` with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.
* The kernel has a clock of its own: `TELO_HOST_CLOCK_START=<RFC 3339 instant>` starts it at that instant when the root kernel loads, and it then advances at the real rate (`ERR_CLOCK_START_INVALID` for a value that is no instant). Like the other host values it is hidden from controllers and stripped from a started child, and every child application reads its parent's clock unless the environment handed to it names a start of its own (`KernelOptions.clockOffsetMs`). Every expansion reads one instant of it, bound as `clock.now` and read by the deprecated `now()` family alike, a function body included; controllers read it as `ctx.now()`, and `ctx.createCancellationSource().cancelAt(at)` takes an instant on it. Logs and spans keep the host's real time. The Rust kernel refuses a set `TELO_HOST_CLOCK_START` with `ERR_HOST_VALUE_UNSUPPORTED`.
### Fixed
* Two kernels starting the same application in one process no longer lose the analysis stamp to each other's temporary file, which logged an analysis stamp write failure and re-analysed the application on the next start.
* Writing the `layers:` index into a manifest no longer adds an empty document between its documents. `serializeManifestDocs` is exported: a manifest's parsed documents as text, each separated by the one `---` it was parsed with.

## 0.141.0 - 2026-11-27
### Added
* A load is refused with `ERR_SCHEMA_NESTING_EXCEEDED` where a value nests deeper than 100 levels, counted as `telo check` counts it: an application whose `telo check` reports `SCHEMA_NESTING_EXCEEDED`, an import loading a library with a reference slot value too deep, an import supplied a value too deep, and a resource too deep when it is created, each naming `<Kind>/<name>` and the place. A contract value too deep is refused as `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` saying so. Before, the run stopped with an uncoded stack overflow or `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` quoting "Maximum call stack size exceeded"; an application default that could not be validated was refused as `ERR_MANIFEST_VALIDATION_FAILED`.
* A new Telo format, `path-template`, checks a path template where a field declares it: an app-relative path, or an `http`, `https` or `mailto` address, whose `{name}` variables are whole path segments, each named once, none in an absolute URL's authority, query or fragment. `telo check` and the kernel at creation refuse a value with the path-template reader's own reason and offset, as in `/path must be a path-template: '{id}' appears twice — each variable names one segment at offset 8 of "/x/{id}/{id}"`.
* A !ref at a contract's inputType / outputType or a callable's params[].schema / returns.schema naming a resource that is not a Telo.JsonSchema shape is refused at load as ERR_REFERENCE_KIND_MISMATCH, as telo check reports it. A variables: or secrets: entry of an Application or a library written with $ref — to a named shape, the library's own included, or into the entry's own $defs — is validated and bound as the shape it names, so an integer behind it is an int. A base: mapping reads self as the declared view (a declared integer an int, a declared number a double).
* A schema whose references come back to the node they left without descending into the value — a named shape with `anyOf: [{ $ref: <itself> }, …]`, two shapes naming each other through `oneOf`, a kind's `schema: { anyOf: [{ $ref: "#" }] }`, an Application's or library's `variables:` / `secrets:` entry with `anyOf: [{ $ref: "#" }]` — is refused where it is declared, as `SCHEMA_IN_PLACE_CYCLE` by `telo check` and `ERR_SCHEMA_IN_PLACE_CYCLE` by the kernel, and nothing is validated against it. `telo check` and `telo run` used to crash on such a schema with "Maximum call stack size exceeded".
* An import hands a library's text parameter — a `variables:` or `secrets:` entry typed `Text` or `Message` — to the library as the record `{ text, context, lang, computed }` attributed to the importing module, judged in its `lang:` when the import initializes; the entry's `default:` is attributed to the library, a text record an expression forwards is passed on unchanged, any other computed value is `ERR_TEXT_ARGUMENT_COMPUTED`, and a shared library compares such inputs by their settled records (`ERR_SHARED_LIBRARY_CONFLICT`, naming both languages). This breaks a library that read such an input as a plain text: it now receives a record.
* An import may hand its library a file that ships with the importing module: `!module-path`, `!include-text` and `!include-bytes` in an import's `variables:`, `secrets:` and a need supplied field by field — at an `imports:` entry, a `Telo.Import` document and a scoped import — are values, resolved against the importing module when the import starts, so a library receives the importer's path or text, never its own. `telo check` and the load refuse one naming nothing (`MODULE_PATH_NOT_FOUND` / `INCLUDE_FILE_NOT_FOUND`) and hold a `!module-path` to the library input's `entry` / `mediaType` (`HOST_PATH_ENTRY_MISMATCH` / `HOST_PATH_CONTENT_MISMATCH`) at the import; `telo publish` carries the file with the importer. `MODULE_PATH_OUTSIDE_RESOURCE` / `INCLUDE_OUTSIDE_RESOURCE` are no longer reported there (still on every other field of an import), a module document's `imports:` map is judged only at the import it desugars to, so nothing is reported twice, and `HOST_PATH_UNTYPED_SOURCE` judges a tag by the type it produces, so it is never reported for `!module-path` and still is for `!interpolate`.
* An import validates and binds the values it hands its library's `variables:` / `secrets:` entries against the named shapes as the configuration it decides declares them, a shape the library declares under a choice included, so two isolated imports of one library taking different options each validate against their own variant. A value for an entry whose shape the taken option leaves undeclared is refused when the import initializes as `ERR_SCHEMA_TYPE_REF_UNRESOLVED`, naming the import, the entry and the shape, where it used to fail with `can't resolve reference`.
* Every kernel validator is a named configuration of the analyzer's factory: `ctx.validateSchema` is `schema-validate` (the first error, undeclared members removed, no defaults) and observed state is validated with the formats and Telo keywords it lacked. Breaking: a schema pattern is RE2 at creation and dispatch as at `telo check` — a pattern RE2 cannot read is refused at load, and `ctx.validateSchema` no longer runs in strict mode — the validator cache is keyed on the `re2js` version as well, so every validator cached before is compiled again, and the BigInt view presents an instance value as an object holding no members.
* Every schema refusal raised as ERR_INPUT_INVALID or ERR_OUTPUT_INVALID carries data: { issues } — a bound contract's in either direction, a module function's arguments or result, and an error's data its kind does not declare — one finding per refusal with its pointer, keyword (required, format, or invalid) and params, never quoting the value, and the built-in entries of the two codes declare that data as null or an object holding issues. Breaking: a contract refusal's data was absent and is now { issues }, a module function's refusal data gains issues beside function, and an undeclared-data refusal's issues are findings rather than sentences.
* The Rust kernel validates every resource, invocation contract and declared error's data through the Rust analyzer's validator twin instead of the jsonschema crate, and refuses as the Node kernel does: a resource its kind's schema refuses is ERR_RESOURCE_SCHEMA_VALIDATION_FAILED, worded 'Resource does not match schema for kind <Kind>: Invalid value passed: <value>. Error: <sentence>' with an instance value in its plain encoding, a sensitive member written [redacted] and each union decided as telo check decides it, where it used to be ERR_MANIFEST_VALIDATION_FAILED; a value type's own refusal raises its own code (ERR_URL_INVALID); a contract refusal is ERR_INPUT_INVALID / ERR_OUTPUT_INVALID naming <Kind>/<name> and carrying data: { issues } in the value-issue vocabulary (pointer, keyword, params); a Telo.Url written as text or as an object of its members is built before a call's inputs or a result are validated, and one that does not build is refused under the direction's code, its issue carrying code ERR_URL_INVALID, never quoting the value; a declared default is filled with a value type's default decoded first; and format: path-template is enforced at creation.
### Fixed
* A refusal message describing the value it refused writes an instant in RFC 3339, a duration as "5400s" and bytes as base64url — each instance value in its plain encoding — where it used to write their internal representation.
* A scoped Telo.Import written under a choice — in a chosen holder, a with: !if, or as a member a tag chooses — boots with the library the load resolved for the option the configuration takes, so !ref <Member>.<name> reaches its exports, a target that does not resolve refuses the load whichever option is taken, and a need of its library is read from the environment, and refused when unset, only in a configuration holding the import.
* A template's `inputs:` is decoded at creation against an input contract the dispatched entry's kind derives from the entry, so a plain-encoded literal there (an RFC 3339 instant at a `Telo.Timestamp` slot) reaches the entry as the value it encodes instead of being refused at the call.
* An import handing a library a host path whose existing entry or file contradicts the entry or mediaType the library's input declares is refused when the import initializes (ERR_HOST_PATH_ENTRY_MISMATCH / ERR_HOST_PATH_CONTENT_MISMATCH), also for an import inside a published module that no check of the consumer judges.
* An import supplying a library input whose entry types a member through a reference into its own `$defs` (`$ref: "#/$defs/A"`) boots: each entry is validated as its own schema root, where it used to fail with `can't resolve reference #/$defs/A`.
* An import supplying a library input typed by a recursive built-in fragment (`Text`) no longer fails with an unresolved `#/$defs/telo:Message` reference.
* The load's need table is the running configuration's: a need supplied behind a choice, at an imports: entry or at a library's own import, is a supply only where the option taken writes it; where the option leaves it out the need is read from the environment, so with nothing set the load is refused naming the variable instead of failing inside the import.

## 0.140.0 - 2026-11-24
### Added
* The kernel reads an absolute `member` of `x-telo-value-schema-from` (`member: /key`) through the analyzer's reader: it refuses a kind whose pointer names no string in the schema of the declaration holding the reached type with `ERR_VALUE_SCHEMA_FROM_INVALID` when the definition registers, refuses a literal of the wrong type when the resource is created, and binds a contract node to the property the declaration names.
* The Rust kernel no longer resolves a file embed in an Application target when the target runs: the analysis refuses the load first, as the Node kernel does, so an `!include-text` or `!module-path` written in a `targets:` entry is refused at load with `INCLUDE_OUTSIDE_RESOURCE` or `MODULE_PATH_OUTSIDE_RESOURCE` where it used to run.
* The Rust kernel refuses a load whose entry or path-imported library holds an !include-text or !module-path naming nothing, before any resource is created, as the Node kernel does; its local file source answers what a claim names, and the creation-time refusal keeps the Node kernel's wording.
* The Rust kernel refuses a load whose module documents carry a native-entry, source-entry or file-embed-placement defect, as the Node kernel does, and reads a controller's package URL through the one parser the analyzer now owns.
* The Rust kernel refuses to load a manifest whose module, or a library it imports, declares a requires: or restrictions: range this telo is outside of, or whose own module declares a malformed one, as the Node kernel does: one ERR_MANIFEST_VALIDATION_FAILED carrying the same findings. A module whose telo bound is met but which states a host.node bound, which this kernel has no Node.js version to judge, loads with the bound unjudged unless it holds errors that apply only where the bound is met; that load is refused as ERR_UNSUPPORTED_MANIFEST_FEATURE naming the bound.
### Fixed
* Regular expressions that could take polynomial or exponential time on crafted input now run in linear time with the same results.
### Security
* A `__proto__` key in a resource declaration is carried into a controller's copy as an own data property, instead of replacing the copy's prototype.

## 0.139.2 - 2026-11-23
### Fixed
* Release planning bumps a Telo module whenever a workspace package whose version the module's bill of materials records is released, so a release moving such a package no longer leaves the module stale and refused by the release PR's import gate.

## 0.139.0 - 2026-11-22
### Added
* A diagnostic a load refusal carries for a finding re-reported at an import now says where its defect is written: `origin.writtenAt` (`filePath`, `path`, `resource`), the place the module writing it reports it at in its own `telo check`. It is absent for a finding that is the reporting module's own.
* A generated key or password nothing supplies is never asked for field by field: the input resolver receives one entry for the host value TELO_HOST_SECRET_SEED (block host, sensitive, generable) and the host's answer is read as the seed. Exports resolveWorkspaceDir, KERNEL_HOST_VALUES and withoutHostValues; npm installs and cargo builds of controllers no longer see the host values.
* A load whose import source failed is refused as ERR_IMPORT_UNRESOLVED in Telo's words: the local file source, the manifest cache and the OCI transport translate their own failures, so an unreachable registry is no longer ERR_NETWORK_UNREACHABLE and a missing path no longer quotes the operating system. A module file declaring no module, or several, and an include: entry naming a module-only kind, a glob the source cannot expand or a partial that cannot be read are refused at load with the analyzer's codes.
* A template body's `!if` / `!switch` over a module input (`variables.<name>`, `secrets.<name>`) is a configuration of the application: `within` names it, an input read only in a branch it takes is required only there (`requiredWhen`, `telo needs report`, `telo describe`, `--help` and the refusal at start), and a consumer no longer reports it as `BRANCH_UNDECIDABLE`. `within` refuses a key naming a template definition's own choice.
* A value fitting none of an `anyOf` / `oneOf`'s alternatives is judged alternative by alternative, by `telo check` and by every refusal a kernel phrases (a resource refused at creation, an invalid input or output, refused observed state, `ctx.validateSchema`): each alternative accepting the value's shape reports its own findings, a union of named shapes pinning a tag is read by its tag, and a `oneOf` several alternatives match reads `must match exactly one schema in oneOf`.
* An accessor field's binding names are read at the concrete path of each chain, so a chain inside a region that a recursive shape declares on a list is accepted at every depth by telo check and at start alike. A union whose branches give one property different x-telo-context regions is refused as two eval modes are (EVAL_MODE_BRANCH_CONFLICT, and ERR_EVAL_MODE_BRANCH_CONFLICT when the kind registers). A kind the imported module does not declare is now UNDEFINED_KIND (ERR_UNDEFINED_KIND at start) instead of KIND_NOT_EXPORTED, and names the reason of the library migration that removed it; KIND_NOT_EXPORTED stays for a kind the module declares and does not export.
* Findings are reported in source order — by file, then where each is written, then path, code and message — by `telo check`, `telo run`'s refusals, the editor and `ctx.runtime.check`, never by which check found them; the first failure of a referrer rule on a resource and the earlier of two declarations of one name are read in that order.
* Inside a branch no configuration takes, every option of a nested `!if` / `!switch` is checked too. A `Telo.Definition`, `Telo.Abstract`, `Telo.NeedType` or `Telo.Import` written as a whole document's branch is refused at the branch as `BRANCH_CASE_INVALID` by `telo check` and `telo run`, and two whole-document choices sharing a name are each checked, where both used to stop with an internal error.
* `telo run` refuses a loader stamp written by hand in a document's `metadata` at load, before any resource is created, as `ERR_METADATA_RESERVED_FIELD`, each located as `telo check` reports it and a library's at the `imports:` entry reaching it. The Rust kernel refuses a top-level document's the same way.
* @telorun/kernel exports assertPublicEgress and EgressDeniedError, the TELO_EGRESS=public-only check its transports apply, so a host fetching on its own refuses the same private, loopback, link-local and CGNAT addresses.
* The controller and browser bundle builders record, beside each cached bundle, the inputs that put bytes into it, and attribute them to the packages they come from; layers that describe an artifact rather than ship module files (the `sbom` role) are stored under `<cache root>/layers/sha256-<hex>/`, never in a module directory, and re-fetched when a stored copy no longer verifies.
* The default cache root moves from <workspace dir>/.telo to <workspace dir>/.telo/cache (manifests/, analysis/, layers/, npm/, ... beneath it) in both kernels and the CLI, so .telo/ can hold more than the cache. TELO_CACHE_DIR still names the cache root itself and wins. A cache at the old location is never read or moved: a run fetches again, and a tree an older CLI installed for offline use must be installed again. To clear the cache, delete .telo/cache.
* The kernel answers every `Telo.GeneratedSecretKey` and `Telo.GeneratedPassword` need nothing supplies from `TELO_HOST_SECRET_SEED`: the value is derived from the seed, the need's kind, path and parameters, so it is the same on every restart and never stored. A seed that is not 32 bytes of unpadded base64url is `ERR_NEED_HOST_VALUE_INVALID`, a supplied key or password its need refuses is `ERR_NEED_VALUE_INVALID`, and the seed is hidden from controllers and stripped from a started child application, like the other host values.
* The layer store reads a sealed root without ever removing or writing it (`removeStale: false`, `sealedRoot`), fetching a missing or no-longer-verifying layer into the working cache root instead, and both kernels refuse to extract an artifact-describing layer such as `sbom` into a module directory. The module-artifact and packaged-application specifications describe a packaged local module's record, its index entry and how it is read.
* The Rust kernel asks whether an imported module declares a kind before applying its export gate: a kind the module does not declare is ERR_UNDEFINED_KIND, worded as the Node kernel words it, and ERR_KIND_NOT_EXPORTED stays for a kind the module declares and does not export.
* The Rust kernel creates each import as the module the loaded graph's import edge reached, authored module-level `Telo.Import` documents included, reads `include:` partials into the module's scope, and refuses a load by the analyzer's load refusal rule, so an entry that is a `Telo.Library` is refused with the Node kernel's message. `Kernel::load_with(path, LoadOptions { analyze_only: true })` stops after that static pre-flight, as the Node kernel's `analyzeOnly` does.
* The Rust kernel's manifest sources report a failure in Telo's words (not found, not a module, unreadable, refused, unreachable), its local file source expands include: globs, and its load refuses every import failure, coded loader refusal and version conflict under Node's codes; an import or partial it cannot read is refused as ERR_UNSUPPORTED_MANIFEST_FEATURE without ending the graph walk.
### Fixed
* A `default:` at a field whose value type is held as an instance (`Telo.Url`, `Telo.Duration`, `Telo.Timestamp`) is read as the same literal written there: a resource that leaves such a field out now boots instead of being refused (a URL default under type arguments was `ERR_URL_INVALID`), a call that leaves such an input of its contract out receives the decoded value, and a template body reads it decoded through `self`. A default the slot's type arguments refuse is refused under the type's own code, as the literal would be.
* A failed union is reported at the variant its tag selects. A branch whose own schema refuses the value's JSON type is no candidate, and a tag is a place every candidate constrains by const or enum in its own schema, so a constant under items or a nested union no longer hides the real defect behind `matches no alternative`. A required member a branch pins to a constant or an enum is a selector: a branch it refuses is the wrong shape and is listed among the alternatives (`one with 'address' equal to true`), not reported as a failure. The kernel's failure path now decides a union nested in a named shape it reaches, as `telo check` does.
* An application importing a library whose kind's `schema:` `$ref`s a named shape the library declares but does not export no longer gets `SCHEMA_COMPILE_ERROR: can't resolve reference` at its check and at start.
### Security
* Updated ajv to 8.20, which brings fast-uri releases that fix host confusion and SSRF (GHSA-v2hh-gcrm-f6hx, GHSA-f65p-4m7j-42xc).

## 0.138.0 - 2026-11-19
### Added
* A manifest's definitions are registered once per analysed root, before its graph is flattened, and every configuration's analysis reads that one registration instead of registering again.
* Released under the MIT license instead of the Sustainable Use License: the published artifact declares MIT and carries the MIT license text. Earlier releases keep the license they were published under.
* telo run logs every library migration it applied to the entry's own files as a warning, as it logs a core migration.
* The kernel applies library migrations at load: the entry and every library it imports run with the trees the analysis migrated, and a migration that cannot be applied refuses the load as `ERR_MIGRATION_FAILED`, located where `telo check` reports it, before any resource is created.
* The Rust build reads a library's `migrations:` and, since it does not apply them, its `telo check` and kernel refuse the `imports:` entry first reaching such a library with `ERR_UNSUPPORTED_MANIFEST_FEATURE` wherever a node of a file reaching it could be a candidate of one of its rules, naming the library, the migration and the node; `telo check` reports it on stderr with `ok: false` and no diagnostic, and the kernel refuses before any resource is created. A consumer holding only current spelling checks and runs.

## 0.137.0 - 2026-11-15
### Added
* `ctx.runtime.check` reports every imported library's own findings, as `telo check` does. The kernel's load is unchanged and refuses what it always did.
* Every build of the telo line now reports its recorded version with `+unreleased` — the engine handshake, the kernel's `Kernel.Starting`, the CEL engine's module key, the built-in vocabulary archive and the running surface — and only the published package, built by its own `prepack`, reports exactly its version. The surface generation is the recorded version's `major.minor.patch`; no build reads a release plan any more.
* The Rust kernel loads a manifest that holds `!cel`, `!interpolate` or `!sql`. Where it consumes a value — creating a resource, registering a kind, reading a module doc, supplying an import, running a `targets:` entry — it compiles each such value and, having no expression engine yet, refuses it with `ERR_UNSUPPORTED_MANIFEST_FEATURE` naming the resource, the field and the tag; `!literal` is replaced by its text at any depth, and a `${{` left untagged is refused with `ERR_UNTAGGED_INTERPOLATION` as the Node kernel refuses it.
* A YAML parse error is now reported in Telo's words rather than the `yaml` package's: one closed set of kinds — a key written twice, an alias naming no anchor before it in its document, aliases expanding past the bound of 100, a quote never closed, a flow collection never closed, a tab as indentation, a plain value holding `: `, a line indented to match nothing beside it, an escape YAML does not define, a plain value starting with `@` or `` ` `` — each with one sentence, and every other error as `This is not valid YAML; check the indentation, quoting and brackets at this position.`, still under `MANIFEST_PARSE_FAILED` with the parser's range. The `Hint:` the colon case carried is now that kind's sentence. The Rust loader reads YAML through a twin of the `yaml` package's lexer, parser and composer, so it reports every one of these errors — several in one document, and those in later documents — in the same words at the same ranges, pinned by `templating/tag-conformance/loader-positions.json`.

An alias naming no anchor, and aliases expanding past the bound, are now `MANIFEST_PARSE_FAILED` diagnostics on their document — the unresolved alias located at the alias — where the load used to throw the `yaml` package's `ReferenceError` out of the whole parse.

A span of a file with no `---` marker, no value and no error — what a leading `...` opens, comments before it included — is no longer read as an empty first document: the document after it is document 0, in its diagnostics, its positions and the loaded file's manifests.

`@telorun/analyzer`, `@telorun/templating` and `@telorun/kernel` depend on `yaml` at exactly 2.8.3, the version the Rust reader twins, so the two loaders cannot drift apart through a `yaml` update.
### Fixed
* A stop asked between `Kernel.Started` and `start()` reaching its idle wait is no longer lost: `forceIdle()` with no wait pending releases the next `waitForIdle()`, so a SIGTERM in that window ends the process instead of leaving it running.
* A kind that extends another is now read through one answer for everything derived along `extends` — its merged schema, observed-state block, throws, declared display messages, published fields, capability and rules — instead of values written over the declaration at registration, so a declaration always means what its author wrote and the kernel, the analyzer and the editor features cannot disagree about a derived value. A schema projection (`x-telo-schema-projection` or `-from`) is now inherited along merge-form `extends`: the nearest declarer wins, either form replaces what would be inherited, and a `base:` child, whose schema is its own, keeps declaring its own.

## 0.136.0

### Minor Changes

- 4f3d623: `x-telo-context-from-path-template: "<relative pointer>"` on a binding (or a member beneath one) of an `x-telo-context` types it as the variables of the path template the resource holds at the pointer (`0/path`): a closed object with one required string per `{name}` segment, so a read of a variable the template lacks is `CEL_UNKNOWN_FIELD`, and an open map of strings where the field holds no template. It composes with `x-telo-context-from-referrer`, and a finding in an imported library's exported resource typed through a chain of referrers is now reported at the entry's slot the chain starts from. A misplaced or malformed annotation is `CONTEXT_FROM_PATH_TEMPLATE_INVALID` (`SCHEMA_VIOLATION` for a value that is no relative pointer).

  The member form of `x-telo-value-schema-from` (`{ from, member: "0#" }`) on a map's values now types the map: each key must name a property of the reached type and its value is held to that property, so an unknown key is refused — `CONTRACT_INPUTS_MISMATCH` at a call site, `SCHEMA_VIOLATION` at a configuration slot, `ERR_INPUT_INVALID` for a computed map at dispatch — where it used to contribute nothing, and inside a contract a map value is no longer checked against an object conjunct it could never meet. A key the kind's own schema fixes keeps its own reading.

  A `oneOf` / `anyOf` whose branches give one property different `x-telo-eval` sites — an accessor `text` in one branch and a literal `text` in another, or different modes beneath a property both declare — is refused, since every branch is read at one path with no value to choose between them and the sites merged into every branch: `EVAL_MODE_BRANCH_CONFLICT` once at the document declaring the union (the kind's `schema:` or the named shape it reaches, a dependency's at the `imports:` entry), and `ERR_EVAL_MODE_BRANCH_CONFLICT` when the kernel registers a kind whose schema reaches it. A difference of type alone, a property only one branch declares, and `allOf` are not refused.

  An accessor field declaring a `format` — or a union every branch of which declares one — now takes only a chain whose declared source is a string of one of those formats: a declared string with no format, or of another format, is `CEL_TYPE_ERROR` at the accessor (`'data.title' is a string with no format; the field takes a string of format date or date-time`), at resources, `with:` members, template-body entries and forward views alike. A source's `null` branch is ignored; an open, `dyn` or non-string source, a literal, and evaluated CEL are judged as before.

  `x-telo-ref` takes `completedWhen: <pointer>` beside `inputs:`, naming a `type: boolean` sibling of the slot: where that sibling is literally `true`, the target obtains the inputs its argument map leaves unbound, so `CONTRACT_INPUTS_MISMATCH` no longer reports a required input missing from the map there — an undeclared key and a value of the wrong type are still refused. A `completedWhen` that is no pointer, names no boolean sibling or sits on a slot with no `inputs:` is `X_TELO_REF_INVALID_COMPLETED_WHEN` at the kind or named shape, and `ERR_X_TELO_REF_INVALID_COMPLETED_WHEN` when the kernel registers it.

  A JSON Pointer `$ref` — into a local `$defs` member (`#/$defs/Column/properties/href`) or into a named shape (`telo://Self/BoundAction#/properties/action`, canonicalized like the whole-shape spelling) — is read as the member written inline by every schema walk: a reference slot reached through it is a slot of the kind, with its `inputs` / `completedWhen` siblings and argument-map default read from the object holding the `$ref`, so its call site is checked (`CONTRACT_INPUTS_MISMATCH`) and its `!ref` injected; its eval sites, accessors, regions, contexts, `x-telo-match-for`, texts and resource-rule `resolve:` paths are found as they are inline, and a local pointer beneath it resolves in the shape's own document. A `completedWhen` sibling reached by any `$ref` counts. A schema reached through such a pointer whose target is itself a reference to a shape holding a recursive fragment (a `Text`'s `Message`) now compiles in both halves, where it failed with `can't resolve reference #/$defs/telo:Message`. An `x-telo-text-values-from` climbing above the resource or the named shape it is written in is `TEXT_VALUES_INVALID` (`ERR_TEXT_VALUES_INVALID` at registration) instead of naming nothing silently.

  `x-telo-context-nullable-when` misdirected — outside a binding's subtree, climbing above the resource or a named shape, naming a member the schema does not declare, or holding an `equals` literal its target refuses — is now an error (`CONTEXT_NULLABLE_WHEN_INVALID`), not a warning: the binding was otherwise typed non-null where the kind says null is possible.

  A resource rule's `resolve:` pointer may repeat a group as `in:` does (`/navigation/items(/*/items)*/*/page`), taken as many times as the resource's own data holds another level; a group stepping over a reference slot is refused. A dependency's malformed `completedWhen` is reported at the `imports:` entry reaching it, and the eval-mode branch guard also judges need types.

- 330c28e: A `with:` scope's resources read the inputs of the call that opened the scope. A kind declares it with `x-telo-scope: { regions: [...], openedBy: dispatch }` (`Telo.Sequence` does); the members' creation-time fields then read `inputs`, typed by the holder's `inputType` under `telo check` (an undeclared field is `CEL_UNKNOWN_FIELD`, refused at load too) and offered by the editor's completion, while a scope in the string or list form binds nothing (`CEL_UNKNOWN_IDENTIFIER`). `openedBy: dispatch` on a kind nothing dispatches, or a malformed object form, is `SCOPE_OPENED_BY_INVALID` / `ERR_SCOPE_OPENED_BY_INVALID`.

  `ScopeHandle.run` now takes the opening inputs as its first, required argument — an object on a scope opened by dispatch, `null` on any other; a legacy one-argument open reads as `null`, and a disagreement is `ERR_SCOPE_OPENING_INVALID`. Every run registers its own copy of the member declarations, so a run after the first no longer reuses the first run's injected instances.

  A run is its contract applied to `{}`: the kernel fills an instance's input-contract defaults, validates them (`ERR_INPUT_INVALID`) and hands them to `run(ctx, inputs)` (`Controller.Run` gains `inputs`), so a sequence started as a boot target reads its defaults; `CONTRACT_INPUTS_AT_RUN_SITE` now refuses any contract `{}` fails.

  Each scope run owns a redaction set — the opening inputs at the holder's `x-telo-sensitive` paths, matched by substring — applied to the logs, `Created` properties and trace payloads of the resources created in the run, to the trace payloads of the dispatches the holder issues inside it (`InvokeContext.scopeRun`, the step engine's per-dispatch identity from `ScopeContext.runIdentity`) and of the opening dispatch, and to an error that left the run. The module context's set never grows with call count.

  A scope run lives until the streams leaving it settle. What `ScopeHandle.run`'s callback returns is handed back with every stream in it held, and the run is torn down once each has been read to its end, failed or been cancelled — in the background, a teardown failure logged on the holder as `scope.teardown.failed`; a run nothing leaves is torn down before `run` returns, as before. `Telo.Sequence` produces its `outputs` inside the scope, so a scoped resource's stream it returns, maps or hands to detached work keeps the resource alive. Every dispatch now carries its own `InvokeContext.owner` (inherited by `deriveContext`, `owner` on the controller protocol's dispatch contexts, additive within `telo-10`), which owns a held stream returned to it and cancels one it never reads when it ends; a source from `ctx.createCancellationSource()` is a root owner until it is disposed or cancelled, the boot runner one owner for its whole `targets:` run, and a context with no owner — `ctx.rootContext()` alone, the free `createCancellationSource()` — owns nothing, so a held stream reaching it is cancelled at once and a later pull raises `ERR_INVOKE_CANCELLED` naming the fix. A `Telo.Service`'s `run()` now runs with no ambient invocation context.

### Patch Changes

- Updated dependencies [4f3d623]
- Updated dependencies [330c28e]
  - @telorun/analyzer@0.136.0
  - @telorun/templating@0.136.0
  - @telorun/cel@0.136.0

## 0.135.0

### Minor Changes

- 07c52fa: `Telo.Value` is a built-in kind: an invocable that returns a value shaped from its inputs and optional named bindings, checked against its `inputType` and `outputType`, with no import. It answers exactly as `Run.Value` does, listed by `telo builtins`. The Rust kernel refuses it as it does the other CEL-evaluating built-ins.
- c89d295: The pieces `telo run` acts as the desktop host with: the per-user application directory of a `Telo.DesktopHost`'s `identifier`, a single-instance lock per application, the window origin's remembered loopback port (`DESKTOP_ORIGIN_CHANGED` when it cannot be kept), the `telo-desktop-host` helper's location (the `TELO_HOST_DESKTOP_HELPER` path, the packaged copy, a cargo build in a source checkout, or the release download verified against `checksums.txt`), the availability checks behind `ERR_DESKTOP_HOST_UNAVAILABLE`, and the client of the helper's link. `TELO_HOST_DESKTOP_HELPER` is a host value: hidden from controllers and stripped from a started child application's environment.
- c89d295: `telo run` is the desktop host of an application whose root declares a `Telo.DesktopHost` need while the environment sets neither of its fields: before anything initializes it takes the application's single-instance lock (a second start shows the first one's windows, prints `<productName> is already running (process <pid>, <source>); its windows are shown` and exits 0), binds the window origin on `127.0.0.1` at its remembered port, starts the `telo-desktop-host` helper, and serves `desktop_host-1` on a private control channel with a fresh token — supplying the port and the need to the kernel by name, so the port's variable needs no value. Every connection to the app's origin is admitted first: a window's first load exchanges a single-use code for the `telo-window` cookie on a second loopback origin of the host's own (`/admit`, a port assigned at every launch), which also serves every page the host shows in a window — the startup view, the inputs form and the sign-in replay — so a connection handed to the application is never read by the host again; a request without the cookie is refused with `403`. The application stops gracefully on `Desktop.Quit`, on an OS quit, and when the user closes the last window with no tray icon open; a same-origin `window.open` opens another window and other http(s) origins open in the system browser. Without a tray, hidden windows are shown. `telo run --watch` refuses to be the desktop host. The host opens its own startup window at once, which shows a startup view, asks the root's missing inputs in a form (a masked field for a secret, a select for an enum; `--no-input` refuses as before) and, when the application fails to boot, shows the diagnostics and exits 1 when the window is closed; the application's first visible window replaces it. The helper tells the host when the user hides a window declared `onClose: hide`, so hiding the last visible one stops the application as closing one does. The kernel takes `redactedValues`, secrets a host holds that every log record of the application redacts. A sign-in that leaves for an external identity provider returns through the window's origin: each navigation a window sends to the system browser arms one return, and the first request from the browser without the window's cookie to one of the need's `callbackPaths` (a GET, or a form POST of at most 64 KiB, from the provider's own origin) is answered with a "Return to <productName> to finish signing in." page, focuses the window and is replayed there — a POST as a single-use page of the host origin that submits the form to the app's origin, with the host origin as `Origin` — so the session lands in the window's cookies; any other such request is `403`.
- 2189641: A module read from a plain `http(s)://` URL now has its files: a file claimed with `!module-path`, `!include-text` or `!include-bytes` (and `ctx.resolveModuleFile`) is fetched from beside the module's `telo.yaml` on first use and kept beside its cached manifest, or in a scratch directory private to the user when it has none (a pinned import reuses it, an unpinned one fetches it again each run), so `telo https://…/examples/chat/telo.yaml` runs an app that embeds a file instead of failing with `ERR_MODULE_FILES_UNAVAILABLE`. A claim names a file, never a directory, and the fetched file is not verified beyond the manifest's own pin. `telo check` now reports a claimed file the origin does not serve (`INCLUDE_FILE_NOT_FOUND` / `MODULE_PATH_NOT_FOUND`), in the entry and in any module imported by URL, as it does for a local module, and `MODULE_FILE_UNREADABLE` — located at the claim — for one the origin could not answer for.

### Patch Changes

- b7fc7f2: A source-built controller bundle is no longer deleted the moment a newer build replaces it. Kernels sharing one `.telo` cache (the test suite spawns one per manifest) could lose a bundle's directory while another was still writing its generated packages or importing it, failing that start. Bundle directories no build refers to are now removed once they have been idle for ten minutes.
- Updated dependencies [07c52fa]
- Updated dependencies [d036bfa]
- Updated dependencies [2189641]
- Updated dependencies [8e04ab6]
- Updated dependencies [d036bfa]
  - @telorun/analyzer@0.135.0
  - @telorun/cel@0.135.0
  - @telorun/templating@0.135.0

## 0.134.0

### Minor Changes

- b1a4cb7: The Node kernel records application startup as one trace span, `startup <application name>`, from the process start `telo run` passes (a kernel started any other way, from its creation) to the end of the init loop. It is exported with its real start time when a trace sink is attached and never created otherwise.

### Patch Changes

- 1a2bc03: Fetch each upstream archive a module stages files from once per kernel instead of once per file, and retry transient download failures (network errors, 5xx, 429) up to three attempts, so a clean checkout no longer times out starting servers or fails on one flaky upstream response.
- Updated dependencies [292c41f]
- Updated dependencies [04094d3]
- Updated dependencies [e74098b]
  - @telorun/analyzer@0.134.0
  - @telorun/templating@0.134.0
  - @telorun/cel@0.134.0

## 0.133.0

### Minor Changes

- 0c63ff5: An application can open its own page. The built-in `Telo.OpenUrl` takes an `http` or `https` URL, logs `telo.url.open_requested` with `url.full` on every call and hands the URL to the host, returning `null` at once; no outcome of opening a page is an error. `telo run` at a terminal opens it in the browser (`BROWSER` first, else the system opener, the URL passed as one argument), at most once per address in a session, so a `--watch` reload opens no new tab; `--no-input`, runner sessions and every other host only log it. The terminal opener now reports a failed launch on stderr, for the inspector's `--open` too. A literal URL of another scheme, or one holding a user or password, is refused by `telo check` and a computed one when the call runs, so credentials never reach the log; `telo check` no longer refuses every computed value at a URL slot that forbids a member; the Rust kernel refuses the kind with `ERR_UNSUPPORTED_MANIFEST_FEATURE`. A read of observed state before its resource has started is again reported as `ERR_OBSERVED_STATE_UNAVAILABLE` naming the expression, rather than as a bare missing-key failure. A templated kind's `run:` entry is now started through the kernel's run path, as its `targets:` are, so it may report observed state.
- 0d833e3: A child application — one started by a resource whose kind declares `x-telo-application-source`, such as `App.Instance` — is now packaged with its parent: `telo package` carries its manifest, files, import closure and built local modules, runs the portability check over them, lists them in `telo package inspect`, and the packaged app starts the child offline from the payload's sealed cache. Under a parent with `TELO_HOST_STATE_DIR` the child receives its own state directory, `<state dir>/apps/<module path and name>` (`apps/web`, `apps/Admin.web`), as its `TELO_HOST_STATE_DIR` instead of losing it, and the orphan rule covers `apps/` as it covers `needs/`: a renamed instance leaves its directory behind, which is `ERR_NEED_ORPHANED` when the load would create a fresh one and `NEED_ORPHANED` otherwise. A child never asks for a missing input; the refusal at its start now names the instance and the two repairs, supplying it under the instance or declaring it on the root, which asks.
- 0d833e3: New kernel-declared need type `Telo.DesktopHost`, the desktop shell an application runs inside. Its fields are the shell's control channel, `endpoint` (a `unix:` or `npipe:` URL) and a sensitive `token`; its parameters are `identifier`, `productName`, an `icon` PNG written `!module-path`, `port` (a `tcp` key of `ports:`), `showInDock` and `callbackPaths`. It is `supply: root` and `unique: true`, read from `TELO_NEED_<NEED>__ENDPOINT` / `__TOKEN` like any root need, and listed by `telo needs report`. A `port` that is not a `tcp` key, a `callbackPaths` entry that is not a literal path starting with `/`, and parameters on a library's need are `NEED_PARAMETERS_INVALID`. `telo run` does not yet act as the host.
- 0d833e3: A `Telo.HostPath` slot may say what media type its file holds: `x-telo-type: { name: Telo.HostPath, entry: file, mediaType: image/png }`. The vocabulary is data in the value-type entry — `image/png`, `image/jpeg`, `image/gif`, `image/webp` and `application/pdf`, each with the signatures of the file's leading bytes — and a media type with none is `X_TELO_TYPE_ARGUMENT_INVALID`. `telo check` reads the head of a `!module-path` file through its manifest source (the optional `ManifestSource.readHead`, which the Node kernel's file source implements) and refuses one of another type, or a directory, as `HOST_PATH_CONTENT_MISMATCH` at a resource field and at a need parameter, naming the path, the type found (or that none known matched) and the one declared; a variable declared with another `mediaType` read into the field or passed to a library input declaring another is refused the same way, and at a call's `inputs:` as `CEL_TYPE_ARGUMENT_MISMATCH`. Both kernels refuse the same at creation, after the entry check, as `ERR_HOST_PATH_CONTENT_MISMATCH`, and the Node kernel an Application variable at load. An absent path is never refused, and the file's size is not judged.
- 0d833e3: A process embedding the kernel can supply, per `tcp` port number, the connections of a socket it owns itself: `new Kernel({ listeners: new HostListeners({ ports, unavailable }) })`, then `listeners.admit(port, { socket, head, peer })` for each connection it admitted, `head` being the bytes it already read. A server configured with a held number claims the socket with `ctx.claimListener(port, accept)` (`ClaimedListener` / `HandedConnection` in the SDK) and binds nothing; each connection reaches it as an inbound byte stream beginning with `head` and an outbound writer. A connection admitted before any claim is held; one still unclaimed when startup ends, or when it fails, is answered `503` with the host's body, and the kernel warns naming the port's key. A released claim holds connections again until the port is claimed anew, and a second claim of one port is `ERR_LISTENER_CLAIMED`. The set follows the port number into a child application, and `Kernel.PortsResolved` / `getResolvedPorts()` gives a held port `address` and `suppliedBy: "host"`. The controller protocol gains `Listener.Claim`, `Listener.Accept` and `Listener.Release` in generation `telo-10`, and the channel purpose `connection`.
- 93ef2a4: A module's `requires.telo` is now a measured floor and a published version can be restricted after the fact. `requires.telo` is floor-only (`>=<version>` or `>=unreleased`); an upper bound in a module's own source is refused. A new `restrictions:` list on a library or application states what measurement cannot see (a ceiling found after publish, a runtime feature, a Node bound), each entry with a reason, and a later version's entries hold earlier versions back: running above a ceiling is the new `MODULE_REQUIRES_OLDER_RUNTIME`, a malformed entry is `RESTRICTIONS_INVALID` in `telo check` and at load. The load gate now applies to imported libraries too. `telo release floor` measures each workspace module's floor by running published CLIs, `telo release check` verifies it (`REQUIRES_FLOOR_TOO_LOW` / `REQUIRES_FLOOR_TOO_HIGH`), `telo publish` refuses `>=unreleased` and a `requires.telo` upper bound, and `telo upgrade`, the editor's upgrade lenses and Studio's version picker name the restriction that holds a version back.
- 0d833e3: A `Telo.NeedType` may declare `unique: true`: a module declares at most one need of the type, and a second is `NEED_DUPLICATE` at `telo check` and `ERR_NEED_DUPLICATE` at load, naming both needs. A need's `parameters:` accept `!module-path` at a parameter the type declares a `Telo.HostPath`: it is a module file claim like one on a resource — `telo publish` / `telo package` carry the file, a path naming nothing is `MODULE_PATH_NOT_FOUND` and one naming the other kind of entry than the parameter's `entry` is `HOST_PATH_ENTRY_MISMATCH` (`ERR_HOST_PATH_ENTRY_MISMATCH` at load) — resolved at load against the module declaring the need, so `ctx.resolveNeed` hands over the absolute path, and printed module-root-relative (`"./logo.png"`) by `telo needs report`. Every other tag in `parameters:` (`!cel`, `!interpolate`, `!include-text`, `!ref`), and a `!module-path` at a parameter that is not a host path, is `NEED_PARAMETERS_INVALID`, where an expression used to be judged as the placeholder object it loads as; a `!module-path` there is no longer `MODULE_PATH_OUTSIDE_RESOURCE`.

### Patch Changes

- 0d833e3: Under Bun, an emitted CEL module is imported from its own text instead of by path, so a module written into the cache after another was imported from the same directory is found. On macOS a child application started in the same process could not load its compiled expressions.
- Updated dependencies [0c63ff5]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [228d94f]
- Updated dependencies [0d833e3]
- Updated dependencies [93ef2a4]
- Updated dependencies [0d833e3]
- Updated dependencies [0df6d94]
  - @telorun/analyzer@0.133.0
  - @telorun/cel@0.133.0
  - @telorun/templating@0.133.0

## 0.133.0-rc.0

### Minor Changes

- 0c63ff5: An application can open its own page. The built-in `Telo.OpenUrl` takes an `http` or `https` URL, logs `telo.url.open_requested` with `url.full` on every call and hands the URL to the host, returning `null` at once; no outcome of opening a page is an error. `telo run` at a terminal opens it in the browser (`BROWSER` first, else the system opener, the URL passed as one argument), at most once per address in a session, so a `--watch` reload opens no new tab; `--no-input`, runner sessions and every other host only log it. The terminal opener now reports a failed launch on stderr, for the inspector's `--open` too. A literal URL of another scheme, or one holding a user or password, is refused by `telo check` and a computed one when the call runs, so credentials never reach the log; `telo check` no longer refuses every computed value at a URL slot that forbids a member; the Rust kernel refuses the kind with `ERR_UNSUPPORTED_MANIFEST_FEATURE`. A read of observed state before its resource has started is again reported as `ERR_OBSERVED_STATE_UNAVAILABLE` naming the expression, rather than as a bare missing-key failure. A templated kind's `run:` entry is now started through the kernel's run path, as its `targets:` are, so it may report observed state.
- 0d833e3: A child application — one started by a resource whose kind declares `x-telo-application-source`, such as `App.Instance` — is now packaged with its parent: `telo package` carries its manifest, files, import closure and built local modules, runs the portability check over them, lists them in `telo package inspect`, and the packaged app starts the child offline from the payload's sealed cache. Under a parent with `TELO_HOST_STATE_DIR` the child receives its own state directory, `<state dir>/apps/<module path and name>` (`apps/web`, `apps/Admin.web`), as its `TELO_HOST_STATE_DIR` instead of losing it, and the orphan rule covers `apps/` as it covers `needs/`: a renamed instance leaves its directory behind, which is `ERR_NEED_ORPHANED` when the load would create a fresh one and `NEED_ORPHANED` otherwise. A child never asks for a missing input; the refusal at its start now names the instance and the two repairs, supplying it under the instance or declaring it on the root, which asks.
- 0d833e3: New kernel-declared need type `Telo.DesktopHost`, the desktop shell an application runs inside. Its fields are the shell's control channel, `endpoint` (a `unix:` or `npipe:` URL) and a sensitive `token`; its parameters are `identifier`, `productName`, an `icon` PNG written `!module-path`, `port` (a `tcp` key of `ports:`), `showInDock` and `callbackPaths`. It is `supply: root` and `unique: true`, read from `TELO_NEED_<NEED>__ENDPOINT` / `__TOKEN` like any root need, and listed by `telo needs report`. A `port` that is not a `tcp` key, a `callbackPaths` entry that is not a literal path starting with `/`, and parameters on a library's need are `NEED_PARAMETERS_INVALID`. `telo run` does not yet act as the host.
- 0d833e3: A `Telo.HostPath` slot may say what media type its file holds: `x-telo-type: { name: Telo.HostPath, entry: file, mediaType: image/png }`. The vocabulary is data in the value-type entry — `image/png`, `image/jpeg`, `image/gif`, `image/webp` and `application/pdf`, each with the signatures of the file's leading bytes — and a media type with none is `X_TELO_TYPE_ARGUMENT_INVALID`. `telo check` reads the head of a `!module-path` file through its manifest source (the optional `ManifestSource.readHead`, which the Node kernel's file source implements) and refuses one of another type, or a directory, as `HOST_PATH_CONTENT_MISMATCH` at a resource field and at a need parameter, naming the path, the type found (or that none known matched) and the one declared; a variable declared with another `mediaType` read into the field or passed to a library input declaring another is refused the same way, and at a call's `inputs:` as `CEL_TYPE_ARGUMENT_MISMATCH`. Both kernels refuse the same at creation, after the entry check, as `ERR_HOST_PATH_CONTENT_MISMATCH`, and the Node kernel an Application variable at load. An absent path is never refused, and the file's size is not judged.
- 0d833e3: A process embedding the kernel can supply, per `tcp` port number, the connections of a socket it owns itself: `new Kernel({ listeners: new HostListeners({ ports, unavailable }) })`, then `listeners.admit(port, { socket, head, peer })` for each connection it admitted, `head` being the bytes it already read. A server configured with a held number claims the socket with `ctx.claimListener(port, accept)` (`ClaimedListener` / `HandedConnection` in the SDK) and binds nothing; each connection reaches it as an inbound byte stream beginning with `head` and an outbound writer. A connection admitted before any claim is held; one still unclaimed when startup ends, or when it fails, is answered `503` with the host's body, and the kernel warns naming the port's key. A released claim holds connections again until the port is claimed anew, and a second claim of one port is `ERR_LISTENER_CLAIMED`. The set follows the port number into a child application, and `Kernel.PortsResolved` / `getResolvedPorts()` gives a held port `address` and `suppliedBy: "host"`. The controller protocol gains `Listener.Claim`, `Listener.Accept` and `Listener.Release` in generation `telo-10`, and the channel purpose `connection`.
- 93ef2a4: A module's `requires.telo` is now a measured floor and a published version can be restricted after the fact. `requires.telo` is floor-only (`>=<version>` or `>=unreleased`); an upper bound in a module's own source is refused. A new `restrictions:` list on a library or application states what measurement cannot see (a ceiling found after publish, a runtime feature, a Node bound), each entry with a reason, and a later version's entries hold earlier versions back: running above a ceiling is the new `MODULE_REQUIRES_OLDER_RUNTIME`, a malformed entry is `RESTRICTIONS_INVALID` in `telo check` and at load. The load gate now applies to imported libraries too. `telo release floor` measures each workspace module's floor by running published CLIs, `telo release check` verifies it (`REQUIRES_FLOOR_TOO_LOW` / `REQUIRES_FLOOR_TOO_HIGH`), `telo publish` refuses `>=unreleased` and a `requires.telo` upper bound, and `telo upgrade`, the editor's upgrade lenses and Studio's version picker name the restriction that holds a version back.
- 0d833e3: A `Telo.NeedType` may declare `unique: true`: a module declares at most one need of the type, and a second is `NEED_DUPLICATE` at `telo check` and `ERR_NEED_DUPLICATE` at load, naming both needs. A need's `parameters:` accept `!module-path` at a parameter the type declares a `Telo.HostPath`: it is a module file claim like one on a resource — `telo publish` / `telo package` carry the file, a path naming nothing is `MODULE_PATH_NOT_FOUND` and one naming the other kind of entry than the parameter's `entry` is `HOST_PATH_ENTRY_MISMATCH` (`ERR_HOST_PATH_ENTRY_MISMATCH` at load) — resolved at load against the module declaring the need, so `ctx.resolveNeed` hands over the absolute path, and printed module-root-relative (`"./logo.png"`) by `telo needs report`. Every other tag in `parameters:` (`!cel`, `!interpolate`, `!include-text`, `!ref`), and a `!module-path` at a parameter that is not a host path, is `NEED_PARAMETERS_INVALID`, where an expression used to be judged as the placeholder object it loads as; a `!module-path` there is no longer `MODULE_PATH_OUTSIDE_RESOURCE`.

### Patch Changes

- 0d833e3: Under Bun, an emitted CEL module is imported from its own text instead of by path, so a module written into the cache after another was imported from the same directory is found. On macOS a child application started in the same process could not load its compiled expressions.
- Updated dependencies [0c63ff5]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [228d94f]
- Updated dependencies [0d833e3]
- Updated dependencies [93ef2a4]
- Updated dependencies [0d833e3]
- Updated dependencies [0df6d94]
  - @telorun/analyzer@0.133.0-rc.0
  - @telorun/cel@0.133.0-rc.0
  - @telorun/templating@0.133.0-rc.0

## 0.132.0

### Minor Changes

- 1bcbfd7: A controller asks for the co-referrers of one of its `callsCoReferrers` slots with `ctx.resolveCoReferrers(slot)` — the controller protocol's new `Ref.CoReferrers` message, which makes the protocol generation `telo-10` (`9` is withdrawn, as `4`–`8` were). The answer is every module-scope declaration of the slot's co-referrer kind whose own slot names the same target in the same module instance, live and in application load order: the root, then its imports depth-first in `imports:` order (a `shared` library at its first reach), each module instance's documents in the order they are read, a template instance's body entries — a `!for-each` family in family order — after them. It is read at the call from an index the kernel builds once the application has initialized and rebuilds after each reconcile, so a caller is ordered after none of its co-referrers and a reconcile adding one reaches the next call; asked before the application has initialized, it is `ERR_LOCAL_REF_PENDING`, and while a reconcile rebuilds it, `ERR_INVOKE_CANCELLED`, as a dispatch to a resource the reconcile unwound is. `telo check` sees the same set: an importer's check holds every imported library's co-referrers, holders and the paths reaching them, so a library's handler is checked against every emit of the application — a requirement of its target is reported at the importer's emit, or at the `imports:` entry reaching the library when only the importer's composition of two libraries makes it — while a library's own check covers its own handlers and its imports'. The caller dispatches each one itself through `ctx.invokeResolved`, so each gets its own span under the caller's and runs inside the caller's zones and cancellation. The kernel refuses a malformed `callsCoReferrers` when the kind registers (`ERR_X_TELO_REF_INVALID_CALLS_CO_REFERRERS`) and a co-referrer declared in a `with:` / `x-telo-scope` scope when the scope's holder is wired (`ERR_CO_REFERRER_SCOPED`), each worded as `telo check` words its twin. A `Telo.Import` declared in a `with:` scope is now loaded and checked as an `imports:` entry is — its import refusals reported at the member and refused at load, its library a module instance beneath its holders (its needs named `TELO_NEED_<HOLDER>__<MEMBER>__…`), giving the scope its exported instances (`!ref <Member>.<name>`, `resources.<Member>.<name>`) and no kinds or functions — and its library's co-referrers are indexed per scope run, a co-referrer there whose target outlives the run being refused (`CO_REFERRER_SCOPED` / `ERR_CO_REFERRER_SCOPED`).

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- ba2e682: A resource named like an instance it references through an import alias (`publisherKeys` holding `!ref Schema.publisherKeys`) is no longer reported as depending on itself: a reference written through an alias resolves through that alias's module, never by bare name to a same-named resource of the referring module, so `telo check` and the boot no longer refuse it as a circular dependency, and a step's `invoke:` through an alias reaches the library's resource whatever the referring module declares. A value a parent supplies by name — `App.Instance`'s `variables`, `secrets` and field-by-field `needs` — is decoded from its plain encoding as the same text read from the environment is, so a `Telo.Url` (or any other value type) supplied as text is built instead of refused as "not a Telo.Url".
- Updated dependencies [1bcbfd7]
- Updated dependencies [1bcbfd7]
- Updated dependencies [eac0220]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [1bcbfd7]
  - @telorun/analyzer@0.132.0
  - @telorun/cel@0.132.0
  - @telorun/glob@0.3.2
  - @telorun/templating@0.132.0

## 0.132.0-rc.0

### Minor Changes

- 1bcbfd7: A controller asks for the co-referrers of one of its `callsCoReferrers` slots with `ctx.resolveCoReferrers(slot)` — the controller protocol's new `Ref.CoReferrers` message, which makes the protocol generation `telo-10` (`9` is withdrawn, as `4`–`8` were). The answer is every module-scope declaration of the slot's co-referrer kind whose own slot names the same target in the same module instance, live and in application load order: the root, then its imports depth-first in `imports:` order (a `shared` library at its first reach), each module instance's documents in the order they are read, a template instance's body entries — a `!for-each` family in family order — after them. It is read at the call from an index the kernel builds once the application has initialized and rebuilds after each reconcile, so a caller is ordered after none of its co-referrers and a reconcile adding one reaches the next call; asked before the application has initialized, it is `ERR_LOCAL_REF_PENDING`, and while a reconcile rebuilds it, `ERR_INVOKE_CANCELLED`, as a dispatch to a resource the reconcile unwound is. `telo check` sees the same set: an importer's check holds every imported library's co-referrers, holders and the paths reaching them, so a library's handler is checked against every emit of the application — a requirement of its target is reported at the importer's emit, or at the `imports:` entry reaching the library when only the importer's composition of two libraries makes it — while a library's own check covers its own handlers and its imports'. The caller dispatches each one itself through `ctx.invokeResolved`, so each gets its own span under the caller's and runs inside the caller's zones and cancellation. The kernel refuses a malformed `callsCoReferrers` when the kind registers (`ERR_X_TELO_REF_INVALID_CALLS_CO_REFERRERS`) and a co-referrer declared in a `with:` / `x-telo-scope` scope when the scope's holder is wired (`ERR_CO_REFERRER_SCOPED`), each worded as `telo check` words its twin. A `Telo.Import` declared in a `with:` scope is now loaded and checked as an `imports:` entry is — its import refusals reported at the member and refused at load, its library a module instance beneath its holders (its needs named `TELO_NEED_<HOLDER>__<MEMBER>__…`), giving the scope its exported instances (`!ref <Member>.<name>`, `resources.<Member>.<name>`) and no kinds or functions — and its library's co-referrers are indexed per scope run, a co-referrer there whose target outlives the run being refused (`CO_REFERRER_SCOPED` / `ERR_CO_REFERRER_SCOPED`).

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- ba2e682: A resource named like an instance it references through an import alias (`publisherKeys` holding `!ref Schema.publisherKeys`) is no longer reported as depending on itself: a reference written through an alias resolves through that alias's module, never by bare name to a same-named resource of the referring module, so `telo check` and the boot no longer refuse it as a circular dependency, and a step's `invoke:` through an alias reaches the library's resource whatever the referring module declares. A value a parent supplies by name — `App.Instance`'s `variables`, `secrets` and field-by-field `needs` — is decoded from its plain encoding as the same text read from the environment is, so a `Telo.Url` (or any other value type) supplied as text is built instead of refused as "not a Telo.Url".
- Updated dependencies [1bcbfd7]
- Updated dependencies [1bcbfd7]
- Updated dependencies [eac0220]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [1bcbfd7]
  - @telorun/analyzer@0.132.0-rc.0
  - @telorun/cel@0.132.0-rc.0
  - @telorun/glob@0.3.2-rc.0
  - @telorun/templating@0.132.0-rc.0

## 0.131.0

### Patch Changes

- Updated dependencies [c578599]
  - @telorun/cel@0.131.0
  - @telorun/analyzer@0.131.0
  - @telorun/templating@0.131.0

## 0.130.0

### Minor Changes

- 6aa9a85: A controller can name the kernel instance that owns its resource: `ctx.kernelInstanceId` is an opaque string, unique in the process, fixed for the kernel's whole life (a reconcile keeps it) and never reused, and a child manifest started through `ctx.runtime.run` or `App.Instance` has one of its own. In-process state every resource of one application must share is keyed by it rather than held module-global, since one process may run several kernels over the same controller bundle. The Rust SDK reads it as `ResourceContext::kernel_instance_id()`, `None` from a host that carries none (a kernel released before it, and the Rust kernel, whose `abi=telo-3` carries no session). The controller protocol now states that a session is one kernel instance for its whole life and is what a controller keys such state by.
- 2ee5ef4: A new schema annotation, `x-telo-path-params-for: { template, through? }`, relates a map of path variables to the path template beside it — a literal template, a `!ref` read through the named field of the declaration it names, or an expression, which is never expanded. `telo check` refuses a template whose braces are not whole segments of distinct names (`PATH_TEMPLATE_INVALID`), a variable no entry binds, an omitted map included (`PATH_PARAMETER_UNBOUND`), an entry naming no variable (`PATH_PARAMETER_UNUSED`) and a malformed or misplaced annotation (`PATH_PARAMS_FOR_INVALID`); the kernel raises each `ERR_`-prefixed from the same reader when it creates the resource or registers the kind.
- ba87b7a: A failure written to a log from the Node runtime carries a Telo stack trace instead of the JavaScript stack. The record's `error` gains `frames` (the resources and manifest positions the failure passed through, innermost first, bounded at 64 with `dropped_frames_count` counting the cut) and its `stack` is those frames as text with files relative to the entry module's directory; `pretty` shows the same lines with files relative to the working directory. A host stack is written as `host_stack` only for an uncoded failure (a `TypeError`, a library's exception, `ERR_FATAL`), on the entry that is one. The step engine and the boot runner state where each call is made (`calledAt` on the dispatch context), a `throw` step starts a fresh trace whose `cause` keeps the caught failure's frames, and `telo: failed to start` prints the Telo trace. The SDK exports the frame type, `errorValueOf` and the trace helpers; frames never reach a catch context, a durable record or a trace payload.

### Patch Changes

- Updated dependencies [6aa9a85]
- Updated dependencies [1b0ddbe]
- Updated dependencies [2ee5ef4]
- Updated dependencies [1b0ddbe]
- Updated dependencies [1b0ddbe]
- Updated dependencies [2ee5ef4]
  - @telorun/analyzer@0.130.0
  - @telorun/templating@0.130.0
  - @telorun/cel@0.130.0

## 0.129.0

### Minor Changes

- b9f2b23: The Node kernel reads the root Application's `translations.catalogs` and layers them into one set the whole application is translated through, an imported library's texts included: per language a later catalog's translation of a text and context replaces an earlier one's. `Telo.TextTranslations` gets its built-in controller. A controller reaches the set as `ctx.translations` (also on a native function's context): `fallback` (the Application's `lang:`, `und` without one), `languages()` (the fallback and every catalog's language), `negotiate(preferences)` (RFC 4647 lookup per entry, malformed or unserved entries skipped, else the fallback) and `translate(lang, record)` / `translateAll(lang, records)` (the translation as a text record in the language reached, or the record itself). It is the controller protocol's new `Translations.Lookup`, in generation 8. The `x-telo-text-catalog-set` judgement is gone from the kernel, and with it the analyzer's `declaresTextCatalogSet`, `textCatalogSetMembers`, `textCatalogSetDuplicates` and `textCatalogSetProblems` exports and `ERR_TEXT_CATALOG_SET_INVALID`. The Rust kernel refuses `translations:` and a `Telo.TextTranslations` resource with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.
- a16bc53: A library declares its own texts by key in a built-in `Telo.KeyedTranslations` (`keys:` of a message or `{ message, values?, description? }`, in the library's `lang:`), which registers the kind `<Module>.Translations` extending `Telo.Translations` with `lang` and a closed `messages:` map checked per key against its declared values. Per key and served language the source wording is the lowest layer and the application's listed catalogs of that kind apply over it in order. `x-telo-text-keys: [<Alias>.<Kind>]` on a kind's schema root names the keyed sets its resources show, and a kind naming none shows those of the nearest kind along `extends` naming any; written anywhere else — below the root, in `status:`, a contract, a named shape or a callable's parameters — it is refused (`TEXT_KEYS_INVALID` / `ERR_TEXT_KEYS_INVALID`); a controller reads them as `ctx.translations.keyed()`. The controller protocol's `Translations.Lookup` response gains the required `keyed`. The Rust kernel refuses `Telo.KeyedTranslations` with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.
- a16bc53: `telo check` warns `MESSAGE_TRANSLATION_MISSING` for each language an application serves (its `lang:` and every listed catalog's, `und` aside) that would show something in its source wording: one warning per keyed set naming every untranslated key, and one per language naming every literal `Text` written in another language — a resource's texts, a kind's declared display messages, a literal text argument. It is judged on the layered result of the listed catalogs by the run-time lookup rule, so `en` covers `en-GB` and a regional tag is not warned again for what its served shorter tag lacks; it is reported at the Application's `translations:`, or at its `lang:` without one. Nothing is refused at run time.

  The built-in error codes' display messages arrive translated into `de`, `es`, `fr`, `hi`, `it`, `ja`, `ko`, `nl`, `pl`, `pt`, `ru`, `tr`, `uk` and `zh`. The `Telo.Builtins` archive gains a sixth section, `translations` — one text catalog per language, keyed by its `lang`, printed by `telo builtins <lang>` — which `readBuiltinVocabulary` refuses when an entry is not a text catalog, is keyed by another language, is written in `en`, fails the catalog judgement, translates a text no built-in error code shows or leaves one untranslated. The kernel layers them beneath every catalog an Application lists, so a listed catalog translating the same text and context wins, and they add no served language: an application written in `pl` answers a refused request in Polish with no catalog listed, while an `en` one asked for `pl` answers in English. `telo check` reads the same layer: the built-in display messages count as shown by every application, so `MESSAGE_TRANSLATION_MISSING` names them for a served language the built-in translations do not cover and never for one they do.

- bfc0827: A controller asks for the zone its kind requires at the schema ROOT with the field-less `ctx.requireZone(ctx?)` / `ctx.findZone(ctx?)` — the same matching, correlation (a key crossing a `!ref` included) and `ERR_ZONE_REQUIRED` message as the field form — so a kind whose requirement is unconditional never raises the code itself. The controller protocol's `Zone.Require` / `Zone.Find` take the same lookup with no `field`.

  A referrer rule may bind `coReferrers: /<slot>`: the other declarations of the `referrer:` kind reaching the same resource through that slot, each with its references resolved one level as `peers` resolves them — so a table refuses two stores claiming one name in it (`!coReferrers.exists(o, o.name == referrer.name)`) and nothing across tables. A pointer naming no reference slot of the referrer kind, or a rule without `referrer:`, is `REFERRER_RULE_INVALID`.

  A literal at a union of encoded instance types (`anyOf: [Telo.Duration, Telo.Timestamp]`) is read by the one branch whose encoding reads it — `2s` a duration, RFC 3339 text a timestamp, an integer a duration in milliseconds — at every decode site, statically and at runtime alike.

  `x-telo-retry-for: { slot: /<field>, codes? }` on a kind's retry-policy field relates it to the reference slot it re-attempts, so `telo check` judges its `nonRetryable` (`NON_RETRYABLE_CODE_NOT_THROWN`) and types `retryAfter`'s `error.data` against that slot's throws plus the codes the kind raises into the loop; a malformed annotation is `RETRY_FOR_INVALID`.

  `x-telo-value-schema-from: /<ref>/outputType` (or `inputType`) reads the referenced resource's contract as a contract resolves — its own field, else the nearest declaration along its kind's `extends` — and a member read through such a node, or through any `allOf` of a document-local `$ref`, is judged, so a typo there is `CEL_UNKNOWN_FIELD`.

  A `Telo.Duration` slot may bound its value: `x-telo-type: { name: Telo.Duration, minimum: 0s }`, and likewise `maximum`, `exclusiveMinimum` and `exclusiveMaximum`, each written as a duration or integer milliseconds. A literal outside a bound is refused by `telo check` at a resource's field and at a call's `inputs:`, and the kernel refuses the same value when the resource is created, a computed result after evaluation and a contract at dispatch, each naming the bound and the value (`must be a Telo.Duration at least 0s, not -1s`). The bound is data on the value type's entry (a parameter's `bound`), read by the Node and Rust SDKs alike. The shared retry policy's delays are bounded `minimum: 0s` and a step's `timeout:` `exclusiveMinimum: 0s`, replacing the dedicated `DURATION_OUT_OF_RANGE` check this release had introduced.

  `x-telo-serializable: true` on a slot holding a shape (`x-telo-ref` with `use: schema`, or a JSON-Schema-valued field) says that shape's values are stored or serialized: a shape holding a `Telo.Stream` at any depth is refused by `telo check` (`SCHEMA_NOT_SERIALIZABLE`, naming the path) and when the resource is created (`ERR_SCHEMA_NOT_SERIALIZABLE`); a misplaced or malformed mark is `SERIALIZABLE_ANNOTATION_INVALID`. `DURABLE_UNJOURNALABLE_RESULT` now warns for a declared output holding a stream at any depth, not only at its root.

  `ctx.traceCarrier(ctx?)` returns the current span as W3C Trace Context headers (`{ traceparent, tracestate? }`), or `undefined` when tracing is off: a controller records it with work it stores or sends, and `openSpan(…, { inbound: carrier })` continues it as that span's child, in its trace. The controller protocol gains `Span.Carrier`, and its generation moves to `9`.

  A context binding typed by `x-telo-context-ref-from`, `-from-root` or `-from-ref-kind` keeps the nullability its own node declares (`type: [object, "null"]`), so an unguarded member read through it is `CEL_NULLABLE_ACCESS`.

  `@telorun/sdk` exports the step engine's retry pieces for every holder that runs its own loop over the shared retry policy (a queue worker re-attempting a delivery): `isRetryable(err, nonRetryable?)` — false for a cancellation, a suspension, an ambient contract error, the kernel's verdicts on the call and a listed code — `retryMaxDelayMs(policy)`, `retryErrorView(err)` (the `error` a policy's CEL reads) and `retryAfterMs(policy, err, evaluate, { describe, data? })`, beside the already exported `retryBackoffMs`. The step engine's own retry loop calls the same functions.

  A literal of an encoded value type inside an object typed by `x-telo-value-schema-from` (a timestamp, a duration as text or integer milliseconds, bytes, an unsigned integer) is decoded by the type its referenced shape declares, at a call's `inputs:` and at a config field, where it was refused. A member read through a union — `anyOf: [{ type: "null" }, …]` included — is judged against every alternative that can hold an object, so a typo there is `CEL_UNKNOWN_FIELD`, and a read through a union holding `null` without a guard is `CEL_NULLABLE_ACCESS`. A `Telo.Abstract` extending another module's abstract registers with its ancestors folded in its own scope, so a kind two modules down accepts the fields the root abstract declares at run as `telo check` already did.

### Patch Changes

- Updated dependencies [b9f2b23]
- Updated dependencies [b9f2b23]
- Updated dependencies [bfc0827]
- Updated dependencies [a16bc53]
- Updated dependencies [a16bc53]
- Updated dependencies [bfc0827]
  - @telorun/analyzer@0.129.0
  - @telorun/templating@0.129.0
  - @telorun/cel@0.129.0

## 0.128.0

### Minor Changes

- 9013d2b: Add the built-in `Telo.Sequence`: an ordered list of steps with `with:`, `targets:`, `inputType`, `outputType` and `outputs`, needing no import. `telo builtins Sequence` prints it. The Rust kernel refuses a `Telo.Sequence` resource with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.

  A resource of a kind that inherits its controller is now one instance, created by the nearest ancestor's controller in the context that owns the resource. Without `base:`, everything the resource declares — step targets, CEL reads, `with:` scopes — resolves in its own module, as for a resource of the ancestor; with `base:`, the mapping runs in the module that wrote it, and a `!ref` it writes names that module's resource. A template body, an `inputs:` / `result:` mapping and the controller's own files resolve in the module of the definition holding them.

  `throws:` now resolves to the nearest declaration along `extends`: a kind declaring none throws what its ancestor declares, so a `catches:` naming such a code is no longer refused, and the dispatch exit no longer reports it as undeclared. An `inherit` union reads what the controller receives — what a `base:` mapping builds, a verbatim `self.<path>` standing for the resource's value there — and is unbounded where a mapping computes what it drives.

### Patch Changes

- Updated dependencies [9013d2b]
  - @telorun/analyzer@0.128.0
  - @telorun/cel@0.128.0
  - @telorun/templating@0.128.0

## 0.127.0

### Patch Changes

- Updated dependencies [614124e]
  - @telorun/analyzer@0.127.0
  - @telorun/cel@0.127.0
  - @telorun/templating@0.127.0

## 0.126.0

### Minor Changes

- 769b40d: `!if` and `!switch` outside template bodies now choose: a field's value, a list item (an Application `targets:` item included), a whole resource document and a `with:` scope member each take the branch the application's configuration selects, or nothing. A configuration is one value for every dimension a condition or selector reads — the whole value of a `variables:` entry declared `enum`, `const` or `type: boolean`, a member a `Telo.Url`-style argument closes (`secrets.databaseUrl.scheme`), or the presence of an entry declaring `default: null` — and a library's choice reads its inputs as each import binds them, a literal as a fact and a decidable expression as the importer's own dimensions. `telo check` analyses every configuration and reports each finding once, ending a message that holds in only some of them with the smallest description of those (`(when variables.dialect is postgres)`) and carrying them as `data.configurations`; the checks over the whole application run in each configuration, while a declaration's own checks — its schema, contracts, call inputs and outputs, derived schemas and CEL typing — run once for each distinct combination of its own expansion, the decided inputs it reads, and every declaration it reaches, so a declaration no choice reaches is checked once however many configurations there are; a finding only inside a branch no configuration takes says so and carries `data.configurations: []`. A whole-value chain to a dimension is held to its slot as that configuration's literal, in every eval mode, so a value the slot refuses is a `SCHEMA_VIOLATION` labelled with the configurations it falls outside. A condition may call a module function written in CEL, evaluated as rule conditions evaluate one, its arguments read as the condition's own; a native callee, one reaching a non-deterministic function or one reaching nothing is refused. A library imported more than once is analysed as one instance per import: a reference through each import reaches that import's instance, expanded by its own binding — a reference an exported declaration of a library makes included, and one a shared library makes through its own import — and an open binding is reported at each import writing one. New diagnostics: `BRANCH_UNDECIDABLE` (once per condition, naming every read not decided before boot, or at an import binding a library's choice to one), `BRANCH_CONDITION_INVALID`, `BRANCH_CASE_KEY_INVALID`, `BRANCH_NOT_EXHAUSTIVE`, `BRANCH_CASE_UNREACHABLE` (a warning; the branch is still checked) and `BRANCH_CASE_INVALID` (also for branches mixing a type and an instance under one name). A choice nothing decides — refused, undecidable, or matching no case in a configuration — stands in for its value and claims nothing, so only its own refusal is reported; a declaration-position choice's name is judged once against its namespace, at the level its branches' kinds declare. The kernel resolves the dimension inputs first and refuses a value outside its domain before any resource exists, expands the application's documents — and each imported library's, by that import's inputs — before registering any, so an unchosen branch is never created and its controller never loads, and `Kernel.Starting` carries `{ telo, configuration }`. A library's choice refusals are raised when an import loads it, as `ERR_MANIFEST_VALIDATION_FAILED` carrying each under its own code.

  An input may now be absent: `default: null` on a `variables:` / `secrets:` entry, in an Application or a Library, is accepted whatever its `type:` (it was `DEFAULT_INVALID`), binds `null` when nothing supplies the input, may be supplied as `null` by a parent or an importer, and is read in CEL as nullable — an unguarded member read is `CEL_NULLABLE_ACCESS` where the input may be absent, and none is needed inside a branch proving it present. `default: null` on a `ports:` entry is `DEFAULT_INVALID` and refused at load: a port never admits absence. An optional need's presence (`resources.<need> != null`) and a member its type's field binds to an `enum` / `const` argument (`resources.<need>.url.scheme`) are dimensions too, keyed by the need's path whoever reads it — `resources.Orders.databaseAccess` for a library's need its import leaves to the environment, the root need's key for one forwarded whole from an optional root need, and no dimension for one an import supplies; inside a branch proving a need present it reads as non-null and a `!ref` to it is legal, so `NEED_OPTIONAL_REFERENCED` is reported only in the configurations where the need may be absent, and the kernel raises such a finding as `ERR_NEED_OPTIONAL_REFERENCED`. The kernel reads every need a choice reads from the environment before expanding (`ERR_NEED_PARTIALLY_SUPPLIED` there), `Kernel.Starting`'s `configuration` carries it, and an import's library choices read the needs the import bound. The analyzer exports `inputRequirements`, which derives the configurations requiring each Application input and need — reads in the resources and fields a configuration holds, a kind document's where its kind is instantiated, only the taken arm of a ternary a configuration decides, and a library's need translated through its import — and `requiredWhenOf` / `needDimensionKey` / `inputValueSchema` beside it.

  An application now demands only the inputs and needs the configuration it starts in requires. An Application `variables:` / `secrets:` / `ports:` entry with no `default:` is required in exactly the configurations a manifest read reaches it, and a need that is not optional in exactly those its reads, `!ref`s or import forwards reach — a library's need translated through every import level between it and the application — so a provider chosen by `secrets.openaiApiKey != null` boots on either key alone, and an unmet need is `ERR_NEED_UNMET` naming only the variables the running configuration needs; one nothing supplies and no configuration requires is left out, or bound to nothing, while a value supplied anyway is still read and validated. The kernel resolves, before expanding, the presence of every optional need a library leaves to the environment, so `Kernel.Starting`'s `configuration` carries `resources.<need path>` for each. `telo run <app> --help` marks each input `required`, `required when <sentence>` or nothing, the sentence naming environment variables (`required when OPENAI_API_KEY is unset`, `none of A, B is set`), and lists every need with the variables it is read from and its requirement. `telo needs report` gains `dimensions` (`{ key, values, env }`, the env of a need's presence its required field names plus `TELO_HOST_STATE_DIR` / the URL template host values) and each need's `required` and `requiredWhen`, and its text prints the same sentence; `telo module manifest --json` analyses an application's whole graph and reports each input's derived `required` and `requiredWhen`, a `default` only where one is declared, and `application.dimensions` — an application the analysis refuses prints nothing and exits 1 — and `telo describe` and `telo env template` report the same requiredness. The analyzer's `readApplicationContract` and `renderApplicationUsage` now take the requirements as an argument, and it exports `requirementDimensionsOf`, `requirementDimensions`, `reportedDimensions`, `requirementSentence` and `needEnvNames`.

  A library's `resources:` entry may declare `optional: true`, so a library can offer a default for an instance its importer may or may not hand over: inside the library `resources.<input>` is then nullable, its presence (`resources.<input> != null`) is a dimension of the library's own check, keyed `resources.<input>`, and the default is the library's own declaration-position `!if` on it, created only by an import that omits the input; at an importer whether the import supplies it is a literal fact, so nothing is enumerated and no label is printed, and a need the default alone reads is required only by the imports omitting the input. An optional entry missing at an import is no longer `RESOURCE_INPUT_MISSING`; `!ref <input>` outside a branch proving it present — at a reference slot, a step's target, or forwarded to another import — is the new `RESOURCE_INPUT_OPTIONAL_REFERENCED`, reported at the reference labelled with the configuration it is absent in, at the `imports:` entry of an importer omitting the input for a dependency, and raised by the kernel's import controller as `ERR_RESOURCE_INPUT_OPTIONAL_REFERENCED`. Two imports of a `lifecycle: shared` library, one supplying an optional input and one omitting it, are `SHARED_LIBRARY_CONFLICT` across modules and `ERR_SHARED_LIBRARY_CONFLICT` at boot. A reference through an import alias at a resource's own reference slot (`!ref Lib.table`) is now a hard init-order edge to that import, like a startup read of `resources.<Alias>.<name>`, so a resource handed to an import that holds an export of that same import is `DEPENDENCY_CYCLE` at the import (with a sentence saying why) and `ERR_CIRCULAR_DEPENDENCY` before the resources involved initialize, where it was an unclassified init-loop failure; a step's reference and a kind spelled through an alias stay creation-order edges. `StaticAnalyzer.omittedInputRefusals` is the check the import controller runs. A library's `exports.resources` may re-export (`Inner.db`) an instance its inner library declares behind `!if` / `!switch`: the consumer's reference reaches the instance the inner import's binding chose, `telo check` and `telo run` no longer fail with an uncoded error on it, and an open inner binding is the one `BRANCH_UNDECIDABLE` at that binding.

- 769b40d: `analyze()` takes `within`, a partial assignment in the `data.configurations` entry encoding (a dimension's key → its value; a need's presence `"present"` / `"absent"`; an input's absence `null`), which keeps only the configurations agreeing with it: the analysis covers those, labels each finding among them, leaves out a finding that holds only in configurations outside them, and still reports one that holds in no configuration at all — a branch no configuration takes is checked at a configuration reaching its choice whether or not `within` keeps that configuration, so what it finds is the same under every `within`, a branch nested inside an option `within` leaves out included. The configurations kept are what every judgement of a narrowed analysis is relative to, so narrowed to one configuration it judges every site it keeps once and normalizes no declaration as varying; a site that a branch no configuration takes reads outside its own reach is judged at that branch's configuration for the whole space — once per distinct reading, however many such branches read it, and never by reusing a judgement made only for the configurations kept, which could have held fixed something that configuration varies; this holds in an analysis with no `within` too, so what such a branch finds is the same under every `within`. A key naming no dimension, or a value outside its domain, throws. `StaticAnalyzer.configurationsOf` lists the dimensions of the whole space and the configurations an analysis keeps, together with the union of every configuration's expansion — the one `analyze()` reads, whatever `within` keeps — in which each declaration, field value and list item a choice decides carries the presence condition it is taken under (`expandUnion`, `ConditionSpace`). A label and a `requiredWhen` are now read off one cover of that condition: the blocks are grown in the same order as before, but a block that later blocks already cover is no longer listed. Each label, and each `requiredWhen`, still describes the same configurations.

  Over several configurations, each CEL expression is now type-checked once per distinct set of values it reads, instead of once per configuration or once per declaration. Those values are the inputs the configuration decides, the result types of the steps it reads, and the declarations, regions and references it reads directly or through the annotations covering it — whether any declaration reports observed state included, for an expression reading observed state or written in a kind document or an `imports:` entry, and the whole declaration for an `inputs` read typed by a contract its kind derives from that declaration. Each finding is reported for exactly the configurations those values hold in, so the reported findings and their labels are unchanged. This removes one source of analysis time that multiplied with every independent `!if` / `!switch`: a sequence of steps, each choosing on its own flag and reading the step before, now checks each step's expression a bounded number of times.

  The diagnostics merge now takes findings with presence conditions (`mergeConditionedDiagnostics`). `ConditionedDeclaration` carries the document and place each union declaration is written at. Each union option carries its written place (`AlternativeOption.at`), and `ConditionedExpansion.project` projects any union value to one configuration together with the condition of the options it takes.

  The builders that type a CEL expression no longer receive a list of manifests; they ask for what they read. A `DeclarationRequests` object (`listRequests(manifests)` answers every request from a list) offers two forms: by name (`names`, the scoped rule) and named enumerations (`kindDocuments()`, `moduleDocuments()`, `published()`, `callables()`, `catchScope()`, `referrersOf(m)`). `buildKernelGlobalsIndex`, `observedDeclarations`, `buildObservedStateIndex`, `ModuleFunctionIndex`, `CatchLadder`, `collectScopedManifests`, `TextLanguageScope`, `CelScopeQuery`, `resolveTypeFieldToSchema`, `isTypeKind`, `resolveNamedShape`, `analyzerContractScope`, `buildStepContextSchema` and `manifestRootForResolver` take one in place of a list. Several option fields are renamed with it: `CelScopeInputs.allManifests` becomes `declarations` and gains `shapes`, and drops `referrersOf`, which is now a request. `ContractScope.typeManifestsFor` becomes `declarationsFor`, `NamedShapeScope.typeManifests` becomes `declarations`, and the third argument of `resolveContextAnnotations` is the options object alone, with `allManifests` renamed `declarations`. `manifestListScope` is now `projectionScopeOf(declarations, …)`. `CelScopeQuery` takes the module-call names as its third argument. Name resolution goes through a resolution seam. `resolveRefSentinels` and `resolveShapeRefs` take a `RefResolution` (`listResolution(resources, crossModuleTargets)`) in place of the cross-module target list. `readTemplateConsumers` takes `names` and `buildTemplateForwardViews` a `NameResolution` (`namesResolution(manifests)`). A `ConditionedNameIndex` answers the same lookups over the union, each outcome under the condition it holds in. The union now keeps a branch no configuration takes as an unreachable option. An option carries its local condition and the choices taken to reach it, and an unreachable branch also carries a configuration reaching its choice. `ConditionedExpansion.at` and `project` take a forcing (choice → branch). `project` returns the place map that moves a projected position back to where it is written. No finding or label changes.

  Each distinct set of values a CEL expression reads is now judged in an environment of its own, built from those values alone: the expression's own declaration and every declaration none of the configurations varies, as they stand where those values hold, plus the declarations the values cover — and nothing else. No configuration is analysed to judge an expression any more. Three more reads are captured: the declaration a step invokes, with its contract (`steps.<name>.result` where the invoked declaration's own `outputType` holds a choice); a named shape a contract or a kind's schema names (a `Telo.JsonSchema` with a member under `!if`); and a branch no configuration takes, whose expressions are judged where its choice is reached with the branch taken. A read the values do not cover stops the analysis with an internal error naming the expression and what it asked for, instead of producing a finding about some other configuration. `buildStepContextSchema` takes the steps the judged expression reads and types a step it cannot reach without reading the step's target. `ConditionedExpansion` gains `takenAt` and `relocatorOf`, `ConditionedNameIndex` exposes its condition `space`, `CatchLadder` gains `holdsCatchEntryAt`, and `observeAnalysisRuns` reports each analysis pass with its purpose. A read of a declared `resources` entry whose content the values do not cover stops the analysis however it reads the entry, the whole value included (`resources.x != null`). Named shapes no configuration varies are the only ones the registry keeps between passes: each configuration's pass holds the others to itself, and outside a pass reading one is an internal error, so no configuration is checked against another's shape — and an expression typed through a shape a kind reaches by `$ref: telo://…`, in a contract or in a context its schema declares, is judged by where that shape varies. A `!ref` inside a branch no configuration takes resolves to what that branch declares (`ConditionedNameIndex.locateAt` / `inModuleAt`, over a `Witness`), so a step there is typed from a target the branch itself declares; `ChoiceReading.standIns` takes the forced choices, and `visitManifest` takes the named-shape lookup it reads schemas through (`shapes`).

  Building those environments no longer costs the size of the application per expression judged. Each declaration is normalized once per distinct content and outcome of the references it stamps, and two judgements reading equal content share the same normalized declaration. A declaration no configuration varies and whose references resolve one way everywhere is normalized once per analysis and shared beneath every judgement; a judgement holds only the declarations its values cover. The typed CEL environment is cached for the whole analysis by the content it is built from (`CelScopeInputs.typedEnvironments`), in place of a cache keyed by manifest identity, so equal environments are built once across judgements. An application padded with a thousand declarations no configuration varies, each holding one expression, now takes time linear in their number, where it grew with their square. `ConditionedNameIndex` gains `locateFixed` / `inModuleFixed`, telling a lookup whose outcome is the same at every witness. No finding or label changes.

  `AnalysisRegistry.forConfiguration(expanded)` is a read-only view of the registry as one running configuration holds it, beside `forModule`: a named shape no configuration varies is answered by the shared registry, one that varies by the shapes `expanded` declares (canonical in their module, `extends` folded, a library's beside), built by the function the analysis reads a witness's shapes with. Its `shapeLookup`, `referenceSitesOf`, `referencePositionsOf` and `refFieldsForResource` read through it. The kernel holds one view per module context — the root's from the running configuration's expansion, each import's from its own — and reads every named shape for a kind through the view of the context declaring it, so a kind reaching a shape that varies gets that configuration's eval paths, accessor sites and regions at `create()`, as `telo check` reads them there. A load that hits the analysis stamp now promotes to the shared registry only the shapes no configuration varies, as a cold load does.

  A declaration's own schema checks — its configuration against its kind's schema (projections resolved, decided inputs as their literals), each `x-telo-value-schema-from` slot, a module file named at a host-path slot, and a `Telo.Abstract`'s shape — are now judged once per distinct set of values they read, outside every configuration's analysis: the declaration's content where those values hold, the named shapes its kind's schema reaches, the inputs it holds as literals, and what the annotations in it read. A choice in one part of a declaration is cut out into a region judged on its own where every schema node on the way reads its members one by one (`properties`, `patternProperties`, `additionalProperties`, `propertyNames`, list `items`, `type`, scalar `enum` / `const`, annotations, `allOf`); a keyword relating members (`oneOf`, count bounds, `required` naming a member the choice may leave out, …) keeps the choice with the node it relates. A declaration whose value a named shape refuses only where a choice leaves a member out of that shape is now reported for exactly those configurations, where it used to be reported for all of them. `collectValueSchemaIssues` and `valueSchemaSites` take the declarations a named type resolves against as a `DeclarationRequests` (`types`) in place of a list. A step invoking a member of its own `with:` scope is typed from that member as each configuration declares it. The kernel reads every declaration's reference sites — for data views, catalog sets, injection and need observations — through the configuration view of the module that declared it, and a view and the registry no longer evict each other's cached sites.

  Every other check of a declaration's own is now judged the same way, outside every configuration's analysis, and the per-declaration signatures that gated them are removed: its inline declarations, a template's entry points against the contracts they meet, a contract slot typed by a projection that does not resolve, a module call where nothing binds one, what a reference slot's target returns and is given, a step's arguments and a live value a retry would lose, its bindings' names, its accessor fields, browser exports and expressions at or above a reference slot, a kind document's or named shape's annotations, a matcher no accessor can satisfy, and each expression's fit to the slot it flows into. These relate a declaration's parts, so each is judged over the whole declaration as a set of values projects it: its content there, the declarations its references name and what those name in turn, what its contracts read, and what each of its expressions was typed as where those values hold. An expression is now held to its slot as each configuration declares the slot — a value at a member of a named shape whose type a choice decides is reported for exactly the configurations it does not fit, where it was not reported at all. `DerivedSlotContext.typeManifests` becomes `types` (a `DeclarationRequests`), and so does the host field of `AnalysisRegistry.derivedSlotsOf` and `namedShapeOf`. The kernel now reads a declaration's reference positions — where it refuses an expression with `ERR_REF_SLOT_COMPUTED` — through the view of the module that declared it, as it reads its sites: a library's kind declared in the application with an expression at its reference slot is refused at creation, where the kernel used to evaluate the expression and leave data at the slot.

  A kind document's or named shape's annotations, and a template definition's entry points (`inputs:` against its dispatch target, `result:` against its own output contract), are now judged per instance rather than over the whole declaration. Each instance is identified by the written place of what it compares (its anchor): `schema` for the first, and `inputs` or `result` for the second. It is judged once per distinct set of values it reads: the anchor as those values hold it, the places of its declaration it declares it reads, the inputs its expressions read, what the annotations in force at it read, and the declarations its references and named shapes name. Where to judge comes from a census by position. One pass reads a declaration at its first configuration, and one more reads each choice branch not taken there, at the first configuration taking it (forced where none does), so each written place is read once whatever the number of choices. A judgement no longer normalizes its declaration whole: it normalizes the anchor's region and each read place's region on its own, a manifest holding only the declaration's `kind`, `metadata`, the way to the region, and the region. Its rule receives that one instance, and asking for any place of the declaration it does not declare stops the analysis with an internal error. While each configuration is still analysed, its pass marks where each instance's findings go, and an instance there that the census does not hold is an internal error. `observeRelationParity` reports, at every configuration and every forced branch, where the census or a region read on its own differs from the declaration normalized whole. No finding or label changes.

  Every other check relating a declaration's parts is now judged per instance in the same way, and no check is keyed by a declaration's whole content any more: an inline declaration left in place (at the inline value), a contract slot typed by a projection that does not resolve (at the contract the declaration writes, or at the declaration where its kind's contract derives from it), a module call where nothing binds one (at the text), what a reference slot's target returns and the arguments its `inputs:` names (at the slot), a step's arguments and a live value a retry would lose (at the step), a bindings field's names (at the field, and at `kind` for a kind pointing the annotation at several fields), an accessor field, a browser export (at the object holding it and the entry it names) and an expression at or above a reference slot (at that place), a matcher no accessor can satisfy (at the matcher), and each expression's fit to the slots it flows into (at the expression). A sequence of steps each choosing on its own flag is now judged a bounded number of times per step, where it was judged once per configuration. A judgement reads, beside its anchor and the places it declares, the declarations its references name, what its expressions were typed as, the steps whose results it forwards, the scopes declared on the way to it — through which its names resolve and into which extraction places what it draws out — and what each object on the way to it holds beside it, which selects a union branch there; any other read stops the analysis with an internal error. A named shape some configuration varies is read with every option of its choices kept while instances are found, and as each configuration holds it when one is judged. A declaration holding a resource of a templated kind keeps one judgement over the whole declaration, for the relations its forward views hold. No finding or label changes.

  A declaration's own schema checks now read a reference by what it resolves to — whether it resolves, and to which kind and declaration — never by the content of the declaration it names, so an application whose boot target names a sequence of choices is judged once rather than once per combination of them; a reference read through an annotation that crosses it still reads what it names. Identifier names (a declaration's own name, its module's `variables:` / `secrets:` / `ports:` / `resources:` / `needs:` keys, a function's parameters and its steps' names) are judged with a declaration's schema checks, once per distinct value, and no longer in each configuration. No finding or label changes.

  A relation judgement no longer reads what another instance of its own check judges: each region it reads — its anchor, the places it declares it reads, and the steps whose results it forwards — holds a stand-in in place of every instance of the same check nested beneath it, at that instance's position whatever any configuration takes there, so a step holding a list of steps, each choosing on its own flag, is judged once rather than once per combination of them; a rule needing anything of such a place must declare it as a read. `ConditionedExpansion.carve` returns a union value with places replaced by a stand-in, read by a projection as the union is. `observeRelationParity` also reports, for each instance, where its findings judged on the regions with those places carved differ from its findings judged on the same regions whole, and where a carved region read on its own differs from the declaration normalized whole with the same places carved. No finding or label changes.

  A CEL expression's judgement reads its module's inputs as that module's globals, built once from its whole document, with only the inputs the expression reads narrowed to what the configuration decides laid over them; no judgement holds a module document any more, so declaring more inputs no longer makes every expression's judgement larger or slower. `observeRelationParity` also reports, for each CEL expression and each declaration's own-check site, where its findings judged that way differ from its findings judged on its declarations whole with the module documents whole and the configuration's narrowing whole (`keySites` counts the sites compared). No finding or label changes.

  A declaration's own schema checks are now judged, for each distinct set of values they read, on the region of the declaration the check covers rather than on the whole declaration: the part of it no choice cuts away, with each part judged on its own replaced by a placeholder, plus the places the annotations and contracts in it read beyond it. A sequence of steps each choosing on its own flag is now checked step by step on that step alone, and the sequence on its own fields with one placeholder per step, so the work per check no longer grows with the number of steps. No finding or label changes.

  A read of a step name no step in the sequence carries, such as a misspelled `steps.frist.result`, is now judged once for each set of step names the configurations give the sequence, so its `CEL_UNKNOWN_FIELD` lists the step names of the configurations it is reported for. Before, it was judged once and listed the step names of one configuration for every configuration. A read of a step that is there, by contrast, still depends only on that step and does not split by which optional steps beside it are present.

  Every step body's `steps` is now one closed record in the CEL environment, whatever its steps produce, and the step context's schema never judges a step name. A misspelled step name in a body whose steps all dispatch, such as `steps.frist.result` beside `first` and `second`, is still one `CEL_UNKNOWN_FIELD`, now worded `"frist" is not declared here (declared: first, second)` and decided by the type checker at the misspelled member, where it was `'steps.frist' is not defined (available: first, second)` from the context schema; a body producing no result refuses every step name the same way. A named repeat's `steps.<name>` is typed by its shape — a map of `{ result }` by element key for a map source, untyped for a list source — so a misspelled member after `steps.<name>[k]` is refused. A step whose `value:` is one expression has its result typed once, by what the expression checks to where the step is written — a step inside a `catch:` sees `error` — and every reader takes that type, where it used to be re-checked in each reader's own scope; steps reading each other read each other as `dyn`, whichever order they are written in. A result typed where it is read could be given a type its own site never gives it, so such a reader may lose a finding that was wrong, and one whose producer types differently where it is written may gain one. `buildStepContextSchema` marks the context it returns, which `buildTypedCelEnvironment` registers as the closed record, and `KeyCost` gains `step-result-probe`, one per producer typed.

  A CEL expression's judgement now normalizes only its region of the declaration: the expression, the places its annotations and contracts read beyond it, the steps it reads, the declaration's `inputType` and the scopes on the way. A step it reads whose value is one expression another judgement types is held as a stand-in carrying that judgement's result type, so a sequence of steps each choosing on its own flag and reading the step before is judged on that step and the one it reads, whatever the number of steps; the `steps` record lists the step names the judgement covers, every name where it reads one no step carries. A kind document's expressions, a template body's, and those of a declaration holding a resource of a templated kind are still judged on their declaration whole. `CelScopeInputs.stepNamesAt` gives the names a resource's `steps` record lists beyond the steps it holds. No finding or label changes.

  A step whose `value:` is tagged now has its result typed by that step alone, once, as the pair of the type its value records and the schema a plain chain forwards, both resolved where the step is written; every reader takes that pair. A step forwarding another step's result (`!cel "steps.s0.result"`) or an input (`!cel "inputs.cfg"`) carries on the schema its own site resolves — references followed, `inputs` read from the resolved input contract, the kind's included — so a member read below a forwarded result is now checked where the source's declared shape was missed before: a forward of an input the kind's own `inputType` declares closed, with no `inputType` on the instance, now refuses `steps.fwd.result.missing` with `CEL_UNKNOWN_FIELD`. A step whose value is `!interpolate` now has a `string` result, so `steps.text.result * 2` is `CEL_TYPE_ERROR` where it was accepted. A forward of a literal step keeps the literal's closed record, as before. Over several configurations, a forward of a result whose declared shape a choice decides is now judged per shape, so a member it leaves out is reported for exactly the configurations leaving it out, where it was reported for all of them; and a chain of forwards no longer makes each read of the chain's end larger with the chain's length. `CelScopeResolver.stepsReadAt` gives the `steps` record a site reads.

  A schema finding's message now quotes the place it is reported at, as written: a finding inside a list item a choice includes, or after one, quotes the written index and branch (`/targets/1/then/timeout must be >= 1`), where it used to quote the index one configuration's expansion gave it (`/targets/0/timeout`) and so read differently per configuration. Manifests without choices read as before. Each judgement over configurations is also keyed by where a place is written rather than by that projected index, so a list item after an `!if` item is judged once rather than once per number of items before it, and a site a configuration leaves out reads nothing. The same holds for the messages that quote a dotted path: a reference or step `invoke:` that does not resolve or has the wrong kind (`reference at 'targets[1].then'`), a value held to the type declared elsewhere on the resource, a template body entry's target mismatch, a scope member's schema finding and a schema matched against an accessor it can never hold for, which names both places (`the schema at 'content.children[1].then.shown.matches' can never hold for 'content.children[1].then.shown.at'`). Each quotes the place as written, after or inside a choice, where it quoted the index one configuration's expansion gave it. `data.quotedPlace`, which a message quoting its place carries beside `data.path`, is now a list with one entry per place the message writes.

  Every forward view is built by one builder (`buildForwardViews`), which works over the union of every configuration as well as over one configuration's declarations. Over the union it is lifted: a forwarded value keeps the options its choices give it, moved to where the consumer wrote it; a body `!if` / `!switch` whose read some configurations vary is an option node, one option per outcome; an item a `!for-each` emits for an element some configurations leave out, or place elsewhere, holds only where it is that element; and a reference the path crosses names each declaration it can resolve to, under the condition it resolves there. `ConditionedExpansion` holds the views beside its declarations (`views`, `ConditionedView`: its consumer and its condition, the consumer's AND the body options it is built through), registers containers it did not build (`hold`), tells where a declaration is written (`placeOf`), and projects a container from its own written place; an option and a place mapping may be `exact`, reporting everything beneath it at the option itself. `StaticAnalyzer.configurationsOf` returns the union with its views and `viewsAt(assignment)`, the views of that configuration's own expansion. `ChoiceReading.valueOutcomes` gives every value an expression takes over a space, each with its condition; `TemplateExpander` gains `space`, `branches` and `keys` and `LoopElement` a `holding`, read only by a lifted expansion; `createConsumerExpander` and `readTemplateConsumers` take `lift` (`ConsumerLift`). A finding about a view is now placed by the view's place map, through the same rendering every other relocation uses, in place of `TemplateForwardViews.mapDiagnostics` (now `placed`): a forwarded finding whose message quotes a place now quotes it where the consumer wrote it, where it quoted the entry's own place. No other finding or label changes.

  A forwarded expression is now typed where the view holds it, once per key of that view's site, so a finding inside a forwarded value carries the full condition it holds under: a forwarded step reading another step is labelled with both steps' choices (`(when variables.flag1 is false and variables.flag2 is true)`), where it named only its own. One written place may now be several CEL sites — the consumer's own expression where no view holds it, and each view holding it where that view holds — so an expression a body forwards only where a consumer field says so is judged as the entry's field there and as the consumer's elsewhere. A view keeps a forwarded value's branch no configuration takes, so that branch is judged as the entry's field too. `ConditionedView` gains `upstream`, the declaration it was built from, and `StaticAnalyzer.configurationsOf`'s `viewsAt` takes a forcing, giving the views of a branch no configuration takes. Where several sites share a written place, what each expression was typed as is read in the order a run meets them — each by its position in the layout of forward views the run lists, every view's own, then what its slots drew out — so a declaration drawn out of one entry's view and held in place by another's is judged on its own typing. A value a body forwards across a reference into a resource that holds a choice (`steps: !cel "self.src.steps"`, `holder` holding an `!if`) is now checked, where it stopped the analysis with an internal error; each judgement over the consumer reads the places the forward crosses into, never the referent whole, and `ConditionedView` gains `crossed`, every reference its forwards read across.

  A consumer of a templated kind written beneath another declaration — inline at a reference slot or as a step's target, at any depth, or as a `with:` member — now gets its forward views in the union too, each under the consumer's own condition AND the options on the way to it, so its forwarded expressions are typed once per distinct reading, like a top-level consumer's, where every expression of the declaration holding it was judged on that declaration whole; such a finding is now labelled with the configurations it holds in, where it could hold in every one (`(when variables.flag1 is false)` on a step a forwarded choice types). `ConditionedDeclaration` gains `declaredIn`, the declaration of the union a nested consumer is written in, and `StaticAnalyzer.configurationsOf`'s `viewsAt` gives exactly the views a configuration's own run builds, nested consumers included. A finding about a declaration drawn out of a view now quotes its place re-rooted at the consumer that wrote it (`'value'` at `steps[0].invoke.value.else`), where it quoted it from the drawn-out declaration.

  A nested consumer is identified by where it is written. A `with:` member consumer's forward that crosses a reference now resolves it in the member's scope, as the run resolves it: `src: !ref src` naming a sibling member reads that member, shadowing a module-level `src`, where it read the module-level one or stopped the analysis with an internal error, and a choice in that member's forwarded value is checked at the reference. Where expressions drawn out at different depths of one view share a written place, each is read in the order a run meets it by its own position in the layout (`CelOccurrenceFacts.layout`, in place of `CelSiteVerdict.layout`, one position per judgement).

  A finding inside a declaration written inline now names the declaration the author wrote and quotes the full written path: an inline `Run.Sequence` step target's CEL error reads `Run.Sequence/holder: CEL at 'steps[1].invoke.steps[0].inputs.a' …` in every configuration, where it named a generated name that followed the step's projected index and quoted the place relative to the extraction. The same holds for a forwarded value reported at an inline consumer. No generated name appears in a message label or in the `available:` list of an unknown `resources.<name>`, and a quoted place is the `data.path` it is reported at, except a place relative to a template body entry or to a `with:` member the author named. A step target's contract mismatch names an inline target as "the inline Run.Sequence" where it named the generated name.

  A zone refusal names an inline declaration as "the inline GraphLayers.NodeConflicts" where it named the generated name (the origin, each hop of the path, the region provider and the contained resource), and a throws-coverage finding about an inline handler reads "handler the inline Run.Sequence". A rule that did not run (`RESOURCE_RULE_SKIPPED`, `REFERRER_RULE_SKIPPED`) at a place inside an inline declaration quotes it as the full written path.

  Checking a resource that reads across a reference — a step's target, or a forward through a reference slot (`steps: !cel "self.src.steps"`) — now holds the referenced declaration only as the places it reads there (the target's `outputType` and `inputType`, the steps forwarded), never the declaration whole, so its CEL and schema checks no longer grow with the size of the declaration it names. A step reading the result of a target that declares no output contract, whose contract its kind derives from a value slot (a `Run.Value`'s `value:`, a `Run.Sequence`'s `outputs:`), is now checked against that slot as each configuration writes it: `steps.made.result.x` over a `value:` a flag chooses between `{ x: 1 }` and `{ y: 1 }` is reported where the flag is false only, where it was reported in every configuration.

  An expression reading another resource by name — `resources.<name>.<field>`, a bare `resources[…]`, or a module call (`Self.fn(x)`) — now holds the declaration it names only as the places its reading is typed from: a resource's identity, its `outputType` / `inputType` and the value slot its kind derives an output contract from; a function's `params`, `returns` and body, and the functions that body calls in turn. Its type checks no longer grow with the size of the declarations it reads, and a declaration a choice varies only outside those places no longer splits the expression's checks into one per configuration. The reported findings are unchanged.

  A check an annotation makes through a reference — a resource rule's `resolve:` pointer (and a referrer rule's `resolveSelf:`) continuing into what a slot names, a text catalog set reaching the catalogs of the resources it names, a zone requirement whose correlation key crosses a reference, a value held to the types at a location past a reference, a catch list answering for what the resource drives, an accessor chain's typing — now holds each declaration it reaches only as the places its reader reads there: the members a rule's condition reads and which of the declaration's fields hold an expression, the catalogs and catalog sets its kind marks, the rest of the pointer, the reference slots, step bodies and scopes it drives others from, the contracts a dispatch to it is typed by. A named shape is still read whole. These checks no longer grow with the size of the declarations they read through, and a declaration a choice varies only outside those places no longer splits them into one per configuration. The reported findings are unchanged.

  The same holds for every other annotation that reads through a reference: a boot target or a slot (`x-telo-ref`), a region typed from what a reference names (`x-telo-context-ref-from`, `-from`, `-from-root`, `-parameters-from`, `-from-ref-kind`, the element and collection bindings), a slot typed from its anchor (`x-telo-schema-from`), a scope (`x-telo-scope`), a function's `returns`, a bindings field, an item-fills list, a child application's inputs, a provided zone's correlation key, a contract and a projection (`x-telo-schema-projection-from`, read through the kind's own projection: its entries, and the fields an entry's reference takes its values from) — and every annotation that reads whoever references the resource (`x-telo-context-from-referrer`, a zone requirement, a referrer rule), which now holds each referrer as the places holding the reference and what its reader reads there: the scope in force at those places, or the members a referrer rule reads. Each holds the declarations it reads as their identity and the places it reads in them, so its checks no longer grow with the size of those declarations, and a declaration a choice varies elsewhere no longer splits them into one per configuration. The reported findings are unchanged.

  The checks relating parts of one declaration read the declarations they name the same way: an inline declaration left in place at a step, a contract projected from what a reference names, a template's top-level `inputs:` against the input contract of the body entry it dispatches, a value held to a type past a reference, and a call's arguments against its target's input contract. Each holds a named declaration as its identity and the places its check reads there — a call target as what its contract reads, including an input contract derived from a field of the target and what that field names — and never the declaration whole, a named shape aside. These checks no longer grow with the size of the declarations they name, and a declaration a choice varies elsewhere no longer splits them into one per configuration. The reported findings are unchanged.

  A templated kind's own checks read what its body names the way any declaration's do: a reference in a body entry is resolved by the body's own lookup — a sibling entry read as part of the definition, any other declaration as what the reference resolves to and the places the annotations reading it name there — and only a named shape is read whole. A declaration a body entry names no longer splits the definition's checks into one per configuration where a choice varies it elsewhere, and those checks no longer grow with its size. A declaration is now read whole as a named shape only when it is one, whatever schema, contract or annotation reached its name. The reported findings are unchanged.

  A declaration's checks read the scopes declared on the way to what they judge — a sequence's `with:` above a step — by the names declared there: each member as its `kind` and `metadata`, and a member's own content only where a check reads it, such as the contract of a member a step invokes or a member a `resources.<name>` read names. A `with:` member nothing else reads no longer splits its holder's other checks into one per configuration where a choice inside it varies, and those checks no longer grow with the member's size. A forward that crosses a reference held by a `with:` member (`self.src.src.steps` through two members) is read in the declaration holding that member, so the checks of that declaration follow the choices of the member the reference names.

  A forward view's own checks — its configuration against the body entry's kind, as the consumer forwards it — are now judged on the view's own regions, cut at the choices its forwarded values hold the way any declaration's are, instead of with the consumer's checks: a choice in one forwarded value no longer splits the checks of the consumer and of its other forwarded values into one per configuration, and the consumer's own checks no longer build its views. A view is identified by its consumer and the body entries leading to it, never by its position among the consumer's views, so an entry a choice declares ahead of another no longer moves what a finding about the later one is attached to. A finding a view repeats that the analysis already reports at the same place is still reported once. The reported findings are unchanged.

  A declaration written inline — at a reference slot, or as a step's target — now has its own schema checks cut at the choices it holds as a declaration of its own kind is, since its holder's schema judges only the reference left in its place: an inline `Run.Sequence` step target whose steps each choose on a flag is judged once per step and flag value, no longer once for every combination of them, including where a choice between that inline declaration and a reference stands at the step. A `with:` member is judged by its holder's schema and its own kind's together, so a choice inside a member is no longer judged apart from a holder's scope field that relates the member's content — a holder whose scope field's `items` hold a member's field to a `oneOf` reports that member's field where a choice inside it breaks the `oneOf`, which it missed. Which objects are declarations of their own is what the configuration runs analyse as one — an object holding a `kind` anywhere else is judged by its holder's schema alone — decided by one enumeration of the declaration for each configuration that takes them together.

  The relations a forward view holds — a forwarded step checked against the entry that receives it, a forwarded value fitted to its slot — are judged at relation sites of their own, one per instance and each keyed by what it reads, as a declaration's are, instead of as one site holding the whole declaration that builds its views: a choice in one forwarded value no longer splits the relation checks of the consumer and of its other forwarded values into one per configuration. A view's instances are found where their findings are reported — the consumer and the body entries leading to it — so an entry a choice declares ahead of another moves nothing, and a finding a view repeats that the analysis already reports at the same place is still reported once. A value a loop binding forwards that is a reference now makes the view the kernel builds from it where the union lacked one, and a region inside a value forwarded across a reference is written at that value itself, as the whole view's places write it. The reported findings are unchanged. A site marker standing for a view's relation instance is no longer dropped as a duplicate of its consumer's marker at the same place, and a relation key replays what an expression was typed as by its own text among the expressions of one forwarded place, so a type error in a forwarded value in a branch no configuration takes is reported again.

  A step whose target is a declaration written inline, and any other relation check reading an inline declaration it follows into, now keys that check on the places it reads of the declaration — the target's `kind`, `metadata`, its contracts and its re-attempt fields — and carves the rest of the declaration out of the check's region, since the declaration's own kind judges what it holds and its holder only reads the reference left in its place (the same restart the schema checks make): a sequence whose inline target holds a choice per step is judged once per step's relation, no longer once for every combination of them. Which declaration is drawn out of its holder is the configuration runs' enumeration, never an object's shape. The reported findings are unchanged.

  A kind's resource rules (`x-telo-resource-rules`) are now judged once per distinct set of values they read, outside every configuration's analysis, as a relation group of their own: the places of the declaration their conditions and `in:` pointers reach (a chain through a comprehension's or `cel.bind`'s variable followed to the member it reads, `this` through a repeated group the list it ranges over, a declaration whole only for a read of the root) and, by name, what each `resolve:` pointer reaches in the declarations it crosses into. A rule's violation is reported for exactly the configurations in which the member it reads is what it is; the rule no longer splits the CEL and schema keys of the declaration it judges. A rule that failed to evaluate is still reported once per declaring kind, and a rule no resource of its kind exercised once per running configuration. `analyzerPeerBinder` takes the `DeclarationRequests` it resolves references through in place of a manifest list, and `RelationDoor` gains `functions`. A rule condition calling a module function is judged in a configuration's key like any other: the group declares the functions its conditions call (`RelationReads.calls`) and the key reads each callee by name, where the call used to be unbound for a function the key did not hold. `RelationReaderScope` gains `moduleNames`. `observeRuleEvaluations` reports every evaluation of a rule family, and whether a configuration run made it, for whoever counts them. A rule's presence test on the declaration itself (`has(self.port)`) reads that member, not the declaration whole, and a forward view's rules are judged at the view (anchored at the first field they read that the view holds), so a value a template hands its entry is checked against the entry kind's rules.

  Three whole-application passes carry presence conditions: each runs once over the union of every configuration's expansion and answers its findings with the configurations each holds in, where it used to run once per configuration. `DUPLICATE_RESOURCE_NAME` between declarations at module level is reported at the later of two present declarations of a name against the earliest present one, in the configurations holding both and no earlier one. `UNUSED_DECLARATION` holds in every configuration, since an expression counts as a read whichever branch it is written in. `SINK_UNATTACHED` holds where the sink is declared and no declaration present beside it references it: a reference is an edge of the call graph, read off each declaration as it stands under every combination of choices a reference sits beneath (a `!ref` in a kind document's template body or in a step's plain value attaches nothing), whose name the conditioned name index resolves to the sink, where that combination and the resolution hold. A configuration run reads the findings back from the pass's table in the raw form its own findings take, so they are relocated and labelled like the rest of its findings. Collisions inside a scope and sinks declared in a scope are still judged by the configuration run. `observeConditionedPasses` reports every run of these passes, and whether a configuration run made it, for whoever counts them. Two configuration fixtures are added: `sink-attachment-choice.yaml` and `sink-attachment-reference-choice.yaml`, and `unused-declaration-choice.yaml`. `OBSERVED_STATE_REQUIRED_FORBIDDEN` is the fourth such pass: a kind document is the same in every configuration, so it holds in all of them and is judged once.

- 769b40d: The expansion tags `!if`, `!switch` and `!for-each` and the `...` splice key are read by every loader, and a misplaced or misshapen one is refused before the app runs. Each tag sits on a mapping and loads as that mapping with the marker `__expand` first; `...` is a plain key; studio's save, `telo migrate` and `telo publish` write all of them back where they were written. A tag where nothing is chosen (`BRANCH_POSITION_INVALID`: a module document outside `targets:`, a kind document outside its template body, a file's first document), a repeat outside a template body (`REPEAT_OUTSIDE_TEMPLATE`), a repeat at a field's value or a `...` key holding no repeat (`REPEAT_POSITION_INVALID`), and a tag mapping that does not fit its position (`BRANCH_SHAPE_INVALID` / `REPEAT_SHAPE_INVALID`, held to the eight new built-in fragments `IfValue` … `ForEachStepRepeat`) are each reported once, at the tag, with nothing else reported beneath it; a library's are refused when an import loads it, as `ERR_MANIFEST_VALIDATION_FAILED` carrying each under its own code, which an import's refusal of a library it analyzes now carries too. `!ref` gains its indexed form, `!ref <family>[<binding>.key]`: the `!ref` engine owns the grammar, the loader attaches its verdict to the sentinel (`parsed` or `refusal`), a text outside it is `REF_MEMBER_INVALID`, and every resolved reference carries `indexes` (`KindRef.indexes` in `@telorun/sdk`, whose `refSentinelTarget` reads the verdict and refuses an indexed or refused sentinel as `ERR_REF_UNRESOLVED`). The Rust loader reads the same sentinels in the same key order and the Rust kernel refuses every expansion construct as `ERR_UNSUPPORTED_MANIFEST_FEATURE`. The parsed-YAML cache format moves to 2. A `Telo.Definition` whose `schema:` holds a refused expansion construct reports that refusal alone: the body's reads of `self` are no longer reported as consequences.
- 9c17f98: A failure can now say which of its inputs it is about, and a caller can say where it wrote those inputs. An `InvokeError` takes an optional `inputPointer` — a JSON Pointer into the inputs of the dispatch that raised it (`/expected/rows`) — and carries a `location` (`{ kind, name, module?, pointer? }`, the resource whose declaration holds the offending value and a pointer into it) that is only ever attached once: the first location given is kept. An invocation context may carry `inputsAt`, a JSON Pointer to where the calling resource's declaration writes this call's inputs (`/steps/1/inputs`); it belongs to the one dispatch carrying it, so a context derived from it for another call drops it unless restated. Neither member reaches a `catch:` branch's `error`, nor an error's JSON. A step body run with the place its list is written (`/steps`) sends every invoke step's `inputsAt` — branches, loop bodies, switch cases (keys escaped), and `try:` / `catch:` / `finally:` included — and a body run without one sends none — never the `inputsAt` its own invocation arrived with. A step whose target is an instance no dispatch identifies is sent no `inputsAt`, and marks a pointer raised there as one no dispatch exit may anchor, rethrowing the failure unchanged. The controller protocol gains these as additive members within generation `telo-7`: `inputsAt` on the `Dispatch.Invoke` / `Dispatch.InvokeResolved` context, and `inputPointer` and `location` on a failure.

  `telo run` and a child run (`Test.Suite`, `Assert.Manifest`) now report a failure that left a step's dispatch at the place it was caused: `<file>:<line>:<col>  error  <message>  <code>`, the node inside the failing step's `inputs:` — the first difference of an `Assert.Equals`, the field an `inputType` refuses — in the innermost sequence that ran it, whether the target is declared inline or by `!ref`, and an inline boot target's `targets[<i>].inputs`. The kernel attaches the `location` where an unlocated failure leaves a dispatch, naming the resource whose controller issued it (an `ERR_EXECUTION_FAILED` wrap's diagnostic carries it too, as `RuntimeDiagnostic.location`), and `Kernel.failureDiagnostics(err)` answers the diagnostics a failure is reported with, each located one carrying the `origin` the analyzer's `locateDiagnostic` resolves. A position is given only where the running declaration provably is the written one — a step a template body declares, the parent an inherited kind builds, or a step list an `!if` / `!for-each` reshaped names the resource and gives no position. A refused child's stderr (controller protocol §9.2) writes that position before the located failure's line. The analyzer exports `writtenFailureSite`, the resolution behind it.

- 9c17f98: A reference read from a declaration means what it means where it was written. Every reference to a named shape now carries the shape's canonical id (`$ref: "telo:<module>/<Type>"`) beside it, set in the module that wrote it and kept by every later reading, so a controller reading a model out of another module's declaration reads that module's shape; and `ctx.lookupSchema` reads a bare type name as the asking resource's module's shape before any same-named shape another module registered. Where two modules declared a shape of the same name, a collection whose filters or relations `telo check` accepted was refused at boot, or judged against the other module's shape. `ctx.resolveDeclaredManifest(name, alias, holder)` resolves a name read off `holder` — a declaration a lookup returned — in the scope of the module that declared it, its own imports' aliases included; a holder the runtime did not hand out is refused with `ERR_REF_UNRESOLVED`. The controller protocol's `Ref.Declaration` carries the same as additive members of `telo-7`: an answer's `declaration` handle and a request's `holder`. A rule's `resolve:` pointer continuing through a collection whose entries hold a reference (`/table/foreignKeys/*/references/table`) now reads the declaration each entry names, where it used to stop at the collection.
- 9c17f98: A reference at a `use: schema` slot is now a declaration read. The kernel never puts the target's instance there and never makes the holder wait for its target, so a resource whose `use: schema` slot names itself, or two resources naming each other, boot where they used to fail with `ERR_LOCAL_REF_PENDING` while `telo check` passed. The holder receives the reference as written and reads through it from declarations: `ctx.resolveDeclaredManifest` returns the target's fields, and `ctx.lookupSchema` returns a named shape's schema with its `extends` parents folded, from the shape's declaration when it has not been created yet. A controller that read the live instance out of a `use: schema` slot must read the declaration instead. Such a reference no longer orders teardown, and editing its target still re-creates the holder. A template body's bare `self.<path>` that continues past such a reference reads the declaration it names, resolved in the module that wrote the reference; past any reference, at `telo check` and at boot alike, a named shape is read with its `extends` folded, so a forward of an inherited property is checked as it runs. A literal in a call's `inputs:` written in its plain encoding (RFC 3339 text at a `Telo.Timestamp`) is still read as the instance when the called resource is a library's export whose `inputType` is written inline: the shape the analysis extracted from it is answered from the analysis, since no document holds it.
- 769b40d: A template body's `!if`, `!switch` and `!for-each` are now checked. `telo check` checks a `Telo.Definition`'s body with no consumer: every `!for-each` in a list or under a `...` splice emits one representative element, its binding (`each`, or the name `as:` gives) a closed record of `value` typed from the source's element schema, `index`, and `key` for a map source only, in scope in every expression its `emit:` holds; every branch of every choice is checked, a choice over a closed domain (`enum`, `const`, boolean — at a `self.` path, a binding's element, past a reference into the referenced kind's own schema, or a module input) for exhaustiveness, reachability and case keys, and a comparison of open values as an atom — two conditions written as the same comparison, or its negation, take matching branches. The body is expanded once per assignment of the choices that decide which entries exist, their kinds or the references they hold, and each entry once per assignment of what it reads, so an entry's checks do not multiply with choices it cannot meet. A finding arising for only some values ends with them (`(when self.mode is b)`, `(when 'self.a < self.b' is false)`), and carries `data.configurations` only for the module inputs it varies over. Each consumer of a templated kind expands the body by what it wrote — choices decided by its literal values, read through bare `self.` / `<binding>.value.` forwards and across a reference into its own module's declarations, or by a dimension a value is chained to — and what it forwards is checked as the entry's own field at the consumer's path. A templated `targets:` accepts an inline declaration and an `!if` / `!switch` / `!for-each` choosing or emitting `!ref <entry>` or inline declarations. New diagnostics: `REPEAT_SOURCE_INVALID`, `REPEAT_COMPUTED`, `REPEAT_KEY_INVALID`, `REPEAT_KEY_DUPLICATE`, `REPEAT_NUMERIC_KEY`, `REPEAT_EMIT_INVALID`, `BINDING_NAME_RESERVED`, and `BRANCH_*` for a template's choices (a read no consumer can decide — `request`, `inputs`, `steps` — is `BRANCH_UNDECIDABLE` at the template). A library's template refusals are raised when an import loads it. The analyzer exports `expandTemplateBody`, the one expansion of a body, with `emittedIdentity` and `describeEmitted`. The kernel expands a templated body for each instance when it initializes: choices are decided from the instance as written (a reference crossed is read through the declaration it names, defaults filled, never through what it publishes) and the library's inputs, repeats iterate the instance's own collections, an expression an emitted item holds keeps its loop's binding, an inline declaration an emitted item holds is created once per element, and the `targets:` an instance starts are computed after the expansion — so the example runs (a mount whose routes repeat per hook, one server or two decided by the ports, entries started per element in order) start. The analyzer's consumer check and the kernel's expansion are one function with two seams, and what an instance's expansion refuses is raised together as one `ERR_MANIFEST_VALIDATION_FAILED` carrying each under its static code. A template's `targets:` is judged on each instance's expansion, and a dependency's own declaration of another library's templated kind is expanded with its choices decided through the import binding and refused, whatever the code, at the `imports:` entry that reaches it. An emitted inline declaration is named by `emittedIdentity` in the analysis and the kernel alike. A loop binding that a `x-telo-bindings-from` key of the emitted entry also names is `BINDING_NAME_RESERVED`.

  A `!for-each` at a template body's `resources:` entry (or an `x-telo-scope` member) declares a family: one member per element of the consumer's collection, named by the family's name and the element's index path as CEL index literals (`crons['nightlyReport']`, `stores[0]`, `ops['users']['list']`) — its registry name, its `telo.resource.name` on spans and in events, and keyed by the element, so adding an element leaves every other member's name unchanged. A member is referenced with `!ref <family>[<binding>.key]` / `[<binding>.index]`, one index per family depth, and the reference is proven at the definition: a family named without an index, an index on a name that is no family, the wrong depth, a binding not in scope or iterating another source than the family's, `key` over a list (or `index` over a map), and any indexed `!ref` outside a template body are `REF_MEMBER_INVALID`; a sequence, a `metadata` or an `!if` with no `else:` in a family's `emit:` is `REPEAT_EMIT_INVALID`, a family named like a sibling entry `DUPLICATE_RESOURCE_NAME`, and a declaration-position choice whose branches declare one resource in one and a family (or families of different depths) in another `BRANCH_CASE_INVALID`. A templated `targets:` may start family members through `!for-each` items of indexed references. A `!for-each` in a step list emits steps, each carrying `__emitted` — the identity the expansion gives it in place of `name:`, declared by the `Step` and `InvokeStep` fragments through the new `EmittedStep` fragment, a step holding exactly one of the two; a named repeat (`name:` on the tag) files each result under `steps.<name>` as a map by element key, typed from the emitted step, and an unnamed one publishes nothing. An emitted step carrying `name:`, and a sequence or a nested repeat in a named repeat's `emit:`, are `REPEAT_EMIT_INVALID`; a step written with `__emitted` is `REPEAT_POSITION_INVALID`. The SDK adds the one index-path renderer (`renderIndexPath`, `indexLiteral`, `memberIdentity`), the emitted-step identity (`EmittedStepIdentity`, `emittedStepIdentity`, `stepLabel`, `stepJournalPath`, `fileStepResult`), and `stepPath` accepts a `{ key }` qualifier: the step engine journals an emitted step under `<list path>/<repeat>['<key>']` (or `[<index>]`), so a resumed durable run replays each element by its key, and `ERR_STEP_NAME_REQUIRED` now means a step with neither `name` nor `__emitted`.

  Inside a template body the CEL `resources` record holds the body's own entries over the defining module's readings, under the module's rules: a step or any other site of the body reads a sibling (`resources.server.url`, `resources.tally.status.runs`) typed from its kind, a family is a map from element key to member reading (`resources.crons[each.key].status.lastRun`, `string` keys typed, `int` keys of a list source open), a body name shadows a module resource of the same name as its `!ref` does, a reading republished after a member runs is seen on the next read, and a compile-eval read of a non-Provider sibling's observed state is `OBSERVED_STATE_IN_STARTUP_FIELD`. A module resource reading a body's entry is `CEL_UNKNOWN_FIELD`. The kernel publishes each entry into an instance-own record layered over the module's at read time, one write per member whatever the family's size. A status read through a family's index (`resources.crons[k].status.x`) is judged like any other status read, and the editor's scope query, a body's loop sources and a choice's conditions see the body's entries too. The analyzer exports `bodyResourcesFor`, `templateBodyResourcesOf` and `analyzedKind`. A body entry's startup read of a `Telo.Provider` sibling's observed state, plain or through a family's index (`resources.eps['a'].status.port`), is evaluated when the entry is created, after the provider, where it failed at run with `no such key` while `telo check` was clean.

### Patch Changes

- 9c17f98: A module's controller bundle is prepared once per load instead of once per kind: the build-index read, the stat of every build input, the existence checks and the `node_modules/` shims beside the bundle are shared by every kind the module's bundle serves, and cleared with the rest of the load's artifact state, so the next load sees an edit as before. A load instantiating many kinds of one module spends far fewer event-loop turns on the filesystem, which kept a kernel running beside other work in one process (`Test.Suite`, `Assert.Manifest`, `App.Instance`) waiting behind that work once per kind.
- 769b40d: An integer a consumer writes now reaches CEL as an integer inside a template body, as `telo check` already typed it: `self.factor * 10` and `each.value.factor * 10` over a declared `integer` no longer fail at run with "no overload of * takes (double, int)". `self`, a loop's binding and the values a choice or repeat is decided over are read through the schema the kind declares (a map's values and a list's items included), and a collection with no declared type follows the rule a pure step's literal `value:` does. A bare `self.<path>` forwarded into an entry still reaches its controller as written. `@telorun/sdk` exports `literalStepValue`, the literal rule the step engine already used.
- 9c17f98: A bare `self.<path>` that continues past a reference — in a template body, in a `base:`, `inputs:` or `result:` mapping of a kind extending another, and a repeat's bare `each.value.<path>` — now reads only what the referenced resource was declared with, never a member of its instance, so it hands on the value `telo check` judged. A controller method or property named like a declared field (`collection()` beside a declared `collection`) no longer shadows the field, and past a kind extending another with `base:` the path reads that kind's own fields instead of the mapping onto its parent, where a field such as `title` read as missing at boot. An instance with no recorded declaration is refused as `ERR_FATAL`.

  A kind that forwards its configuration — a templated kind, or one extending another with `base:` — now receives its own `x-telo-eval: accessor` fields as written, so a chain its consumer writes there (`label: !cel "row.name"`) reaches the kind it is forwarded to as the chain and is bound there, instead of arriving as an already-made binding that kind refused at boot. A value there that is no plain chain is still refused at the forwarder.

- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [9c17f98]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
  - @telorun/analyzer@0.126.0
  - @telorun/templating@0.126.0
  - @telorun/cel@0.126.0

## 0.125.1

### Patch Changes

- @telorun/cel@0.125.1
- @telorun/templating@0.125.1
- @telorun/analyzer@0.125.1

## 0.125.0

### Minor Changes

- 8a09248: A library whose manifest lies inside the directory of the module being published now ships inside that module's OCI artifact instead of as a separate sibling artifact. `telo publish` keeps its import relative and pinned (`./chat#sha256-…`), places its manifest in the parent's manifest layer and pushes its own layers into the parent's repository; an import leaving the root still points at a separate artifact. The runtime resolves such an import to `oci://<host>/<repo>@sha256:<parent digest>/<path>`, checks it against the pin and materializes it inside the parent's directory; `telo install` and `telo package` record the parent's digest in `.origins.json` and warm the nested layers. A library inside another module's directory imported from outside it is refused at publish (`import_nested`), and `telo release` refuses a workspace module that ships inside another. Digest-addressed cache entries are now spelled `sha256-<hex>` (Windows-safe), and a tag spelled like a digest is refused. The Rust kernel refuses a relative import inside an artifact with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.

### Patch Changes

- Updated dependencies [8a09248]
  - @telorun/analyzer@0.125.0
  - @telorun/cel@0.125.0
  - @telorun/templating@0.125.0

## 0.124.0

### Patch Changes

- @telorun/cel@0.124.0
- @telorun/templating@0.124.0
- @telorun/analyzer@0.124.0

## 0.123.1

### Patch Changes

- Updated dependencies [7b1f7d5]
  - @telorun/analyzer@0.123.1
  - @telorun/cel@0.123.1
  - @telorun/templating@0.123.1

## 0.123.0

### Minor Changes

- 3a59a93: `telo check` follows a child application's source and holds what a resource hands it to the child's declarations. A new annotation, `x-telo-application-source: { variables?, secrets?, ports?, needs? }`, marks the top-level string field naming the application a resource runs, each key a JSON Pointer to the map feeding that block of the child. The loader resolves the source as it resolves an import and loads the child's graph (`LoadedGraph.applicationSources`); the analysis then reports, at the field, `IMPORT_UNRESOLVED` / `INVALID_IMPORT_SOURCE` / `INVALID_IMPORT_TARGET` for a source that cannot be obtained or is not a `Telo.Application`, `APPLICATION_INPUT_UNDECLARED` for a map key the child does not declare, `SCHEMA_VIOLATION` for a literal its declaration refuses (an expression is typed against it — for a resource declared at the top level only: an expression handed to a child declared in a `with:` scope or inline in a step is not type-checked against the child's declarations, while its literals are), and for a need `REFERENCE_KIND_MISMATCH` (a `!ref` to anything but a need or fulfilment of the child's type), `NEED_FORWARD_INCOMPATIBLE` (a need stating less than the child's) and the field-map refusals. A resource is judged wherever it is declared — at the top level, in a `with:` scope, or inline in a step. A durable directory forwarded whole to two child applications, or to a child application and a library import, is `NEED_DIRECTORY_FORWARDED_TWICE`. The child declarations reach the analysis beside the flattened set, as `AnalysisOptions.applicationSources` (`collectApplicationSources(graph)`), and the loader recognises an annotated kind by resolving each resource's kind through the declaring file's imports. A malformed annotation is `APPLICATION_SOURCE_ANNOTATION_INVALID`. The kernel's load runs the same analysis, so such a run is refused before anything starts, and its analysis cache covers every child file.
- 3a59a93: A child application's own needs can be supplied by name. `ctx.runtime.run(source, { inputs: { needs } })` takes the fields of each of the child's root `needs:`, keyed by need name, and the child answers a need supplied that way before its environment (`env:`-bound name or `TELO_NEED_…`) and before the host values (`TELO_HOST_STATE_DIR`, the address templates); a `supply: root` type is accepted. The child refuses at load a need name it does not declare (`ERR_MANIFEST_VALIDATION_FAILED`, naming the needs it declares), a field its type does not declare or whose value it refuses, a required field left out (`ERR_NEED_PARTIALLY_SUPPLIED`), and a durable directory it cannot use (`ERR_NEED_DIRECTORY_UNUSABLE`, naming the calling resource). The controller protocol's `Runtime.Run.inputs` gains `needs`, which is protocol generation `telo-7`.
- da3791b: A failure now carries two messages: `message`, the developer's, for logs and traces, and `displayMessage`, the text a person is shown for it, as a text record in the language it was written in. `throws.codes.<CODE>.displayMessage` declares a code's display message — a `Text` in the module's `lang:` whose placeholders may name only the required string or number properties of the code's `data` schema, stated by the new annotation `x-telo-text-values-from: "0/data"` (`MESSAGE_PLACEHOLDER_UNBOUND` / `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`, refused at registration by both kernels too). Where an error leaves a dispatch of the declaring kind, the kernel attaches it as `InvokeError.displayMessage` unless one is already attached, after holding `data` to the code's `data` schema — a mismatch is `ERR_OUTPUT_INVALID` naming the original code. The runtime's own codes (`ERR_INPUT_INVALID`, `ERR_OUTPUT_INVALID`, `ERR_CONTRACT_UNRESOLVABLE`, `ERR_SCHEMA_PROJECTION_UNRESOLVED`, `ERR_FUNCTION_FAILED`, `ERR_PREDICATE_NOT_BOOLEAN`) carry built-in English display messages, kept as data under `sdk/error-codes/`, printed by `telo builtins ERR_INPUT_INVALID` and carried as the `errorCodes` section of the `Telo.Builtins` archive; a catalog translating one is never `MESSAGE_TEXT_UNUSED`. Every catch context's `error` gains `displayMessage`, a nullable text record, beside `message`.

  A `throw` step is `{ code, message?, displayMessage?, data? }`. `message` stays a string and may be computed; `displayMessage` is a literal `Text` whose placeholders name members of `data`, or a caught error's `error.displayMessage` — any other expression is `TEXT_ARGUMENT_COMPUTED` at check and `ERR_TEXT_ARGUMENT_COMPUTED` at run. Without `message` the developer message is the display message formatted with `data`, else the code. A `throw` inside a `catch:` records the caught failure as its `cause`, written in the log record's cause chain. The new step `rethrow: {}` re-raises the caught failure unchanged — code, messages, data, cause and stack — and is legal only inside a `catch:` (`RETHROW_WITHOUT_CAUGHT_ERROR` at check, `ERR_RETHROW_WITHOUT_CAUGHT_ERROR` at run, in a `finally:` or outside every `catch:`); its throw-union contribution is the enclosing `try`'s.

  A literal `throws.codes` list is now legal on a kind of every capability; only an invocable's or a runnable's feeds throw unions and ceilings, and `inherit` / `passthrough` stay limited to them.

  Controllers read a kind's display message for a refusal outside any dispatch with `ctx.declaredDisplayMessage(code, data)`. A Rust controller's `ControllerError` gains `data` and `display_message` (`with_data`, `with_display_message`), carried through the C ABI and the napi bridge; the controller protocol's error payload gains an optional `displayMessage` member within `telo-7`, and `ctx.declaredDisplayMessage` is its new message `Throws.DisplayMessage`.

- da3791b: A finding about a refused value is now written in one closed vocabulary, kept as data under `sdk/issue-keywords/` (one file per keyword, `{ keyword, params }`, copied in by the root `prepare`): each finding is `{ pointer, keyword, params }` — a JSON Pointer to the value, the JSON Schema keyword violated with only the params its entry names, and anything outside the vocabulary `invalid` with none — and carries no prose. `@telorun/sdk` exports `valueIssue(pointer, keyword, params)`, `issueKeywords()`, `jsonPointerSegment` and `formatDisplayMessage(record, data)`, the one formatter of an error's display message in its own language that a `throw` step's default developer message and a transport's problem `detail` share. The vocabulary is read by the Node runtime only; the Rust kernel embeds no copy and the `Telo.Builtins` archive does not carry it.

  Breaking: the `issues` an `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` carries for a value type that does not build at a contract boundary or in `ctx.readPlainEncoded` are `{ pointer, keyword: format, params: { format: <type name> }, code }`; `path`, `message` and `reason` leave the entries and stay in the error's message, and the value itself is the empty pointer. A schema refusal in `ctx.readPlainEncoded` carries its findings the same way — `format` for a value type that does not read, `required` with `missingProperty` (the pointer naming the property), anything else `invalid` — in place of `{ path, message }`. The analyzer's `SchemaIssue` gains `pointer`, the issue's place as a JSON Pointer.

### Patch Changes

- Updated dependencies [da3791b]
- Updated dependencies [f55cc35]
- Updated dependencies [3a59a93]
- Updated dependencies [da3791b]
- Updated dependencies [3a59a93]
- Updated dependencies [da3791b]
  - @telorun/analyzer@0.123.0
  - @telorun/templating@0.123.0
  - @telorun/cel@0.123.0

## 0.122.0

### Minor Changes

- 327907c: A module variable or secret declared `type: integer` or `type: number` now holds that representation for every reader, at the root Application and in every Library import — whether the value came from a default, the environment, the command line, a literal an importer wrote or an importer's own variable (an integer, as long as int64 can hold it). `!cel "variables.boost * 20"` used to pass `telo check` and fail at run with `no overload of "*" takes (double, int)`; it now runs. Two imports of a `lifecycle: shared` library supplying the same integer in different spellings (a literal and a forwarded variable) now agree.

  A number written literally in a pure `value:` step now reads in CEL as the same number written in CEL would: an int when it is integral and within int64, a double otherwise — as the whole value and at any depth of a literal map or list. `value: 3` then `!cel "steps.count.result * 2"` used to pass `telo check` and fail at run with `no overload of "*" takes (double, int)`; it now runs. The rule reads the value, not its spelling, so `3.0` and `1e3` are ints, and an integral number outside int64 (`1e30`) stays a double. A number a `!cel` or `!interpolate` member computes is left as computed.

  `telo check` types `steps.<name>.result` of a literal step by the same rule: a literal map is a closed record, and a list is typed by its elements when they all agree. So that such a record still meets a map across a condition, the CEL type join now reads a record as the string-keyed map it is: a record against a map, or against a record of another shape, joins to `map<string, …>` over their value types — `cond ? steps.flags.result : {'ok': true}` checks — where the branches used to be refused as not one type; a record against a scalar or a list is still refused.

  **Behaviour changes:**

  - A declared integer variable or secret is an int64 for every reader, not only for CEL, so a controller handed `!cel "variables.x"` at a config slot receives an int64 (a `BigInt`) where it used to receive a plain number. A controller doing arithmetic on such a slot reads it with `integerInput` from `@telorun/sdk`.
  - `value: 3` then `steps.count.result * 2.0` ran before and is now refused — `CEL_TYPE_ERROR` from `telo check`, and `telo run` refuses the manifest at load. Write `value: !cel "3.0"` for a double 3, or multiply by an int.
  - A literal step's result is typed, so an expression that only worked because it was untyped is a static error: `value: 3.5` then `* 2`, `value: 3` then `+ "a"`, a literal string passed to a function that takes a number.
  - A literal step's result no longer meets `null` in a condition: `has(steps.x) ? steps.x.result : null` over a literal-map step is `CEL_TYPE_ERROR`, as `true ? 1 : null` always was. Write `has(steps.x) ? dyn(steps.x.result) : null`.
  - A member a literal map does not hold is `CEL_UNKNOWN_FIELD` — `steps.flags.result.misspelled`, and also under `has(steps.flags.result.absent)`, which used to answer `false`.
  - `steps.<name>.result` is typed only when every step of that name produces the same type, where the last step written used to type the name alone. A pair that disagrees (`then: value: 3` / `else: value: !cel "2.5"`) is untyped, and an expression step reads its own name as what the other steps of that name produce: a loop seed `value: 0` advanced with `!cel "steps.i.result + 1.0"` is refused by both halves — write `+ 1`.
  - A misspelled step name in a body with a `value:` step is reported once, as `"frist" is not declared here (declared: …)`, where it was reported twice in two wordings.
  - A literal step's integers reach a controller as an int64 when forwarded — `value: 5000` then `timeoutMs: !cel "steps.t.result"` hands the controller a `BigInt` where it received a plain number. A controller reads such a slot with `integerInput` from `@telorun/sdk`.
  - A durable run resumed from a journal written before this change replays the double it recorded for a literal step, not an int.
  - `value: !cel "self.<field>"` in a step body a templated kind declares — in a body entry or in a `with:` member nested in one — or a `base:` mapping builds for its parent, is now evaluated when the step runs rather than resolved once when the instance is created, as is any expression inside a step's `value:` there. A number the instance supplies is therefore never read as one written in the step: `ratio: 3` declared `type: number` stays a double.

- 76a2de5: `x-telo-value-schema-from` accepts a list of locations — `[/toolProviders/*/provider/contextType, /resolver/contextType]` — each element any form a single location takes (a field name, a JSON Pointer with `*`, or `{ from, member }`). The value must satisfy every type every element reaches, on a configuration slot and inside `inputType` / `outputType` alike, at `telo check` and at dispatch; an element reaching nothing contributes nothing. An empty list, or an element that is no location, is `VALUE_SCHEMA_FROM_INVALID` at the kind and `ERR_VALUE_SCHEMA_FROM_INVALID` when the kernel registers it, naming the element.

### Patch Changes

- 76a2de5: The stand-in judge's schema-node validator now requires a `resolveReference` hook, and the kernel supplies one answering from its primary validator — so a union decided through a schema only the primary instance holds is judged at resource creation instead of failing with "does not compile where it stands".
- Updated dependencies [76a2de5]
- Updated dependencies [327907c]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
  - @telorun/analyzer@0.122.0
  - @telorun/cel@0.122.0
  - @telorun/templating@0.122.0

## 0.121.0

### Minor Changes

- adf4eae: `telo run` at a terminal asks for the application inputs nothing supplies instead of failing. When the only reason a root Application cannot load is that `variables:` / `secrets:` / `ports:` entries or the required fields of its needs have no value, the CLI asks for each one on stderr (a secret or sensitive need field without echo), the kernel decodes and validates each answer exactly as it would the same text in the environment, re-asks one it refuses with its own sentence, and the run starts. Answers are the fifth and last source — after a value supplied by name, the command line, `env:` and `default:` — and are never written to the process environment, `ctx.env` or a started child's environment; a need field's answer goes only into that need. Once accepted, the CLI offers to save them (default no): secrets to the sensitive env file, everything else to the other, as `telo env template --write` places them. A watch session keeps its answers across reloads.

  It asks only when stdin and stderr are both terminals and `--no-input` (a new `telo run` option) is not given. Without that, the refusal is unchanged (`ERR_MANIFEST_VALIDATION_FAILED`, `ERR_NEED_UNMET`, `ERR_NEED_PARTIALLY_SUPPLIED`) and adds a hint naming the missing variables; `Kernel.RunFailed` carries them as `unresolved`. The kernel's `load()` takes the asking side as an `inputResolver` option. Every runner backend now starts applications with `--no-input`, and the oldest telo a runner supervises moves to the release carrying it.

- ad5633d: A browser entry a resource names is held to what its kind accepts, and a controller can serve an entry a library it imports ships. `x-telo-browser-export` gains two optional keys: `abi`, the generations the kind accepts (each `<family>-<version>`), and `external`, the bare specifiers the kind supplies. An entry whose own `abi` is not listed (or which declares none) is `BROWSER_ENTRY_ABI_UNSUPPORTED`, and one leaving to its host a specifier the kind does not supply is `BROWSER_ENTRY_IMPORT_UNSUPPLIED`, both at the field naming the entry, refused at creation as `ERR_BROWSER_ENTRY_ABI_UNSUPPORTED` / `ERR_BROWSER_ENTRY_IMPORT_UNSUPPLIED`. A resource an imported library declares is now judged by `telo check` too — against that library's own `exports.browser`, for the version the application loads — and all four browser-export codes (`BROWSER_ENTRY_UNKNOWN` and `BROWSER_EXPORT_UNKNOWN` included) are reported once, at the `imports:` entry through which the library is first reached; before, a dependency's mistake passed `telo check` and failed the run. The annotation's own shape is checked: anything but `{ entry: <JSON Pointer>, abi?: [<family>-<version>…], external?: [<specifier>…] }` is `BROWSER_EXPORT_ANNOTATION_INVALID` at the kind (at the `imports:` entry for a dependency's) and `ERR_BROWSER_EXPORT_ANNOTATION_INVALID` when the kernel registers it. `ctx.resolveControllerBrowserEntry(specifier)` resolves against the kind's own module first and, when it declares no such entry, against the one module it imports directly that does; two such imports are `ERR_BROWSER_ENTRY_AMBIGUOUS`, naming both. The analyzer exports `browserExportAnnotationProblems`.
- a6d17ff: The built-in text vocabulary. A field or a function parameter holding text shown to a person is typed by the new fragment `telo://manifest#/$defs/Text` — a MessageFormat 2 pattern with `{$name}` placeholders, a plural selection `{ plural, cases }`, or either with a `context` — beside `Message` and `TextCatalog` (`{ lang, texts: [{ text, context?, translation }] }`). A module declares the language its texts are written in with the new top-level key `lang:` on `Telo.Application` / `Telo.Library`, and two Telo formats join `css-selector`: `language-tag` (RFC 5646) and `message-pattern`. Two annotations: `x-telo-text-context` gives a data schema node's title, description and enum values a context, and `x-telo-text-values-for: /<pointer>` names the `Text` an object holds the values of. `telo check` refuses, each where it is written and judged in the language of the module that wrote it (a template body's text by its library, a value a template or `base:` forwards by its consumer): `MESSAGE_SYNTAX_INVALID`, `MESSAGE_PLURAL_CATEGORY_INVALID`, `MESSAGE_SOURCE_LANGUAGE_MISSING`, `MESSAGE_PLACEHOLDER_UNKNOWN`, `MESSAGE_PLACEHOLDER_UNBOUND`, `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`, `MESSAGE_ENTRY_COMPUTED`, `MESSAGE_ENTRY_DUPLICATE`, `TEXT_ARGUMENT_COMPUTED` (a `Text` parameter takes only a literal argument) and `TEXT_VALUES_FOR_INVALID`, and warns `MESSAGE_TEXT_UNUSED` (a catalog entry no text of its module's imports shows) and `TEXT_CONTEXT_MISPLACED`. The kernel raises each as `ERR_<code>` at creation and when it binds a call — for a computed text, computed values and a dependency's own texts — and hands a controller each `Text` as the record `{ text, context, lang, computed }`: `TextRecord` / `MessageSource` / `isTextRecord` in `@telorun/sdk`. `CompiledValue.callArguments` records how each module call's arguments are written. A recursive fragment is now hoisted into the root of the schema holding the reference — including a callable's parameter and result schemas and a need type's `parameters` and `fields` — so a parameter typed `Text` checks and binds; `argumentRecordSchema` and `liftFragmentDefs` are the analyzer's readers for a schema composed over such roots (`parameterContextProperties` is removed in favour of the first). A text a controller evaluates per call — in an `x-telo-eval: runtime` field or a CEL region — is settled when it is evaluated: `ctx.expandValue` judges it in the language of the module that wrote it, hands each `Text` back as its record (`computed: true`) and judges the values the same evaluation produces; `Value.Expand` lists the five `ERR_MESSAGE_*` codes and its result's `Text` is its record. A kind typing a text at or beneath an `x-telo-eval: accessor` field is refused — `TEXT_SLOT_ACCESSOR` at the kind (at the `imports:` entry for a dependency's), `ERR_TEXT_SLOT_ACCESSOR` when the kernel registers it — and a values map whose entries are accessor fields is read as its bindings, a chain typed by `telo check`. The Rust kernel refuses a resource whose kind holds a `Text` (`ERR_UNSUPPORTED_MANIFEST_FEATURE`).
- a6d17ff: A native function holds its dependencies as data. A `Telo.Callable` kind with its own controller may name any kind but a need type at a `use: dependency` slot (`CALLABLE_DEFINITION_INVALID` no longer refuses it), and at `create()` its controller receives there the referent's configuration as the referent's own controller received it — compile-time expressions evaluated, accessor fields as their bindings, texts as records, every reference inside replaced the same way — without `kind` and `metadata`, deep-cloned and frozen, one copy per referenced resource, never an instance. The reference stays a dependency of the function, so creation order, deferral, reconcile and the rebinding of its callers follow it. A slot is a data slot only when every use it can take is `dependency`; a native function calling a function it holds declares that slot `use: call` — a breaking change for one that held a function at `use: dependency` and called it. `telo check` refuses a referent whose configuration is not data with the new `CALLABLE_REFERENCE_NOT_DATA` at the function's slot — an expression evaluated after creation (a runtime-eval field, a CEL region, a step or function body), a scope, a need, or a reference cycle — and judges a library's resource input at each import supplying it; the kernel refuses the same at creation (`ERR_CALLABLE_REFERENCE_NOT_DATA`). A native function in a template body receives what the body reaches: a sibling entry as the template created it, or an instance through the defining module's imports; a resource of the defining module is refused at the definition and at creation (the body's lookup does not reach it — declare it in `resources:` or hand it in through a bare `self.<field>`), and what a consumer forwards is judged at the consumer's own path. A function kind with a body inheriting such a slot is refused at it, and a deterministic claim is no longer judged against what a data slot holds. The analyzer exports the reader both halves use: `isDataSlot`, `isDataSite`, `isNativeCallableKind`, `callableReferenceNotDataMessage`.
- 062d4d0: `Telo.DurableDirectory` — a kernel-declared need type for persistent storage on disk. Its field `path` is a `Telo.HostPath`; its parameters are `size` (a whole number followed by `Mi`, `Gi` or `Ti`, default `1Gi`) and `access` (`single-writer`, the default, or `shared`), neither measured nor enforced by the kernel. A host supplies each need through its env name (`TELO_NEED_UPLOADS__PATH`), or sets `TELO_HOST_STATE_DIR` once and every unset one is answered as `<state dir>/needs/<need path>`, created at load.

  However a directory is supplied, the kernel checks it names a directory the process can write to and creates it when absent, refusing otherwise with `ERR_NEED_DIRECTORY_UNUSABLE` — before any resource initializes for one read from the environment, when the import initializes for a field-by-field supply, when created for a fulfilment the manifest writes. Under a state directory, an entry under `needs/` no need names (a renamed need or import alias) refuses a load that would create a fresh directory beside it with `ERR_NEED_ORPHANED`, naming both paths, and is otherwise a `NEED_ORPHANED` warning; nothing is moved or deleted. `TELO_HOST_STATE_DIR` is hidden from controllers like a need's env name and is not inherited by an application started with `App.Instance`.

  `telo check` and the kernel refuse a `shared` directory forwarded whole to a `single-writer` need, and a smaller `size` forwarded to a larger one (`NEED_FORWARD_INCOMPATIBLE`), and one directory forwarded whole to two or more needs (`NEED_DIRECTORY_FORWARDED_TWICE` / `ERR_NEED_DIRECTORY_FORWARDED_TWICE`). `telo needs report` now lists every need's `parameters` with its type's schema defaults filled in, for every need type.

- 062d4d0: A `Telo.HostPath` slot may say what its path names: `x-telo-type: { name: Telo.HostPath, entry: directory }` (or `entry: file`). Omitted means either, and an absent path is never refused. `telo check` refuses a `!module-path` naming the other kind of entry, a variable declared with the other `entry` read into the field, and one an import passes to a library input declaring the other (`HOST_PATH_ENTRY_MISMATCH`); at a call's `inputs:` the mismatch is `CEL_TYPE_ARGUMENT_MISMATCH`, and a token outside `file` / `directory` is `X_TELO_TYPE_ARGUMENT_INVALID`. The kernel refuses an existing path of the other kind when it creates the resource holding it (`ERR_HOST_PATH_ENTRY_MISMATCH`) and one the filesystem will not answer for (`ERR_HOST_PATH_UNREADABLE`), and an Application variable or secret declaring `entry` at load, inside `ERR_MANIFEST_VALIDATION_FAILED`. `!module-path` completion offers only directories at a directory slot. The value-type data gains a parameter flag, `hostEntry`, which both SDK readers accept on a `fromHost` type only. `ManifestSource.exists` is replaced by `entryAt(base, relative)`, answering `file`, `directory` or nothing; the loader stamps what a single-claim tag names on it. `Telo.DurableDirectory.path` declares `entry: directory`. The Rust kernel now refuses both at creation as the Node kernel does — a path of the other kind (`ERR_HOST_PATH_ENTRY_MISMATCH`) and a relative one, literals included since it runs no analysis (`ERR_HOST_PATH_RELATIVE`) — and both kernels answer one set of vectors, `analyzer/host-path-conformance/`.
- a6d17ff: Typing inside node trees. Eval paths, accessor fields, `x-telo-context` regions and contexts are found by one walk that follows a named shape (`$ref: telo:<Module>/<Type>`) and recursion at any depth, as well as map values (`additionalProperties` / `patternProperties`) and local references; the analyzer and the kernel read named shapes through one lookup (`NamedShapeLookup`, the registry's `schemaForId`; `kindCelEvalSites` / `governedCelEvalSites` take it as a required argument), so a site inside a recursive shape is the same site at `telo check`, at creation and at a template's deferral. A region's scope is `$` followed by an eval path (`$.content(.children[*])*.note`). A nested region adds to every region enclosing it, an inner name shadowing an outer one, and an accessor field may start its chain at a binding of any of them.

  `x-telo-context-eval: <mode> | [<mode>…]` (`compile`, `runtime`, `accessor`) on a binding names the eval modes it exists at: an evaluated read of an `accessor`-only binding is `CEL_UNKNOWN_IDENTIFIER`, and an accessor chain rooted at a binding without `accessor` is `CEL_UNKNOWN_IDENTIFIER` at check and `ERR_ACCESSOR_NOT_PLAIN_CHAIN` at creation; a value that is no mode, an empty list or a repeated mode is `SCHEMA_VIOLATION`, the mark anywhere but on a binding the warning `CONTEXT_EVAL_MISPLACED`. Compile-time evaluation now skips each accessor field by itself, so an expression beside one under the same top-level property is evaluated at creation.

  `x-telo-match-for: "<pointer>"` on a JSON-Schema-valued field names the sibling accessor field the schema is matched against: a schema that can never hold for the accessor's static type (`type`, `const`, `enum`, closed-object `required`, through `properties`, non-empty `items`, `allOf`, `anyOf`) is `MATCH_UNSATISFIABLE`, judged at every resource, `with:` member, template-body entry and forwarded value of the entry's own modules and refused by the kernel's load analysis; a misdirected annotation is `MATCH_FOR_INVALID`.

  A referrer rule's `resolve:` binds `referrer` with the named reference slots of the referrer replaced by the declarations they name, one level deep. Format `re2-pattern` accepts the regular expressions RE2 and ECMAScript-`u` match identically, as a closed allowlist. `TEXT_SLOT_ACCESSOR` now finds an accessor field inside a named shape, reported at the kind's field naming it. Completion offers `x-telo-match-for` in a kind's schema and `x-telo-context-eval` on an `x-telo-context` binding.

- 832f24b: A reference is told from an inline declaration by a marker, never by a `name` field: every resolved reference carries `__ref: true`, and any other object with a `kind` at a reference slot is an inline declaration of that kind, checked against its schema. A kind whose configuration has a field called `name` can now be declared inline — `icon: { kind: UiLucide.Icon, name: house }` — where it used to be refused as the removed `{ kind, name }` reference form.

  `INVALID_REFERENCE_FORM` keeps its wording and its `!ref <name>` repair: it is reported for `{ kind, name }` when the kind's schema declares no `name` field (an open schema included), and for an author-written `__ref` key. What the per-resource checks would say about such an object, read as a declaration, is not reported a second time. Both are refused in the entry's own modules only. A dependency's `{ kind, name }` — what published artifacts carry — is still read as the reference it means, marked at normalization, so an application pinning such a library boots as before; an author-written `__ref` key in a library is refused when an import loads it (`ERR_INVALID_REFERENCE_FORM`). Whether a kind declares `name` is read through local `$ref`s, `allOf` conjuncts and union branches of its author schema. The analyzer exports the reader (`isResolvedReference`, `isInlineDeclaration`, `resolvedReference`, `declaresNameField`, `RESOLVED_REFERENCE_MARKER`); `ensureKindRef` returns a marked reference.

  In `@telorun/sdk`, `KindRef` carries the `__ref` marker, and `resolveRefInstance` and a step's dispatch read a value as a reference only when it is marked or a `!ref` sentinel: a hand-built `{ kind, name }` handed to `ensureKindRef` / `resolveRef` is now an inline declaration of that kind. A controller building a reference in code writes `kindRef(kind, name, alias?)`; `isKindRef` and `refSentinelTarget` answer what a value is. The editor support reads a slot's reference the same way, so a navigation entry's inline `icon: { kind: UiLucide.Icon, name: house }` is no reference to `house`.

  The Rust kernel judges reference forms only at reference slots, so a resource whose kind declares a `name` field is no longer refused; it reads a library's `{ kind, name }` as a reference and refuses its `__ref` key, and refuses a bare `targets:` entry written `{ kind, name }` as `ERR_INVALID_REFERENCE_FORM`.

  A compile-eval result outside its slot's `enum` is refused in the words every schema refusal uses — `must be one of <count> allowed values; did you mean 'house'?`, or the values themselves when there are 20 or fewer — instead of naming only the slot's type.

- a6d17ff: Four annotations for typing data a resource holds by reference.

  - `x-telo-context-from-referrer: "<binding>"`, on a binding marked `x-telo-context-eval: accessor` alone, types the binding from the binding of that name in scope at each slot referencing the resource, following chains of such bindings. A site is judged once per distinct type its referrers give. A finding only some referrers' types make names those referrers, and a referent declared in another module is reported at the entry's referencing slot. The editor offers a member only when every referrer's type declares it. Misuse is `CONTEXT_FROM_REFERRER_INVALID`.
  - `x-telo-context-item-fills: [<pointer>…]`, on a binding of a region declared on a list, names the member each item fills. Items whose accessor chains, or those of resources they forward the binding to, read each other's members in a cycle are `CONTEXT_FILL_CYCLE` at each read. The kernel refuses them through its load analysis. Misuse is `CONTEXT_ITEM_FILLS_INVALID`.
  - `x-telo-value-schema-from` gains `{ from, member }`. `member` is a Relative JSON Pointer (`0#` for a map value's own key) naming the property of each reached type that the value must satisfy. A member that names no key or no string is `VALUE_SCHEMA_FROM_INVALID` / `ERR_VALUE_SCHEMA_FROM_INVALID`. On a configuration slot every expression, accessors included, now joins the CEL slot-fit check (`CEL_TYPE_ERROR`).
  - A rule's `resolve:` pointer may continue past a reference into the declaration it names, and range with `*`. Referrer rules gain `resolveSelf:`, which binds `self` with its own reference slots resolved. A referrer-rule code is unique per `referrer:` filter.
  - A library's own `Self.<fn>` / `<LibName>.<fn>` calls resolve to its exported functions in an importer's analysis too, so a rule condition calling one is evaluated there instead of reported as calling an unbound function. A re-exporter's `Self.` does not name what it only re-exports.

- 84f7424: `telo describe <manifest>` prints what an application or library does, read from its manifest with nothing booted: its inputs and the fields reading each, what it starts, every entry point labelled by what selects it with what its handler can throw and which `catches:` entry renders each code, and what nothing reaches; `-o json` prints the `outlineVersion: 1` document. Every value in it is carried as written in one encoding: a JSON scalar or array is itself, an expression or a reference is `{ tag, source, type? }`, and a literal mapping is `{ map: { … } }` at every depth, so a literal never reads as an expression; the analyzer's `readWrittenValue` reads it. An expression in an entry point's or a row's `match` carries its `type` like any other value, while the module graph's own `match`, from which row ids derive, carries none, so an id never moves when a type does. The text form quotes every string inside a list or a mapping, so a literal string spelling `!cel "x"` or `{a: b}` cannot read as an expression or a mapping. A manifest `telo check` refuses has no outline: its errors go to stderr, stdout stays empty, and the command exits 1.

  The analyzer's `ManifestAnalysis.outline(deps, options)` builds that document over the module graph's own arguments, each item carrying the module graph's id; `ManifestAnalysis.moduleGraph` now keeps its graph only for the same `deps` and `options` objects. The `catches:` coverage check reads one catch ladder per code, so a code rendered by a catch-all on one enclosing server and by a named entry on another is covered, where before it was reported uncovered.

  The need table lists a root's own needs whatever the root's kind. Under a Library root, every need reaching it unsupplied — its own included — is an entry of the new supply form `importer`, each field carrying `required` and `sensitive` and no environment name, and `environment` is empty: a library reads nothing from the environment, its importer supplies it. `NeedTableEntry` is now a union discriminated by `supply` (`NeedSuppliedEntry`, `NeedEnvironmentEntry`, `NeedImporterEntry`), `environment` is typed `NeedEnvironmentEntry[]`, and `NeedField` is the per-field shape `NeedEnvField` extends. A module graph row and a call-graph step node carry `predicateField`, the field holding `predicate` (`if`, `while`, `switch`, a dispatch's `when`; a boot target's `when`).

- a6d17ff: A kind can mark a text catalog set: `x-telo-text-catalog-set: true` on a node of its `schema:` says the catalogs at and beneath it form one lookup set — every `TextCatalog` written there, and the catalogs in the configuration of each resource a reference there names, through that resource's own catalog sets, each resource once. One text and context translated twice in one language across the set is `MESSAGE_ENTRY_DUPLICATE`, keyed by the message core's identity (so a nested plural source and the plain pattern it reaches through `other`, `{ $n }` and `{$n}`, `pl` and `PL` are one), reported at the reference — or inline catalog — that brings in the later occurrence: by `telo check` for the entry's own resources — at the top level, as members of a `with:` scope and as entries of a template body — and, for a library's resource input, at each import supplying it; by the kernel before the holder's controller is created (`ERR_MESSAGE_ENTRY_DUPLICATE`). A mark whose value is not `true` is `SCHEMA_VIOLATION`, and one reaching neither a catalog nor a reference slot, or nested under another, is `TEXT_CATALOG_SET_INVALID` — at the kind, at the import reaching a dependency's, and when the kernel registers the definition (`ERR_TEXT_CATALOG_SET_INVALID`). The Rust kernel refuses a resource whose kind marks one (`ERR_UNSUPPORTED_MANIFEST_FEATURE`). The analyzer exports the reader both halves use: `textCatalogSetProblems`, `textCatalogSetMembers`, `textCatalogSetDuplicates`, `declaresTextCatalogSet`.

  A kind whose whole schema is the `TextCatalog` fragment now has its catalog judged by `telo check` as any catalog is (every `MESSAGE_*` catalog code and `MESSAGE_TEXT_UNUSED`), read from what its resource writes beside `kind` and `metadata`. An expression above a catalog slot — a list of catalogs computed whole — is `MESSAGE_ENTRY_COMPUTED` at the expression, by `telo check` and by the kernel before evaluating it (`ERR_MESSAGE_ENTRY_COMPUTED`), as is a catalog a template body or a `base:` mapping computed before handing it on; a bare `self.<path>` forward is not computed. The analyzer exports `catalogsComputedAbove`, `siteValueOf` and `catalogComputedProblem`.

  What a consumer hands a template body's entry with a bare `self.<path>` — a catalog, or a reference to one — joins the set the entry writes itself: `telo check` judges the two as one set and reports a duplicate at the consumer's own path, and the kernel reads each reference as the template forwarded it, so the same duplicate is refused at run. A bare `self.<path>` at a catalog slot of a body entry is no longer `MESSAGE_ENTRY_COMPUTED` at the library defining the body.

- a6d17ff: The text walk records a text only where its fragment admits the value: a string where the fragment takes one, an object only when it holds every required member of one of the fragment's closed object branches and nothing else. A `Text` that is one alternative of a union beside an object shape — a text, or a text with values of its own — is therefore read by the branch that holds it in both halves; before, the kernel judged the whole object as a `Text` and refused it at boot (`ERR_MESSAGE_SYNTAX_INVALID`) while `telo check` was silent. An expression at such a union is evaluated first and its result read by the same rule.

  New annotation `x-telo-text-values: { <name>: <schema> }` on a `Text` or `Message` node declares the values whoever shows the text formats it with (`{}` for none). A placeholder or plural selector the text reads that is not declared is `MESSAGE_PLACEHOLDER_UNBOUND`, and a selector over a value declared as a string `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED` — by `telo check` for a literal text, by the kernel for a text an expression computes (`ERR_`-prefixed). The annotation on a node that is no text, naming a value typed as neither a string nor a number, or on a text a values pairing (`x-telo-text-values-for`) already binds is `TEXT_VALUES_INVALID` — at the kind, at the import reaching a dependency's, and when the kernel registers the definition (`ERR_TEXT_VALUES_INVALID`). Completion offers it in a kind's schema and in a data schema. The analyzer exports `textValuesProblems`, `judgeDeclaredValues`, `declaredValueKinds`, `fragmentAdmits` and `declaredTextValuesOf`.

  New built-in fragment `telo://manifest#/$defs/TextRecord`: the closed record `{ text, context, lang, computed }` a controller receives for a `Text`, for a schema typing text that is already a record (a renderer's wire, a controller forwarding what it received). The text walk never enters one.

### Patch Changes

- ad5633d: A reference slot declared under a property name that contains a dot (a `Ui.DesignTokens` token such as `font.body`) is now found. Before, the name was read as two nested keys, so an inline declaration written there passed `telo check` and was refused when the application started, and a `!ref` to a missing resource there passed `telo check` and failed at boot. Now the inline declaration is extracted and created like any other, and the missing reference is `UNRESOLVED_REFERENCE` at that key. An extracted declaration's `metadata.xTeloOrigin` gains `keysFromParent`, the keys and indices of where it was written, and its identity pointer is built from them (`brand#/font.body`). The analyzer's reach views gain the same places as segments beside their dotted spellings (`fieldKeys` on a reference, a declared reference and a position; `slotKeys` on a call-graph edge found through the reach), and inline extraction, scope enclosure and the zone passes compare places by those segments.
- 832f24b: A controller bundle whose cache directory was pruned and written back since this kernel first prepared it — by another kernel sharing the workspace cache, or by this one after an edit was undone — gets its `@telorun/sdk` package written again before it is imported, instead of failing to resolve the SDK.
- Updated dependencies [adf4eae]
- Updated dependencies [ad5633d]
- Updated dependencies [a6d17ff]
- Updated dependencies [a6d17ff]
- Updated dependencies [ad5633d]
- Updated dependencies [062d4d0]
- Updated dependencies [a6d17ff]
- Updated dependencies [832f24b]
- Updated dependencies [062d4d0]
- Updated dependencies [832f24b]
- Updated dependencies [a6d17ff]
- Updated dependencies [a6d17ff]
- Updated dependencies [832f24b]
- Updated dependencies [a6d17ff]
- Updated dependencies [832f24b]
- Updated dependencies [84f7424]
- Updated dependencies [a6d17ff]
- Updated dependencies [ad5633d]
- Updated dependencies [a6d17ff]
- Updated dependencies [84f7424]
  - @telorun/analyzer@0.121.0
  - @telorun/templating@0.121.0
  - @telorun/cel@0.121.0

## 0.120.1

### Patch Changes

- f59cacb: A field left out of a resource now stays absent through every level of `base:` inheritance. A `base:` entry forwarding it (`accessToken: !cel "self.accessToken"`) wrote the key with no value, so a parent's own `base:` read `has(self.accessToken)` as true and failed with "+ was handed a value of no CEL type" — every connector client extending `GoogleAuth.GoogleClient` with a credential failed at boot. A failing `base:`, `inputs:` or `result:` expression now names the definition and field that wrote it (`in base.headers of GoogleAuth.GoogleClient (<source>)`), and CEL names `undefined` when a host hands it one instead of reporting a value of no CEL type.
- Updated dependencies [f59cacb]
  - @telorun/cel@0.120.1
  - @telorun/analyzer@0.120.1
  - @telorun/templating@0.120.1

## 0.120.0

### Minor Changes

- cc1a84e: An `env.files` entry in `telo-workspace.yaml` may now be `{ name, sensitive }` beside a bare filename; with no `files:` declared, `.env.local` is sensitive and `.env` is not. An unknown key in an entry is `WORKSPACE_UNKNOWN_KEY` and a wrong type `WORKSPACE_INVALID_VALUE`, both inside `env:`, so `telo run` refuses on them; an older telo refuses the object form the same way. `telo env template` writes secrets and sensitive need fields to the last sensitive entry and everything else to the last other one, refuses naming `env.files` when the workspace declares no entry of the kind needed, and warns about every sensitive file it wrote that git does not ignore. `telo run` warns when a secret or sensitive need field takes its value from a file not marked sensitive (`[env] secret DB_PASSWORD is set in ./.env, which env.files does not mark sensitive — move it to a sensitive file`) and proceeds. The env-file walk, the marker's `env:` block and the env-file format now live in the analyzer as browser-safe exports — `resolveWorkspaceEnv` over one injected read, `parseEnvFile` (reading every file as `dotenv` 17 does), `spellEnvFileValue`, `setEnvFileValue` / `appendEnvFileValue` / `appendEnvFileLines` / `clearEnvFileValue`, `classifySensitiveEnvFiles`, `envFileDestination`, `sensitiveEnvironmentInputs`, `sensitiveValueFindings` — and the CLI no longer depends on `dotenv`. `DEFAULT_ENV_FILES` and `EnvSettings.files` are now lists of `{ name, sensitive }`. The editor completes `name` / `sensitive` inside an entry and `true` / `false` for the mark.

### Patch Changes

- Updated dependencies [cc1a84e]
- Updated dependencies [cc1a84e]
  - @telorun/analyzer@0.120.0
  - @telorun/cel@0.120.0
  - @telorun/templating@0.120.0

## 0.119.0

### Minor Changes

- 63c81d0: The built-in vocabulary of a release is a document you can read. Every telo release renders it as a `Telo.Builtins` YAML stream (`kernel/specs/builtin-vocabulary.md`): a root carrying every shared schema fragment, value type, zone attribute and string format, then one document per built-in kind in its authored form. `@telorun/analyzer` ships it as `src/builtin-vocabulary/builtins.yaml`, with its MIT `LICENSE` beside it, exports the same bytes as `BUILTIN_VOCABULARY_ARCHIVE`, and refuses to pack unless the archive carries exactly the package's version. `telo builtins` prints it, and `telo builtins Application Step Telo.Url` prints only those entries; an unknown name exits 1 listing every name there is. `@telorun/analyzer` also exports the archive's reader (`readBuiltinVocabulary`) and the selection both CLIs print with (`selectBuiltins`, `builtinVocabularyEntries`).

  The archive is read, never run, declared or imported: as the entry of `telo check` / `telo run` it is one `UNDEFINED_KIND` saying what it is, and an import of it is `INVALID_IMPORT_TARGET` telling you its kinds need no import. `telo publish` accepts a `Telo.Builtins` root as a manifest-only artifact — no module analysis runs, the archive's own reader refuses a malformed one, and the published `telo.yaml` is the archive's bytes with only the `layers:` index appended — and `telo module manifest --json` reports one with `runtime: null` and `application: null`. Every release is published as `oci://ghcr.io/telorun/telo@<version>`.

  `Telo` and `Self` are reserved: a module named either, an import aliased either, and an import reaching a library named either are refused as `KIND_PREFIX_RESERVED` by `telo check` and `ERR_KIND_PREFIX_RESERVED` by both kernels. This is a breaking change: a library named `Telo` used to be accepted and silently replaced the built-in definitions.

- 63c81d0: The built-in vocabulary is data, and the capability roster is closed. Every `Telo.*` kind — the module, definition, import and need-type documents, the sinks, `Telo.JsonSchema`, `Telo.Function`, the capability abstracts, `Telo.PublicUrl` / `Telo.PublicHostPattern` — and every `telo://manifest#/$defs` fragment is one JSON file under `sdk/builtins/`, read by both analyzers, both kernels and the editor support; the format entries move from `analyzer/formats/` to `sdk/formats/`. Shapes two built-ins share are fragments a module may point at too (`LogLevel`, `LoggingScope`, `ModuleMetadata`, `ModuleImports`, `NativeEntries`, `PlatformAxes`, `NeedRequest`, `ThrowCodes`, `CallableParams`, `CallableReturns`, `CallableType`, `DispatchTarget`, `KindMetadata`, …).

  `Telo.Definition` and `Telo.Abstract` documents are validated against one built-in schema by `telo check` and the kernel alike, so a key neither declares (`controllrs:`) is `SCHEMA_VIOLATION` and `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` rather than passing the check and failing at boot. A capability names a lifecycle a kernel implements, so no module adds one: `capability:` takes exactly `Telo.Callable`, `Telo.Invocable`, `Telo.Mount`, `Telo.Provider`, `Telo.Runnable`, `Telo.Service`, `Telo.Sink` or `Telo.Type`. Anything else is `CAPABILITY_UNKNOWN` — with the nearest role suggested for a misspelling, and `extends:` named for a built-in kind that is no role — and `Telo.Executable` / `Telo.Template` are `CAPABILITY_NOT_DECLARABLE`; both are reported for a dependency's definition at the entry's `imports:` entry through which the dependency is first reached, however deep, and both kernels refuse with the `ERR_`-prefixed twins before the document's schema is checked. This is a breaking change: a capability a third party invented, which the Node kernel used to accept, is refused. It is breaking a second way: an abstract's `schema:` and `status:` are now held to JSON Schema like a definition's, so an abstract's malformed `schema:` / `status:` — a keyword JSON Schema refuses — is `SCHEMA_VIOLATION` at `telo check` and `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` at boot, where the kernel used to accept it. A `Telo.Definition` / `Telo.Abstract` declared as a `with:` scope member is judged by `telo check` too — its `capability:` against the roster and the document against its built-in schema, at the member's own line, or for a dependency's at that same `imports:` entry — so a load refuses it before the scope that would create it ever opens.

  The legacy `capability: <Alias>.<Kind>`, naming a module's kind, is rewritten to `extends:` at load by the `capability-as-extends` migration and reported as `CAPABILITY_SHADOWS_EXTENDS`; `telo migrate` writes it to the file. A migrated kind is checked as the child it claimed to be — its parent's schema, invocation contract and `throws` ceiling now apply, so a published dependency that violated its abstract's contract fails where it was skipped. Migration entries gain `valuePattern` / `valueNotPattern`, written in the RE2 subset; an entry using lookaround or a backreference is refused. Capability completion and hover offer exactly the declarable roles, each with its roster description. `@telorun/analyzer` exports the roster readers (`capabilityRoster`, `declarableCapabilities`, `throwsAllowedCapabilities`, `capabilityProblem`, `capabilityDescription`, `isCapabilityRole`, `builtinKindNames`) and `builtinDocumentSchema`, and no longer exports `THROWS_SCHEMA`, `ABSTRACT_THROWS_SCHEMA`, `THROWS_CAPABLE_CAPABILITIES` or `OBSERVED_STATE_SCHEMA`.

- 63c81d0: A failed import is reported the same way by `telo check`, by `ctx.runtime.check` and by a run.

  - **Breaking for a caller of `ctx.runtime.check` that read `loadError` on an import failure.** The seam now answers with exactly the diagnostics `telo check` reports — built by the same assembler, with the same codes, messages and locations (`line` / `column` set wherever `telo check` locates one) — so a failed import is its coded diagnostic at `imports.<alias>` (`INVALID_IMPORT_SOURCE`, `IMPORT_UNRESOLVED`, `INVALID_IMPORT_TARGET`, `KIND_PREFIX_RESERVED`), and `loadError` is set only when the graph could not be loaded at all (an unreadable entry, a refused partial). It used to stop at the first failed import and return its loader message as `loadError`, and to stop at a parse failure before analysing the rest.
  - **A run refused for a failed import carries every import's static diagnostic** under `ERR_INVALID_IMPORT_SOURCE`, `ERR_IMPORT_UNRESOLVED`, `ERR_INVALID_IMPORT_TARGET` or `ERR_KIND_PREFIX_RESERVED` (a loader error carrying a code of its own keeps it), so `telo run` prints the `imports:` line `telo check` prints and a refused child writes `[<CODE>] <message>` for it. The Node kernel used to raise the loader's bare error for every import failure but a reserved prefix. An import of the built-in vocabulary archive is `ERR_INVALID_IMPORT_TARGET` in both kernels (it was `ERR_MANIFEST_VALIDATION_FAILED`). A `Telo.Import` declared in a `with:` scope is loaded, when its scope opens, by the same per-import step the graph walk runs and refused the same way: an unresolvable source is `ERR_IMPORT_UNRESOLVED` and a malformed one `ERR_INVALID_IMPORT_SOURCE` (both were the bare loader error), an application target is `ERR_INVALID_IMPORT_TARGET` in the loader's words (it was `ERR_MANIFEST_VALIDATION_FAILED`), and so is a target with no `Telo.Library` (it was an uncoded error). `@telorun/analyzer` exports that step, `loadImportTarget`, and `importFailureDiagnostics` for it.
  - **A failed `Kernel.reconcile()` leaves the kernel as it was.** A reconcile refused while loading (a failed import, a parse failure) used to keep the refused graph, so the next reconcile diffed against it — missing a library edit, or reporting a spurious `restartRequired` after the edit was reverted.
  - **Breaking for a consumer of `@telorun/ide-support`'s diagnostic assembly**: `assembleGraphDiagnostics`, `compromisedFiles`, `findPositions` and `resolveRange` moved to `@telorun/analyzer`, which also exports `locateDiagnostic` (a diagnostic's file and range, as every host reports it). `@telorun/ide-support` no longer exports them.

- 63c81d0: `telo module manifest --json` reports a need type's runtime reach. A `Telo.NeedType` declares a kind the kernel serves with its own need-type controller, and `runtime.kinds` now lists it as the kernels that register that controller — `{ runtimes: [nodejs], languages: [], portable: false }` today — where it used to be missing, so the hub stored every need type as runnable by no kernel and a `runtime` filter hid it. Which documents declare a kind is read through the analyzer's `kindDeclarationOf`, and a kernel candidate `{ runtime: kernel, entry }` is hosted by exactly the kernels registering `entry`: `@telorun/kernel` exports the entries it registers at boot as `BUILTIN_CONTROLLER_ENTRIES`, the keys of the one table it registers its built-in controllers from. A `Telo.Builtins` root still reports `runtime: null`.

### Patch Changes

- 63c81d0: A child manifest started through `ctx.runtime.run` that is refused — at load or before it finishes starting — now writes every diagnostic its failure carries to its stderr, after the unchanged headline: one `  [<CODE>] <message>` line each, a diagnostic's `details` beneath it, an import's nested root causes one level further in, and entries that failed only because another did left out. A refusal by the load's analysis used to write `Manifest validation failed` alone, so `Test.Suite`, `App.Instance` and `Assert.Manifest` could show — and a `runFails:` could match — nothing about its cause. The form is documented on `RuntimeSeam.run` and in the controller protocol spec (§9.2) as what every kernel writes for a refused child.
- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
  - @telorun/analyzer@0.119.0
  - @telorun/templating@0.119.0
  - @telorun/cel@0.119.0

## 0.118.0

### Minor Changes

- 8d2a6a7: Load-time CEL now runs as emitted JavaScript. The kernel emits one module per manifest file and CEL environment, caches it as `<cache-root>/cel/<key>.mjs`, and evaluates every expression compiled at load through it; a later run imports the stored module after verifying its header and body, and re-emits one that does not match. With no cache root, or a read-only cache that does not hold the module, expressions keep running on the closure backend; a cache that cannot be written is reported once and the run continues on closures. The engine's emitted-module store may now supply `digest`, a host SHA-256 used for the module body in place of the built-in pure-JS one.
- ae999ff: An application declares the addresses it is reached at as needs of two kernel-declared types: `Telo.PublicUrl` (field `url`, an http/https origin; parameters `port`, `primary`, `customDomains`) and `Telo.PublicHostPattern` (field `pattern`, `https://*.tenants.example` or `https://*-tenants.example`; parameter `port`). `Telo.NeedType` gains `supply: root`: a need of such a type is fulfilled only through a root need forwarded whole, and a self-supplied fulfilment, a field-by-field supply or a library need reaching the root unforwarded is `NEED_ROOT_SUPPLY_REQUIRED` / `ERR_NEED_ROOT_SUPPLY_REQUIRED`. A root address need names a `tcp` port, and at most one is `primary` and one per port takes `customDomains` (`NEED_PARAMETERS_INVALID`). The kernel answers an unset `Telo.PublicUrl` from the host values `TELO_HOST_PUBLIC_URL_TEMPLATE` and `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE` (`ERR_NEED_HOST_VALUE_INVALID` for a bad template or derived label), refuses two addresses no host could route apart with `ERR_NEED_PUBLIC_URL_COLLISION`, announces each port's hosts as `publicUrls` on `Kernel.PortsResolved`, hides both host values from controllers and strips them from a started child's environment. `ctx.resolveNeed` answers an address need with the number of its port. `Telo.Url` gains the `user`, `password`, `path` and `query` member parameters. A presence test `has(a.b)` in a resource or referrer rule condition reads only `a`'s keys, so a dynamic value at `a.b` no longer skips the rule. A port an address need names counts as used (no `UNUSED_DECLARATION`). `telo needs report` lists a kernel-declared type under `type.module: Telo`, and a field whose value type's sensitive member the slot forbids (a `Telo.PublicUrl`'s password) is not reported sensitive. A main template holding `{label}` is refused, and the templates are read only when the application declares a `Telo.PublicUrl`. The controller protocol's `Need.Resolve` response gains an optional `port`.

### Patch Changes

- Updated dependencies [8d2a6a7]
- Updated dependencies [ae999ff]
  - @telorun/cel@0.118.0
  - @telorun/templating@0.118.0
  - @telorun/analyzer@0.118.0

## 0.117.0

### Minor Changes

- 972e899: `telo check` and the kernel now judge the same needs and the same observing slots. An `observes` slot an abstract declares is judged at each implementation in `telo check` as the kernel judges it at registration, so a templated or sink implementation inheriting one is `X_TELO_REF_INVALID_OBSERVES`, naming the ancestor that declares the slot, instead of passing the check and failing at boot; a malformed slot is still reported once, at the kind that declares it. A version that version reconciliation lost, and every module only it imports, is no longer judged by the need table, so a defect only they carry refuses neither `telo run` nor `telo needs report`. A sensitive need-type field whose mark is not `true`, or that holds no text, is a need-table refusal: reported in an importer's check at the import that reaches the library, and refused at load for every module as `ERR_SENSITIVE_ANNOTATION_INVALID`. A load the need table refuses carries every other error the analysis found in the same refusal, each once.

  A diagnostic naming both a resource and its file is located in that file, so two modules declaring the same name no longer point a reader at the wrong one. The passes that skip what is not an instance recognise a kind document through the one kind-declaration reader, so a `Telo.Abstract` is no longer a call-graph node; `AnalysisRegistry.visitManifest` takes a `skip` document predicate in place of the `skipKinds` set.

- 972e899: A kind can consume a need's fulfilment whole and verify the need's constraints. `Telo.NeedType` gains `version: semver` and `features: [names]`, and a need may state `version` (a range in explicit comparators, `>=15.0.0`, whose refusals explain themselves in need terms) and `features` (names its type lists). A reference slot whose kind is a need type takes the fulfilment whole, and `x-telo-ref` gains `observes: [version, features]`: the kind reports what it found and the kernel compares it with the outermost need of the whole-forward chain. In Node a controller opens the fulfilment with `ctx.resolveNeed(pointer)` — its handle, fields, sensitive field names, and the outermost need's constraints and parameters — and reports with `ctx.verifyNeed(pointer, { version, features })`; a mismatch is `ERR_NEED_UNMET`, whose `data` holds `need`, `type`, `source`, `required` and `actual`. An observing slot not reported by the end of startup (`init()` for a provider, `run()` for a service, the first `run()` / `invoke()` otherwise), or a malformed report, is `ERR_NEED_OBSERVATION_INVALID`. Phase-5 injection no longer places a fulfilment in a slot.

  `telo check` refuses `X_TELO_REF_INVALID_OBSERVES` (an `observes` that is malformed, on a non-need slot, naming a constraint the type does not declare, or on a kind with no observation deadline or no controller of its own — `ERR_X_TELO_REF_INVALID_OBSERVES` at definition registration), `NEED_CONSTRAINT_UNVERIFIED` (a stated constraint reaching no observing slot among the module's resources, their inline declarations and its templated kinds' body entries, or through a whole forward), `NEED_OPTIONAL_REFERENCED` (an optional need at a reference slot), and the version / features cases of `NEED_FORWARD_INCOMPATIBLE` and `NEED_PARAMETERS_INVALID`, each raised by the kernel at load as its `ERR_` twin — including when the analysis refused the load, which now reports the twin rather than `ERR_MANIFEST_VALIDATION_FAILED`. The analysis builds every imported library whole (`collectModuleDocuments` returns every imported library, and the zone stage selects the ones exporting instances), and reports an imported library's need-table defect once at the `imports:` entry that reaches it. `telo needs report` entries gain `version` (or `null`) and `features`.

  The controller protocol moves to generation `telo-6`, withdrawing `5`: two messages, `Need.Resolve` and `Need.Verify`; every conformance vector, every handshake included, states `6`, which `check:controller-protocol` now verifies.

- 972e899: Needs reaching the root are read from the environment, and `telo needs report` lists them. A `Telo.Application` declares `needs:` as a library does, plus `env: { <field>: <NAME> }` choosing the variable a field is read from. Every need reaching the root unsupplied — the application's own included — is read at load, before any resource initializes, from exactly one environment variable per field: the bound name, otherwise `TELO_NEED_` + the need path's segments and the field in upper snake case joined by `__` (`Orders.databaseAccess` field `url` → `TELO_NEED_ORDERS__DATABASE_ACCESS__URL`; `HTTPServer` → `HTTP_SERVER`). A supply at an import wins over the environment. Values are decoded against the field's schema as a root variable's are, a failure joining the application's `ERR_MANIFEST_VALIDATION_FAILED` without printing a sensitive value; some variables of a need set and a required one not is `ERR_NEED_PARTIALLY_SUPPLIED`; a required need with none set is `ERR_NEED_UNMET`, now naming every variable to set; an optional one is `null`. Those names are hidden by exact name from `process.env` and `ctx.env`. `telo check` reports `NEED_ENV_NAME_COLLISION` (two need fields reading one name, or one a `variables:` / `secrets:` / `ports:` entry binds; `ERR_NEED_ENV_NAME_COLLISION` at load), `LIBRARY_ENV_KEY_REJECTED` for a library need's `env:` (`ERR_LIBRARY_ENV_KEY_REJECTED`), and `NEED_FIELD_UNDECLARED` / `NEED_SLOT_MISMATCH` for an `env:` map. `telo needs report <manifest>` prints, with nothing booted, every need read from the environment with its fields' variables; `-o json` writes a versioned document (`reportVersion: 1`, `needs[]` of `path`, `declaredBy`, `type { module, name }`, `parameters`, `optional`, `fields { env, envSource, required, sensitive }`).

  The analyzer's need table now lists those needs as `environment` (replacing `unmet`; a need's supply form `unsupplied` is now `environment`), each with its fields' environment names, and exports `needGraphScopeOf`, `derivedNeedEnvName`, `envNameSegment` and `NEED_ENV_PREFIX`.

- 972e899: Need types, library needs and their supply at an import. A `Telo.NeedType` document declares a kind a module can ask for (`fields`, `required`, `parameters`); it registers a `Telo.Provider` kind served by the kernel's need-type controller, whose resource is a fulfilment publishing exactly its fields. A `Telo.Library` declares `needs:` (`kind`, `parameters`, `optional`), read in CEL as `resources.<need>.<field>` — typed and closed from the type's fields, nullable when optional — and never handed to a controller as an instance (`ctx.resolveRef` refuses it with `ERR_REF_UNRESOLVED`). An import's `needs:` supplies a need whole by `!ref` to a need or fulfilment of the importer, or field by field with literals and CEL over the importer's scope; a need nobody supplies bubbles to the root. A field marked `x-telo-sensitive` (a string field, else `SENSITIVE_ANNOTATION_INVALID`) joins the redaction set of every module context the fulfilment reaches. `needs:` joins the shared-library agreement. `telo check` reports `NEED_TYPE_UNRESOLVED`, `NEED_PARAMETERS_INVALID`, `NEED_FIELD_UNDECLARED`, `NEED_SLOT_MISMATCH`, `NEED_UNDECLARED`, `NEED_FORWARD_INCOMPATIBLE` and `RESOURCE_INPUT_NEED_TYPE`, and the kernel raises each one's `ERR_` twin at load, before any resource initializes, for every module the application reaches. The Rust kernel refuses `needs:`, an import's `needs:` and a `Telo.NeedType` with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.

  A need-type kind's schema is closed — a fulfilment's `fields:` takes exactly the type's fields and requires its required ones — while an undeclared or missing field is still reported once, as `NEED_FIELD_UNDECLARED` / `NEED_SLOT_MISMATCH`. The kind carries its document's `metadata` whole, so `metadata.deprecated` on a need type gives `DEPRECATED_KIND` at a fulfilment and its metadata is checked like any kind document's (`METADATA_UNKNOWN_FIELD`, `METADATA_INVALID_TYPE`, `INVALID_DEPRECATION`). The analyzer exports `kindDeclarationOf` — which kind a document declares, and its definition, the same object for the same document — and `isKindDocument`; the module graph draws a need type on its kind plane rather than as an instance. `TYPE_LEVEL_DOC_KINDS` is replaced by `isTypeLevelDocument(doc)`.

- f3071ab: `Telo.Url` — a URL that may carry credentials, held as its members `scheme`, `host`, `port`, `user`, `password`, `path` and `query`. In CEL it is a type of its own whose members are fields, read by `.`, `.?` and `has()` (any other name is `CEL_UNKNOWN_FIELD`), and `string(url)` is its text. It is written as its text or as an object of its members, each a literal or an expression, which the type escapes by RFC 3986 component rules; a CEL `string` is accepted where one is wanted and read as its text when the resource is created, or — for a call's argument or result, and a transport's inbound value — when the call is dispatched. The `scheme` type argument restricts the scheme with a schema: `x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, postgresql] } }`. A literal that does not read, or whose scheme the slot refuses, is `URL_INVALID` at `telo check` wherever it is written — a resource's own field, an import's field-by-field need supply, a call's `inputs:`, a slot typed by another field or kind, a `variables:` / `secrets:` `default:` — while every other finding there keeps its site's code. A computed one is `ERR_URL_INVALID` at creation; at a call's dispatch it is `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` whose `data.issues` carries the entry (`pointer`, `code: ERR_URL_INVALID`, `reason`), so what a dispatch can throw stays the closed contract union, catchable and never retried; an environment value or a `default:` that is not one is an entry of the application's `ERR_MANIFEST_VALIDATION_FAILED` carrying `ERR_URL_INVALID`. Each names the field or variable and the schemes, never the value. A value holding a password is written as `[redacted]` by every log record (attributes and errors), trace payload, span attribute and refusal message quoting a value, wherever it was built and whichever module writes it, and one holding none as its text; a value read at load — a resource's configuration, an environment value, a fulfilment, an import's supply, at any depth inside it — also adds its whole text and its password to the redaction set of every module context it reaches, so text derived from it is redacted too, while a value built at dispatch adds to no set. Its host is never redacted. A need-type field of the type is sensitive in `telo needs report`, and `ctx.resolveNeed` marks it sensitive when it holds a password.

  An import's `variables:` and `secrets:`, and the library's own `default:` standing in for one it does not supply, are now read against the entries the library declares, for every value type: decoded through each instance type's plain encoding (a timestamp's RFC 3339 text is a timestamp inside the library, a URL's text a URL), then validated. A literal the declaration refuses is `SCHEMA_VIOLATION` at the import (`URL_INVALID` for a URL, `HOST_PATH_RELATIVE` for a relative host path, which is now reported once), an expression of the wrong type `CEL_TYPE_ERROR`; when the import initializes the kernel refuses the same supply as `ERR_URL_INVALID`, `ERR_HOST_PATH_RELATIVE` or `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`, naming the import and the variable, never the value. This newly refuses a manifest passing a library variable of the wrong type, which used to fail later or not at all. Two imports of a `lifecycle: shared` library agree when their values are equal as built (`SHARED_LIBRARY_CONFLICT` / `ERR_SHARED_LIBRARY_CONFLICT`), so two spellings of one URL are one value. A URL crosses the typed frame, a journal and the controller protocol tagged with its type and carrying its text (`{"$telo":"Telo.Url","value":"<url-text>"}`), so a replayed or delivered one is still a URL.

  The value-type vocabulary gains `members` (an instance's member schemas: its CEL fields, its object authoring form, and through `x-telo-sensitive` what of it is redacted), `acceptsText: { code }` (a CEL string stands at the slot, refused under `code`) and a parameter's `member` (its argument is a schema that member must satisfy); the `url-text` plain encoding is pinned by `sdk/value-types/encodings/url-text.json`, which the Node and Rust codecs both run. `@telorun/cel`: a registered named type may declare `fields`, read at check and by the member-read seam at evaluation, and carried in the environment digest and the definition listing. `@telorun/templating` registers every value type's CEL face where it builds the dialect environment, so the runtime and every analyzer clone carry the same types; `registerValueBrands` is removed. `@telorun/sdk` adds `holdsSensitiveMember` (the value rule's one predicate, read from the type's entry; the Rust SDK's `holds_sensitive_member` reads the same entry), `redactedTextsOf`, `membersEntryOfValue`, `sensitiveMembersOf` and `membersOf`, writes a URL as its text in plain JSON, and derives the typed frame's tag set from the entries. `@telorun/analyzer` exports the reader of such a slot (`membersSlotOf`, `readMembersValue`, `membersValueRefusal`, `membersAuthoringSchema`, …), `explainValueTypeErrors` and `valueTypeRefusalCode` (the one reader of which code a value type's refusal reports under), accepts a value type written as text where a need-type field is marked sensitive, and bumps `VALUE_TYPE_KEYWORD_VERSION`, so cached validators are recompiled.

### Patch Changes

- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [f3071ab]
  - @telorun/analyzer@0.117.0
  - @telorun/cel@0.117.0
  - @telorun/templating@0.117.0

## 0.116.0

### Minor Changes

- f72827b: A `Telo.Provider` reports observed state from `init()`, and that status is readable in another resource's startup (compile-eval) fields. A provider has no `run()`, so its `init()` is where it becomes what it provides: it may acquire external resources there when each acquisition is an effect whose inverse releases it completely, and `ctx.setStatus(...)` there is no longer `ERR_OBSERVED_STATE_BEFORE_START`. The report is published when `init()` returns and discarded with an attempt that fails or defers. `telo check` no longer reports `OBSERVED_STATE_IN_STARTUP_FIELD` or `OBSERVED_STATE_NEVER_RUN` for a read whose target's effective capability (through `extends`) is `Telo.Provider` — except a provider declared in a `with:` scope, which is created when the scope opens and stays `OBSERVED_STATE_IN_STARTUP_FIELD` (naming the scope) in a scoped sibling's startup field; the read stays typed and closed, so a misspelled field is `CEL_UNKNOWN_FIELD`. Such a read is an init-order edge: the producer — or the import a `resources.<Alias>.<name>.status` read crosses — is initialized first, a loop of such reads is `DEPENDENCY_CYCLE`, and the kernel defers a reader whose producer has not initialized yet with `ERR_LOCAL_REF_PENDING`. Every other capability keeps the old rules, and a read whose target resolves to nothing is still refused. A kind declaring `status:` now publishes its reading even when its controller has no `snapshot()`.

### Patch Changes

- Updated dependencies [f72827b]
- Updated dependencies [f72827b]
  - @telorun/analyzer@0.116.0
  - @telorun/templating@0.116.0
  - @telorun/cel@0.116.0

## 0.115.2

### Patch Changes

- 091f35d: A resource whose reference is written through an import alias is created after that import. An import that takes a resource input (`resources: { hub: !ref hub }`) is created after the resource it is handed, and a caller declared with no dependency of its own used to be created ahead of it; the plain-encoded literals of its call — an RFC 3339 instant at a `Telo.Timestamp` input, base64url text at a `Telo.Bytes` one — were then never read against the target's declaration, and the call was refused with `ERR_INPUT_INVALID`. The kernel also reads those literals again the next time such a resource is created when a call target had not resolved, instead of treating the resource as read.
- Updated dependencies [091f35d]
  - @telorun/analyzer@0.115.2
  - @telorun/cel@0.115.2
  - @telorun/templating@0.115.2

## 0.115.1

### Patch Changes

- Updated dependencies [9fe8a24]
  - @telorun/cel@0.115.1
  - @telorun/analyzer@0.115.1
  - @telorun/templating@0.115.1

## 0.115.0

### Patch Changes

- Updated dependencies [e4e9203]
  - @telorun/cel@0.115.0
  - @telorun/analyzer@0.115.0
  - @telorun/templating@0.115.0

## 0.114.0

### Minor Changes

- 4761218: **A rule reads an accessor field as its binding.** In `x-telo-resource-rules` and `x-telo-referrer-rules` alike, every declaration a rule binds — `self`, `this`, a declaration reached through `resolve:`, `referrer`, `peers`, `entry`, and an inline declaration beneath any of them — is read with each `x-telo-eval: accessor` field as what its controller receives: `{ root, path }` for a `!cel` chain, `{ value }` for a literal. Before, such a field read as an expression not known until creation, so every rule reading one, and every `resolve:` or `peers:` over a collection whose entries hold one, reported `RESOURCE_RULE_SKIPPED` / `REFERRER_RULE_SKIPPED` and never ran. A skip remains for a value that really is computed: an expression in a compile- or runtime-evaluated field the rule reads, one in an entry's own data beside a reference, and an accessor field holding anything but a plain chain or a literal. BREAKING for a rule that read a LITERAL at an accessor field: it now reads `{ value: <literal> }` rather than the literal itself. The binding is written by one function, exported from the analyzer as `withAccessorBindings`, which the kernel now delivers a controller's accessor fields with (what a controller receives is unchanged). In a template body's entry, an accessor field holding an expression that reads only `self` is read by a rule as a literal of unknown value — `{ value }`, never `{ root: "self", … }` — so a rule reading that inner value is skipped.

### Patch Changes

- Updated dependencies [4761218]
- Updated dependencies [4761218]
- Updated dependencies [e314d27]
- Updated dependencies [4761218]
- Updated dependencies [e0dc0bf]
  - @telorun/analyzer@0.114.0
  - @telorun/cel@0.114.0
  - @telorun/templating@0.114.0

## 0.113.0

### Minor Changes

- 2aec2f7: **A template body's bare `self.<path>` may continue past a reference slot.** `model: !cel "self.model.schemas.list"`, where `model` references a resource whose own `schemas.list` is a reference, hands the entry what that resource was declared with there — the live instance for a reference, the value for plain data. The kernel continues in the referenced resource's declaration wherever its instance has no such member; before, the path yielded nothing and the entry failed creation as missing a required field. `telo check` builds the same view — the forwarded value is checked as the entry's own field and reported at the reference the consumer wrote — when the referenced resource is declared in the consumer's own module, and `TEMPLATE_FORWARD_INCOMPATIBLE` judges such a path against the schema of the kind the slot names.

  **A rule's `resolve:` reads a named shape with its parents folded in.** In `x-telo-resource-rules` and `x-telo-referrer-rules`, a referenced `Telo.JsonSchema` declaring `extends:` binds with the inherited properties and `required` in its `schema`, as every other reader of a shape sees it. A rule such as `this.property in self.model.schema.properties` reported an inherited property as undeclared; it no longer does.

### Patch Changes

- 2aec2f7: The compiled-validator cache key covers every registered shape a schema reaches by `$ref`. A contract whose own text was unchanged while a named shape it references changed was served the validator compiled before the change, so a correct resource was refused with `ERR_OUTPUT_INVALID` (or a wrong one accepted) until `.telo/validators/` was cleared.
- Updated dependencies [2aec2f7]
- Updated dependencies [2aec2f7]
  - @telorun/analyzer@0.113.0
  - @telorun/cel@0.113.0
  - @telorun/templating@0.113.0

## 0.112.0

### Minor Changes

- 71da112: Five manifest primitives, each checked by `telo check` and enforced by the kernel.

  **A reference slot inside a named shape is a slot of the kind.** A `!ref` written at an `x-telo-ref` slot a `Telo.JsonSchema` declares — reached from a kind's schema by `$ref: "telo://Self/<Shape>"` or `telo://<Alias>/<Shape>`, at any depth of a shape recursing with `$ref: "#"` — is now checked (`UNRESOLVED_REFERENCE`, `REFERENCE_KIND_MISMATCH`), resolved to the live instance, and may be an inline declaration. Before, such a slot was read as plain data: a missing target passed `telo check` and the controller received a name. A stdlib or third-party kind whose schema reaches a shape holding reference slots now has those references validated; one that named a missing or wrong-kind target is newly refused.

  **A computed value at or above a reference slot is refused in a runtime-eval field too.** `REF_SLOT_COMPUTED` / `ERR_REF_SLOT_COMPUTED` used to cover only fields evaluated at creation; a `!cel`, `!interpolate` or `!sql` at or above a slot inside an `x-telo-eval: runtime` field is now refused at check and when the resource is created. Values beside or below a slot stay computable. This is a break for a manifest that computed such a value: write the slot as `!ref`.

  **`x-telo-eval: accessor`.** A third value of the annotation: the field holds a plain `!cel` chain rooted at one of its `x-telo-context` bindings, or a literal. The chain is type-checked and never evaluated, with no `CEL_NULLABLE_ACCESS`; the controller receives `{ root, path }` for a chain and `{ value }` for a literal. Anything else is `ACCESSOR_NOT_PLAIN_CHAIN` / `ERR_ACCESSOR_NOT_PLAIN_CHAIN`. Editors agree with the checker there: tag completion offers `!cel` alone at an accessor field and no tag beneath it, in VS Code and in studio's form, and CEL completion inside the expression offers only the field's bindings and their members. For a caller of the analyzer, `celEvalModeAt` (and `AnalysisRegistry.celEvalModeAt`) now answers `"accessor"` at or beneath such a field, where a field that is not evaluated otherwise answers `null`; `offeredValueTags` takes that mode and a third argument saying whether the position is the field itself.

  **A template's `provide:` reaches a provider.** The target is read through `invoke()` when it has one and through its own `provide()` otherwise, with `result:` applied to either; before, a provide-only target failed with a capability error. `inputs:` beside a provide-only target is refused at dispatch.

  **Browser entries.** A `Telo.Library` declares the ES modules it ships for a browser under `exports.browser:` (`specifier`, `path`, `source`, optional `abi`, `external`, `exports`); a malformed entry, a repeated specifier or a platform axis on one is `BROWSER_ENTRY_INVALID`. The kernel builds them — into `<cache-root>/browser-src/` on first use in a checkout, into a new `browser` artifact layer at `telo publish` / `telo release` — with entries declaring the same `external` list built together so they share chunks; a failed build is `ERR_BROWSER_BUILD_FAILED`. Controllers reach one through the new `ctx.resolveBrowserEntry(specifier)` and `ctx.resolveControllerBrowserEntry(specifier)`, which return the built file, its sibling files, a content digest, `abi`, `external` and `exports`. The sibling files are the ones the entry's build recorded beside it in `<path>.siblings.json` (`{ "files": [ { "path": … } ] }`); a list that is missing, malformed or names a file outside the layer or build directory is `ERR_BROWSER_ENTRY_UNAVAILABLE`, and `telo publish` / `telo package` refuse a module declaring a file of its own at that reserved name. A string field annotated `x-telo-browser-export: { entry: <pointer> }` must name an export of a browser entry its own module declares (`BROWSER_ENTRY_UNKNOWN` / `BROWSER_EXPORT_UNKNOWN`, `ERR_`-prefixed at creation). `telo install` and `telo package` always include browser layers; the Rust kernel reads the role and skips it.

  **The computed-reference refusal covers every evaluated field.** `REF_SLOT_COMPUTED` / `ERR_REF_SLOT_COMPUTED` also apply where a CEL region covers a field that carries no `x-telo-eval` (`x-telo-context`, `x-telo-error-context`, a step context): an `Http.Api` route's `handler: !cel …` is now that one diagnostic instead of `INVALID_REFERENCE`, and a computed container above a route's `returns[].content.*.encoder` is newly refused at check and at creation. A computed leaf beside a slot stays legal.

  **An expression inside a reference slot's value branch no longer breaks the branch.** Where a slot takes a reference or a list of entries (each a reference beside other fields), an entry holding `when: !cel …` was reported as `INVALID_REFERENCE` at the slot; the list is now judged with the expression standing in, and an entry of the wrong shape is still refused.

  **A rule skips only for what it reads through a comprehension.** In `x-telo-resource-rules` and `x-telo-referrer-rules`, a condition such as `self.routes.all(r, r.path != "")` reads each element's `path` alone, so an expression in another field of an element no longer makes the rule `RESOURCE_RULE_SKIPPED` / `REFERRER_RULE_SKIPPED`; a rule skipped before may now report a violation. The skip message names the value by the chain that reads it (`self.routes[1].path`). `@telorun/templating` exports `extractReadChains` and `EACH_SEGMENT`.

  **A tagged union's failure is read by its tag.** Where a union's branches each pin a discriminator member with `const` / `enum`, a correctly tagged value's own problem is reported as that branch's — `must NOT have additional properties ('<key>' is not allowed)`, `is missing required property '<key>'` — instead of `matches no alternative`, and a value whose tag no branch accepts is reported once, at the tag, listing every allowed value. The message text of such `SCHEMA_VIOLATION` / `ERR_*_INVALID` failures changes accordingly.

  **A disposed effect leaves its frame.** `dispose()` on a `.perform()` result, and the release a synchronous registration returns, now remove the effect from its resource's frame as the specification says, in constant time; before, the entry stayed for the life of the resource with everything its inverse closed over, so a resource performing one effect per connection grew without bound.

  **The computed-reference refusal no longer depends on a concrete item.** A computed value above a slot reached through a named shape — `children: !cel "[]"` where each child is a shape holding a reference slot — is `REF_SLOT_COMPUTED` / `ERR_REF_SLOT_COMPUTED` even when the resource writes no item of that shape anywhere; before, it was refused only when some list in the resource held one.

  **A browser entry's files stay inside its module.** An `exports.browser` entry whose `path` or `source` is absolute or points above the module root is `BROWSER_ENTRY_INVALID`, and the entry does not exist for a resource or controller naming its specifier.

### Patch Changes

- Updated dependencies [71da112]
  - @telorun/analyzer@0.112.0
  - @telorun/templating@0.112.0
  - @telorun/cel@0.112.0

## 0.111.0

### Patch Changes

- Updated dependencies [587220a]
- Updated dependencies [587220a]
  - @telorun/glob@0.3.1
  - @telorun/cel@0.111.0
  - @telorun/templating@0.111.0
  - @telorun/analyzer@0.111.0

## 0.110.0

### Minor Changes

- 9254474: Studio opens Telo Cloud workspaces: optional sign-in on the web and desktop builds, a local working copy of the workspace's git repository, commit, update with a per-file conflict choice, and publishing a module to the workspace's registry. The web build is also released as the container image `ghcr.io/telorun/studio-web`, with the Helm chart `oci://ghcr.io/telorun/charts/studio-web` to deploy it.

  `telo publish -o json` reports one entry per manifest under `modules`: a stable failure `code` with its `details`, or the `version`, `digest` and `integrity` of what was pushed and whether it was `identical` to what is already published. Every unpublished sibling import is now reported, not only the first. A transport's publish result carries the pushed artifact's `digest`.

  The `requires.telo` edge check now starts `npx` outside the module's directory, so a `.npmrc` beside the manifest no longer decides which registry `@telorun/cli` is installed from.

### Patch Changes

- @telorun/cel@0.110.0
- @telorun/templating@0.110.0
- @telorun/analyzer@0.110.0

## 0.109.0

### Minor Changes

- 3fe9d3d: **One seam a CEL value crosses on its way out to a host reader, and every boundary goes through it.** A map has two representations in the value domain — a `CelMap`, whose entries are keyed by each key's own typed value so one container holds CEL's four key types and no key can ever be a property name, and the plain object a host hands one over as. `hostValueOf` (`@telorun/sdk`) converts the first into the second, recursively and by identity where nothing moved, and is applied at each boundary rather than restated at any: the result of a compiled value, a module function's arguments, a host-backed catalog function's arguments. A map with an int, uint or bool key is left exactly as it is, because a plain object cannot hold one and converting would collapse the four key types to text. It converts the map representation and nothing else — a `uint`, an instant, a duration and bytes cross unchanged, since a host reader of a typed slot must receive the value its contract declares.

  **Every host reader of a map now reads one through the value domain rather than through `instanceof Map`.** A host `Map` is not a CEL value, and nothing had been moved with the representation: the **plain-JSON writer** wrote a map as its carrier (`{"entries":{}}`) at every boundary read outside Telo — an HTTP body, a log line, CLI JSON — and the **typed frame** could neither write one nor read one back, so a durable journal could not record a map and now refuses a host `Map` by name, which is what finds a controller still building one. `celMapFromEntries` is the only way a controller builds a map with a non-string key, and `isCelMap` the only way a reader recognises one; both are on the SDK's surface beside `isCelUint` / `isCelDuration`.

  Four consequences a manifest can see:

  - **A module function receives its arguments as data.** `WebSearch.sealCursor('searxng', {'query': 'q'}, '1-0')` reached the callable as `{"query":{"entries":{}}}` and was refused for a property its author had written (`ERR_INPUT_INVALID`), which also hid every engine's own `ERR_INVALID_INPUT` behind it.
  - **`json(dyn)` writes the value, not its representation.** The host handler behind it writes through the plain-JSON writer — the one writer for a reader that is not a Telo runtime — so `json({'a': 1})` is `{"a":1}` rather than `{"entries":{}}`. Four other forms move with it, each to the one plain form its type declares: a `uint` to its decimal digits rather than `{"value":"7"}`, bytes to base64url, an instant to RFC 3339, a duration to its `5400s` text, a map with non-string keys keyed by each key's text (the protobuf JSON rule, with a key two of them would share refused rather than dropped).
  - **A log attribute and the debug wire carry a map's contents**, where both put `{entries: {}}` on the wire for every map.
  - **An `!interpolate` hole that holds a map says so**, both representations alike, rather than naming the host class of whichever carrier it was.

  **A host hands a map over as a plain object, and the boundary of that is the prototype.** `Object.prototype` or `null` is a map; an object carrying a prototype of its own is not, however data-like it looks, because the member-read seam resolves a key against a value's own entries and cannot tell a bag from an instance with methods — which is what stops a computed key (`request.query[k]`) from ever reaching `length`, `call` or `constructor`. The engine deliberately does not widen to meet a host object: the host converts at its own boundary, and `modules/http-server` now does so for the transport's query and parameter bags, whose prototype is its parser's own.

- 3fe9d3d: **An expression is never evaluated at or above a reference slot** — one rule, one static code, one runtime code, one shared reader for the position set.

  `TEMPLATE_REF_COMPUTED` is renamed **`REF_SLOT_COMPUTED`** and begins firing at a second position it never covered: an expression at or above a reference slot of a RESOURCE, in a field the kind evaluates at creation. A `Telo.Provider`'s whole root is implicitly compile-eval and providers in the standard library declare reference slots (`OpenAI.EmbeddingModel.request`, `OpenAI.ImageModel.request`), so a `!cel` written above one was accepted by every static check — a legal eval site, no concrete reference site left beneath it — and the kernel then expanded it at `create()` and left data at a `use: call` slot. The template-body message keeps its wording and its "forward it verbatim with a bare `self.<path>`" repair; the resource-level one drops that half, a resource having no enclosing instance to forward from.

  The runtime half is **`ERR_REF_SLOT_COMPUTED`**, raised at both expansion sites the kernel owns — a template body's `self`-expansion and the compile-eval expansion every resource's `create()` performs — **before** evaluating, and from the same reader the static verdict uses, so the refused positions are the reported positions by construction. It names the resource (and, for a template child, the owning template instance and the entry), the expression's path as written, the reference-slot pattern it holds, and the repair. Phase-5 injection still leaves a non-reference value at a reference site untouched and `ctx.resolveRef` still refuses one at dereference as `ERR_REF_UNRESOLVED`; that backstop is unchanged, and being lazy and conditional is why it could not be the refusal.

  **There was no kernel half before this.** The run failed — when it failed at all — on the CEL dependency's own internal refusal of a live instance inside a map literal, text that named nothing an author could act on and that Telo did not own. The agreement suite pinned that text, so swapping the CEL engine turned both of its runtime rows green with the defect still in place; pinning a dependency's internal error as a Telo refusal is what let the regression hide.

  Keyed on **provenance, never on shape**: a reference slot legitimately holds a `{kind, name}` reference, a live instance, an inline declaration, a value-branch scalar and — at a type slot — raw JSON Schema, all of which still create and run unchanged. The one exemption is a bare `self.<path>`, which a template body navigates rather than evaluates. Where `validate-references` would add a second, shapeless verdict about the same line (`must have string 'kind' and 'name' fields`), it now reads the same set and stays quiet — a slot the kind never evaluates still reports there.

- 3fe9d3d: **An engine change invalidated controller bundles that are already published, and the repair is on the side that ships with the engine.** `@telorun/sdk` is external to a controller bundle and collapsed to the running kernel's own copy, so a module's published artifact imports whatever SDK the kernel carries. Two consequences of the value domain reached every app with such an artifact in its lock file, and neither can be fixed by a `requires: telo:` floor — the floor would have to have been declared in an artifact that is already published.

  **A host's own bag is brought into the value domain where it enters an activation.** `request`, `inputs`, `item` and every other binding a controller hands over is a CEL binding, so each member of it has to BE a CEL value; the member-read seam resolves a string key against an object whose prototype is `Object.prototype` or `null` and answers "this value holds no members" for anything else, never performing a host property read — which is what stops a computed key (`request.query[k]`) from reaching a prototype, a method or `constructor`. Fastify's query parser builds each bag as a null-prototype object, so `request.query.name` answered 500 on every handler. Measured: no published `http-server` carries the module-side repair (0.32.0, 0.33.0 and 0.34.0 all lack it), so the kernel is the only side that can reach them.

  Exactly one shape converts: prototype-free data, whose prototype is itself prototype-free and carries nothing. A value already readable returns by identity — which covers every branded value, since a brand is a plain object carrying a type key, and rebuilding one from its entries would drop the symbol and turn a duration into a pair of numbers. Everything that keeps a real prototype is left alone: a `Date`, a `Map`, a typed array, a `Stream`, a live resource instance. The test is the prototype's own shape rather than a list of host classes to exclude, and it is deliberately narrow — a controller binding a class instance still reaches the engine's refusal, which is the honest answer, because that value is not a map and no normalization makes it one.

  **`Duration` and `UnsignedInt` are kept as deprecated shims.** Removing an exported name breaks every artifact importing it with a `SyntaxError` at load (`Export named 'Duration' not found`), which is what `record-stream@0.18.0` and `@0.19.0` hit. A shim produces a value in the DOMAIN rather than an instance of a class: `fromMilliseconds` returns the branded value, so what a published controller hands onward is a real CEL duration every reader accepts. The two things the old surface offered and a brand does not are supplied around it — `instanceof` answers through `Symbol.hasInstance`, which is `isCelDuration`, and `getMilliseconds()` is a non-enumerable own property, so published code reaches it while every walk that reads a value by its entries cannot see it.

  The method rides on every duration a published controller can receive, not only on one the shim built: the guard in the published code is `if (!(value instanceof Duration)) throw …; return value.getMilliseconds()`, so both have to hold for a duration the shim never saw — one decoded from a manifest slot, and one the engine computed from `duration('30s')`. Answering `instanceof` without the method only converts the crash into that function's own `ERR_INVALID_VALUE`. So it is attached at the plain encoding's decode and at `hostValueOf`, the seam that already exists to say what a CEL value is to a host reader and the one point both paths cross.

  Deprecated on arrival; a module moves to `celDurationFromNanos` / `durationNanos` / `isCelDuration` and `celUint` / `isCelUint` as it is touched. `Duration` is measured against published artifacts; `UnsignedInt` is precautionary, with no recorded consumer, and is shimmed because it was an exported name that was removed.

  **Nothing about a converted value is cached.** A conversion produces a COPY, and the bag it was copied from is a live host object the framework still owns: a route's validator coerces the query _in place_, and a request guard reads the binding before that happens. Memoizing the copy served the guard's pre-coercion snapshot to the handler, so a boolean query parameter arrived as the string it was parsed as and failed the contract it was declared against — visible only on a route that has a guard, which is why a probe without one answered correctly. Caching a copy of a value someone else mutates is the defect; the conversion is cheap and runs per expression instead.

- 3fe9d3d: **The telo version a module is edited against is the version it runs on.** A session request may name, per application, the telo release it runs on (`telo` on each entry of `apps`, or on the request for a single-app session), and a runner advertising `features.teloVersions` runs exactly that version — never a substitute. What can be known without fetching anything is refused before a session exists: `400 telo_version_unavailable` carries `{ app, version, reason }`; a version sent to a runner that does not advertise the feature is `400 telo_version_unsupported`; text that is not a release version, or a session where only some apps name one, is `400 invalid_telo_version`. Fetching the version — an image pull, a release download — happens inside the session's start, with progress on its stream, and a fetch that fails is that session's failed start carrying the reason.

  - **docker-runner and k8s-runner** run that application's container on `<RUNNER_TELO_IMAGE_REPOSITORY>:<version>-<RUNNER_TELO_IMAGE_VARIANT>` (default `telorun/node:<version>-slim`; chart `session.teloImages`). Which versions may run is the image source's own rule on both; the k8s base-image catalog is the menu `config.image` is picked from and gates nothing else. An unreleased build identity (`X+unreleased`) has no published image: it runs on `RUNNER_TELO_UNRELEASED_IMAGE` where the operator set one and is refused, naming that variable, otherwise. The runner's own `workspace` container never follows an application's version — it stays on the operator's kernel image (`RUNNER_IMAGE`, new on docker-runner). `config.image` and `config.pullPolicy` are **deprecated**: a client naming no version still sends them and gets the old behaviour, the advertised schema marks both `deprecated: true` and requires neither, and a request naming a version beside either is `400 invalid_config`. How a version's image is pulled is the operator's — `RUNNER_PULL_POLICY` (`missing` | `always` | `never`, default `missing`; chart `session.teloImages.pullPolicy`), which also governs the runner's own workspace container. A failed start's status now carries the daemon's own message beside the stage.
  - **`telo runner`** runs its own version as itself and any other as that release's standalone binary for the platform — downloaded while the session starts, verified against the release's `checksums.txt`, cached per version. A cached binary is rehashed against the digest recorded when it was written, which detects a damaged file (the digest sits beside it, so this is not tamper protection). Another build's unreleased identity is refused up front; a failed download names its cause: no release or no binary for the platform, the HTTP status, a missing or non-matching checksum, no writable cache directory.
  - **The runtime says which version it is.** `Kernel.Starting` carries `{ telo }` (`X`, or `X+unreleased` for a build made while `X` is pending; the kernel's own generated `TELO_RUNTIME_VERSION`), and the runner passes it on as `telo` on that generation's `run` `started` event. The runner compares nothing.
  - **Studio** sends the version the language session reports for the module being run (`LanguageRouter.statusOf(uri)`, new in `@telorun/language-host`), shows a runner's refusal in the run dock with the runner's own reason, shows each application's reported version beside its generation, and warns — without stopping the run — when the runtime reports a different version than was asked for, or when the module has moved to another version since the run started. A module with no engine cannot be run until its version is resolved. The runner settings form leaves out every property its schema marks `deprecated`.

  `RunnerBackend` gains the optional `supplyTelo(version, config)`, `BackendAppSpec` carries `telo`, and `ServerDeps.validateConfig` is now a `ConfigGate`, told whether the request names a version.

  **The telo version picker no longer says whether a version's engine is cached** (`describeVersionMark` in `@telorun/language-host`, so in Studio and the VS Code extension alike): it changes nothing a reader would choose by, and "cached" is not a word every reader of that menu knows.

  **An engine built before its release is shown as `X (local)`**, where it read `X (unreleased build)` — in the status label, the version picker and every sentence built from them (`describeEngineVersion`).

  `@telorun/language-host` gains `describeAcceptance(mark)` and an `acceptance: false` option on `describeVersionMark`, for a host that marks acceptance with an icon rather than in the row's text, as Studio's menu now does.

  **Also in this change, and not version alignment:**

  - **A run's files sit in the session where the editor holds them, relative to the workspace root** (Studio's run bundle). An application at `<root>/apps/todo/telo.yaml` is now `apps/todo/telo.yaml` in the session workspace — `entryRelativePath` included — where a single-app run used to be rooted at the application's own directory. The agent's sync writes the editor's whole tree into the same volume relative to that root, and the two layouts disagreeing deleted a running app's files on the first agent turn. A relative path an app takes from an env value now resolves against the workspace root rather than the app's directory; `!module-path` is unaffected.
  - **Deleting an application in Studio stops its running session and drops its runs**, and a save ends the session of an application that has vanished some other way, instead of failing every save with `Entry module not found`.
  - **docker-runner's watch session passes telo's options before the manifest path.** They came after it, where every token is the application's, so an application declaring no arguments refused `--watch`, `--inspect` and `--no-open` at load.
  - **Replacing a docker watch session's app set pulls the new images before removing the running containers**, so a pull that fails leaves the session as it was.
  - **Studio's agent panel opens as a draft when no agent is reachable**, creating the conversation on the agent a send then launches — the first send no longer fails with `ERR_CONVERSATION_NOT_FOUND` — and draws no summary card for a turn that changed no file, ran nothing and was not reverted.
  - **Studio's telo version menu** lists the ten newest minor releases with each one's other versions nested, puts a row's description under its title, marks acceptance with an icon, and its label reads `Telo X` with `(auto)` when Auto chose the version.
  - The capability document gains `config.supersededByTelo` — the config properties a request leaves out once it names a version — and a release older than `MIN_SUPERVISABLE_TELO` (0.95.0, the oldest verified by execution) is refused before a session exists.

### Patch Changes

- 3fe9d3d: **The npm install root provisions the realm packages without running their lifecycle scripts.** That install exists to put the kernel's own already-built packages on disk as `file:` references, so an npm-delivered controller resolves one copy of each and class identity holds across the boundary. None of them has anything to build there — but npm ran their scripts from wherever the kernel happens to live, and `@telorun/cel` has a `prepare` that generates its version constant from a repo-relative `../../scripts/`. Resolved against a pnpm virtual-store directory inside an installed kernel that path does not exist, so the script failed and took the whole install with it: every npm-delivered controller (`image`, `starlark`, `embedding`) became unloadable in a packaged image while working from a checkout, where the path happens to exist. The failure arrived with `@telorun/cel` joining the realm set — before it, the one realm package had no `prepare`.

  The per-controller install keeps its scripts, because a module's own `postinstall` is how it fetches what it needs.

  **And `@telorun/cel`'s own `prepare` no longer fails outside a checkout.** `--ignore-scripts` on the realm install was not enough: the per-controller install re-resolves the same tree and keeps its scripts, because a module's own `postinstall` is how it fetches what it needs — so the script ran there instead and failed the same way. It generates the engine's version constant from `../../scripts/`, which only exists in a checkout; it now runs when that path is there and is a no-op when it is not, which is right for an installed copy that already ships the generated file. A failure of the generator itself still fails the install.

- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
  - @telorun/analyzer@0.109.0
  - @telorun/cel@0.109.0
  - @telorun/templating@0.109.0

## 0.108.0

### Minor Changes

- 8c94cc0: **One seam a CEL value crosses on its way out to a host reader, and every boundary goes through it.** A map has two representations in the value domain — a `CelMap`, whose entries are keyed by each key's own typed value so one container holds CEL's four key types and no key can ever be a property name, and the plain object a host hands one over as. `hostValueOf` (`@telorun/sdk`) converts the first into the second, recursively and by identity where nothing moved, and is applied at each boundary rather than restated at any: the result of a compiled value, a module function's arguments, a host-backed catalog function's arguments. A map with an int, uint or bool key is left exactly as it is, because a plain object cannot hold one and converting would collapse the four key types to text. It converts the map representation and nothing else — a `uint`, an instant, a duration and bytes cross unchanged, since a host reader of a typed slot must receive the value its contract declares.

  **Every host reader of a map now reads one through the value domain rather than through `instanceof Map`.** A host `Map` is not a CEL value, and nothing had been moved with the representation: the **plain-JSON writer** wrote a map as its carrier (`{"entries":{}}`) at every boundary read outside Telo — an HTTP body, a log line, CLI JSON — and the **typed frame** could neither write one nor read one back, so a durable journal could not record a map and now refuses a host `Map` by name, which is what finds a controller still building one. `celMapFromEntries` is the only way a controller builds a map with a non-string key, and `isCelMap` the only way a reader recognises one; both are on the SDK's surface beside `isCelUint` / `isCelDuration`.

  Four consequences a manifest can see:

  - **A module function receives its arguments as data.** `WebSearch.sealCursor('searxng', {'query': 'q'}, '1-0')` reached the callable as `{"query":{"entries":{}}}` and was refused for a property its author had written (`ERR_INPUT_INVALID`), which also hid every engine's own `ERR_INVALID_INPUT` behind it.
  - **`json(dyn)` writes the value, not its representation.** The host handler behind it writes through the plain-JSON writer — the one writer for a reader that is not a Telo runtime — so `json({'a': 1})` is `{"a":1}` rather than `{"entries":{}}`. Four other forms move with it, each to the one plain form its type declares: a `uint` to its decimal digits rather than `{"value":"7"}`, bytes to base64url, an instant to RFC 3339, a duration to its `5400s` text, a map with non-string keys keyed by each key's text (the protobuf JSON rule, with a key two of them would share refused rather than dropped).
  - **A log attribute and the debug wire carry a map's contents**, where both put `{entries: {}}` on the wire for every map.
  - **An `!interpolate` hole that holds a map says so**, both representations alike, rather than naming the host class of whichever carrier it was.

  **A host hands a map over as a plain object, and the boundary of that is the prototype.** `Object.prototype` or `null` is a map; an object carrying a prototype of its own is not, however data-like it looks, because the member-read seam resolves a key against a value's own entries and cannot tell a bag from an instance with methods — which is what stops a computed key (`request.query[k]`) from ever reaching `length`, `call` or `constructor`. The engine deliberately does not widen to meet a host object: the host converts at its own boundary, and `modules/http-server` now does so for the transport's query and parameter bags, whose prototype is its parser's own.

- 8c94cc0: **An expression is never evaluated at or above a reference slot** — one rule, one static code, one runtime code, one shared reader for the position set.

  `TEMPLATE_REF_COMPUTED` is renamed **`REF_SLOT_COMPUTED`** and begins firing at a second position it never covered: an expression at or above a reference slot of a RESOURCE, in a field the kind evaluates at creation. A `Telo.Provider`'s whole root is implicitly compile-eval and providers in the standard library declare reference slots (`OpenAI.EmbeddingModel.request`, `OpenAI.ImageModel.request`), so a `!cel` written above one was accepted by every static check — a legal eval site, no concrete reference site left beneath it — and the kernel then expanded it at `create()` and left data at a `use: call` slot. The template-body message keeps its wording and its "forward it verbatim with a bare `self.<path>`" repair; the resource-level one drops that half, a resource having no enclosing instance to forward from.

  The runtime half is **`ERR_REF_SLOT_COMPUTED`**, raised at both expansion sites the kernel owns — a template body's `self`-expansion and the compile-eval expansion every resource's `create()` performs — **before** evaluating, and from the same reader the static verdict uses, so the refused positions are the reported positions by construction. It names the resource (and, for a template child, the owning template instance and the entry), the expression's path as written, the reference-slot pattern it holds, and the repair. Phase-5 injection still leaves a non-reference value at a reference site untouched and `ctx.resolveRef` still refuses one at dereference as `ERR_REF_UNRESOLVED`; that backstop is unchanged, and being lazy and conditional is why it could not be the refusal.

  **There was no kernel half before this.** The run failed — when it failed at all — on the CEL dependency's own internal refusal of a live instance inside a map literal, text that named nothing an author could act on and that Telo did not own. The agreement suite pinned that text, so swapping the CEL engine turned both of its runtime rows green with the defect still in place; pinning a dependency's internal error as a Telo refusal is what let the regression hide.

  Keyed on **provenance, never on shape**: a reference slot legitimately holds a `{kind, name}` reference, a live instance, an inline declaration, a value-branch scalar and — at a type slot — raw JSON Schema, all of which still create and run unchanged. The one exemption is a bare `self.<path>`, which a template body navigates rather than evaluates. Where `validate-references` would add a second, shapeless verdict about the same line (`must have string 'kind' and 'name' fields`), it now reads the same set and stays quiet — a slot the kind never evaluates still reports there.

- 8c94cc0: **An engine change invalidated controller bundles that are already published, and the repair is on the side that ships with the engine.** `@telorun/sdk` is external to a controller bundle and collapsed to the running kernel's own copy, so a module's published artifact imports whatever SDK the kernel carries. Two consequences of the value domain reached every app with such an artifact in its lock file, and neither can be fixed by a `requires: telo:` floor — the floor would have to have been declared in an artifact that is already published.

  **A host's own bag is brought into the value domain where it enters an activation.** `request`, `inputs`, `item` and every other binding a controller hands over is a CEL binding, so each member of it has to BE a CEL value; the member-read seam resolves a string key against an object whose prototype is `Object.prototype` or `null` and answers "this value holds no members" for anything else, never performing a host property read — which is what stops a computed key (`request.query[k]`) from reaching a prototype, a method or `constructor`. Fastify's query parser builds each bag as a null-prototype object, so `request.query.name` answered 500 on every handler. Measured: no published `http-server` carries the module-side repair (0.32.0, 0.33.0 and 0.34.0 all lack it), so the kernel is the only side that can reach them.

  Exactly one shape converts: prototype-free data, whose prototype is itself prototype-free and carries nothing. A value already readable returns by identity — which covers every branded value, since a brand is a plain object carrying a type key, and rebuilding one from its entries would drop the symbol and turn a duration into a pair of numbers. Everything that keeps a real prototype is left alone: a `Date`, a `Map`, a typed array, a `Stream`, a live resource instance. The test is the prototype's own shape rather than a list of host classes to exclude, and it is deliberately narrow — a controller binding a class instance still reaches the engine's refusal, which is the honest answer, because that value is not a map and no normalization makes it one.

  **`Duration` and `UnsignedInt` are kept as deprecated shims.** Removing an exported name breaks every artifact importing it with a `SyntaxError` at load (`Export named 'Duration' not found`), which is what `record-stream@0.18.0` and `@0.19.0` hit. A shim produces a value in the DOMAIN rather than an instance of a class: `fromMilliseconds` returns the branded value, so what a published controller hands onward is a real CEL duration every reader accepts. The two things the old surface offered and a brand does not are supplied around it — `instanceof` answers through `Symbol.hasInstance`, which is `isCelDuration`, and `getMilliseconds()` is a non-enumerable own property, so published code reaches it while every walk that reads a value by its entries cannot see it.

  The method rides on every duration a published controller can receive, not only on one the shim built: the guard in the published code is `if (!(value instanceof Duration)) throw …; return value.getMilliseconds()`, so both have to hold for a duration the shim never saw — one decoded from a manifest slot, and one the engine computed from `duration('30s')`. Answering `instanceof` without the method only converts the crash into that function's own `ERR_INVALID_VALUE`. So it is attached at the plain encoding's decode and at `hostValueOf`, the seam that already exists to say what a CEL value is to a host reader and the one point both paths cross.

  Deprecated on arrival; a module moves to `celDurationFromNanos` / `durationNanos` / `isCelDuration` and `celUint` / `isCelUint` as it is touched. `Duration` is measured against published artifacts; `UnsignedInt` is precautionary, with no recorded consumer, and is shimmed because it was an exported name that was removed.

  **Nothing about a converted value is cached.** A conversion produces a COPY, and the bag it was copied from is a live host object the framework still owns: a route's validator coerces the query _in place_, and a request guard reads the binding before that happens. Memoizing the copy served the guard's pre-coercion snapshot to the handler, so a boolean query parameter arrived as the string it was parsed as and failed the contract it was declared against — visible only on a route that has a guard, which is why a probe without one answered correctly. Caching a copy of a value someone else mutates is the defect; the conversion is cheap and runs per expression instead.

### Patch Changes

- 8c94cc0: **The npm install root provisions the realm packages without running their lifecycle scripts.** That install exists to put the kernel's own already-built packages on disk as `file:` references, so an npm-delivered controller resolves one copy of each and class identity holds across the boundary. None of them has anything to build there — but npm ran their scripts from wherever the kernel happens to live, and `@telorun/cel` has a `prepare` that generates its version constant from a repo-relative `../../scripts/`. Resolved against a pnpm virtual-store directory inside an installed kernel that path does not exist, so the script failed and took the whole install with it: every npm-delivered controller (`image`, `starlark`, `embedding`) became unloadable in a packaged image while working from a checkout, where the path happens to exist. The failure arrived with `@telorun/cel` joining the realm set — before it, the one realm package had no `prepare`.

  The per-controller install keeps its scripts, because a module's own `postinstall` is how it fetches what it needs.

  **And `@telorun/cel`'s own `prepare` no longer fails outside a checkout.** `--ignore-scripts` on the realm install was not enough: the per-controller install re-resolves the same tree and keeps its scripts, because a module's own `postinstall` is how it fetches what it needs — so the script ran there instead and failed the same way. It generates the engine's version constant from `../../scripts/`, which only exists in a checkout; it now runs when that path is there and is a no-op when it is not, which is right for an installed copy that already ships the generated file. A failure of the generator itself still fails the install.

- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
  - @telorun/analyzer@0.108.0
  - @telorun/cel@0.108.0
  - @telorun/templating@0.108.0

## 0.107.0

### Minor Changes

- 789a410: `x-telo-value-schema-from` is now read inside an invocation contract (`inputType` / `outputType`) as well as on a configuration slot: the annotated node keeps its own keywords and must also satisfy every type its location names from the resource the contract belongs to. The location is a field name, as before, or a JSON Pointer from the resource root that may continue through a reference slot into the referenced resource and range over a list with `*` — so a kind can type caller data by what the resources it references declare they read. `telo check` validates a call against the derived contract (`CONTRACT_INPUTS_MISMATCH`) and the kernel binds the same one (`ERR_INPUT_INVALID`); a location that reaches nothing leaves the node as written. Each reached type is its own document: its document-local references (`#`, `#/$defs/…`, any `#/…` pointer) resolve against that type and not against the contract it types, so a type that names its own definitions holds in both halves, and a default, a scalar's representation or a sensitive mark it declares is read as anywhere else in the contract.

  A location the kind's own schema cannot hold a value at is `VALUE_SCHEMA_FROM_INVALID` at the kind, and `ERR_VALUE_SCHEMA_FROM_INVALID` when the kernel registers the definition. **Breaking for a kind carrying such an annotation at a configuration slot:** the refusal judges the annotation wherever a kind writes it — in its `schema:`, its `inputType` or its `outputType`, written there or in the named shape the field names, as that field resolves — in whichever module declares the shape, the kind's own or one reached through an import alias, with the shape's `extends` parents folded, so an annotation a parent shape declares is the child's — so a kind whose configuration slot names a field its `schema:` does not declare, which loaded before and typed nothing, now fails `telo check` and is refused at registration. A named shape's annotation is judged against each kind whose contract field names the shape, and reported at that field.

  `x-telo-context-from-root` keeps the annotated node's own schema keywords when the root path holds nothing, so a kind can say what a binding is when the field it is typed from is left out; a node declaring no keywords is still untyped.

  The call-site argument check fills the target contract's `default:` values before validating, as the kernel does at dispatch: an omitted argument is judged as its default, so a default that does not satisfy the contract is now reported at the call. A default is read off the property's own schema, as the validator reads it: one written beside a `$ref` counts, one declared on the node the `$ref` names does not, so a required input declared only by such a reference and left out is `CONTRACT_INPUTS_MISMATCH` at the call and `ERR_INPUT_INVALID` at dispatch.

  The contract walks now follow every document-local `#…` reference of the contract's own document, not only a named shape's. For an existing contract that uses its own `#/$defs/…` this corrects four things: (1) a default behind such a reference is filled into a copy, where the caller's own object used to be written into; (2) `telo check` fills such a default before judging a call, as dispatch always did — a call leaving out a member the default supplies is no longer reported, and a default that does not satisfy the contract is reported at the call; (3) **breaking for a controller that consumes such an output as a plain number:** an `integer`, `number` or unsigned scalar declared behind one is normalized on the way out and where the resource's own CEL reads `inputs`, so an integer arrives as an int64 and the consumer must accept both representations (`integerInput`); (4) a live value declared behind one is exempt from validation.

  A configuration slot's location is read through the same host as a contract's, so a type field naming a shape resolves in the module that declared its holder and nowhere else — a name that module does not declare contributes nothing: a slot whose location crosses into a library declaration naming that library's own shape, which typed nothing before, now reports a literal that violates the shape as `SCHEMA_VIOLATION`.

  API: `@telorun/analyzer` exports `resolveContractValueSchemas`, `valueSchemaFromProblems`, `namedContractShape`, `ValueSchemaHost`, `ValueSchemaFromProblem` and `NamedContractShape`, and `AnalysisRegistry` gains `namedShapeOf` — the shape a contract field names, resolved by module and name across the holder's imports with `extends` parents folded, which `telo check` and the kernel's registration both read.

- ced88ae: A file an `!include-text` / `!include-bytes` names is now checked at load, like a `!module-path`: a missing one is `INCLUDE_FILE_NOT_FOUND` in `telo check` and every editor. Both checks now cover every module the entry reaches through a filesystem-path import (`source: ./lib`), not only the entry module, since such a module is never published and so never verified on its own. Registry imports are still left to their publish.

  `telo run` and `telo install` refuse the load on either finding (`ERR_MANIFEST_VALIDATION_FAILED`), before any resource is created, rather than failing when the resource holding the tag is created.

  Both findings name the absolute path checked and, when one entry of that directory is a plausible typo of the missing name, offer it as a fix (`Did you mean './primr.md'?`); when the directory itself is missing they say so instead.

  `telo install` now exits 1 when its analysis pass fails, printing the kernel's diagnostics and an error count; it used to warn and succeed, so an image whose manifest could not boot built green.

  API: `LoadedGraph.modulePathDiagnostics` is renamed `moduleFileDiagnostics`, `EngineFileClaim` gains a required `notFoundCode` — the code an engine's missing claim is reported under — and `ManifestSource` gains optional `locate` and `listDirectory`, implemented by `LocalFileSource`.

- ced88ae: `telo publish` refuses to move the pin of a published version: when the `telo.yaml` it is about to push differs from the one already published at that `metadata.version`, the publish (and `--dry-run`) fails, naming `<destination>@<version>`, both pins, and each payload layer that moved — or that the manifest itself changed. Identical bytes still republish. Previously only payload layers were compared, so a manifest-only edit silently re-pinned a published version.

  `telo publish --annotation <key>=<value>` (repeatable) writes author annotations onto the pushed OCI manifest beside the ones derived from `metadata`; a derived key is refused naming the `metadata` field to set, and the pushed set replaces the published one. Transports gain `checkAuthoredAnnotations` / `publishedAnnotations` and `PublishOptions.annotations`.

  `telo module manifest --json` reports a `Telo.Application`'s declared `variables`, `secrets` and `ports` as `application` (`null` for a library), read by the analyzer's new `readApplicationContract`; no secret value is ever included.

### Patch Changes

- 789a410: A computed value at a slot whose items or required members name a shape is no longer refused. The stand-in built for an expression read a node that names its shape — a named shape, or a document-local `#/…` reference — as undescribed and produced `null`, which the shape then rejected: a `!cel` list at a `minItems` slot whose items are a named shape, or a whole argument map computed by one expression, failed `telo check` and load-time analysis with `CONTRACT_INPUTS_MISMATCH` (`/…/0 must be object`), a templated kind forwarding one failed with `TEMPLATE_TARGET_MISMATCH`, and a config field written that way failed with `SCHEMA_VIOLATION` and, at resource creation, `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`.

  The stand-in now resolves the reference before building from a node, at every descent — the node itself, a list's items, a required member, a union branch, an `allOf` branch whose constraints are folded — with a `#/…` reference inside a named shape resolved against that shape's own document. A reference already open on the descent stands in as undescribed, so a shape that contains itself terminates. The kernel hands the same builder the resolver and document it already holds where it strips compiled values before validating a resource, so `telo check` and the kernel give such a value one verdict.

  A declared `default` stands in for a computed value only when it fits the node's resolved constraints — its type, `enum` / `const`, numeric bounds, `minLength`, `minItems` and each item, an object's required members and the members its `properties` describe, and one union branch at a node with no `type` — judged with references resolved and `allOf` folded as the stand-in itself is built. A default that does not fit is passed over and the stand-in is built from those constraints; a fitting one is used unchanged, and `pattern`, JSON Schema's own formats, `not` and conditionals are not judged. This stops three refusals of a value written as one expression at a node whose default its conjoined type rejects (`default: {}` beside a type requiring a member): `CONTRACT_INPUTS_MISMATCH` at a call (`/context is missing required property …`), `SCHEMA_VIOLATION` at a config field, and `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` at resource creation. An omitted argument is still judged as its default, and a literal as written.

  API: `celPlaceholderForSchema` and `producedPlaceholder` take an optional `{ root, external }` (`StandInOptions`, exported by `@telorun/analyzer`); called without it they resolve document-local references against the schema they were given and no named shape, as before.

- e620eef: A value written through a tag is no longer judged against value constraints it cannot satisfy before it exists. `telo check` and the kernel's create-time validation judge a `!cel` value not at all, and an `!interpolate`, `!include-*` or `!module-path` value only for the type the tag produces: a correct `!interpolate` at a slot declaring `minLength`, `pattern` or `format` (an argument at a call site, a resource's own field such as `OTLP.Sink.timeout`, `Timer.Delay`'s `duration`) and a `!cel` object passed into a contract whose members declare `format` or `pattern` now check and run, where they were refused with `CONTRACT_INPUTS_MISMATCH` / `SCHEMA_VIOLATION` or `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`. A string tag at an `integer` slot is still refused, and a `!literal` is judged by its text. When the kernel refuses a resource holding an expression, it names the remaining finding rather than the first error its validator met.

  A stand-in excuses only what it decides. A union is decided by validating its value against each alternative on its own: one whose alternatives are all references (`anyOf: [{ $ref: … }, { $ref: … }]`, document-local or named shapes) now accepts a correct `!interpolate`, and a constraint stated beside the union — a `$ref` on the same field, or an earlier `allOf` member — is still reported (`/cfg is missing required property 'b'`) when a stand-in satisfies one of the union's alternatives. A `default:` inside a union alternative is never applied when the union is decided: a resource whose alternatives each default a discriminator is created, and an alternative requiring a member it merely defaults is not satisfied. `uniqueItems`, `const` and `enum` at a value that contains expressions are judged on the written parts: two different expressions in a `uniqueItems` list are no longer compared with each other; the same deterministic expression written twice is still refused, naming the pair (`must NOT have duplicate items (items ## 0 and 1 are identical)`), as are two equal literals beside expressions; an object with an expression member is held to an `enum` / `const` only by its written members. The values are judged again once they exist: a call's arguments at dispatch (`ERR_INPUT_INVALID`), and a resource's own field after its expressions are evaluated at creation, where equal computed items in a `uniqueItems` list, or an object matching no `enum` value, are refused with `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` naming the field.

- Updated dependencies [e620eef]
- Updated dependencies [c5528e2]
- Updated dependencies [c5528e2]
- Updated dependencies [c5528e2]
- Updated dependencies [789a410]
- Updated dependencies [ced88ae]
- Updated dependencies [ced88ae]
- Updated dependencies [ced88ae]
- Updated dependencies [789a410]
- Updated dependencies [e620eef]
- Updated dependencies [5b7e56e]
  - @telorun/analyzer@0.107.0
  - @telorun/templating@0.107.0

## 0.106.0

### Minor Changes

- f37047a: A reference slot is now reached wherever a kind's schema writes it: behind a local `$ref` (`target: { $ref: "#/$defs/Target" }`), inside a root `anyOf` / `oneOf` / `allOf` branch, under a root `additionalProperties` (every key but the declared ones and `kind` / `metadata`), and at every depth of a recursive `$defs` shape, as deep as the resource's data goes. Before, `telo check` was clean at such a slot while the kernel handed a `!ref` to the controller raw, never created an inline declaration written there (the run failed with "must be a `!ref`"), and `!ref nosuch` there went unreported. Now a `!ref` arrives as the live instance, an inline declaration is extracted and runs, and a missing target is `UNRESOLVED_REFERENCE` at its concrete path — the same as a plain `properties` slot. Every consumer — Phase-5 injection, scope creation, the inherited-controller path, inline extraction, `!ref` resolution, reference validation, the dependency and call graphs, invocation contracts, observed state, peer binding, template bodies and the editor's port list — reads one enumeration of the kind's reach, so `telo check` and the kernel cannot disagree about where a reference is. A step body is still not a slot — a step's `invoke:` resolves at dispatch — except a step list whose items are themselves references, as an Application's `targets:` are. `TEMPLATE_REF_COMPUTED` and a module graph's forwarded edges now find a value written above a reference slot at any depth of a recursive shape too. An `x-telo-schema-from` failure the kind alone decides (`INVALID_SCHEMA_FROM`, an alias-qualified anchor naming nothing) is still reported for every resource of the kind at the declared pattern, now also at patterns behind a local `$ref` or in a root branch; `CONTRACT_SLOT_INPUTS_UNSATISFIABLE` and `CONTRACT_INPUTS_AT_RUN_SITE` name the concrete path.

  A reference slot is paired with an argument map by its own `x-telo-ref` `inputs:` pointer, at every shape the reach covers. A site where a slot declares one is checked at the call site against the target's contract (`CONTRACT_INPUTS_MISMATCH`) and is exempt from `CONTRACT_SLOT_INPUTS_UNSATISFIABLE` / `CONTRACT_INPUTS_AT_RUN_SITE` — so a route behind a `$ref`, in a root branch or under a root `additionalProperties` whose `inputs:` supplies what its target requires checks clean and runs, exactly as a plain route does. A sibling marked `x-telo-topology-role: inputs` no longer pairs a reference slot on its own. A case map's selector `default:` and the editor's port `use` are read from the object enclosing the slot as the reach recorded it, so a slot under a root `additionalProperties`, behind a `#/definitions/` pointer or inside a schema-from anchor classifies as a plain slot does; a default a sibling branch declares is never read.

  A key one `anyOf` / `oneOf` branch declares a reference slot and a sibling branch a plain value (`target: { type: string }`) — at the schema root or any depth below it — takes that value where the whole object fits that branch: `target: hello` checks clean and reaches the controller as written. One level below the root this was refused as `INVALID_REFERENCE_FORM` at check and at boot. In a discriminated union the rest of the object decides — `{ mode: ref, target: hello }` beside a `mode: text` branch declaring `target` a string is still `INVALID_REFERENCE_FORM`, while `{ mode: text, target: hello }` is a value. A value no branch accepts is still refused, and an `allOf` member or a base `properties` entry beside a branch is not an alternative. Each value branch is validated against the document its slot is declared in, so one using `#/$defs/…` compiles.

  `x-telo-scope` is legal only on a named top-level property — one in the schema root's `properties` or in a root variant's, written directly or through a local `$ref` — and a scope there (a root `anyOf` branch, a `$ref`'d `with:`) is now stood up. Anywhere else (nested under an object, on an array item, under `additionalProperties`, inside a recursive shape, below an `x-telo-schema-from`) is `SCOPE_SLOT_MISPLACED` at `telo check`, and the kernel refuses the definition at registration with `ERR_SCOPE_SLOT_MISPLACED`, a dependency's kind included.

  `@telorun/analyzer`'s field-map API is replaced by the reach: `buildReferenceFieldMap`, `isRefEntry`, `isScopeEntry`, `ReferenceFieldMap` and `shapeMatches` are removed from the package exports; `reachSites` and `scopeSlotProblems` (with the types `ReachSite`, `ReachRef`, `DeclaredReach`, `DeclaredReference`, `SchemaFromResolver`, `ScopeSlotProblem`) are added, and a kind's declared patterns are read through `DefinitionRegistry.declaredReachOf`. A `ReachRef` carries its slot's schema `node`, the `enclosing` conjunct declarations of the object holding it, and its value `alternatives` at the site, each with the union members it diverged through and the value at each union's position. `PeerBinderRegistry` takes `declaredReachOf` and `referenceSites` in place of `getFieldMap` / `getFieldMapForKind`. `ProjectionScope.referenceSlots` / `ProjectionModules.referenceSlots` return CONCRETE paths (`tables[0]`) rather than patterns (`tables[]`) — a host still returning patterns matches no hop. `AnalysisRegistry.iterateFieldEntries` is replaced by `referenceSitesOf`; `ModuleGraphDeps` gains `refSites` and `refPositions`, and each `refFields` entry a required `uses`; a `RefSiteEvent` carries the site's `refs` and a `StepGraphNode.refSlots` entry its `uses`; a `PeerBinderEnv` supplies `refSitesOf` beside `refSlotsOf`.

### Patch Changes

- Updated dependencies [31b22f5]
- Updated dependencies [f37047a]
  - @telorun/analyzer@0.106.0
  - @telorun/templating@0.106.0

## 0.105.0

### Minor Changes

- 57045e6: `x-telo-schema-projection-from` derives a projection rather than only naming a slot. Its pointer crosses references — only at a path the holding declaration's kind declares as a reference slot — continuing inside each declaration a reference names, with every hop resolved in the scope of the module that declared the declaration holding it; a hop into a library's internals resolves against that library's own documents, and a library resource input continues to what its importer supplies. The object form `{ from, pick?, omit? }` types a slot as one entry (`pick`) or without some (`omit`). Written on a kind document, it makes every declaration of the kind project as that derivation. `telo check` and the kernel's contract binding resolve all three identically: a hop that yields no single declaration, a kind-level cycle, or a selector naming an absent entry, holding no name or landing on an expression is `SCHEMA_PROJECTION_FROM_UNRESOLVED` / `ERR_SCHEMA_PROJECTION_UNRESOLVED`, and a malformed annotation is `SCHEMA_PROJECTION_INVALID`, reported wherever it is written inside a schema — a resource's own contract and a named shape as well as a definition. The kernel resolves a contract's projections when the resource is created, so an unresolvable one fails boot rather than the first call; a reference resolves only in its holder's module scope, never by name across the whole set. `ProjectionScope` gains `referenceSlots`, and `resolveManifest` / `resolveDefinition` take the holding declaration; `readProjectionFrom` returns the derivation instead of a string. Every analysis over a flattened set now takes the imported libraries' documents (`AnalysisOptions.moduleDocuments`) — `telo publish` passes them too.

  An entry that omits a projection modifier reads the `default:` that applies to that entry: its field's own, or the one the selected `then` / `else` of an `if` over the entry declares, the `if` evaluated as JSON Schema against the entry as written (a computed value matches no `const`). A modifier default declared in more than one place — on the field and in a branch, or in two conditionals — or decided by an `if` that does not compile is `SCHEMA_PROJECTION_INVALID` at the kind.

### Patch Changes

- Updated dependencies [57045e6]
  - @telorun/analyzer@0.105.0
  - @telorun/templating@0.105.0

## 0.104.0

### Minor Changes

- 4641afc: Breaking: `OpenSpanOptions.inbound` is the W3C Trace Context carrier, `{ traceparent, tracestate? }`, exactly as a transport received it (it was `{ traceId, parentSpanId? }`). The kernel's `openSpan` parses it: a valid `traceparent` makes the span a child of the upstream span, in the upstream trace, and the upstream parent id is exported verbatim as the span's `parentSpanId` (also `Telo.LogTraceSink`'s `telo.span.parent_span_id`); an invalid or all-zero one is ignored in full and the span roots a new trace. The step engine's `TryStep.when` is typed as the predicate it is, a boolean or a compiled `!cel` expression. A templated kind's `mount:` now forwards every argument of the transport's `register` call to its mount child, not only `app` and `prefix`, so a templated mount receives `Http.Server`'s request scope.
- 4641afc: Added: trace export. A root Application's `tracing: { sinks: [...] }` turns tracing on as soon as one trace sink is attached, and every finished span — each `invoke` / `run` dispatch, the application's boot run, and every span a controller opens — reaches the attached sinks with its `traceId`, `spanId`, `parentSpanId`, name, start and end, `outcome` (`ok | rejected | failed | cancelled | parked`), `error.type` on a failure, `telo.cancellation.reason` on a cancellation, and its declared attributes; never its inputs, outputs or scope. `tracing:` is evaluated at load like `logging:`, and on a `Telo.Library` it is refused.

  Sink lists: an entry of `tracing.sinks` and of `logging.sinks` is a sink (`!ref` or inline) or `{ sink, when }`, `when` a boolean (default `true`) evaluated once at load; `false` leaves the sink created and unattached. The kernel attaches exactly the sinks the lists name, right after creating each (an import's exported instance once the graph is up), and the undo flushes, detaches and closes it. A listed instance that does not expose the sink contract (`sinkId`, `write`, `flush`, `flushSync`, `close`) is refused with `ERR_SINK_CONTRACT_MISSING`. Breaking: a sink no longer attaches itself, so a sink declared but not listed — at the top level or in an imported library — receives nothing, and `telo check` warns `SINK_UNATTACHED` at it. When no listed log sink is attached, the zero-config console sink is added, as if `sinks:` were omitted.

  New built-in kinds: `Telo.TraceSink`, the abstract every trace sink extends, and `Telo.LogTraceSink`, which writes each finished span as one `telo.span` record through the logging pipeline at its `level` (default `info`), carrying the span's own trace and span ids.

  New annotation: `x-telo-span-attribute: "<name>"` on a scalar property of an `inputType` / `outputType` puts that value on the resource's dispatch span under that name. A mark is read wherever the contract reaches it through `properties`, following `$ref` into `$defs` entries and named shapes; `telo check` runs the kernel's own walk over the same contract. It reports a malformed or runtime-reserved name as `SPAN_ATTRIBUTE_INVALID`, and as `SPAN_ATTRIBUTE_MISPLACED` a non-scalar mark or one beside `x-telo-sensitive: true` (at the mark), a mark reached at the contract root or through an array item or map value (at the property that reaches it), and a mark no contract reaches; the kernel refuses such a contract at first dispatch with `ERR_SPAN_ATTRIBUTE_INVALID`. `x-telo-sensitive` follows the same reachability: a mark in a `$defs` entry or named shape a contract reaches is now read and redacted, and only an unreached one is `SENSITIVE_ANNOTATION_MISPLACED`.

  SDK: the `SpanRecord` / `TraceSinkInstance` contract for trace sinks; `ctx.logging.attach` / `detach` are removed (a sink controller returns the sink as its instance and attaches nothing); `openSpan` now parents a span under the span its base context carries (a span opened inside a dispatch is its child), and `settle` accepts `attributes` merged over the ones the span was opened with; `RecordBuffer` is generic over its record type. `@telorun/sdk` exports `errorTypeOf`, the one rule for a span's `error.type` (an error's structured code, else its class name), which the kernel's dispatch spans and a module's own spans both use.

  The Rust kernel refuses a module doc's `tracing:` with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.

  Breaking: predicates are booleans. A step's `when` (an invoke step's and a `try:` step's), `if`, `elseif[].if` and `while`, and a boot target's `when` (gated `{ ref, when }` or inline `{ invoke, when }`), must evaluate to `true` or `false`; anything else is refused with the new ambient code `ERR_PREDICATE_NOT_BOOLEAN` (`data: { site, produced }`; catchable, never retried, never counted toward `throws:`) instead of being read by truthiness — a string `"false"` used to run the branch. `InvokeStep.when` and a gated target's `when` are now `type: boolean`, and a `try:` step declares its `when` (`type: boolean`). `telo check` now types every `!cel` value inside a union-typed slot against the one branch the value selects, and where several branches fit the written value, against every one of them (reported only when none accepts the expression's type), so a predicate, a sink entry's `when` or any other union-held field whose expression is typed wrong is `CEL_TYPE_ERROR` at its own path (`tracing.sinks[0].when`, `targets[0].when`, `steps[0].if`); `selectUnionBranch` also selects over a union beside a shared base. At runtime every compile-eval result is held to its slot's schema once expanded: the root Application's `logging:` / `tracing:` at load (`ERR_MANIFEST_VALIDATION_FAILED`, before any sink is created — a sink `when` of `"false"` no longer attaches it) and a resource's compile-eval fields at creation (`ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`, after the host-path and format refusals). Where the written value does not decide a union's branch, the evaluated subtree is held to the whole union rather than to a guessed branch. Validation fills no schema defaults: the controller receives exactly what the expression produced, and an object an expression returned (`variables.x`, a published resource) is never modified. The SDK exports `predicateResult` and `ERR_PREDICATE_NOT_BOOLEAN`; the analyzer exports `compiledResultSlots` / `formatSlotPath`.

### Patch Changes

- Updated dependencies [4641afc]
  - @telorun/analyzer@0.104.0
  - @telorun/templating@0.104.0

## 0.103.2

### Patch Changes

- @telorun/templating@0.103.2
- @telorun/analyzer@0.103.2

## 0.103.1

### Patch Changes

- @telorun/templating@0.103.1
- @telorun/analyzer@0.103.1

## 0.103.0

### Patch Changes

- Updated dependencies [8f53492]
  - @telorun/analyzer@0.103.0
  - @telorun/templating@0.103.0

## 0.102.0

### Minor Changes

- eadb75a: Changed: the telo runtime packages share one version line. `@telorun/sdk`, `@telorun/templating`, `@telorun/analyzer`, `@telorun/kernel`, `@telorun/cli`, `@telorun/ide-support` and `@telorun/language-server` form one changesets `fixed` group (the `linked` group is gone): a changeset naming any of them releases all of them at one version, so this release puts every member on the same number, and that number is the manifest surface generation a module's `requires: telo:` range is written against. `TELO_SURFACE_VERSION` is the line's version with any pending bump applied, and the Rust twins (`telo-kernel`, `telo-cli`, `telo-analyzer`, `telo-templating`, `telorun-sdk`) carry their Node twin's version in `Cargo.toml` and `Cargo.lock`.

### Patch Changes

- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
  - @telorun/analyzer@0.102.0
  - @telorun/templating@0.102.0

## 0.101.1

### Patch Changes

- Updated dependencies [53e8f07]
- Updated dependencies [e42957e]
- Updated dependencies [e42957e]
  - @telorun/analyzer@0.84.0
  - @telorun/templating@0.25.0

## 0.101.0

### Minor Changes

- cf3d802: Added: `x-telo-eval` is honoured below a map (`additionalProperties` / `patternProperties`), a list (`items`) and a document-local `$ref`, including a shape that refers to itself — so a kind whose configuration is a recursive collection can let a field at every depth be computed with `!cel`. An `x-telo-eval` written beside a `$ref` applies to that field itself. `telo check` accepts an expression there, types it against the field it sits in, and still reports `CEL_IN_NON_EVAL_FIELD` beside it; the kernel evaluates each occurrence at creation without rewriting the manifest the resource is created from. A computed value that fails a Telo format at creation is reported with the field's JSON Pointer (`/fields/a/selector must be a css-selector: …`).
- 5c3ec2f: Added: the `!interpolate` tag — literal text with `${{ expr }}` holes, always a string. Its meaning is exactly the CEL expression joining the text with `string(<hole>)` for each hole, so a hole converts through CEL's own overloads (RFC 3339 for a timestamp, UTF-8 for bytes) rather than the host's. `telo check` type-checks each hole, reports one whose type CEL cannot convert to text as `INTERPOLATION_HOLE_NOT_CONVERTIBLE` and a nullable one as `CEL_NULLABLE_ACCESS`, and checks the result against the field like any other string — an integer field is a type mismatch, a `Telo.HostPath` field `HOST_PATH_UNTYPED_SOURCE`. A `dyn` hole that is null, a list or a map at runtime fails with `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE`, naming the hole. `!sql` and `!interpolate` read holes with one grammar that understands CEL string literals, so a hole may hold a map literal or a string containing `}`, and `${{ '${{' }}` yields a literal `${{`. The CEL catalog gains `string(duration)`, rendering the `Telo.Duration` plain encoding (`5400s`, `1.5s`), and a value brand whose base is not a string renders as text statically too, so `string(ports.http)` and a port in a hole type-check.

  Added: `TemplatingEngine.expressionRegions(source)` says where a tag's CEL sits — the whole `!cel` scalar, each hole of a tag with holes — and `celExpressionsOf(engine, source)` reads it; editors colour, complete, hover and rename inside the holes of any tag through it. The migration vocabulary gains `match.scalar` (`lone-hole` | `interpolated`, an untagged string scalar by its text; a core entry may pair it with `inKind` / `under` `*`) and `set-tag`'s `source: text | hole`.

  Changed: a plain string holding `${{` is no longer an expression. The core migration `untagged-interpolation` rewrites it at load — a lone hole to `!cel "<expr>"`, text with holes to `!interpolate` with the text unchanged — and reports `DEPRECATED_UNTAGGED_INTERPOLATION` in the entry module's own files; `telo migrate` writes the same rewrite to disk. One read without migrations, or a `${{` no hole can be read out of, is refused: `UNTAGGED_INTERPOLATION` at `telo check` — in an imported library, at the consumer's import of it — and `ERR_UNTAGGED_INTERPOLATION` at load. Under `!interpolate` a hole that is null at runtime is an error where the untagged form printed an empty string. `compileString`, `toParameterized`, `TEMPLATE_REGEX`, `EXACT_TEMPLATE_REGEX` and `CompiledValue.parts` are removed; `readInterpolationHoles` / `interpolationShape` replace them.

  Changed: a deferred runtime expression in a `Created` event's `properties` — and in an expression failure's message — is rendered as the tag it was written with (`!cel "request.body"`, `!interpolate "hi ${{ name }}"`) rather than as `${{ source }}`.

- cf3d802: Added: Telo validating formats, starting with `format: css-selector` — a Selectors Level 4 selector list without pseudo-elements, namespace prefixes or a leading combinator, with `:scope` for the element it is matched from. A relative selector (`+ p`, `> a`) is accepted only inside `:has()`, `:has()` does not nest, and `:nth-child()` / `:nth-last-child()` take a selector list after `of` (`:nth-child(odd of .a, .b)`). The vocabulary is data in `analyzer/formats/`, with a conformance set every runtime's checker must agree with, and every analyzer and kernel validator checks it, including validators served from the kernel's on-disk cache, whose key covers the format vocabulary. A value outside the grammar is refused with the position and the expected token (`/selector must be a css-selector: Expected attribute name at offset 3 of "div["`), identically by `telo check` and by the kernel. A `!cel` or `!interpolate` value at such a slot is typed as a string by `telo check`, and its result is checked at creation, or at dispatch for a call's `inputs:`; a result that is not a string at all is refused at creation, naming the field.

### Patch Changes

- cd12e1b: Parallel kernels sharing one `.telo` cache on Windows no longer fail to load a bundled controller with `ERR_MODULE_NOT_FOUND` for `@telorun/sdk`: replacing a generated realm or sibling-library shim that another process is writing or reading at the same moment is retried, and settles once the file holds the intended content.
- Updated dependencies [cf3d802]
- Updated dependencies [cf3d802]
- Updated dependencies [5c3ec2f]
- Updated dependencies [cf3d802]
- Updated dependencies [cf3d802]
  - @telorun/analyzer@0.83.0
  - @telorun/templating@0.24.0

## 0.100.0

### Minor Changes

- fd9e61f: Added: a `Telo.Abstract` may declare `throws: { codes }`, and an ancestor's `throws:` list is now a ceiling every descendant's codes must fall within. The kernel used to refuse `throws:` on an abstract at boot while `telo check` accepted it. A descendant declaring a code its nearest ancestor with a literal `throws:` list does not is reported as `THROWS_NOT_SUBSTITUTABLE` and refused at registration with `ERR_THROWS_NOT_SUBSTITUTABLE`, for a dependency's definition too. On an abstract, `inherit` / `passthrough` are refused, and `THROWS_ON_NON_DISPATCH_CAPABILITY` now covers abstracts. The shape of a `throws:` block and the capabilities allowed to declare one are now one rule both halves read: `telo check` reports a malformed block (`SCHEMA_VIOLATION`) that used to fail only at boot, and the kernel now refuses `throws:` on a declared capability outside `Telo.Invocable` / `Telo.Runnable`, a third party's included, as `telo check` already did. A ceiling above an `inherit` / `passthrough` ancestor still bounds the descendants below it. A dispatch through a library's kind-only `resources:` input now resolves to that kind's nearest declared list, and to an unbounded union when none is declared, where it used to read as throwing nothing — so a library's `catches:` against such an input is checked against the codes the real implementation may throw, and one over an abstract with no list needs a catch-all (`UNBOUNDED_UNION_NEEDS_CATCHALL`).
- fd9e61f: Added: a root Application reads its command line through declared bindings. A `variables:` entry may carry `arg:` beside or instead of `env:` — a flag name, `{ flag, short? }`, or `{ position }` — and one bound by `arg:` alone needs a `default:`, since a runner session supplies inputs through the environment; a `ports:` entry may add `arg:` beside the `env:` it still requires. Precedence is a value supplied by name, then the command line, then the environment, then `default:`. A repeated flag fills an array-typed entry, each token read by `items.type`; a boolean is `--x` / `--no-x`; `--` ends options. An argument nothing declares, a missing flag value, a surplus positional or a value failing its type is refused before boot in `ERR_MANIFEST_VALIDATION_FAILED`, naming what the application declares, and `--help` prints the usage the bindings describe instead of running — a synopsis (`[<name>] [--tag|-t <string>]... [--[no-]verbose]`) then one line per argument; the analyzer exports the same rendering (`renderArgumentSynopsis`, `renderApplicationUsage`) for other hosts. `telo check` reports a malformed `arg:` as a schema violation, a conflicting binding as `ARG_BINDING_INVALID`, a secret bound to the command line as `ARG_BINDING_ON_SECRET`, and `arg:` in a library as `LIBRARY_ARG_KEY_REJECTED`.

  Changed: every argument after the manifest path now belongs to the application — `telo run [options] <path> [application arguments]`, as `node [options] app.js [args]` — so `telo run app.yaml --watch` becomes `telo run --watch app.yaml`. Before the path, `--inspect` reads a following `[host:]port`; a bare host is written `--inspect=<host>`. Controllers no longer receive the command line: `ctx.args`, `ParsedArgs` and a controller's `args` export are removed from the SDK (the kernel still hands an already-published controller an empty `args`).

### Patch Changes

- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
  - @telorun/analyzer@0.82.0
  - @telorun/templating@0.23.0

## 0.99.0

### Minor Changes

- 71fb621: The manifest loader parses a file's YAML once and derives every load variant from that parse — the load phase reads a module raw and each import reads it again compiled, which parsed the same text twice. Each variant takes its own copy of the parsed documents, so no variant can see another's migration, precompile or desugaring. An analysis registry no longer meta-validates the analyzer's own built-in schemas on construction (a test asserts their validity once), cutting a registry from ~33 ms to ~4 ms; one is built per imported library. The kernel reads each module's owner document (layers, `native:`, `sources:`, `exports.code:`) off the documents the loader already parsed instead of parsing every `telo.yaml` a second time (~0.6 s on a 30-module graph), and flattening no longer parses an expression to look for a library's own function calls when it does not spell the library's name.

  A template kind — or a kind inheriting a controller through `extends` and `base:` — from a library imported more than once now runs in the context of the import its instance was declared through. It ran in the context of whichever import registered the kind last, so with two isolated imports supplying different `variables:`, `A.Greet` read `B`'s values; re-exported kinds were affected the same way. A kind is also registered once per kernel instead of once per import site: an import skips a definition an earlier import of the same library already registered under the same controller policy (on a 450-resource application, definition creations ~1,490 → 254 and resource creations 2,144 → 905).

  Resources are created in dependency order and initialized as soon as each is created, so a manifest whose dependencies are all declared boots in one pass with no retries. The analyzer's creation order now places each `Telo.Import` before the resources whose kind is spelled through its alias, and each `Telo.Definition` before the resources of its kind and the definitions extending it — imports and definitions were missing from the order and sorted last, so every such resource failed its first creation. These declaration edges only order and never report a cycle. On a 450-resource application: 2,511 create attempts (269 failed) and 166 deferred initializations → 2,144 creates and none failed or deferred. A resource whose `!include-*` or `!module-path` failed to resolve no longer loses that error on its next creation attempt to a schema mismatch against the unresolved tag.

  Creating a resource costs less CPU. The `resources.<name>` reads recorded for each created resource are derived once per expression text instead of re-parsing every expression at every import site, and the expression walk skips the template regex for strings without `${{` and no longer allocates an entry array per object (together ~660 ms → ~170 ms on a 450-resource application). A realm shim's source is built once per process rather than once per controller bundle directory (~230 ms → ~2 ms), and an artifact selector's key is computed once per selector rather than on every layer lookup.

  A warm `telo run` parses no YAML. Parsed manifests are cached under `<cache-root>/yaml-parses/`, one entry per source file and runtime family that an edit or a version upgrade overwrites; an entry is served only for the exact text, runtime and analyzer, templating and `yaml` versions it was written for, so a warm load restores each document's value and position table instead of parsing (~1.3 s of a ~2 s load on a 30-module graph; `load` now ~0.8 s). The `yaml` documents are parsed only if something reads them, which the run path never does. `--no-cache-write` reads the cache without writing it, an entry that cannot be read is reported once and parsed instead, and `telo package` leaves `cache/yaml-parses/` out of the payload's analysis key. `Loader.setParseCache` and the `YamlParseCache` interface are new analyzer exports.

  A template child holding a forwarded `self.<ref>` no longer costs a stack overflow per creation attempt. The child's declaration holds the LIVE instance, and two walks run over it on every attempt: `walkCelExpressions` recursed into the instance's cyclic graph until the stack overflowed (caught and retried, ~130 ms each), and the dependency-edge walk traversed most of the kernel's object graph behind it. Both now descend into plain containers only — the rule the include walk already followed.

  An imported library is no longer analyzed a second time at boot. The load already registers every module's definitions and imports into the kernel's analysis registry; an import now normalizes and orders its library in that registry, seen from inside the library through the new `AnalysisRegistry.forModule(module)`, instead of building a registry of its own — a new AJV instance compiling the JSON Schema meta-schema plus a full analysis pass, which isolated imports used to pay per import site and later per library. A library the load did not reach is analyzed once, into the same registry; a library named like the application that imports it gets a registry of its own, since alias tables are keyed by module name. On a 450-resource application with 233 imports of 29 libraries, the imports' own time went from ~2.1 s to ~0.8–1.1 s. Each import site still gets its own manifest copies and its own child scope.

  `telo run --startup-profile` writes profile `version: 2`: timing events carry `startedAtMs` and `heapDeltaBytes`, every row reports `selfMs` (its time minus the windows of resources nested inside it — a template's children, an import's library), `Telo.Import` timings are listed under a new `imports` section instead of being dropped, and `attribution` states how much of `resourceInitialization` the timed work accounts for. A timing event without `startedAtMs` is ignored, and resource rows are sorted by `selfMs`. A new `memory` section reports each phase's heap and resident-set change (`phases`), the process's memory when the report was written (`atReport`) and its peak resident set (`peakRssBytes`); each row reports `createHeapDeltaBytes`, `initializationHeapDeltaBytes`, `heapDeltaBytes` and `selfHeapDeltaBytes`. Heap readings include off-heap memory, and a collection inside a window makes its delta small or negative.

### Patch Changes

- Updated dependencies [71fb621]
  - @telorun/templating@0.23.0
  - @telorun/analyzer@0.81.0

## 0.98.0

### Minor Changes

- 95762d6: Host paths and module paths: a path is anchored by what declares it

  `x-telo-type: Telo.HostPath` is a new value type for an absolute path on the machine running the application. In CEL it is a type of its own: extend one with the new `.joinPath('sub/dir')`, which joins with the host's separator (`\` on Windows) and keeps it a host path, and read it as text with `string(path)`; a plain string where a host path is required is a static error. Every value-type brand now converts to its base the same way (`int(ports.http)`). A relative one is refused wherever it is held — `HOST_PATH_RELATIVE` at `telo check`, with a repair to `!module-path`, and `ERR_HOST_PATH_RELATIVE` at creation for a relative path an expression computes — except in an Application `variables:` / `secrets:` entry typed `Telo.HostPath`, whose env value or `default:` is resolved against the working directory at load. That is the directory `.env` is read from, and for a packaged executable started by double-click, the one it sits in.

  Nothing else anchors a relative host path, and `telo check` says so where it is written: a relative `default:` at a host-path field of a kind's schema or a library variable is `HOST_PATH_RELATIVE` at the declaring document, and a plain CEL reference feeding a host-path field from a source declared as something else (a `type: string` variable) is `HOST_PATH_UNTYPED_SOURCE` — at the resource field, and where an import supplies a library's host-path variable. A relative literal an import passes to a library's host-path variable, and an expression starting with a relative literal (`'data/' + variables.name`), are `HOST_PATH_RELATIVE` as well. A union field with a constant branch (`":memory:"`) beside a path now reads each value as the branch it names, statically and at runtime.

  `!module-path <path>` is a new tag naming a file or directory that ships with the module by its location. The kernel resolves it at resource creation to the absolute path on disk (`ERR_MODULE_PATH_NOT_FOUND` when nothing is there). `telo publish` and `telo package` carry everything beneath a named directory with no `files:` entry and refuse one that is missing or empty (`MODULE_PATH_NOT_FOUND` / `MODULE_PATH_EMPTY`). A missing one in the entry module is also reported by `telo check`, VS Code and Studio: the loader asks the new optional `ManifestSource.exists(base, relative)`, implemented by the Node, VS Code, Tauri and File System Access sources, and records it as `LoadedGraph.modulePathDiagnostics`. A tag on a document that is never instantiated is `MODULE_PATH_OUTSIDE_RESOURCE`, and `DiagnosticFix.tag` gains `module-path`. The Rust templating crate reads the tag and the Rust kernel resolves it.

  Studio offers `!module-path` as a path tag wherever its produced `Telo.HostPath` fits the field.

- 95762d6: Add `telo run --startup-profile <file>` to write a low-overhead JSON breakdown of CLI-visible startup phases and per-resource create/initialization timings.

### Patch Changes

- Updated dependencies [95762d6]
  - @telorun/templating@0.22.0
  - @telorun/analyzer@0.80.0

## 0.97.0

### Minor Changes

- 2cbf883: Templated kinds can start several entries with `targets:`

  A templated `Telo.Service` / `Telo.Runnable` definition may list `targets:` — `!ref`s to its `resources:` entries, started in order when an instance runs — instead of a single `run:`, so a kind can start a server beside the poller that feeds it. `telo check` reports `TEMPLATE_TARGETS_INVALID`, `TEMPLATE_TARGET_UNKNOWN`, `TEMPLATE_TARGETS_CAPABILITY` and `TEMPLATE_TARGETS_WITH_RUN`; the kernel refuses the same definitions at registration as `ERR_<code>`.

  Two template fixes ship with it: `self` now reads the schema's `default:` values, at every depth, wherever the instance leaves a field out; and an expression calling a non-deterministic function (`uuidv4()`, `nowMillis()`) or any module function (`Self.fn()`) is no longer evaluated once for the whole instance — the compiled value carries a new `volatile` flag for the former.

### Patch Changes

- Updated dependencies [2cbf883]
- Updated dependencies [2cbf883]
- Updated dependencies [2cbf883]
  - @telorun/analyzer@0.79.0
  - @telorun/templating@0.21.1

## 0.96.0

### Minor Changes

- abe08ab: Close three `telo check` gaps and make declared integers CEL integers on the way in

  - `inputs` inside a step body is typed from the resource's resolved input
    contract, so `inputs.<typo>` is `CEL_UNKNOWN_FIELD` — including in a handler
    declared inline in a route, whose open `inputs` view no longer wins over the
    contract. Open only where no `inputType` is declared.
  - A handler with no `outputType` whose `outputs:` map carries
    `x-telo-value-schema-from: outputType` is typed by that map's keys, so
    `result.<typo>` in a route's `returns:` (and `steps.<name>.result.<typo>` after
    a step invoking it) is reported.
  - A pure `value:` step's computed result is typed by the scalar its expression
    checks to, so `steps.a.result + steps.b.result` over a `double` and an `int` is
    `CEL_TYPE_ERROR` rather than a dispatch failure.
  - A value an input contract declares `integer` is an int64 wherever the resource
    evaluates CEL over it; controllers still receive arguments as the call site
    produced them. `ctx.readPlainEncoded` also normalizes declared scalars, so a
    transport's declared `integer` request field reaches CEL as an int.

### Patch Changes

- abe08ab: Forward references through a template body

  A template body may hand a whole value holding references to an entry with a
  bare `!cel "self.<path>"` — `routes: !cel "self.routes"`, where each route's
  `handler` is a reference the instance declared. The router received each handler
  as a live instance and failed at create with `JSON.stringify cannot serialize
cyclic structures`; the kernel now names an injected instance by the declaration
  it was created from, and a malformed slot value no longer crashes the error that
  reports it.

  `telo check` reports `TEMPLATE_REF_COMPUTED` when a `!cel` expression that is not
  a bare `self.<path>` sits at or above a reference slot inside a template entry.
  CEL values are data, so such an expression passed `telo check` and failed at boot
  with `Unsupported type`.

- Updated dependencies [abe08ab]
- Updated dependencies [abe08ab]
- Updated dependencies [abe08ab]
  - @telorun/analyzer@0.78.0
  - @telorun/templating@0.21.0

## 0.95.0

### Minor Changes

- 21b3486: `telo package` — ship an application as one executable

  `telo package <manifest> --out <file> [--platform os/arch[/libc]]` writes the
  released `telo` binary for that platform with the application inside it: the
  manifest, every local file its graph reaches, and the whole resolved import
  closure, already warmed. The result runs on a machine with no Node.js, no telo
  and no network. Every argument belongs to the application; `telo package inspect
<file>` and `TELO_APP_INFO=1` report what a binary carries. Packaging a darwin
  platform requires a macOS host. `docs/guides/packaging-an-app.md` has the rest.

  A packaged app carries the telo that packaged it, and that is enforced: only a
  released telo may download a carrier, because a working copy and the release of
  the same version number are different code. From a source checkout, build that
  checkout's own binary (`pnpm --filter @telorun/cli build:standalone`) and package
  with it.

  Two things a packaged app needs that everything else gets too:

  - **`telo install` REFUSES an incomplete warm for a platform you NAME.** A layer
    it could not materialize — a failed fetch, or one constraining an axis the
    target leaves undetermined — was a warning on the grounds that `telo run`
    fetches lazily. That is false for a baked image and for a payload, whose warmed
    tree is the only cache they have, so the skip surfaced as a boot failure on
    another machine. **An image build passing `--platform` without `--abi` over a
    closure with abi-constrained native layers now fails where it used to warn**;
    pass `--abi <family>-<version>`. A bare `telo install` is unchanged in spirit:
    the target is this machine, its ABI is now used rather than discarded, and a
    gap is a warning.
  - **`Kernel.load` takes an `analysisKey`**, which changes how the analysis
    verdict is FILED and how the files it covers are IDENTIFIED — under the key,
    and relocatably (a remote module by its pinned ref, a local one relative to the
    entry) rather than by absolute paths that do not survive a tree being used
    somewhere other than where it was built. The signature still covers every
    file's content, so a relocated cache hits while an edited one re-validates.

## 0.93.1

### Patch Changes

- Updated dependencies [815f566]
  - @telorun/analyzer@0.77.1

## 0.93.0

### Minor Changes

- 814cd18: `ctx.runtime.run` takes a child's declared inputs by name, and a child is now reachable as a text channel.

  `RuntimeRunOptions.inputs` carries values for the child manifest's `variables:` / `secrets:` / `ports:` under the names the child declares, rather than the environment variables it binds them to. The child validates each value against its own declaration, and a name it does not declare is refused with the names it does declare in the message — previously a caller could only hand over an environment map, which nothing could check and which let a caller set keys the child never declared.

  `RuntimeRun` also gains `stdin` — a `TextChannelInput` with `write(text)` and `end()` — and `started`, which settles once the child's own `targets:` have been dispatched (so a server it declares is listening) or as soon as it exits. Input is a handle written to over time rather than a value handed over at the start, because the useful case is a conversation: answer the prompt the child just printed, read what it says next, answer that. `started` is separate from `run()` returning because an interactive child blocks on its first prompt and never finishes dispatching its targets, so a caller holding a conversation must not wait for it.

  The SDK exports the two shapes a channel implementation composes: `TextChannel` (`openOutput()` plus `input`) and `TextChannelInput`. `cancel()` now ends the child's input before cancelling, so a child parked on a read wakes rather than being killed mid-wait.

- 390b998: Ship `telo` as a standalone executable, and fix what a distribution without `node_modules` exposed.

  The binaries are assets of the existing `v<version>` GitHub Release rather than a release of their own, named in Telo's own platform vocabulary (`telo-<version>-linux-amd64-gnu.tar.gz`, `…-windows-arm64.zip` — the tokens `native:` entries and `telo install --platform` already use). `curl -fsSL https://telo.run/install.sh | sh` installs it; on Windows, `irm https://telo.run/install.ps1 | iex`. The implementation language appears nowhere in a tag, an asset name or an install command: which kernel can host a kind is derived from its `controllers:` PURLs, so it is not a question to hand a user at download time.

  - **A controller bundle now resolves `@telorun/sdk` through a generated package** re-exporting the instance the running kernel has loaded, instead of a symlink at the kernel's own package directory. A symlink needs that directory to exist, which it does not when the SDK is inside a single-file executable. The generated package works on Node and Bun alike, is content-checked so a cache shared between kernel versions converges, and replaces a symlink found in a writable slot rather than writing through it. The npm install root keeps its `file:` dependency: a package manager prunes what it did not install, so a generated package there would be replaced by a registry copy — two SDK instances in one process.
  - **A cache is never keyed on an undeterminable version.** The kernel and analyzer versions behind the analysis stamp, and the ajv versions behind the compiled-validator cache, used to fall back to the string `unknown` — a key every version agrees on, so one version's entry was served to another. The cache is now disabled and the reason reported once. A build that can know the versions bakes them in.
  - **A compiled validator that cannot be loaded is reported**, once, with its path and reason, instead of a per-entry warning; an integrity mismatch stays silent, because rewriting the file is the designed recovery. Cached validators also take ajv's runtime helpers from the running kernel, so the cache works where ajv is not on disk.
  - **No loader probes for an external tool.** The `rustc --version` probe before every cargo build is gone; a missing `cargo` or package manager is recognised from the spawn's own failure and reported with what to install. `telo check` answers the same question ahead of time and warns (`CONTROLLER_TOOL_MISSING`), for kinds whose candidates all need a tool.
  - **`telo --version` reports the version in every distribution**, including the binary, where it printed `unknown`.
  - **A controller built from source may depend on a native binary.** A `.node` addon, and a bare package whose whole content is one, are left external instead of failing the build with "No loader is configured for .node files" — the same rule the npm-delivered path already applied. A module reaches its own native library through `native:` and `ctx.resolveNativeFile`; what this removes is a build-time failure standing between the two.

### Patch Changes

- Updated dependencies [0796a3c]
- Updated dependencies [0796a3c]
- Updated dependencies [0796a3c]
  - @telorun/analyzer@0.77.0
  - @telorun/templating@0.21.0

## 0.92.0

### Minor Changes

- 8f12158: Functions become declarable. `Telo.Callable` is a new capability — a synchronous `call(args)`, deliberately outside `Telo.Executable`, so a step's `invoke:` naming one is refused by `telo check` (`REFERENCE_KIND_MISMATCH`) and by the kernel (`ERR_RESOURCE_NOT_INVOKABLE`). `Telo.Function` is a new built-in kind for a function written in CEL: `params`, `returns` and a required `body: !cel "…"`, with a closed schema, so `deterministic:` on one is a `SCHEMA_VIOLATION`. A body is typed against its parameters, so `value.amont` is `CEL_UNKNOWN_FIELD`; the new `x-telo-context-parameters-from` annotation is what brings an ordered parameter list into a field's CEL scope, and it REPLACES the kernel globals there — a body reading `variables`, `secrets`, `resources`, `ports`, `module`, `steps` or `request` is `CEL_UNKNOWN_IDENTIFIER`, while catalog functions and module calls stay reachable.

  A callable `Telo.Definition` or `Telo.Abstract` declares a signature — `params` (an ordered list of `{ name, schema, description?, nullable?, optional? }`) and `returns` (`{ schema, description?, nullable? }`) — layered like an invocation contract: the instance, then the nearest declaration along `extends`, replacing rather than merging. `schema` is JSON Schema in which `!ref <Shape>` resolves at the root and at any depth, on a kind document as on an instance; the rest of a kind document keeps its references unresolved. A native kind may claim `deterministic: true` when it declares its own `controllers:`, and a callable abstract may require it.

  New diagnostics: `CALLABLE_DEFINITION_INVALID` (a callable kind holding a non-callable, non-type slot; declaring `x-telo-eval: runtime`, `status:`, a zone annotation, `x-telo-scope`, a step body or a template body; extending `Telo.Function`; `deterministic` non-boolean, declared without its own `controllers:`, or claimed over a slot whose abstract does not require it; a controller-inheriting child redeclaring a signature; a signature or `deterministic` on a kind that is not callable), `X_TELO_REF_CALLABLE_UNTYPED` (a slot constrained to bare `Telo.Callable`), `FUNCTION_OPTIONAL_NOT_TRAILING` and `FUNCTION_TYPE_NAME_FORM` (a bare shape name, repaired with `!ref`). The kernel refuses the same kinds at registration with `ERR_CALLABLE_DEFINITION_INVALID`, reading the analyzer's rules. `CONTRACT_NOT_SUBSTITUTABLE` extends to signatures replacing a callable abstract's: parameters contravariant and positional, the result covariant, arity, and determinism the abstract requires. `x-telo-sensitive` inside a signature stays `SENSITIVE_ANNOTATION_MISPLACED`. A slot constrained to a function kind that declares no signature of its own — `Telo.Function` among them — is `X_TELO_REF_CALLABLE_UNTYPED` like bare `Telo.Callable`. A `!ref` in a signature that names nothing, at the root or nested, is `CONTRACT_TYPE_NOT_FOUND`, refused by the kernel at registration too. An instance takes `params` / `returns` as its signature only where its kind's schema declares them, and `deterministic` on an instance of a function kind is `CALLABLE_DEFINITION_INVALID`. Parameter names go through the naming rules (`INVALID_NAME`, `NAME_CASE_CONVENTION`). The kernel's `ERR_CALLABLE_DEFINITION_INVALID` message names each clause by its analyzer code and path.

  A kind's `inputType` / `outputType` naming a shape with `!ref` now resolves in the module that declared the kind — it was left unresolved, so the kernel refused the contract at dispatch with `ERR_CONTRACT_UNRESOLVABLE` while `telo check` said nothing — and one naming nothing is `CONTRACT_TYPE_NOT_FOUND`. A consumer's analysis now carries a library's own shapes that the library's contracts and signatures name, so `CONTRACT_NOT_SUBSTITUTABLE` compares a child against an imported abstract's named shapes rather than passing by comparing nothing. `throws:` on a callable is refused by `THROWS_ON_NON_DISPATCH_CAPABILITY` and the kernel's capability branch.

  The kernel binds a contract's `!ref <Shape>` to the shape in the module that wrote the reference, on a kind and on an instance. It looked the shape up by its bare name, which every module declaring a shape of that name registers, so a library declaring `Money` and importing a library that exports another `Money` had its results checked against the import's — `ERR_OUTPUT_INVALID` on a value `telo check` accepted. A shape's CEL `rules:` apply through the same resolution.

  A `Telo.Abstract` with `extends` now defers registration until its ancestor is loaded, as a `Telo.Definition` already did, so one whose `extends` names no kind fails at boot; `telo check` reports it at the abstract as `EXTENDS_MALFORMED` / `EXTENDS_UNKNOWN_TARGET`, which it previously checked on definitions only.

- 8f12158: Timestamps, durations and unsigned integers join the value-type vocabulary. `x-telo-type: Telo.Timestamp` and `Telo.Duration` hold CEL's native timestamp and duration (typed `google.protobuf.Timestamp` / `google.protobuf.Duration` by `telo check`); `Telo.Uint64` is an integer CEL reads as `uint`, and a declared output normalizes to one. A new catalog function `now()` returns the current instant as a timestamp (non-deterministic).

  Every non-live instance value type declares its plain `encoding` — `Telo.Bytes` base64url without padding, `Telo.Timestamp` RFC 3339 (written in UTC `Z`), `Telo.Duration` any CEL duration string within CEL's range of ±315576000000s (written as seconds, `5400s`). A string literal is decoded from it wherever a value arrives from outside: a resource's own config slot, an Application `variables:` / `secrets:` env var or `default:`, and every slot typed from elsewhere — a call's argument map (a step's `inputs:`, a reference slot's `inputs:` pointer, a template's top-level `inputs:` — read against its body entry's contract with any named shape in it resolved in the declaring module, at the root, nested or under `$defs` — a boot target's inline step), an `x-telo-schema-from` slot and an `x-telo-value-schema-from` row. One reader enumerates those sites for `telo check` and for kernel creation alike, so a literal is read once against one schema; text the encoding does not read is left as written, so `telo check` refuses it at every one of those sites and the runtime refuses it again wherever that slot's own assertion runs — a config slot when the resource is created, an argument map when the call is dispatched. A computed value is never decoded, and neither is an embed's text — the kernel decodes before `!include-*` resolves. A `Telo.Uint64` value outside `0…2^64-1` is refused (`SCHEMA_VIOLATION` / `ERR_OUTPUT_INVALID`), and so is a plain number beyond 2^53 − 1, which is already some other integer — the message says to write it as a CEL uint (`!cel "18446744073709551615u"`); `@telorun/sdk` exports `markExactRendering`, with which a host validating a BigInt-normalized view marks the doubles it rendered from exact integers so they are not refused, a CEL expression may fill an instance-typed slot (its stand-in is the instance), an instance's CEL type no longer satisfies a JSON-typed slot and vice versa, and `integerInput` accepts a uint.

  `@telorun/sdk` now depends on `@marcbachmann/cel-js`, pinned to exactly `7.6.1`, and exports `Duration` and `UnsignedInt` plus `PLAIN_ENCODINGS`, `CEL_SCALAR_FORMS` and `decodePlainText`; templating, analyzer and kernel pin the same version. `@telorun/templating` refuses to load when its CEL engine is a different copy than the SDK's, and the kernel refuses to build a controller bundle that inlines `@marcbachmann/cel-js`. `@telorun/analyzer` gains `derived-slots.ts` — the one reader of a resource's call-argument maps and schema-derived slots, consumed by the step-inputs, schema-from and value-schema-from checks and by kernel creation (`AnalysisRegistry.derivedSlotsOf`). The kernel's compiled-validator cache key now covers the value-type vocabulary, so a validator baked before a vocabulary change is recompiled rather than served stale.

- 8f12158: A function's determinism is derived. A function written in CEL is deterministic and host-free exactly when everything it calls is — catalog functions and other module functions alike — and a native function is always host-backed and deterministic only where the kind supplying its controller declares `deterministic: true`. Every message about it names the chain to the leaf that decided it (`Billing.isStale → now()`). A module call's `CallSite` carries both flags, supplied through the new `AnalyzeEnv.moduleCallFlags`.

  The consumers read the derived flags: `DURABLE_NONDETERMINISM` inside an `idempotent` region, the `CEL_NONDETERMINISTIC_IN_COMPILE_FIELD` warning, and rule conditions. A rule condition (`x-telo-resource-rules`, `x-telo-referrer-rules`) may now call a deterministic function written in CEL, which `telo check` evaluates; a call reaching a non-deterministic or host-backed leaf is refused naming the chain, and the refusal follows an edit to the body with no edit to the rule. A consumer's analysis now holds the private functions a library's exported functions call, so what those reach is derived rather than guessed.

  A function satisfies a slot constrained to a callable abstract by `extends` or by its signature: results covariant, parameters contravariant, by position and by name — a holder calls it with the names the abstract declares — and, where the abstract requires it, determinism. A mismatch is `REFERENCE_KIND_MISMATCH` naming the parameter or the chain.

- 8f12158: `telo check` judges a module call against what it reaches, as the kernel does when it binds it. `FUNCTION_UNRESOLVED` now means a name no resource answers to — through `Self` or the module's own name among the module's own resources (never a `with:` scope's), through an alias among what the imported library declares — and says why. A private one is `FUNCTION_NOT_EXPORTED`, a resource that is not a function `FUNCTION_NOT_CALLABLE`, a count the parameter list does not accept `FUNCTION_ARITY_MISMATCH`, and an argument whose CEL type — or, for an argument naming a value, whose declared shape — does not fit its parameter `FUNCTION_ARGUMENT_MISMATCH`. All are entry-module-scoped.

  A call types as the callee's declared `returns`, so an operator over it is checked and a member read off it is checked against the result's schema (`CEL_UNKNOWN_FIELD`). A `Telo.Function` body must produce its declared result (`FUNCTION_RETURN_MISMATCH`, read through the new `x-telo-returns-from` annotation); its parameters see through named shapes at any depth, and a nullable parameter, or an optional one with no default, must be guarded (`CEL_NULLABLE_ACCESS`). A template body's calls resolve through the module that defines the kind. A function is absent from the `resources` scope, since it publishes no reading. A module call in an import's `variables:` is reported once, at the import.

  A module call where the runtime binds no function is refused where it is written: `FUNCTION_CALL_UNBOUND`, declared by the new `x-telo-unbound-calls` annotation on an Application's `logging:` block (resolved while the application loads) and on a `Telo.JsonSchema` rule's `condition` (evaluated against the value alone).

  A module call is a dependency edge in the call graph, so boot creates a callee before its caller, and a function calling itself, directly or through another, is `DEPENDENCY_CYCLE` in `telo check` and `ERR_CIRCULAR_DEPENDENCY` at boot, where it used to defer until the init loop gave up. The module graph does not draw these edges.

  In the kernel, a wrong argument count is a structured `ERR_FUNCTION_ARITY_MISMATCH` a `try:` step can catch, and a durable suspension raised inside a function reaches its workflow unwrapped rather than as `ERR_FUNCTION_FAILED`. Each argument and the result of a module call are normalized to the scalars the signature declares, exact conversions only, so an int passed where a parameter declares `type: number` reaches the body as the double it was typed against. A call to a function an import re-exports resolves through the export table, as it runs.

- 8f12158: Functions run. The kernel creates `Telo.Function` resources and any other callable resource, and binds every module call a resource's manifest makes — `Self.fn(…)`, `<ModuleName>.fn(…)`, `<Alias>.fn(…)` — when it creates that resource, before its compile-time fields evaluate, once per module scope per name. A call then evaluates wherever an expression does: a compile-time field, a step guard, a step, a template body (which calls through the library that defined the template). Two isolated imports of a library bind to two instances, a shared library to one. A `Telo.Function` body sees its parameters and the functions its module can call, nothing else; an omitted optional parameter takes its declared `default` or `null`. A function publishes no reading, so `resources.<name>` does not contain it.

  A call is refused when its resource is created: `ERR_FUNCTION_UNRESOLVED` (nothing by that name), `ERR_FUNCTION_NOT_EXPORTED` (the imported library keeps it private), `ERR_FUNCTION_NOT_CALLABLE` (a resource that is not a function); a callee not yet initialized defers the caller like a pending reference, and a wrong argument count is `ERR_FUNCTION_ARITY_MISMATCH`. A function resource with a signature holding a required parameter after an optional one or a shape named as a bare string, a function named after a CEL macro, or an instance of a native function kind declaring `deterministic`, is refused at creation with `ERR_CALLABLE_DEFINITION_INVALID`, as `telo check` reports it. A `Telo.Function` declaring `deterministic` fails its kind's schema (`ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`): a body's determinism is derived, never claimed.

  Whatever a function throws fails the expression as `ERR_FUNCTION_FAILED`, carrying the function's qualified name and the thrown code and message. It is a new ambient code (`@telorun/sdk` exports `ERR_FUNCTION_FAILED` in `AMBIENT_CONTRACT_ERROR_CODES`): a `try:` or `catches:` can catch it, and a retry policy does not re-attempt it. A failed expression now keeps a coded error's code and data instead of rewrapping it as an uncoded error.

  A call is a dependency of the resource making it, so editing a function in the entry module rebuilds its callers on reconcile; a kind definition in the impact set now reports `restartRequired`, since a kind registers once per kernel. `@telorun/templating` exports `MODULE_CALL_DISPATCH_KEY` and `ModuleCallDispatch`; `@telorun/analyzer` exports `callableInstanceIssues`.

- 8f12158: A native function has a contract. `@telorun/sdk` exports `FunctionController`, `FunctionInstance`, `FunctionContext` and `ERR_FUNCTION_ASYNC`: a callable kind's controller receives a context offering only `resolveControllerFile`, `resolveNativeFile`, `log` and `effect`, and returns an instance whose `call(args)` is synchronous — a `call` returning a promise fails the TypeScript build. A kind that extends a native callable kind and inherits its controller, with `base:` or by merge, creates its ancestor's instance as any inheriting kind does.

  The kernel binds every function's `call` — a `Telo.Function` as well as a native one — to its signature when it creates the instance, so every holder reaches the bound one: defaults fill (a fresh copy per call), declared scalars normalize, and arguments and result are validated (`ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID`); anything else the function throws is `ERR_FUNCTION_FAILED` naming it as `<kind>/<name>`. A CEL call is bound and validated once. A promise returned at runtime is `ERR_FUNCTION_ASYNC`, and its later rejection is logged; a controller with no `create`, an instance with no `call` or an `async` `call` is `ERR_CONTROLLER_INVALID` naming the function. What `create` allocates through `ctx.effect` is released at teardown and reload. The analyzer exports `callableBodyField` and `parameterSchemaOf`, which the kernel uses to tell a native function from one written in CEL; `callArgumentBinding` gains `name`, and `bindNamed` leaves an omitted required parameter absent for validation to report.

- 8f12158: Every boundary read outside Telo writes a CEL value in its plain encoding, never type-tagged. `@telorun/sdk` exports the writer — `toPlainJson`, `writePlainJson`, `plainScalar`, `plainMapKey` — and `plainSchemaOf`, the schema of the text an instance-typed slot is written as; each plain encoding now carries that `schema`. A timestamp is RFC 3339 text in UTC, a duration is seconds (`"5400s"`), bytes are base64url, a `uint` is its digits, NaN and ±Infinity are `"NaN"` / `"Infinity"` / `"-Infinity"`, a negative zero is `0`, and a map with int or bool keys is an object keyed by their text; a map two of whose keys share one text is refused with `ERR_PLAIN_JSON_UNWRITABLE`.

  Log attributes (`json`, `pretty` and `otlp`), debug-wire payloads and CLI JSON documents (`-o json`, `telo cel eval --json`) now write a duration, a `uint` and an int-keyed map in that form, where they used to write an empty object or a `[Duration]` marker; a debug-wire payload holding a map whose keys share a text or are not CEL map keys writes it as its `[key, value]` pairs rather than failing the call it observes. `ResourceContext.readPlainEncoded(value, schema)` decodes a value that arrived from outside — a transport body — at every slot declaring a plain-encoded value type, through the walk a YAML literal is read with, and refuses text the encoding does not read with `ERR_INPUT_INVALID`, whose `data.issues` lists each refusal as `{ path, message }`.

- 8f12158: A native function can be written in Rust. The Node kernel loads a `pkg:cargo` function built with the Rust SDK's `#[function(entry = "…")]`: its entry namespace exports `createFunction`, the instance is created as an effect of the resource's `create` — so teardown and reload destroy it and its `Drop` runs then — and every call crosses as typed frames, so a timestamp written at `+02:00` compares with a later `Z` one as an instant and bytes arrive byte for byte. A panic fails the calling expression as `ERR_FUNCTION_FAILED` carrying `ERR_CONTROLLER_PANIC`. A configuration its `Config` type cannot read fails creation with `ERR_FUNCTION_CONFIG_INVALID`; an `entry` that is not ASCII letters, digits and underscores is a compile error naming the attribute; and a panic in `Drop` for an instance the garbage collector releases undestroyed is written to stderr rather than aborting the process.

  The Rust controller ABI moves to version 3, which adds the function vtable: a prebuilt `pkg:telo/local/dylib` candidate states `abi=telo-3`, and a dylib built against version 2 is refused when the Rust kernel opens it. `CONTROLLER_DYLIB_ABI_MISSING` and the `abi` axis examples name `telo-3`.

### Patch Changes

- 8f12158: A diagnostic's repair can be a tagged scalar. `DiagnosticFix` gains an optional `tag` (`ref` | `cel`), carried by `telo check -o json` (`fix.tag`), by `CheckDiagnostic` on the SDK's runtime seam, and by ide-support's `replace` suggestion; `renderFixReplacement` takes it as a third argument and writes `!ref <replacement>` or `!cel "<replacement>"`, so the VS Code quick fix now writes the tag instead of quoting it into the value.

  `FUNCTION_TYPE_NAME_FORM` now repairs `schema: Money` as `{ replacement: "Money", tag: "ref" }` rather than the untaggable value `!ref Money`. `INVALID_REFERENCE_FORM` gains a repair for a bare-name string reference (`handler: onMessage` → `!ref onMessage`) — not for a dotted FQN or the `{ kind, name }` object, whose target would be a guess — and an untagged rule `condition:` (`RESOURCE_RULE_INVALID` / `REFERRER_RULE_INVALID`) is repaired by tagging the same expression `!cel`.

- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
  - @telorun/analyzer@0.76.0
  - @telorun/templating@0.21.0

## 0.91.0

### Minor Changes

- 3372dac: Add `ctx.resolveControllerFile(relative)`, which resolves a module-relative reference against the module that declares the resource's controller rather than the module that declared the resource, so a controller can reach its own module's assets. A `sources:` entry may now stage a file an `assets:` pattern selects: it ships in the `assets` layer, publish reads it from its pin, and in a source checkout every staged file at or beneath a resolved reference is brought to its pin (`ERR_MODULE_FILES_UNAVAILABLE` when it cannot be) — for `ctx.resolveModuleFile`, `ctx.resolveControllerFile` and `!include-*` alike. A module whose `sources:` block does not read resolves no module file.

  A kernel running from a source checkout now stages a `sources:` file on first use: a missing or stale native file, module file or prebuilt `napi` addon is fetched from its archive under a per-archive lock in the module's `.telo/staging/` and written only once it matches its pin, so a fresh clone runs a manifest with no `telo release stage` step; the kernel prints one line naming the entry and URL when a fetch starts. A module-file reference stages only the module files beneath it (asset-claimed entries and notices), never another platform's native file. An unpinned entry is still refused. A prebuilt controller whose archive cannot be fetched falls through to the next candidate and a stale copy on disk is never opened; an archive not holding the pinned file is `ERR_STAGED_FILE_INVALID`, and any other staging failure (a lock, a write) is the new `ERR_STAGING_FAILED`. The staging sequence moves from the CLI into `@telorun/kernel`, and `telo release stage` runs it under the same lock.

### Patch Changes

- Updated dependencies [3372dac]
  - @telorun/analyzer@0.75.0
  - @telorun/templating@0.20.1

## 0.90.0

### Minor Changes

- d47a229: Module artifact selectors gain an `abi` axis, so a native file built for one runtime ABI can be declared on a bundled controller candidate (`&abi=node-137`), an `exports.code:` entry and a published layer selector, and is matched, keyed and described like `os`, `arch` and `libc`. Its value must be `<family>-<version>` (`node-137`, `telo-2`); a bare number is refused wherever a selector is read, with a message naming that form. The Node kernel reports `abi=node-<process.versions.modules>` and leaves it undetermined under Bun, so an abi-constrained layer never matches there. `telo install` gains `--abi <family>-<version>`; `--platform` parses as before, `abi` is never taken from the host, and without `--abi` no abi-constrained layer is warmed; install now reports every code layer it skips only because the target leaves an axis undetermined (an `abi`, or a `libc` that `--platform` omits). The axis names are now data (`analyzer/artifact-axes/axes.json`), generated into the analyzer at `prepare`; release ledger keys of layers without `abi` are unchanged.
- d47a229: A module artifact layer can now carry executable files and symbolic links. Publish reads each file's kind from the module directory: a symbolic link selected by `files:` or named by the manifest ships as a link (never followed), and a file with any execute bit ships as executable, framed with mode `0o755`. A layer's `integrity` covers both — an executable's line is `<path>\0<digest>\0x` and a link's `<path>\0l\0<target>` — while a regular file's line is unchanged, so every published layer of regular files keeps its `blob` and `integrity`. Materialization restores the execute bit and creates the link. A link must resolve, within the module directory, to a file of its own layer (through other links if need be), and no entry path may repeat or run through another entry of its layer. Publish refuses a link that escapes, points at a directory, names a file in another layer or dangles, and extraction checks every entry before writing any, refusing such a layer with `ERR_MODULE_LAYER_INVALID`, each naming the entry's module-relative path and the reason; extraction also refuses to write beneath a directory that is not a real directory inside the module's cache directory. A symbolic link to a directory matched by `files:`, previously skipped, now fails publish. `include:` resolution still skips symbolic links.
- d47a229: The Node kernel hosts `pkg:telo/local/napi` controller candidates: a prebuilt N-API addon at `path=` is loaded through `require`, from a source checkout or from the controller layer of a published artifact, and the PURL fragment selects a property of its exports object. A missing addon or a non-matching platform falls through to the next candidate, and a `pkg:telo/local/dylib` candidate always falls through on Node. In a source checkout an addon a `sources:` entry stages is checked against its pin first, once per file per loader, and a mismatch, a missing pin or an unreadable `sources:` block fails with `ERR_STAGED_FILE_INVALID`, naming `telo release stage`; an absent staged addon falls through with a message naming `telo release stage`. The kernel exports `NODE_HOSTED_FORMATS` and `ModuleArtifact.warmPlan(target)` — the layers a warm fetches and those it skips for want of an axis value — and `telo install` warms and reports only code layers of those formats plus `native` layers, so a Node image never warms a Rust kernel's `dylib` layer. `telo module manifest --json` reports a `napi` candidate as reaching `nodejs` and a `dylib` candidate as reaching `rust`, with no language for either, and a module declaring `native:` entries now carries `runtime.native` — the `os`/`arch`/`libc` platforms and the ABIs those entries cover.
- d47a229: Every `telo release` command digests a file a `sources:` entry stages from its pin, so a tree with nothing staged computes the same layer `integrity` as publish computes from the staged bytes; a layer holding such a file takes a stand-in `blob` (`sha256:` plus the hex of its integrity digest) that only the `manifest` ledger digest sees. `telo publish` reads staged files off disk, verifies each against its pin and frames the real bytes, and never fetches. The published `telo.yaml` no longer carries `sources:` — it is removed before any dependent's pin is derived, so editing only a source's `url` moves no digest — and each source's notice files ship in the `common` layer with no `files:` entry. Publish refuses a staged file that is missing, unpinned or does not match its pin, a `native:` path or platform-qualified candidate `path=` that no source stages and git does not track, an unreadable `sources:` block, and a source entry nothing in the manifest names. The module publish job runs `telo release stage` before pushing, over the modules it pushes and their in-repo import closure, which `telo release order -o json` now reports as each entry's `imports`. The kernel's layer integrity accepts a pinned entry (`PayloadPinnedFile`, `LayerEntry`, `isPinnedFile`), and the kernel exports its layer entry rules (`findLayerViolations`, `describeLayerViolations`).
- d47a229: Controller code can reach a module's platform-specific file by its logical name with `ctx.resolveNativeFile(name)`, which returns a `file://` URI. The name resolves against the module declaring the controller the resource runs — the kind's declaring module, or the ancestor a concrete-`extends` kind inherits its controller from — and the first `native:` entry of that name, in declaration order, matching the host wins. From a published artifact only that entry's `native` layer is fetched, verified and extracted; from a source checkout a file a `sources:` entry stages is verified against its pin, no native file is read while the module's `sources:` block does not read, a checked-in file no source names is read as it is, and a checked-in link only when it leads to a file inside the module; nothing is ever fetched. Every failure rejects with `ERR_NATIVE_FILE_UNAVAILABLE`, naming the host tuple (undetermined axes marked) and every tuple shipped for that name, or the cause — an undeclared name, a staged file unpinned, missing or not matching its pin (naming `telo release stage`), an unreadable `sources:` block, a link leading outside the module. `telo install --platform … --abi …` now warms the `native` layers matching its target, and reports the abi-constrained ones it skips without `--abi`. The kernel exports `checkStagedEntry`, the staged-file check `telo release stage` now shares with it.
- d47a229: A `Telo.Library` or `Telo.Application` doc may declare a `sources:` block beside `native:`: a map of named sources, each `{ version, url, archive, notices, entries }` with an optional `build`, whose entries are keyed by the module-relative path they produce and are either a file (`upstream`, `member`, and the pins `sha256` / `executable`) or a link (`target`). `url` is an `https://` template — plain `http://` only for a loopback host — and `archive` is `tar.gz`. `telo check` reports `SOURCE_URL_PLACEHOLDER_UNKNOWN`, `SOURCE_URL_INSECURE`, `SOURCE_ENTRY_UNCLAIMED` (a path no `native:` entry, platform-qualified controller `path=` or notice names), `SOURCE_ENTRY_UNPINNED` (a file entry with no pin), `SOURCE_LINK_TARGET_UNRESOLVED`, `SOURCE_LINK_CYCLE` (a link that never reaches a file), `SOURCE_ENTRY_INVALID`, `SOURCE_ENTRY_DUPLICATE`, `SOURCE_ENTRY_NESTED` (a path running through another) and `SOURCE_INVALID` for the entry module's own block; the analyzer exports the block's reader as `readModuleSources`, `resolveSourceUrl` and `sourceUrlProblem`. New `telo release stage [--pin] [--module <path>]` fetches each source's archive once per module, following at most ten redirects each vetted by the `url` rule before it is requested and bounded at five minutes, 512 MiB downloaded and 2 GiB decompressed; it extracts and verifies every file against its pin, writes it with its executable bit, creates link entries, and skips the fetch for a file already staged and matching its pin. `--pin` first writes `sha256` and `executable` into `telo.yaml` as a byte splice in block and flow mappings alike, keeping the file's line endings and leaving the rest of the file unchanged, and writes only when the edited text reads back with exactly the pins computed, replacing the file in one step. The kernel's `readTarGz` takes a `maxBytes` bound on the decompressed size.

### Patch Changes

- 40a5d50: Inline declarations inside a step body are now extracted when a manifest loads, at every nesting depth (`then` / `elseif` / `else` / `do` / `cases` / `default` / `try` / `catch` / `finally`), together with whatever those declarations hold inline in turn. Before, the composer registered only a step's own inline `invoke:` target at `init()`, so a declaration nested inside it — a stream handler, a command's `host:` — passed `telo check` and failed at run (`Resource 'Unnamed…' not found`, `'host' must be a !ref`). An `inherit` kind written inline in a step now has an exact throws union, so a `catches:` entry may name the code its target documents.

  An extracted step target keeps the name the step engine always gave it (`<OwnerKind><ownerName><step path><stepName>`), carries no declaration pointer, and so keeps the durable identity a journal recorded it under. The rule is `inlineStepTargetName`, exported from `@telorun/sdk` and used by both the load pass and `StepEngine.resolveInvokes`, which now names only bodies assembled at runtime. For an `extends` child the owner is the kind whose controller runs the body, and a `base:`-form child's body keeps the parent field it is mapped onto; a body `base:` reshapes other than verbatim is left for the runtime to name.

  A declaration inside a `with:`-scoped resource is created in that scope, and an inline entry in a sequence's `targets:` is created in the sequence's scope — it failed at run with `ERR_RESOURCE_NOT_RUNNABLE` before. A step target written beside a `with:` block is still created where its sequence is, so a reference from inside it to a name that block declares — by `!ref` or as `resources.<name>` in CEL — is now the error `SCOPED_NAME_OUT_OF_REACH` instead of a run-time failure. This and the newly type-checked CEL inside inline step targets can report errors on a manifest that checked clean before — notably an inline target still declaring its contract as an `inputs:` property map, which is now `CONTRACT_INPUTS_SCHEMA_FORM` exactly as it is on a named resource; move the map to `inputType:`.

  A CEL context binding whose type cannot be resolved (`x-telo-context-from-root` / `-from-ref-kind` naming a field the resource leaves out, such as `Stream.Scan`'s `acc` without `accType:`) is now untyped rather than an open map, so `acc + item.text` no longer reports `no such overload: map<dyn, dyn> + dyn`.

  What extraction pulls out of an imported library's exported instance is stamped as that library's code (`forwardedInternal`) and is never counted as an export, so a consumer's analysis treats it exactly as the export it came from.

  A consumer's CEL `resources` now holds only its own resources and its own import aliases, which is what the kernel publishes. It used to also list a library's exports by their bare names (read as `resources.<Alias>.<name>`), the names extraction generates inside them, and the aliases a library imports for itself — so `resources.<such name>` passed `telo check` and failed at run with `cannot read '<name>'`. It is now `CEL_UNKNOWN_FIELD`, and neither those messages nor editor completion offer those names.

  Diagnostics about an inline step target now name the extracted resource and anchor at the inline position. Editing an inline step target and reconciling a running kernel rebuilds the target and the sequence holding it, instead of failing with `ERR_DUPLICATE_RESOURCE`; at teardown the sequence now unwinds before its targets.

- 40a5d50: A Rust controller's error now raises on the Node.js kernel. Before, an `Err` from a `pkg:cargo` controller loaded through napi was handed back to JavaScript as a returned `Error` object, so the step that dispatched it succeeded with that object as its result, a `try:` never saw it, and a failed `create` left an `Error` standing in as the instance. Every entry point of a napi-loaded controller now throws on failure — `register`, `create`, and every method of a created instance (`invoke`, `snapshot`, …). An error the controller itself returned is raised as a structured `InvokeError`, so `try:` / `catch:` and `catches:` match it by code.

  The controller's code crosses as the error's `code` field, with its message unprefixed: a Rust controller returning `ERR_OUTPUT_NOT_TEXT` is caught as `error.code == "ERR_OUTPUT_NOT_TEXT"`. A value the napi bridge cannot hand to the controller — a byte chunk, a stream, anything JSON cannot represent — is the bridge's refusal rather than the controller's error, so it fails the dispatch with `ERR_EXECUTION_FAILED` and napi's message, as a JavaScript controller's plain `Error` does — a `catch:` sees it as `INTERNAL_ERROR`. A controller returning `ERR_INVOKE_CANCELLED` is now reported as a cancellation.

- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [40a5d50]
  - @telorun/analyzer@0.74.0
  - @telorun/templating@0.20.1

## 0.89.0

### Minor Changes

- f4ac842: Three shapes that passed `telo check` and then behaved differently at run, all
  found while answering a report about composing kinds.

  **A template body's `!ref` now reaches the declaring module's own resources from
  a step, as it already did from a reference slot.** Both sites stamp
  `{kind, name}`, and the kind was left empty for anything that was not a sibling
  entry. That was survivable at a reference slot — Phase-5 injection dispatches by
  name and recovers the kind, so `client: !ref apiClient` worked — and fatal at a
  step's `invoke:`, where `ensureKindRef` reads an empty kind as a malformed inline
  declaration and boot fails with `Resource must have 'kind' property. Got:
{"kind":"","name":"…"}`. So the same reference resolved at one site and died at
  the other, with nothing static reporting either. The kind is now resolved from
  the siblings first and then from the declaration the name reaches in the
  enclosing scope; it stays empty only for a name that reaches nothing, which is a
  genuinely unresolved reference the existing errors own.

  **A module's own name resolves its own kinds.** `<module>.<Kind>` IS the
  canonical identity the registry keys on and every diagnostic prints, so an author
  reading an error copies that spelling back into the manifest. The analyzer
  resolved it and the kernel registered only `Self` plus imported aliases, so it
  passed `telo check` and failed at boot with "no module imported with alias
  '<name>'". Both the root context and every import's child context now register it
  beside `Self`.

  **A missing required field inherited from a parent says where it came from.** A
  child that `extends` and declares no `base:` is authored against
  `merge(parent, own)`, so the parent's `required` stays on the CHILD's surface and
  a kind written to wire that field internally still demands it from its consumer.
  `base:` is what narrows, and nothing in "is missing required property" pointed
  there — three steps to discover a dead end. The hint names the inherited fields
  and the parent, derived from the definition rather than parsed out of the
  validator's prose.

  All three are pinned in `tests/check-run-agreement.yaml`. The first two assert a
  clean check AND a clean run, since the fix is that the spelling works rather than
  that it is reported.

- f4ac842: Review fixes on the template-body change set. Two were breaking, two made the
  suite that guards all of this weaker than it reads.

  **The kernel reads the legacy dispatch spellings again.** Refusing a bare string,
  a `{ kind, name }` dispatch and a CEL-named entry broke every app pinning a
  version that carries them — `crud@0.14.2` ships `mount: api` and four
  `!cel "self.name + '-…'"` entry names — and `telo check` was silent, because a
  dependency's body is entry-scoped. So the failure was a boot-time `ERR_*` naming
  a kind the consumer never wrote: the check/run disagreement this work exists to
  remove, reintroduced at the dependency boundary and blaming an author for a
  spelling that was valid when they published. Migrations cannot finish the job
  (`mount: api` is a `set-tag`, the object form needs a patch verb that does not
  exist, and a computed entry name has no literal a rewrite could compute), so
  compatibility is the answer and the push is
  `DEPRECATED_TEMPLATE_DISPATCH_FORM` / `DEPRECATED_TEMPLATE_ENTRY_NAME` —
  warnings, in the entry module.

  **The `Telo.Definition` dispatch slots are constrained again.** They had been
  left as `{title, description}` on the reasoning that `validate-template-body`
  resolves them; that pass is entry-scoped, so a dependency's definition had
  nothing checking the slot where AJV used to. An `anyOf` of the three real shapes
  restores the floor.

  **`BASE_WITH_TEMPLATE_BODY` used one predicate, not two.** The analyzer scanned
  keys with a length test while the kernel branched on
  `hasOwnControllerOrTemplate`, so an empty `resources: []` checked clean and threw
  at boot — a brand-new guard shipping with the gap it was written to close. The
  analyzer now calls the shared predicate and uses the scan only to name the key.

  **`Assert.Manifest` gains `expect.runs`, and `runFails` is bounded.** `expect: {}`
  runs nothing, so the four "checks clean AND runs clean" fixtures asserted only
  half of what their headers claimed and the two kernel-only fixes had no runtime
  coverage at all. `runs: true` asserts exit 0; both run paths race a 30s timer,
  `cancel()` in a `finally`, and report a timeout as an ordinary assertion failure
  — a fixture that regresses into running forever is now a failing test rather than
  a hung suite.

  **The inherited-required hint keys on structured data.** `SchemaIssue` carries
  `keyword` and `missingProperty`, so the hint no longer substring-matches the
  validator's prose — which would have broken silently when the wording changed and
  mis-fired on any other issue quoting the same field name.

  **`x-telo-context-from-ref-kind`'s dispatch reading is gated to `Telo.Definition`.**
  `resources:` means "entry list" only there; the annotation is generic vocabulary,
  so a third-party kind with its own `resources:` array would have had a slot
  silently resolved against it. The IDE's declaration resolver also now falls
  through per spec exactly as the type resolver does, instead of aborting on a
  malformed one and returning a field the target does not declare.

  **`validate-provider-coherence` reads the inherited capability**, so an `extends`
  child that inherits `Telo.Provider` and declares `provide:` is no longer reported
  as `PROVIDE_ON_NON_PROVIDER (found '<unset>')`.

  **One suggestion helper** (`nearest-name.ts`), replacing two byte-identical copies
  that differed from the repo's existing ones in both threshold and tie handling.
  A tie now returns undefined everywhere: these suggestions are emitted as an
  applicable `DiagnosticFix`, and an arbitrary pick one click from being applied is
  worse than none.

- f4ac842: Five shapes passed `telo check` with a clean exit and then failed at run — four of
  them on the very thing the checker was silent about. The common factor was not five
  missing checks: it was that each of those rules lived in a controller with no analyzer
  twin, and nothing anywhere asserted the two agree.

  **A template body is now written like every other manifest and checked like one.**
  `validate-template-body.ts` is the one reader of a body's reference surface, replacing
  `validate-template-dispatch.ts` and the target half of `validate-provider-coherence.ts`.
  Between them those covered `provide:` and `mount:` for the object form, `!ref` for all
  four slots but only when every sibling name was literal, and `invoke:` / `run:` not at
  all — so a typo'd `invoke:` target was a runtime miss nothing reported. Every entry is
  named by a LITERAL (`TEMPLATE_ENTRY_NAME_DYNAMIC`), every dispatch slot is a `!ref` to
  one (`TEMPLATE_DISPATCH_UNKNOWN`), and a reference slot
  INSIDE an entry follows the rule every other slot follows — `!ref` or an inline
  declaration, naming a sibling or a resource of the declaring module
  (`INVALID_REFERENCE_FORM`, `TEMPLATE_REF_UNKNOWN`).

  **The `{ kind, name }` object form and the CEL-computed entry name are DEPRECATED,
  not removed.** They are one feature — a `!ref` is looked up verbatim, so only the object
  form could ever reach a CEL-named sibling — and neither buys anything now that each
  template instance owns its children in a child context of its own. What they cost is
  decidability: one dynamic sibling switches the target check off for the whole
  definition, which the warning says. But the KERNEL reads both forever, because published
  artifacts carry them (`crud@0.14.2` ships `mount: api` and four
  `!cel "self.name + '-…'"` entry names) and the runtime must read artifacts published
  years ago. `DEPRECATED_TEMPLATE_DISPATCH_FORM` / `DEPRECATED_TEMPLATE_ENTRY_NAME`,
  warnings, entry-scoped — so a dependency's spelling is never reported to a consumer who
  cannot change it.

  **`base:` beside a body is refused** (`BASE_WITH_TEMPLATE_BODY`,
  `ERR_BASE_WITH_TEMPLATE_BODY`). `resources:` selects the template path, which never
  reads `base:`, so the kind silently became an empty template that dispatched nothing and
  published nothing — surfacing in the CONSUMER's resource as `Got: {}`, with nothing
  connecting it back to the mapping that produced it.

  **A base-form child's own fields are compile-eval without annotation.** They are
  construction inputs no controller sees, read once by `base:` at `create()` — the
  `Telo.Provider` posture, for the same reason. Saying so is what makes them CHECKED: the
  `CEL_IN_NON_EVAL_FIELD` gate read the DECLARED capability, which an `extends` child never
  writes, so the rule was off for every inheritance kind and their expressions were neither
  flagged nor typed. A `!cel "variables.whoo"` there passed `telo check` and failed at boot.

  **A library's export list is resolved where it is written** (`EXPORT_KIND_UNKNOWN`,
  `EXPORT_RESOURCE_UNKNOWN`). An entry naming nothing was read as a gate value and failed
  in whichever consumer first used it, so the author who could fix it saw green and a
  stranger saw red on a file with nothing wrong in it. A bare name that is an IMPORTED kind
  gets its own message and its own fix: it is the natural first attempt at a re-export, and
  a clean check read as confirmation that it worked.

  **A template child is stamped with its defining module.** Phase-5 injection resolves a
  resource's ref-slot field map through `metadata.module`; a child registered without one
  was resolved against the ROOT application's aliases, so a library's template body worked
  or failed depending on which aliases its consumer happened to import — and when it
  failed, injection was skipped silently and `http-client` explained the residue as a rule
  about scopes, sending the author to a remedy for a problem they did not have. That
  raw-manifest fallback is gone: the request resolves its client through `ctx.resolveRef`
  like every other slot.

  **The kernel registers `Self` on the root context.** The analyzer registers it for a root
  module and the import controller for every library, so a root Application instantiating
  its own kind as `kind: Self.<Kind>` checked clean and failed at boot with "no module
  imported with alias 'Self'". Found by the agreement suite below, which is the point of
  having one.

  **`Assert.Manifest` gains `expect.runFails`**, and `tests/check-run-agreement.yaml` is
  the suite built on it: each defect is pinned twice — at the library where `telo check`
  now reports it, and at a consumer whose entry-scoped analysis is silent by design, where
  the kernel's own guard is the only thing left. A guard that gains a kernel half and no
  static half fails the first assertion; one that gains a static half and no kernel half
  fails the second. Repaired twins are asserted too, or a suite passes by refusing
  everything.

### Patch Changes

- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [5e89ea5]
  - @telorun/analyzer@0.73.0
  - @telorun/templating@0.20.0
  - @telorun/glob@0.3.0

## 0.88.0

### Minor Changes

- 2d93519: A `catches:` list can cover a whole scope, and coverage is judged at the dispatch site.

  **`x-telo-catches-for` takes the empty pointer**, naming the resource the list is written
  on rather than a sibling field holding a handler — the spelling
  `x-telo-schema-projection-from` already uses for the same "this declaration, not one it
  references" meaning. Such a list owes coverage of nothing on its own; it contributes to
  every site it encloses, and its own denominator is everything its resource drives,
  transitively.

  That denominator is deliberately NOT `throws: { inherit: true }`. `inherit` is a
  declaration that a kind's union is the union of what it dispatches, and a kind that has
  not made that claim must not have it inferred — one holding a `call` ref it catches
  internally would silently gain codes it never lets escape. It is also forbidden on a
  `Telo.Service` and a `Telo.Mount`, rightly: what a router _renders_ is not what a router
  _throws_. So the annotation carries the claim, where it is used.

  **`x-telo-ref` gains `throwsThrough: true`** for a slot whose target's throws surface
  through the declaring resource although control does not transfer through the slot itself —
  `Http.Server.mounts[].mount` is a `dependency`, and a route's throw is still the server's
  to render. Declared by the kind that holds, because only it knows this; following every
  `dependency` edge instead would drag a connection's throws into a router's denominator.
  It is one fact with two consequences, and they are the same fact: the edge the throws
  closure crosses is the edge a catch scope encloses through.

  **Coverage is asked once per dispatch site**, over the site's own list, its resource's
  scope list, and every scope enclosing that resource — so `UNCOVERED_THROW_CODE` and
  `UNBOUNDED_UNION_NEEDS_CATCHALL` no longer fire on a route that declares no `catches:`
  under a router that renders everything. Left per-list they were not a missing check but a
  false one, firing on precisely the manifests scope lists exist to enable.
  `UNDECLARED_THROW_CODE`, `error.data` typing and `CATCHALL_NOT_LAST` stay per list, each
  against that list's own denominator.

  **Across several enclosing scopes it INTERSECTS.** Coverage claims a throw cannot escape
  unrendered, so it holds only where every path to the site renders it: a router mounted on a
  public server with a catch-all and an internal one without is covered on one path and bare
  on the other, and unioning the two asserted full coverage while the internal server answered
  with the built-in envelope. A resource with no encloser contributes nothing rather than
  everything — treating "no paths" as "all paths agree" would assert coverage no list gives.

  **`throwsThrough` gets a strict half.** It is read as `=== true`, so a typo or a quoted
  `"true"` silently meant absent — and absent stops a server's list enclosing its mounts, so
  every route under it reports as uncovered with nothing naming the cause. The structured
  `x-telo-ref` object is now closed as well (`X_TELO_REF_UNKNOWN_KEY`,
  `X_TELO_REF_INVALID_THROWS_THROUGH`), for the reason its token sets are.

  **A `with:`-scoped declaration is now checked.** Scoped resources are not in the flat
  manifest set, so every check in the throws pass skipped them: a scoped `Http.Server`'s own
  catch list went unverified AND its coverage reached nothing it encloses. Standing a server
  up around a test is exactly that shape, so the sanctioned pattern was the one the pass
  could not see. They are discovered through the shared manifest visitor rather than a second
  scope walk, which now carries each declaration's own path (`with[0]`) alongside the
  visibility pointers — those name where a scoped name may be REFERENCED (`/steps`), never
  where it is DECLARED, so a prefix derived from one points into the wrong field. A scoped
  diagnostic routes through its owner, because position lookup finds top-level documents by
  `(kind, name)`, while the message still names the scoped resource.

  **`error.data` typing worked for no HTTP catch entry at all.** It read `entry.body`, while
  an HTTP entry keeps its body at `content[<mime>].body`, and it matched only `${{ … }}`
  strings while the formatter normalizes every expression to a `!cel` tag. Both are repaired,
  so a misspelled field under a code's declared `data` payload is reported at every rung.

  **Rule 8 is enforced statically.** `throws:` on a capability with no catchable dispatch
  (`Telo.Service`, `Telo.Mount`, `Telo.Provider`, `Telo.Type`, `Telo.Sink`) was refused by
  the kernel at `create()` and accepted by `telo check` — a manifest that could not boot,
  passing. It is now `THROWS_ON_NON_DISPATCH_CAPABILITY` on the declaration.

  **Schema-failure prose, three repairs.** A union branch failing a `const`/`enum` is no
  longer a candidate reading at any depth — those keywords exist to discriminate, so a
  mismatch is positive evidence of the wrong branch, and the depth tiebreak inverted exactly
  there: a definition declaring a forbidden key was reported as `/capability must be equal to
constant`, naming neither the key at fault nor a branch the value could ever have been. A
  `false` schema and a `not` now have prose of their own rather than AJV's text about the
  schema. And `ajvErrorToPath` decodes RFC 6901 escapes, so a diagnostic about a content map
  (`application/json`) anchors on that key instead of falling back to its parent.

  **`x-telo-schema-from` reports like a schema.** Its aliased-kind branch validated the
  author's value raw while its sibling-reference branch substituted CEL placeholders first, so
  one annotation meant two different things depending on which branch resolved it — a `when:`
  typed `boolean` accepted a `!cel` at an inline slot and rejected the identical expression at
  a slot anchored on the carrier declaring that very shape. Issues are also anchored at the
  offending node inside the value rather than all on the slot, which for an array-valued slot
  put every entry's complaint on one line.

### Patch Changes

- Updated dependencies [2d93519]
- Updated dependencies [8cfb01c]
- Updated dependencies [a9d05db]
- Updated dependencies [2d93519]
  - @telorun/analyzer@0.72.0
  - @telorun/templating@0.19.0

## 0.87.0

### Minor Changes

- 7658f43: A dispatch that misses because the runtime withdrew the resource is reported as a cancellation (`ERR_INVOKE_CANCELLED`) rather than as a missing resource.

  An unwind removes each instance as it goes, so work still in flight — a detached task the kernel waited for and then abandoned above all, since its ambient scope is the uncancellable root and nothing else ever tells it to stop — found an emptying map and was told its target did not exist. That verdict is durable where the withdrawal is not: a durable run recorded it as a run failure, which is terminal, so one ordinary interruption left a run id nothing would ever pick up again — from the one feature whose whole purpose is surviving that.

  Both ways a resource is withdrawn are covered, because they are the same failure and only one of them is a shutdown: teardown moves the context's state, while the partial unwind a reconciliation performs deliberately does not — so the verdict is keyed on the recorded withdrawal at the single removal site, not on the state. The reconciliation path is the one a watch session takes on every save. The mark is cleared when the name is registered again, so a genuine missing-resource defect is still reported as one.

  Only the miss is converted; a resource still in the map is dispatched as before, because a teardown-time flush is legitimate work. It is announced with the same scoped `InvokeCancelled` event every other cancellation carries. Every consumer already handles a cancellation correctly, so nothing downstream changes: a durable body leaves the run `running` for the resumer, and a step's retry budget is not spent re-issuing a call nobody intends to answer.

### Patch Changes

- Updated dependencies [61ad85e]
- Updated dependencies [7658f43]
  - @telorun/analyzer@0.71.0
  - @telorun/templating@0.18.0

## 0.86.0

### Minor Changes

- ad690e8: `Kernel.reconcile()` brings a running kernel into line with an edited manifest,
  rebuilding only what moved. Resources whose declarations are unchanged keep their
  instances — a connection stays open, a server keeps its socket, a cache keeps
  what it has accumulated.

  `load()` is split to make it possible. Producing manifests — loading the graph,
  validating it, flattening it, normalizing inline resources — is the half that can
  run again; building the context, the built-in definitions and the injection hooks
  happens once per kernel. `reconcile()` re-produces against the existing context,
  after dropping every file of the previous graph from the loader's cache, which
  memoizes a file's parse on the assumption its contents do not change underneath
  one Loader — exactly what a reload breaks.

  What then happens is the diff, the impact closure and the partial unwind meeting:
  the declarations that moved are unwound together with everything transitively
  holding them, deregistered, re-registered from the new set, and re-initialized.
  Unwinding runs consumer-first and initialization dependency-first, both from the
  same edges, so a rebuilt resource's holder is torn down before it and rebuilt
  after it.

  **Six changes are reported rather than narrowed**, with nothing unwound, and
  `restartRequired` says which. A module other than the entry moving, because the
  runtime manifest set is entry-only — an imported library's resources live in the
  child context its `Telo.Import` owns and never reach the diff. An
  application-document change, because `variables` / `secrets` / `ports` /
  `logging` resolve once for the whole application. A `Telo.Definition` or
  `Telo.Abstract` change, because kind registration is once per kernel — the
  registry only ever adds, so the previous registration would survive and the
  running kernel would enforce a weaker contract than `telo check` does against the
  same file. The application document being IN the impact set — it holds its own
  `targets:` and `logging.sinks`, so the closure reaches it whenever one moves, and
  it is the one resource nothing here can rebuild: only `installManifests`
  re-applies the targets, metadata, environment and logging it carries. A resource
  in the impact set that was resolved by NAME, whose holders are unknown. And a resource that has already been RUN: boot targets run once, so
  re-initializing one would leave it constructed and idle — a server listening on
  nothing — while reporting it as rebuilt. The caller rebuilds the kernel, which is
  what it does for every edit today.

  Declaration signatures are taken **at load time**, because the kernel registers
  the very manifest objects it loaded and resolving a reference writes a live
  instance into one. A signature taken at reconcile time renders those slots opaque
  and reports a change that never happened — on the application document, whose
  `targets:` hold resolved references, that meant escalating every reconciliation
  there is.

  A failure after the unwind raises `ERR_RECONCILE_FAILED` naming what is already
  gone: the resources cannot be rolled back to a state that no longer exists, so
  the kernel is degraded and must be rebuilt. Only the `restartRequired` returns
  promise that nothing was touched. The context's initialization window is opened
  and closed through its own methods, in a `finally`, so a failed pass cannot leave
  it half-open — which would turn every later lookup into a deferral with no pass
  coming.

  `EvaluationContext.deregisterManifest(name)` is the inverse of `registerManifest`
  this needed: unwinding disposes the instance, and this clears everything keyed by
  the name so the same name can be declared again. Without it a second load hit
  `ERR_DUPLICATE_RESOURCE`, which is the right answer for a manifest declaring one
  name twice and the wrong one for the same manifest read again. It clears the
  withheld and created-instance records too — a resource left withheld would be
  skipped by the init loop for the life of the kernel.

  `telo run --watch` and the runner's watch sessions still rebuild a whole kernel
  per edit; wiring them to this is separate.

  Two kinds of edge feed the closure. A reference slot, and a CEL read: a
  compile-eval field is expanded and baked in at create time, so `!cel
"resources.db.dsn"` leaves no reference behind and a reader whose provider was
  rebuilt would have kept serving the previous load's value with nothing reporting
  it. Read edges are captured from the declaration, through the same extraction the
  module graph draws its `data` edges with. Unwinding a resource now also drops its
  published reading, so an expansion that would otherwise find a stale value defers
  until the provider is back — which is what a fresh boot does.

  `produceManifests` writes the kernel's static half as it goes, so every exit
  before installation restores it. Without that, a caller told to restart held a
  kernel whose graph, manifest set and signatures had already moved, and a second
  reconcile diffed the new set against itself and reported no change while the live
  instances were the originals. Reference validation and cycle detection now run
  BEFORE the unwind, since both are pure over manifests plus registry and running
  them after converts a detectable condition into a degraded kernel. Overlapping
  calls are refused rather than interleaved.

- ad690e8: Resolving a sibling by name is now recorded, so a host reconciling a changed
  manifest can tell when it must not narrow.

  A declared `x-telo-ref` slot is the only thing that puts an edge in the manifest,
  and that edge is what orders teardown and what says which resources become
  invalid when one is rebuilt. `ctx.moduleContext.getInstance(name)` has neither:
  nothing says the caller is holding what it got. A reconciler built on the edges
  alone would rebuild such a target and leave the holder pointing at a dead
  instance.

  `getInstance` therefore records the name it resolved while the module is still
  initializing — the window in which a caller can keep what it gets. A resolution
  taken afterwards is not recorded, because it re-resolves on the next dispatch and
  there is nothing to invalidate. That discriminator is the one the method already
  turned on to tell a dependency deferral from a genuine not-found, so it costs
  nothing new.

  `ModuleContext.resolveDeclaredInstance(name)` is the same lookup without the
  recording, for a name that came out of a declared slot already — a `!ref` that
  reached a controller as a raw sentinel rather than being injected. `resolveRef`
  uses it, so a declared reference is never recorded. The polarity is deliberate:
  the method a module author reaches for is the one that records, and only code
  that already knows its edge is declared opts out.

  `EvaluationContext.impactedBy` returns the closure together with the names it
  cannot cover, rather than absorbing them. A closure reaching a by-name resolution
  is not an answer, so those names are reported and the caller escalates naming
  them; expanding the set to "every resource here" would sweep in the module
  document, which is not a resource anything can unwind and re-register, and would
  present a whole-context rebuild as a narrowing.

  The standard library needs no changes. Only `Config.Variables` and
  `Config.Secrets` resolve a store by name, and `config` is deprecated in favour of
  declaring variables and secrets on the application directly; the escalation
  covers them exactly, at the cost of a context-wide rebuild for an app still using
  them.

- ad690e8: `EvaluationContext.unwindResources(names)` tears down some of a context's
  resources and leaves the rest running — reconciliation's half of teardown, and
  the last kernel primitive a reconciler needs before the load path itself is
  split.

  Ordering is the same `teardownOrder` a full teardown uses, restricted to the
  selection, so a consumer still unwinds before what it holds. What makes that true
  of the resources left standing is the selection being closed under holders, which
  is `impactedBy`'s answer: none of the survivors holds anything in the set.

  The context keeps its state — it is neither draining nor torn down — and no child
  context is swept, because a child belonging to an unwound import goes down with
  that import's own inverse exactly as it does at teardown. A name with no live
  instance is skipped rather than reported: a resource that failed to initialize
  has nothing to unwind, and a host asking for it is asking about a declaration.

  `teardownResources` is now this same loop over every resource, plus the child
  sweep and the state transitions, so the two cannot drift about what unwinding one
  resource means.

- ad690e8: `impactClosure` answers the second question the create-time reference edges can
  be asked: if these resources are about to become invalid, who else is holding
  one and therefore becomes invalid too. It is the reverse of the walk teardown
  ordering already does, so both now live in `resource-edges.ts` and read the same
  `Map<consumer, provider names>` without knowing what a resource is.

  A holder has to go with what it holds because it is holding the instance itself:
  Phase-5 injection wrote a live object into its reference slot, and rebuilding the
  target leaves it pointing at an object nothing will call again. So replacing one
  resource restarts everything above it — a cost worth stating rather than a defect
  to fix, since it means editing a connection's declaration restarts what uses it.

  `EvaluationContext.impactedBy(names)` is the per-context form. A cross-module
  reference projects onto the local `Telo.Import`, so a change inside an imported
  library reaches a context as its import being impacted and the library goes down
  with that import's own inverse — which is why this answers for one context rather
  than walking the tree.

  It is exact over the DECLARED edges and only those. A controller that resolves a
  sibling by name instead of through a reference slot — `Config.Variables`,
  `Config.Secrets` and the MCP tool bundle all do — has a real dependency no walk
  of the manifest can see, so a reconciler built on this alone would leave such a
  holder running against a rebuilt target. That gap is named in the function's own
  documentation rather than left to be discovered, and closing it is a change to
  what a module may do rather than to this function.

  `Kernel.reconcile()` is its consumer.

- ad690e8: A resource is now torn down before every resource it holds, across an import
  boundary as well as inside one context.

  The cascade used to tear down every child context before any resource of the
  context that owned it. A child context is an imported library, so an application
  resource holding `!ref Alias.name` unwound _after_ its provider was already gone
  — and an inverse that hands a connection back, closes a subscription or
  deregisters from a provider ran against a resource that no longer existed. Two
  shipped inverses do exactly that: the Postgres journal's wake subscription closes
  a listener on a connection it holds, and the durable resumer's inverse is a
  closure the journal handed it.

  Own resources now unwind first, and the child sweep is a backstop. A child
  context that belongs to a resource is already torn down by that resource's own
  inverse — an import's `init()` returns `child.teardownResources()`, and so does a
  template's — so it unwinds at its owner's position rather than ahead of
  everything. The sweep still runs afterwards, because `teardownResources` is
  idempotent and two shapes reach it unclaimed: a `lifecycle: shared` library,
  which deliberately gives no importer a claim, and an import whose `init()` never
  ran to register one. Both directions come out right for the same reason: a
  library borrowing a parent instance through `resources:` unwinds before that
  instance, because its import initialized after it.

  Within a context the order is now reverse-topological over the reference edges
  captured at `create()` time, with reverse insertion as the tiebreak, rather than
  reverse insertion alone. For an edge that Phase-5 injection resolves the two
  agree, since the init loop defers a resource whose refs are unresolved and so
  cannot insert a consumer before its provider; what the edges add is the same
  guarantee for an edge that never passes through injection, such as a controller
  resolving a sibling by name inside `init()`. A cycle falls back to the tiebreak
  order rather than raising, because teardown must always run to completion.

  `teardownPriority` is unchanged and stays a hard tier, because it states an edge
  nothing captured: a log sink is reached through `ctx.log` rather than a ref slot,
  so no walk of the manifest can find the resources that will log on the way down.
  On a context it now orders the backstop sweep, which is library-against-library.

### Patch Changes

- Updated dependencies [ad690e8]
  - @telorun/analyzer@0.70.0
  - @telorun/templating@0.18.0

## 0.85.0

### Minor Changes

- 8dc6e35: Remove the Telo HTTP registry. Modules resolve over `oci://` and direct `https://` URLs only; the bare `<namespace>/<name>@<version>` ref form and the `registry.telo.run` origin are gone.

  **Breaking.** A manifest whose `imports:` names a bare ref no longer resolves — rewrite it to the module's `oci://` ref. `--registry-url` (run / check / install / upgrade / migrate / module), `--registry` (publish), `TELO_REGISTRY_URL` and `TELO_REGISTRY_TOKEN` are removed, as is `Kernel`'s `registryUrl` option; `defaultTransports` / `defaultTransportRegistry` / `defaultSources` take no argument. `RegistryTransport` becomes `HttpTransport` — it keeps direct `https://` module URLs and the `.telo/manifests/url/…` cache subtree, and enumerates no versions. `RegistrySource`, `parseModuleRef` and `isRegistryRef` are removed from `@telorun/analyzer`, and `withRefVersion` now accepts only `oci://` refs. The `registry/<host>/…` manifest-cache subtree is no longer written or read. `SessionConfig.registryUrl` leaves the runner `/v1` contract, `sessionConfigSchema` loses its `registryUrl` option, and the k8s chart drops `build.teloRegistryUrl` (which also changes every per-app image tag, since the registry URL was a digest input).

### Patch Changes

- Updated dependencies [7ddd502]
- Updated dependencies [8dc6e35]
  - @telorun/analyzer@0.69.0

## 0.84.0

### Minor Changes

- d887374: An inheriting child's own declared fields are published

  A `Telo.Definition` that specializes a concrete kind without `base:` is a pure
  additive extension: its whole config forwards to the parent's controller and the
  parent instance is returned verbatim. So a field the child declared and the
  parent has never heard of was held by the parent controller and published by
  nothing — `resources.<child>.<field>` resolved to nothing, with no diagnostic,
  leaving concrete inheritance able to widen a schema but never to carry new
  meaning.

  The publication path now joins those fields into the reading, beside where it
  already folds a kind's `status:` contract in — not by rebinding the instance's
  `snapshot()`, which is a JS-only trick a second kernel cannot reproduce and which
  would forge the `typeof x.snapshot === "function"` liveness signal other code
  reads. The field names are derived once and stamped onto the definition at
  registration, in the scope that declared the `extends` alias.

  Only fields the ancestor does **not** declare are published. A redeclared
  inherited field is excluded: narrowing its schema says nothing about publication,
  while the parent's `snapshot()` remains the sole authority on what a parent
  instance publishes — its normalizations, its deliberate omissions and its
  redactions. Two values are withheld even for an own field, since neither is a
  reading: a slot declared `x-telo-eval: runtime` (still an unevaluated expression
  when the reading is taken) and one holding a live resource instance. The `base:`
  form is unchanged.

  New error `ERR_RUNTIME_EVAL_WITHOUT_INVOKE`: a kind declaring `x-telo-eval:
runtime` whose resources have no `invoke()` used to fail as `undefined is not an
object (evaluating 'instance.invoke.bind')` — a TypeError raised against the
  kernel's own source, naming neither the kind nor the field. Runtime evaluation
  expands a call's inputs and `run()` / `provide()` take none, so the annotation
  can never take effect; that is now said, with the kind and the annotated path.

  New error `EXTENDS_CLOSED_PARENT_ADDS_FIELD`: a merge-form child forwards its
  whole config as the parent's, so a parent that closes its schema
  (`additionalProperties: false`) cannot accept an added field. That already failed
  at boot, phrased against the parent kind at the instance's line; it is now
  reported by `telo check` at the child's own property, naming the closed ancestor
  and pointing at `base:`.

- c15b198: `x-telo-sensitive` keeps auth material off the debug wire

  Invoke inputs and outputs ride the debug wire on every call under `--inspect` —
  which is every watch session — and nothing scrubbed them. The kernel's substring
  scrubbing has exactly one call site, the resource-Created event's properties;
  log attributes match on exact values; dispatch payloads were not covered at all.

  That was survivable while a credential was a held instance whose material never
  crossed a dispatch boundary. It stops being survivable the moment auth is a
  dispatched `Telo.Invocable`, because the token becomes an invoke **output**.

  A contract property may now be marked `x-telo-sensitive: true`, and the trace
  payload carries that value as `[redacted]` instead of verbatim. `Http.Credential`
  marks its own output, so every implementation — including OAuth's, which was
  already on the wire unmarked — inherits it.

  Declared by the kind that OWNS the contract, read generically: the kernel names
  no kind, and any module opts in, the same shape `x-telo-eval` has. Exempting "an
  `Http.Credential` result" directly would have been kind-knowledge in the kernel,
  and would have stopped at that one kind while the same token surfaces wherever
  else a contract carries it.

  The key is kept and only the value replaced, per the logging spec §14 — a payload
  that silently loses a key reads as a value that was never produced. Where the
  contract cannot be resolved the payload is withheld whole rather than guessed at;
  the dispatch that follows raises that same failure with its own code, so nothing
  is swallowed.

  Completion follows the same split. The annotation vocabulary was offered only
  where the fragment is `KindSchema` — a kind's CONFIGURATION — so the editor
  suggested `x-telo-sensitive` on the one schema the kernel never reads it from and
  withheld it from the two where it is the whole mechanism. It now lives in its own
  `TELO_DATA_SCHEMA_ANNOTATIONS` set, offered for `JsonSchema7`.

  Bounded by the schema, like the default-fill and scalar-normalization walks
  beside it: a contract marking nothing walks nothing at dispatch, and the paths
  are resolved lazily so a contract is still compiled on first dispatch rather than
  at create time.

### Patch Changes

- Updated dependencies [d887374]
- Updated dependencies [c15b198]
  - @telorun/analyzer@0.68.0

## 0.83.0

### Minor Changes

- 46295b2: **Resource inputs on a library** — a `Telo.Library` gains a third input block
  beside `variables:` and `secrets:`, declaring the instances it requires from
  whoever imports it. The importer supplies references at the import's object form
  (`resources: { connection: !ref db }`).

  Instances used to flow up and never down: `exports.resources` hands one to an
  importer, and nothing handed one the other way. Each import declaration also
  builds its own child module context with its own instances, so two libraries
  importing a third get two of everything in it — measured, an application
  importing two libraries that each import one library owning a SQLite connection
  fails with `no such table`, because the writer and the reader are on different
  connections. Any set of libraries that must share a resource therefore had to be
  linearized into a total order with every layer re-exporting the union of
  everything beneath it, which gives away the self-containment a split is for. It
  is a correctness constraint rather than a preference: a journal attests
  exactly-once only when it writes on the same connection as the work it records.

  - **An entry is constrained by KIND, with no `use:`.** The boundary is a
    dependency edge for init order whatever the library does with the instance, so
    the token would carry nothing the edge model reads — and the flattened
    application analysis drops the library doc, so an app-level claim about
    internal call sites is one nothing could check.
  - **An entry synthesizes a kind-only DECLARATION in the library's own scope**, so
    `!ref connection` at a reference slot and `resources.connection.<field>` in CEL
    answer exactly as they do for a locally declared resource. Kind-only is enough
    because it is already what a reference slot gets: the `status:` half types from
    the kind and the flat half stays open.
  - **Borrowed, not owned.** An injected resource's effect frame belongs to the
    scope that declared it, so the child context never tears it down. Its published
    reading is mirrored into the library's own `resources` scope on every
    publication, because a reading is not a snapshot — the owner republishes after
    `run()`, after every `invoke()` and on every `setStatus()`.
  - **Diagnostics**: `RESOURCE_INPUT_KIND_UNRESOLVED` at the library that declared
    the constraint; `RESOURCE_INPUT_MISSING`, `RESOURCE_INPUT_UNKNOWN`,
    `RESOURCE_INPUT_UNRESOLVED` and `RESOURCE_INPUT_KIND_MISMATCH` at the import
    that supplied (or failed to supply) it. Kind acceptance is the same transitive
    rule an ordinary reference slot applies, shared rather than re-derived.
  - **Two declaration-derived checks move to the injection site**, where the real
    declaration is: a projection through an injected input reports nothing at the
    library (a new `injected` projection-failure reason), and
    `OBSERVED_STATE_NEVER_RUN` treats an injected name as reachable, since a
    library cannot answer whether its consumer starts what it was handed.
  - **Init order** falls out of the existing graph: a `Telo.Import` gains a
    dependency edge per injected target — to a local resource, or to the import
    that exports a cross-module one, which is the projection
    `localDependencyNames` already makes at runtime. A cycle among those is
    reported as a cycle; one closing through an imported instance still surfaces
    as an init-loop failure, since nothing connects a forwarded export back to its
    owning import. An import whose target is not yet initialized defers with
    `ERR_LOCAL_REF_PENDING` before doing any load work, and binding a borrowed
    instance is an EFFECT on the create frame — it registers a publication mirror
    on the owner, and an import whose `init()` fails is discarded and re-created,
    so an unregistered mirror would be appended again on every pass.
  - **An input name listed in `exports.resources` is `RESOURCE_INPUT_EXPORTED`.**
    An input is borrowed, so exporting it would forward the kind-only stand-in into
    the consumer's flattened set as a resource the library declares — a phantom
    with nothing behind it but a kind constraint.

  New syntax on a module document, so a module using it must declare
  `requires: telo: ">=…"`. Guide: `docs/extend/library-resource-inputs.md`.

- 46295b2: **Library singletons** — `lifecycle:` on a `Telo.Library` decides how many times
  it is instantiated in one application. `isolated` (the default) is today's
  behaviour: one child scope per import declaration. `shared` makes the library a
  singleton every import resolves to, at any depth.

  The field was declared on `Telo.Application` and read by nothing. It is the
  other half of the problem `resources:` solves: that block hands ONE instance down
  to several libraries, and this one lets several libraries reach ONE library that
  owns an instance — without linearizing them into a chain that re-exports the
  union of everything beneath it.

  - **The root owns it; every import borrows it** — the same rule an injected
    resource follows. The child scope is spawned under the ROOT rather than under
    whichever import reached it first, because otherwise tearing that importer down
    would close a library two others still hold, and which importer that is depends
    on init order.
  - **Torn down after every other root child.** `teardownPriority` is now a
    property of a CONTEXT as well as of a resource instance, and the child cascade
    sorts by it: a singleton registered during a nested import's init would
    otherwise be reverse-registration-ordered ahead of the library that borrowed
    it, so a borrower's inverse could run against a library already gone.
  - **Initialization is memoized on the ENTRY, not on an import.** The import that
    REGISTERS a singleton is not necessarily the one whose `init()` runs first — a
    root import registers it during the create sub-phase, while a nested import
    inside another library borrows it during that library's init — so the builder
    travels with the registry entry and whoever gets there first runs it.
  - **Every import of a singleton must agree**: different variables, secrets or
    resource instances names both aliases and the key that differs, never a
    secret's value. Reported at BOTH ends — `SHARED_LIBRARY_CONFLICT` at
    `telo check` wherever it is decidable there, `ERR_SHARED_LIBRARY_CONFLICT` at
    boot, which holds resolved values and live instances and is authoritative. The
    static half compares only what it can: a value holding a `!cel` is skipped
    (two expressions may evaluate equal, and identical text in two modules may
    not), and a reference is compared only between imports declared in the same
    module, since a bare name means the same instance only in one scope. It groups
    on the target's RESOLVED SOURCE — the identity the kernel keys its registry on
    — because `resolvedModuleName` would collapse two versions of one module.
    Resolving a conflict by init order would make the winner whichever import was
    created first, silently, which is the failure this feature removes rather than
    relocates.
  - **A per-import `logging:` / `runtime:` override is refused** —
    `SHARED_LIBRARY_OVERRIDE` statically, `ERR_SHARED_LIBRARY_OVERRIDE` at runtime.
    Both scope a subtree that is no longer one import's subtree. A singleton's
    logging scope is the library's own module name for the same reason.
  - **A second import costs nothing**: the registry is keyed on the resolved module
    URL and holds only shared libraries, so the hit IS the answer to "is this
    shared" — no fetch, no parse, no analysis pass.

  Default `isolated` rather than `shared` — the opposite of the Application
  field's — because flipping it would silently collapse every existing app's
  resource graph and turn per-import `variables:` into a conflict. New syntax on a
  module document, so a module using it must declare `requires: telo: ">=…"`.

- 46295b2: **A template body is a declaration of its own kind.** CEL inside a
  `Telo.Definition`'s `resources:` entry is now resolved through the NESTED kind's
  own annotations — its `x-telo-context` regions, its step body, its error branches
  — with `self` merged in from the enclosing definition's `schema:`.

  It was resolved in the ENCLOSING definition's scope against one fixed permissive
  context (`self`, plus open `request` / `result` / `steps` / `error`). So `inputs`
  and `item` were undefined wherever the nested kind declares them — a step's
  `inputs.bindings` reading the call's own arguments failed as `'inputs' is not
defined`, and an iteration's `item` the same way — while `error` was offered
  everywhere regardless of whether a `catch:` was in scope. That is why no standard
  library template has a body of more than one dispatch.

  - **The kernel stops keying deferral on a name list.** A node survives `init()`
    unexpanded when the nested kind marks its path `x-telo-eval: runtime` or covers
    it with a CEL-bearing region, read through the containment matcher both halves
    already share. The old list — `request`, `result`, `steps`, `error` — had to be
    extended for every name any kind ever binds, and `inputs` and `item` were
    simply absent from it. A deferred node naming only `self` is still resolved at
    `init()`: `self` is fixed for the life of the instance.
  - **`self` is bound into the template's child context**, as the published-reading
    view, so a node the nested kind evaluates later can read the enclosing
    resource's configuration beside the call-time names that kind binds. This
    removes the restriction that one expression may not mix `self` with a
    call-time name.
  - **`invoke:` / `run:` / `provide:` / `mount:` accept a `!ref`** naming a sibling
    `resources:` entry — the spelling every other reference uses — and a `!ref`
    naming no entry is `TEMPLATE_DISPATCH_UNKNOWN`, with the nearest sibling as a
    fix. A `Telo.Definition` is in both reference-skip sets and these slots carry no
    `x-telo-ref`, so nothing would otherwise resolve them: introducing the tag at a
    slot no reference pass reaches would be worse than the string form it replaces,
    since `!ref` is the one spelling that advertises static resolution. Decidable
    only when every sibling name is literal — a template routinely names entries
    with CEL, and an expression could expand to the referenced name.
  - **A nested body's root-anchored bindings resolve against the BODY.** Its
    context scopes were rebased under `resources[i]` but every annotation inside
    them that anchors at a root — `x-telo-context-element-from`,
    `-collection-from`, `-from-root`, `x-telo-bindings-from` — was still resolved
    against the enclosing `Telo.Definition`. So an iteration's `collection:` was
    looked up on a document that has no such field, `item` typed open, and a typo
    below it went unreported: the one place a nested declaration did not answer as
    the same declaration written at the top level. `self` is substituted before the
    annotations run, being the single binding that genuinely belongs to the
    enclosing definition.
  - **`x-telo-context-from` navigating a dynamic node types OPEN, not empty.** A
    route whose `request.schema.body` is `!cel "self.model.schema"` declares a body
    whose shape is only known once the template is instantiated; resolving it to
    nothing reported `request.body` as undefined, blaming the reader for the
    writer's dynamism.
  - **`getManifestItem` resolves a scope with concrete indices.** It built a regex
    from the scope string, in which `resources[4]` is a character class — so every
    nested scope silently resolved to the whole document instead of the array item,
    and every `x-telo-context-from` beneath one navigated from the wrong root.
  - **`precompileDoc` carries `refs` through.** It rebuilds every tagged
    sentinel's compiled value by hand and dropped the AST-derived root identifiers
    the engine had just computed — so `refs` was absent for every `!cel` in every
    manifest, and a consumer asking what an expression READS had nothing but the
    source text to scan. (`!sql` dropped them one level down, for the same reason.)
    That is what a template body's deferral decision needs, and scanning text
    cannot tell an identifier from a word inside a string literal.
  - **`collectResourceRefs` stops at anything it has already seen.** A re-created
    resource is rebuilt from the manifest as registered, but Phase-5 injection
    mutated that object in place on the previous pass — so a reference slot can
    already hold a live instance, whose object graph is cyclic, and the walk
    overflowed the stack instead of reporting the init failure that caused the
    re-create.

### Patch Changes

- Updated dependencies [7d49da2]
- Updated dependencies [46295b2]
- Updated dependencies [46295b2]
- Updated dependencies [46295b2]
  - @telorun/analyzer@0.67.0
  - @telorun/templating@0.18.0

## 0.82.1

### Patch Changes

- b9c0dbe: Doc and comment updates for the Telo Editor -> Telo Studio rename. Prose only —
  no behaviour, no API surface, and no shipped code path changes in any of these
  packages.
- Updated dependencies [cbc2a4d]
- Updated dependencies [68aa6dc]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
- Updated dependencies [b9c0dbe]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
  - @telorun/analyzer@0.66.0
  - @telorun/templating@0.17.0

## 0.82.0

### Minor Changes

- ffe8ca5: One schema-error renderer, and a failing union now reports the branch you meant.

  A schema failure used to be rendered three ways — the analyzer's keyword prose,
  the kernel's raw `instancePath + message` join, and observed state's own inline
  variant — so fixing what `telo check` told you led to a different sentence
  describing the same failure at runtime. The analyzer's implementation is now the
  only one; the kernel's copy and the observed-state variant call it.

  Neither renderer handled `anyOf` / `oneOf`. Both joined the entire AJV error
  array, so a failing union emitted every branch's complaints concatenated with
  nothing saying which branch was meant — already live for `Fs.FileWrite`'s
  `content`, and about to become an authoring surface for any vocabulary
  discriminated by which key is present.

  Union reduction selects the branch the value plainly is: branches complaining at
  the union's own node (a missing discriminating key, a forbidden key, a wrong
  type) are not plausible readings, and among the rest the one that agreed
  furthest into the value wins. It narrows the error SET rather than the sentence,
  so a union failure is one diagnostic on one line instead of one per branch on
  different lines, and it is recursive — an inner union inside the selected branch
  is reduced in turn, which is what a self-recursive shape needs, since every
  level of one carries the identical `schemaPath` and only `instancePath` tells
  them apart.

  When no branch is a plausible reading it says so and names the alternatives by
  their discriminating keys, rather than presenting one branch's complaints as
  though it were the intended one:

  ```
  /content matches no alternative — expected one with 'text', or one with 'table'
  ```

  A branch participates by declaring its discriminating key as `required` — that
  is what selection reads, off the errors alone rather than off the schema, which
  is what lets it work across a `$ref` into another registered schema. A union
  whose branches declare no such key still gets the alternatives listing, never a
  wrong guess.

  This is not fixable inside AJV: a union must attempt every branch, and
  `discriminator: true` works only against an explicit OpenAPI-style discriminator
  property, which would mean changing what every module's authors write.

  No manifest surface changes.

- ffe8ca5: A kind whose `schema:` references a named shape is now actually checked.

  Referencing a shape declared elsewhere — `$ref: "telo://Self/<Type>"` at a slot
  inside a kind's own `schema:` — went blind in both halves, in opposite ways that
  hid each other:

  - The analyzer validated resource configuration on an AJV instance where named
    shapes were never registered, so the schema failed to compile and the failure
    was swallowed. `telo check` reported no issues for a resource that was
    arbitrarily wrong, and the kernel — whose validator does resolve the reference
    — rejected it at boot. Configuration is now validated through the definition
    registry, the same instance the compile check already reports through, so
    there is one answer instead of two.
  - Every walk that places a stand-in for a CEL expression stopped at the
    reference. A described value read as undescribed, so each expression under it
    was handed the typeless `""` / `null` placeholder and then reported as a
    violation of the very shape describing it — a valid document could not be
    written at all.
  - A `$ref` inside the referenced shape resolved against the REFERRING document.
    A shape declares its own vocabulary that way (`anyOf: [{$ref: "#/$defs/Text"},
…]`), and resolving those against the referrer finds nothing, leaves every
    branch reading as unconstrained, and collapses the union to nothing. The base
    now travels with the schema: `resolveRefIn` reports the root a resolved
    schema's own references resolve against, and both walkers carry it.

  Also fixed in union reduction: a branch written as a `$ref` is reported by AJV
  under the TARGET's schemaPath, so nothing in such an error points back at the
  union that dispatched to it. Branch attribution now falls back to the value node
  each complaint is about, which is what reaches a large vocabulary — a branch per
  `$defs` entry is exactly how one is written, so the biggest unions were the ones
  staying unreduced.

  Every site that validates configuration now runs on the registry: a top-level
  resource, an inline declaration nested in a step's `invoke:` (which CLAUDE.md
  mandates for a single-use resource, so it is the common shape rather than the
  exception), and a step's arguments against the invoked kind's declared contract.
  The inline validator takes its validator as a REQUIRED parameter rather than
  defaulting to one, because a default is a second validator answering the same
  question and an omission would stop checking silently.

  `resolveRef` and `selectUnionBranch` take an optional resolver for a named
  shape; `stripCompiledValues` takes one too. `substituteCelFields` now takes an
  options object instead of six positionals — the resolver was the last of them,
  so reaching it meant counting `undefined`s, and a caller that stopped one short
  got the old blind behaviour with no signal. Two of them had.

  Union reduction also indexes its occurrences by value path rather than scanning
  every union per error. Reducing a 16-deep nested failure goes from 0.41 ms to
  0.066 ms, and stops growing quadratically with depth — it runs on the editor's
  per-keystroke path. And where AJV inlines several `$ref` branches under one
  identical `schemaPath`, the alternatives are now listed one per missing key
  rather than joined into a single phrase that read as one alternative demanding
  all of them.

- 6dd29e6: `init()` and `run()` now RETURN what undoes them, and `teardown()` is removed.

  An effect is a forward action paired with its inverse. `ctx.effect(reason, body)`
  returns a lazy chain, `.effect(...)` extends it — threading each step's result
  into the next body, which is how an inverse gets the handle it has to close — and
  a controller hands the chain back for the kernel to execute:

  ```ts
  init(ctx) {
    return ctx.effect("pool", async () => {
      const pool = await openPool(url);
      return { result: pool, inverse: () => pool.end() };
    });
  }
  ```

  The signature is the point. An optional `teardown()` is one an author can forget,
  and so was an opt-in `ctx.effect` beside it; returning the chain asks "what undoes
  this" at the one place every controller already writes. A subclass extends its
  parent's chain (`super.init(ctx).effect(…)`) and unwinds in reverse construction
  order automatically.

  The chain is lazy — nothing runs until the kernel executes it, so sequencing and
  recovery are the kernel's — and deliberately not a thenable, since an `async`
  function would unwrap it and hand the kernel a result instead of a chain. Execute
  one in place with `.perform()` for an allocation whose lifetime is an _operation_
  rather than the resource (a hold taken per durable run inside `invoke()`); it
  returns an idempotent, unordered `dispose()`.

  Inverses live on frames — one per `create()`, `init()`, `run()` — and unwind
  last-in-first-out. A failed `init()` unwinds and the instance is DISCARDED, so the
  multi-pass loop's retry constructs a fresh one; a controller no longer needs
  resumability bookkeeping to survive a second `init()` call. A deferral
  (`ERR_LOCAL_REF_PENDING` / `ERR_CROSS_MODULE_REF_PENDING`) is not a failure and
  keeps the instance. An inverse that refuses during recovery withholds the
  resource; one that refuses at teardown aggregates into
  `ERR_EFFECT_RECOVERY_FAILED` and the cascade continues.

  `inverse` is optional: a step that allocated nothing returns its result alone,
  since a chain also sequences lifecycle work and a required no-op closure would
  read the same as a forgotten undo.

  `acquireHold` keeps its signature and now registers nothing — which frame owns a
  hold is the caller's fact, so it returns the raw inverse to place in a chain
  (`inverse: ctx.acquireHold()`), and a per-operation hold taken inside `invoke()`
  is performed and disposed when that operation ends. The detached-task drain is no
  longer folded into `instance.teardown` — it waits for in-flight work rather than
  undoing anything, so the cascade calls it after the frames unwind.

  A module whose controllers return chains must declare `requires: telo: ">=0.82.0"`:
  an older kernel calls `init()`, discards the chain, and allocates nothing.

  A scope that has fully unwound is closed: an effect registered after teardown is
  refused (`ERR_EFFECT_SCOPE_CLOSED`) before its body runs, rather than recording an
  inverse nothing will ever execute.

  `@telorun/ide-support` carries only the capability hover text for `Telo.Service`,
  which described the retired `teardown()`.

  Normative contract: `kernel/specs/revertible-effects.md`. No manifest surface
  changes.

### Patch Changes

- Updated dependencies [ffe8ca5]
- Updated dependencies [ffe8ca5]
  - @telorun/analyzer@0.65.0
  - @telorun/templating@0.16.0

## 0.81.0

### Minor Changes

- 9f1d446: Key the npm controller install root per runner, so two runners over one workspace no longer corrupt each other's tree.

  The root's `package.json` records `@telorun/sdk` as a `file:` dependency pointing at the running CLI's own copy, and npm rewrites that relative to the root — in `package.json`, in `package-lock.json`, and as the target of the symlink it materializes. Since the cache moved to the workspace root, a second runner read paths true only for the first: a host and a container bind-mounting the same checkout alternately broke each other's installs with `EMISSINGTARGET`, taking down every resource behind an npm-delivered controller.

  Roots now live at `.telo/npm/<hash>/`, keyed by that relative path plus the host `os`/`arch`/`libc` — the string npm will write, so a root is shared exactly when everything recorded in it means the same thing on both sides. A different CLI installation, a workspace mounted at another depth, or another architecture or libc each get their own tree; a workspace copied to another directory at the same depth (`WORKDIR /build` … `COPY --from=build /build /srv`) keeps one, so an image still finds the tree `telo install` warmed for it. The key names the runner rather than the app, so every manifest in a workspace shares one root as before. Each root carries a `.telo-install-root.json` marker naming the key's inputs.

  Existing roots are not migrated: the first run after upgrading installs into a fresh directory, and the old flat `.telo/npm/` contents can be deleted.

## 0.80.0

### Minor Changes

- b66a3bb: Anchor the `.telo` cache at `telo-workspace.yaml`, so one repo has one cache.

  Every entry manifest used to get its own `.telo` beside it — 123 directories and
  1.6 GB in this repo, overwhelmingly duplicated npm install trees, plus a
  controller-bundle rebuild once per test because the test runner loads each test as
  a child kernel that resolved its own root. Precedence is now `TELO_CACHE_DIR` >
  the directory holding the marker > `<entry-dir>/.telo`, and only the marker's
  LOCATION is read, never its `modules:` list. With no marker anywhere above an
  entry the behaviour is exactly what it was, so the file enables the shared cache
  rather than gating one.

  The layout gains `analysis/` and `validators/` beside `manifests/` rather than
  inside it — neither is a cached manifest — and the analysis stamp becomes one file
  per entry. A single stamp file was per-app only because each app had its own
  cache; shared, every app would overwrite the last, which is a permanent 100% miss
  that reports nothing and only makes boots slower.

  **Upgrading:** a warm cache goes cold. That costs only CPU for validators, bundles
  and the npm tree, but manifests cost network, so both halves of a module are read
  from the old `<entry-dir>/.telo/` on a miss — the manifest itself and the layers
  that extract beside it — and a module already installed there boots offline
  without a fetch. The npm tree cannot be covered that way, since a `node_modules`
  tree is used whole or not at all: an offline upgrade of a module delivered through
  npm needs one `telo install` against the new root. Baked images are unaffected —
  `TELO_CACHE_DIR` still outranks the marker.

  Both cargo loaders now build controller crates under `<cache>/cargo/<backend>/`,
  keyed by SDK backend, so alternating between the Node kernel, `telo-rs` and a
  plain `cargo build --workspace` no longer rebuilds the crate and its dependency
  tree each time.

### Patch Changes

- Updated dependencies [839fb45]
  - @telorun/analyzer@0.64.0
  - @telorun/templating@0.16.0

## 0.79.0

### Minor Changes

- b5dc9d5: Controller progress now reports the wait itself instead of guessing around it.

  A new `ControllerWorkStarted` event is emitted by the sub-loader that is about to install, compile or fetch — past every cache check and re-check, at the point the package manager, `cargo`, esbuild or a layer transfer actually runs. It is the only in-progress signal, and a warm start enters no such branch, so nothing is emitted and nothing has to be taken back. `ControllerLoading` now carries the resolve `source`, and `ControllerLoaded`'s `durationMs` measures from the first work branch entered (falling back to the import call), so a 40-second install is no longer reported as `(npm-install, 12ms)`. `ControllerLoader.resolve()` emits work and candidate-fallthrough events; `load()` is now that resolve plus the import half.

  The CLI's `⬇` line is opened by the work event and closed in place by `Loaded`/`Failed`, so it is on screen for the whole of a real wait and never printed at all for a `cache`/`local` hit — replacing the speculative line that was printed and then erased.

- 7463386: Declarative SQL schema support.

  - **SDK**: the duration grammar gains a day unit (`30d`), so a grace window can be
    written as one, and its error message lists it. Grace windows are measured in days and every other duration in
    the runtime already goes through this one parser.
  - **Kernel**: member access on a resource instance reads its **published state**.
    A ref slot holds the live instance after Phase-5 injection, which CEL cannot
    read a member off at all, so a template body could not read a scalar off a
    resource it references. `self.<ref>.<field>` now answers exactly as
    `resources.<name>.<field>` does — the same fact, the same reading. A whole-value
    `${{ self.connection }}` is unchanged: that form is navigated directly and still
    yields the instance itself.
  - **Analyzer**: `x-telo-schema-map` / `x-telo-schema-projection` let a kind whose
    configuration is a collection of typed entries declare what that collection
    means as a JSON Schema object, and `x-telo-schema-projection-from` lets a
    consumer type a slot from the declaration it references. Generic over typed-field
    declarations — nothing in them says SQL, column or table. `SCHEMA_PROJECTION_INVALID`,
    `SCHEMA_MAP_INCOMPLETE` and `SCHEMA_PROJECTION_FROM_UNRESOLVED` report a projection
    that would silently type nothing — on the declaring side and the consuming side
    alike, since the consuming side is where the typing is actually wanted.

- 321f153: Durable execution: the replay seam, the normative contract, and the step engine's journaling.

  `@telorun/sdk` gains `DurableRunHandle` — `step(path, target, inputs, execute)`, `decide(path, kind, compute)`, `park`, and the `writesInside(zone)` question — plus `stepPath` and the collapse rule. The handle rides `InvokeContext.durable`, which the kernel carries and never calls: it is a pure conduit, so a backend is an ordinary module and this member deliberately does not cross the ABI.

  `step` mediates execution rather than merely recording it. Lookup-plus-record is a leaky decomposition — two halves of one operation, split so the CALLER performs the effect in between — which silently fixes the step engine and the resource graph in one process. Where an effect executes is a real architectural axis, so `step` takes a declaration-site target identity even though the local backend resolves it in process.

  The step engine now journals its DECISIONS, not only its outcomes: resolved inputs, predicates, loop conditions, switch keys and pure value steps. A run's replay-closed state is its journal, which is what makes replay a pure function of `(journal, manifest)` — recording only outcomes would leave every decision re-derived in a fresh process from a scope carrying live readings.

  The analyzer gains `validate-durable-regions`: `DURABLE_DETACH_FORBIDDEN`, `DURABLE_NONDETERMINISM` (keyed on `idempotent`, where it states something true) and `DURABLE_UNJOURNALABLE_RESULT`. All are consumers of the one containment walk, parameterized over a zone attribute, so no kind is named in analyzer code.

  Normative contract: `kernel/specs/durable-execution.md`.

- b5dc9d5: Durable step targets can now cross a process boundary. `encodeDurableTarget` / `decodeDurableTarget` fix the wire form of a step's declaration-site identity — JSON with a canonical key order and a version, so two runtimes producing the same identity produce the same bytes and a reader receiving an unknown version refuses it rather than reading the fields it recognises. An identity too incomplete to resolve elsewhere is refused at the SENDER, where the manifest that produced it is still in reach.

  For that to be worth anything the identity has to be derived, and a step's `invoke:` slot is not a Phase-5 injection site — it resolves at dispatch — so a step target arrives carrying no stamp of its own. The kernel now stamps the declaration site at `create()`, its single instance-production site and the one point where an instance and the context that DECLARED it are both in hand (at injection the context is the consumer's), and the step leaf recovers it by resolving the reference the same way the dispatch does.

  A `with:`-scoped target is refused rather than encoded: `DurableTarget.scoped` records that a name resolved inside a scope, which the step engine knows because the resolution is what answered it, separately from the tuple identifying which scope RUN, which needs a step path a scope handle is built without. Without that flag such a target is indistinguishable from a module-level one and would ship — and resolve, at the far end, to a different resource that merely shares the name.

  `DurableRunHandle.noteCollapsed` is replaced by `noteZoneMode`, which reports every atomic or idempotent region and how it resolved — `collapsed` or `perStep` — rather than only the collapsed ones. `perStep` is the exactly-once regime and is reached by a runtime attestation, so the affirmative answer is the one an operator most needs.

- b5dc9d5: `telo install` now resolves sibling module libraries, so a bundled controller that
  imports another module's `exports.code:` entry point (`@telorun/ai`,
  `@telorun/cache`, …) installs instead of failing with "Cannot find package". The
  join `kernel.load()` performs is exported as `buildSiblingLibraries` and computed
  by the install warm pass, which already holds all three inputs.
- 7463386: A DECLARATION-derived contract (`x-telo-schema-projection-from`) is now resolved
  at dispatch as well as at `telo check`. It was static-only, which is a contract
  with a hole exactly where a value is COMPUTED rather than written: a misspelled
  column written as a literal was rejected, and the identical key arriving from a
  CEL expression reached the database — which for a repository kind means arbitrary
  caller text in a SQL identifier position.

  `ProjectionScope` becomes a resolver over the raw slot value rather than a list of
  manifests, because the two hosts see different things there: the analyzer sees the
  `{kind, name, alias?}` reference, while the kernel binds contracts after Phase-5
  injection has replaced it with the live instance. That also makes reference
  resolution alias-aware, so an unambiguous `!ref Alias.users` is no longer refused
  as ambiguous merely because two libraries each export a `users`.

  `x-telo-schema-projection` is read from `schema:` as well as from the kind
  document and reported when it is found there — ignoring a misplaced annotation
  moved the failure onto the consumer's slot and blamed the wrong author.

  A ref slot inside a kind's `schema:` is typed as the published reading it yields,
  so `self.<ref>.status.<field>` is checked instead of being read off the annotation
  node. The runtime view is memoized against a publication counter rather than
  rebuilt on every dispatch.

  A resource rule that throws or exhausts its budget is anchored on the declaring
  definition, and is a warning rather than an error when that definition belongs to
  a published dependency — an error there blocked `telo check` on a line the
  consumer could not change.

  A projection that cannot resolve at dispatch now raises
  `ERR_SCHEMA_PROJECTION_UNRESOLVED` instead of leaving the slot open — the
  analyzer's report is entry-module-scoped, so a dependency's consumer slot was
  unreported at both ends. Rule-declaration validation reads the same merged schema
  the evaluation reads, so a rule declared on an abstract resolves its `in:` pointer
  against the fields a child declares.

  `telo publish` reads the npm controller candidates it may push from the PURL
  parser it already uses, and the self-pin rewrite is anchored on the `controllers:`
  scalars, so a PURL mentioned in a description is no longer a rewrite target. Its
  package directory comes from the candidate's `local_path` rather than an assumed
  layout, an unreachable npm registry is no longer read as "not published", and a
  malformed `package.json` fails instead of silently skipping the pin stamp.

- 9ac2b8a: The step grammar becomes shared vocabulary, and its execution moves to the SDK.

  `$ref: "telo://manifest#/$defs/Step"` on an array's items declares a step body —
  `invoke` / `value` / `if` / `while` / `switch` / `try` / `throw`, the
  `steps.<name>.result` accumulator and the `error` variable inside a `catch:`. Any
  kind can carry one now; a composite kind that wraps a region of work no longer
  needs a `!ref` to an executable and a second document to hold it. The grammar was
  declared four times inside `modules/run/telo.yaml`, and `$defs` are local to the
  schema that declares them, so four kinds in one module could not share one.

  `StepEngine` moves from `modules/run` to `@telorun/sdk` beside the
  `executeInvokeStep` leaf it already delegated to, against a structural context
  (`StepEngineContext`) so it depends on neither the kernel nor `run`. The SDK is
  the one name the bundle loader symlinks onto the kernel's own copy, so the engine
  is one version per process and reachable from a controller bundle and the
  kernel's boot runner alike.

  Two consequences for a kind author. `while/do` is admitted in every step body —
  a fragment cannot be narrowed by its consumer, and the copies that dropped it did
  so editorially rather than for soundness. And `x-telo-step-context` is now the
  legacy spelling: it is read forever (published artifacts carry it, and no
  migration entry can synthesize a `$ref`) but a new step body is declared by
  pointing at the fragment, which the derived `x-telo-fragment: Step` stamp makes
  recognizable with no marker to remember.

  A forward-declared `requires.telo` lower bound is now its own verification state.
  Adopting new syntax means declaring the release that will carry it, so on that
  commit the edge names a version npm does not have — and spawning
  `npx @telorun/cli@<unpublished>` there produced an `ETARGET` wrapped in install
  noise, reported as "could not run", indistinguishable from being offline. The
  registry is now asked before any edge runs, such an edge is never spawned, and it
  is reported as `pending` alongside the latest published version (which is what
  makes a typo'd bound visible). Informational in `telo release check`, fatal in
  `telo publish`, where npm has already published and the floor must exist.

- 321f153: Zone attributes: a body slot that establishes an execution zone can now declare what the region guarantees about everything inside it.

  `x-telo-provides-zone` gains an object form carrying its correlation key as `key` beside the attributes — `atomic`, `idempotent`, `noSuspend`, `replayed`. The vocabulary is CLOSED and ships as data (`sdk/zone-attributes/*.json`), so both kernels read one vocabulary rather than one written in TypeScript; each attribute's value is the author's REASON, which whatever enforces it quotes verbatim, and `requires:` on an entry compiles to JSON Schema's `dependentRequired` so `atomic ⇒ noSuspend` lives in the data rather than in a validator.

  The analyzer gains a downward **containment walk** (`findZoneRegions`), parameterized over the attribute that opens a region rather than over any kind, plus `ZONE_ATTRIBUTE_UNKNOWN` and `ZONE_ATTRIBUTE_INCOMPLETE`. The kernel gains `ctx.zoneAttributes()`, which resolves the attributes off the declaring kind's schema — never off the `ZoneEntry`, which stays three identities so it remains ABI-serializable — and returns them without branching on any name.

### Patch Changes

- 321f153: Durable-execution correctness fixes found in review.

  **A live value is now actually refused.** `assertJournalable` used `JSON.stringify`, which SUCCEEDS on a stream and returns `{}` — so the case the contract names first was recorded as an empty object and replayed as one. Detection is now structural, through the value-type vocabulary's own binding table, and lives in `@telorun/sdk` because it is a property of the contract rather than of one journal. The static half is only a warning precisely because "the runtime is the gate"; the gate was open.

  **`DURABLE_NONDETERMINISM` reads parsed call sites** (`auditCalls`) instead of a regex over CEL source. A regex fires on a name inside a string literal and on an unrelated receiver method, and re-derives what the registry's `deterministic` flag already answers — the text-matching this repo retired elsewhere.

  **`ctx.zoneAttributes` resolves along `extends`** so a child inheriting a zone-providing slot reports what that slot declares, and no longer memoizes an unresolved kind (which would make a transient miss permanent).

  **A step with no name is refused** rather than defaulting to an empty path segment, where two such steps would share one journal key and the second would be handed the first's result. The shared `Step` schema requires `name`, so a manifest cannot reach this; a caller assembling steps in code can.

  Also: the CEL walk now stops at a nested `{ kind }` declaration rather than reporting that resource's expressions against its enclosing one, and the unused `zoneAttributesSchema()` is removed — the property it was meant to guarantee (the `atomic ⇒ noSuspend` rule living in the data) is already true, since the validator reads `requires:` off the entry.

- Updated dependencies [7463386]
- Updated dependencies [321f153]
- Updated dependencies [321f153]
- Updated dependencies [18a5d61]
- Updated dependencies [7463386]
- Updated dependencies [c7fdbd9]
- Updated dependencies [7463386]
- Updated dependencies [321f153]
- Updated dependencies [9ac2b8a]
- Updated dependencies [321f153]
  - @telorun/analyzer@0.63.0
  - @telorun/templating@0.16.0

## 0.78.0

### Minor Changes

- afb2b05: Publish the manifest the payload builder produced.

  The `layers:` index was injected into `telo.yaml` during the push, after the
  builder had already returned the manifest — so for every module shipping a
  payload layer, the text a dependent hashed to derive its import pin was a
  document no registry holds. 18 standard-library modules carried a pin that
  could not resolve, and their consumers failed at load with an integrity error
  naming a republish that never happened.

  `ModulePayloadBuilder` now writes the index, so `publishedManifest()` returns
  the shipping bytes. That requires layer framing to be a pure function of the
  files it covers: `makeTarGz` pins every tar header field that is not the name
  or the contents, which also makes artifacts reproducible. The index itself
  comes from the transport (`Transport.layerIndex`), which owns that framing, and
  publish now verifies each pushed blob against what the manifest already claims
  rather than rewriting it.

  Modules shipping a payload must republish — the wrong pins are in artifacts
  that cannot be edited.

### Patch Changes

- Updated dependencies [afb2b05]
  - @telorun/analyzer@0.62.1

## 0.77.0

### Minor Changes

- 987decd: A slot that holds author-written JSON Schema now says so, instead of being
  declared `type: object` and nothing more. `telo://manifest#/$defs/JsonSchema7`
  (plain data — an `inputType:`, a `status:` block, an API route's
  `request.schema`) and `#/$defs/KindSchema` (a kind's own `schema:`, where the
  `x-telo-*` vocabulary belongs) join the shared fragment set, and the built-in
  `Telo.Definition` / `Telo.Abstract` / `Telo.JsonSchema` slots point at them.

  The gain is that every surface reading a kind schema now knows what lives there:
  completion offers the keyword set from the first key down and recurses into a
  property's own schema, hover has titles and descriptions to show, and a `status:`
  block is checked as a schema at `telo check` — anchored on the offending
  keyword's line — rather than at dispatch. Which vocabulary a slot admits is the
  fragment NAME, read off the derived `x-telo-fragment` stamp: the annotations are
  offered inside a kind's schema and withheld inside a data schema, where they
  would configure a slot that does not exist.

  Wired at the built-in slots only — `Telo.Definition` / `Telo.Abstract`'s
  `schema:` and `status:`, and `Telo.JsonSchema.schema`. A module's own
  schema-valued slots still declare `type: object`: `inputType:` / `outputType:`
  are `x-telo-ref` slots accepting four forms and need an `anyOf` branch rather
  than a replacement, and a slot reached through `x-telo-schema-from` is
  transplanted into the consumer's schema, where a document-local pointer resolves
  against a root that has no such entry.

  These two are the first RECURSIVE fragments, so they are not expanded in place
  like the others — a shape containing itself has no expanded form. A reference is
  rewritten to the document-local `#/$defs/telo:<Name>` pointer with one copy
  hoisted to the root of the schema a validator compiles, which is the only
  reference form the editor's resolver accepts and the one AJV resolves natively.
  The key is reserved rather than plain, so a kind declaring its own
  `$defs: { KindSchema: … }` cannot silently become what every slot pointing at the
  fragment validates against; for the same reason `mergeTypeSchemas` now merges
  `$defs` key-wise like `properties`, since an `extends` child declaring any would
  otherwise erase the parent's hoisted entry. Siblings written beside the `$ref`
  reach the human surfaces but not AJV, which draft-07 makes exclusive; a slot may
  add a title, not narrow the shape.

  Landing the check surfaced an abort that predates it: AJV's `addSchema`
  meta-validates and THROWS, and the throw escaped the whole analyze pass, so one
  author schema carrying `minimum: "3"` ended the run with AJV's unanchored text
  and took every other diagnostic in the file with it. A schema AJV refuses is now
  left unregistered — a `$ref` lookup entry that could not have resolved anyway —
  and reported by the anchored checks that run afterwards.

  The fragment body stays open (`additionalProperties: true`) and carries no
  literal `x-telo-*` property names. Both are load-bearing rather than incidental:
  closing it would reject the next annotation a module invents, and a `properties`
  map holding a key spelled `x-telo-ref` reads to the annotation walkers as an
  annotated node, inventing diagnostics about a slot nobody wrote. The vocabulary
  completion offers therefore lives in the analyzer (`schema-keywords.ts`), on the
  side of the boundary no manifest walk reaches.

### Patch Changes

- Updated dependencies [17584a7]
- Updated dependencies [987decd]
- Updated dependencies [d08c3bd]
  - @telorun/analyzer@0.62.0
  - @telorun/templating@0.16.0

## 0.76.0

### Minor Changes

- f4efb4b: A module-owned library is resolved at load through the import graph instead of
  being copied into every dependent's controller bundle, and a module builds one
  bundle rather than one per kind.

  Both halves fix the same defect: a bundle is a module graph, so a shared source
  file compiled into two bundles is two module scopes, and any state a module keeps
  beside its instances — a registry, a `WeakMap`, a counter — silently becomes two
  of them. `sql` had six controller bundles and therefore six copies of its
  connection registry.

  - A module's kinds now select their controllers out of its single bundle with the
    PURL fragment (`…&local_path=./nodejs/src/index.ts#SqlQueryController`).
  - A `Telo.Library` may declare `exports.code:` — entries naming the bare
    specifier dependents import it by and the file that resolves to
    (`{ specifier, format, path, source }`, plus `os` / `arch` / `libc` for a
    native entry). The kernel joins that to the consumer's `imports:` during
    `load()` and resolves the import to that module's own entry point.
  - The artifact spec gains a `library` layer role, per selector, carrying that
    entry point; a file claimed as both a controller and a library entry ships in
    the library layer, and materializing either code role pulls both plus `common`.
  - Three build-time guards keep the property from decaying: importing a subpath of
    a declared specifier, reaching a declared library's entry-source directory by
    any other route, and inlining a module-owned library the manifest never
    declared an import for — each a hard build error rather than a silent extra
    copy. The last is the one that matters most: the other two are derived from the
    `imports:` edges, so they are vacuous exactly where the mistake is made.
  - An unknown layer role in a published index is now skipped rather than rejected,
    so a module that gains a layer for a newer runtime does not become unreadable
    on an older one.

  Deduplication is per (module, resolved version): two dependents pinning different
  versions of one library still resolve two copies — that is different code — and
  the kernel warns rather than pretending otherwise.

### Patch Changes

- b8be55b: The disk cache is anchored by whole scheme, so a manifest source with no local
  anchor no longer invents one. `resolveEntryDir` tested only for `http(s)` and let
  every other scheme fall through to `path.resolve`, which reads it as a relative
  path: a `memory://app/telo.yaml` entry anchored its analysis stamp and compiled
  validators at `<cwd>/memory:/app/.telo`. On POSIX that is a legal directory name,
  so the kernel silently created one inside whatever directory it was run from and
  the cache appeared to work — a checkout accumulated a stray `memory:` tree. On
  Windows `:` is illegal in a filename, so the same load failed at `mkdir` and
  reported as a best-effort cache warning on every load. `oci://` had the same
  shape.

  A transient or remote source has no local anchor by construction, which is what
  the scheme test now says, and it covers any scheme added later. Windows drive
  letters are excluded by requiring a second character: `D:\src` satisfies RFC
  3986's scheme grammar, and no registered scheme is one letter.

- b8be55b: Two places converted a `file://` URL to a filesystem path by hand rather than
  through `fileURLToPath`, and both failed on Windows.

  The napi controller loader sliced the seven-character `file://` prefix off the
  declaring manifest's URL. A file URL's path is not a filesystem path: on Windows
  `file:///D:/a/telo/telo.yaml` sliced that way leaves `/D:/a/telo/telo.yaml`, whose
  leading slash makes `path.resolve` graft the current drive on and produce
  `D:\D:\a\telo\…`, so every `pkg:cargo` controller resolved to a crate directory
  that does not exist. It also left percent-escapes undecoded on every platform, so
  a manifest under a directory with a space resolved to a path that is not there.

  The CLI's diagnostic formatter called `fileURLToPath` unguarded when shortening a
  manifest source for display. That function throws rather than returning null, and
  on Windows it throws for any file URL without a drive letter — so
  `file:///app/telo.yaml`, perfectly ordinary from a Linux-authored manifest or a
  container path, replaced the diagnostic being reported with an
  `ERR_INVALID_FILE_URL_PATH` from the code reporting it. A `file://` URL that names
  no path on this host now renders as the URL, which is what the `http(s)://` branch
  beside it already did.

- b8be55b: The controller installer spawns its package manager through a shell on Windows.
  There is no executable named `npm` there — npm, pnpm and every corepack shim are
  `.cmd` files, which libuv's PATH search (`.com`/`.exe` only) never finds and
  which Node has refused to spawn without a shell since CVE-2024-27980. Every
  `pkg:npm` controller was therefore unloadable on Windows, and the failure was
  reported as `'npm' not found on PATH … Install Node.js`, which told a user with
  npm already installed to install the thing they had.

  Going through `cmd.exe` moves the quoting obligation to the caller: Node builds
  `cmd.exe /d /s /c "<file> <args joined by spaces>"` and quotes nothing, so the
  installer quotes each argument itself. Both hazards are live in the arguments it
  actually passes — a space in a `file:` install spec would re-split into two
  arguments, and `^` in a semver range is cmd's escape character and is eaten
  outside quotes. A literal `"` is rejected rather than escaped, since the escape
  that restores cmd's quote state differs from the batch shim's own parser.

  The COMMAND is quoted only when it cannot be left bare, because quoting a bare
  one breaks the shim it resolves to. `npm.cmd` locates the CLI it exists to
  launch as `%~dp0\node_modules\npm\bin\npm-cli.js`, and cmd substitutes the
  resolved script path for `%0` only when the token was bare; quoted, `%~dp0`
  expands against the current directory, so the shim looked for npm inside Telo's
  own install root and failed with MODULE_NOT_FOUND on a path that never existed.
  A command that does need quoting is a path rather than a name, and there `%0`
  already carries a directory — so both cases are correct.

  The not-found detection moved with it. Through a shell the binary always
  resolves — `cmd.exe` exists — so a genuinely missing package manager arrives as
  exit 9009 and "is not recognized as an internal or external command", matching
  neither the `ENOENT` nor the wording the old check looked for; it would have
  fallen through to the generic install-failure branch and buried the line naming
  what to install.

  The POSIX path is unchanged in both halves.

- Updated dependencies [f4efb4b]
  - @telorun/analyzer@0.61.0

## 0.75.0

### Minor Changes

- 58bc988: One release system for Telo modules, in the CLI: `telo release add | status | order | check | apply | verify`, over the modules discovered inside a workspace declared by a `telo-workspace.yaml`. A module has one version across `telo.yaml`, `nodejs/package.json` and `rust/Cargo.toml`, and one changelog.

  A Telo module's artifact **embeds its dependencies** — esbuild inlines a sibling library's source into the controller bundle, and publish pins each relative import to a hash of the sibling's manifest — so bumping the dependents is a correctness requirement rather than a courtesy. Neither previous ledger could see that: changie has no dependency graph, and changesets' stops at the npm boundary. Two mechanisms now cover it. A **payload digest**, exact and taken from the bytes, decides _whether_ a module bumps, so it fires for an inlined sibling, a shared-library fix and a lockfile-only transitive bump alike. An **edge graph**, built from the controller build's own metafile plus in-repo relative `imports:`, decides _at what level_, mirroring a dependency's level onto its dependents. A digest that moved with nothing to attribute it to takes a patch and is reported as unattributed rather than passing silently. Both are recorded in `.changes/ledger.yaml`, so the PR gate and the publish gate compute the same number — and the PR gate needs no credentials, which is what lets a fork run it.

  Three changes make the published bytes a pure function of the commit, which is what makes "the same number" true rather than aspirational. Import pins are **authored and verified, never discovered**: `telo publish` no longer fetches a hash for an unpinned remote import (previously best-effort, so one commit produced different bytes depending on network reachability, and an unresolvable import shipped silently unpinned) — it refuses one, and verifies the pins the author wrote. Manifest re-serialization is unconditional. And a relative sibling's pin is derived from the sibling's own locally-built published bytes, in topological order, so a whole release batch is plannable offline.

  The controller layer is now **built by the kernel on the publish path**, as it already was on the run path (`buildControllerBundle`), instead of read as a prebuilt `.mjs` staged by `pnpm run build:bundles`. The shipped bytes and the digested bytes are the same bytes by construction, and the edge graph gets its metafile from the same run. On this path a host without esbuild is a hard failure rather than a fallthrough to a possibly-stale file.

  New CEL binding **`module.<field>`** — the declaring module's own `metadata`, typed per field and closed, so `module.version` reads a module's version instead of restating it and `module.verison` is a diagnostic. An imported library reads its own metadata, not its importer's; the loader's derived stamps (`source`, `sourceLine`, …) are filtered out.

  `ModuleFileClaim` for a bundled controller now carries `localPath`, the source its entry point is built from. `assertWithinModule` aggregates missing payload files into one message and takes a set of paths whose content the caller supplies in memory — a built controller entry point is gitignored and legitimately absent, so the guard runs _after_ the build rather than demanding a prestep that no longer exists. `--frozen` is removed from `telo publish`: it selected between best-effort pinning and a hard error, and best-effort is gone.

  `Output` gains `progress()`, a stderr write gated on the stream being a TTY. `errLine` must write in every format because silencing it loses the reason a command failed; a progress tick explains nothing, so its gate is whether a human is watching rather than which format was asked for.

- 831c0c4: A union-typed slot can hold a whole-field CEL expression. The compiled-value
  strip handed every leaf under an `anyOf` the schema-unaware `""` placeholder,
  because a union carries no `type` / `items` / `properties` of its own — so a
  `!cel` inside a list of integers was rejected at resource creation as
  `/success/1 must be integer`, against a value the author never wrote. The walk
  now resolves the branch first, through the analyzer's `selectUnionBranch`, so
  the static and dispatch halves cannot disagree about which branch a value was
  written against; a union with no `type` takes the first branch that yields a
  placeholder, mirroring `celPlaceholderForSchema`.

### Patch Changes

- Updated dependencies [831c0c4]
- Updated dependencies [58bc988]
  - @telorun/analyzer@0.60.0
  - @telorun/templating@0.16.0

## 0.74.0

### Minor Changes

- ccf56f5: Value types can declare which of their type parameters is the **element** — what
  iterating a value of that type yields. `Telo.Stream`'s `of` is the first entry to
  carry it, and the Rust reader accepts the key so both runtimes keep reading the
  identical vocabulary.

  The analyzer consumes that rather than naming a type: `x-telo-context-element-from`
  resolves an element as an array's `items`, else the argument bound to whichever
  parameter the resolved value type declares as its element. It also resolves the
  collection chain through a kind's declared `inputType`, not just the legacy
  `inputs:` property map — without which `item` was silently untyped in every kind
  that declares a contract. A new `x-telo-context-collection-from` types a binding
  that names the collection itself and withholds it when the resolved type is
  `live`, since re-exposing a cursor a consumer is draining is unsafe.

  `checkSchemaCompatibility` and `celTypeSatisfiesJsonSchema` now distribute over
  union branches instead of returning compatible the moment either side is one — a
  mismatch is reported only when no source-branch/target-branch pair agrees. A
  union used to switch both checks off by construction, which is exactly what a
  slot admitting several shapes needs them for.

  A union-typed slot can now hold a whole-field CEL expression at all. Both
  placeholder paths — `celPlaceholderForSchema` and the kernel's twin in
  `schema-compiled-values.ts` — handed such a leaf a stand-in no branch accepts,
  so a field declared `anyOf: [array, boolean]` was statically and dynamically
  unwritable as an expression; a slot whose union happened to contain a `live`
  branch escaped only by accident. Both now take the first branch that yields a
  placeholder, and the kernel resolves which branch a value was written against
  through the analyzer's newly exported `selectUnionBranch`, so the static and
  dispatch halves cannot disagree.

  CEL gains `slice(sequence, start, end)` over strings, bytes and lists, plus
  `bytesFromBase64` / `bytesToBase64`. The existing `base64Encode` / `base64Decode`
  keep their UTF-8 string-to-string meaning and are documented as text-only.

- 35e1a58: A produced value is normalized to the representation its contract declares, so
  the declaration is true rather than merely satisfied.

  A declared shape says what a value IS, not only what it must pass — the service
  a JSON Schema gives an HTTP response serializer. Telo's CEL layer already took
  it literally: `type: integer` types as CEL `int`, and a CEL int is an int64. A
  controller handing back a plain JS number at such a slot therefore made its own
  contract a lie that surfaced nowhere until an expression composed it —
  `!cel "steps.call.result.n + 1"` type-checked statically and then died at
  dispatch with `no such overload: dyn<double> + int`, which is what pushed
  authors to `double(...)` and `int(...)` casts an int64 should never need.

  `declaredScalarPaths` (analyzer, browser-safe) reads the declared representation
  off a contract schema, and `bindContract` normalizes the produced value along
  exactly those paths. It is **representation-driven, not integer-specific**: a
  value type is read through the same rule rather than beside it, so a `json`
  representation contributes its `base` (`Telo.TcpPort` is an int64 slot) while an
  `instance` one replaces the JSON layer — bytes and streams are already their own
  representation, nothing converts to them, and the walk stops rather than
  descending into a value that is not a plain container. `type: number` is the
  symmetric case and normalizes the other way.

  Only an EXACT conversion is performed. An integral number becomes an int64; an
  int64 becomes a double only when the round-trip is lossless. A fractional number
  at an integer slot, a string, a magnitude no double can hold — all arrive
  unchanged, so a value that genuinely violates the contract is still rejected
  rather than quietly repaired, and a 64-bit integer is never truncated to reach a
  `number` slot. Bounded by the schema, so a contract declaring no such scalar
  walks nothing at dispatch.

  **Outputs only, deliberately.** Normalization states what a value is to whoever
  reads it next. On the way out that reader is CEL, which already types the
  declaration as `int` — there the declaration and the value genuinely disagree.
  On the way in it is a controller written in the host language, where handing it
  an int64 would change the authoring surface of every module rather than repair a
  false declaration.

  **This changes what crosses a module boundary.** A controller that reads another
  resource's declared-integer output with `Number.isInteger(...)`, `setTimeout`, or
  plain arithmetic now receives an int64 and must accept both representations —
  `integerInput` (new, `@telorun/sdk`) is that read. Modules in this repo are
  fixed; a published module doing the same breaks until republished.

### Patch Changes

- Updated dependencies [ccf56f5]
- Updated dependencies [35e1a58]
  - @telorun/analyzer@0.59.0
  - @telorun/templating@0.15.0

## 0.73.0

### Minor Changes

- a434722: Manifest migrations: one registry and one driver for rewriting a legacy
  spelling to the current one.

  Telo rewrote a manifest between parsing it and analyzing it in six places, and
  two different things were tangled there. Most are **normalizations** — sugar
  folded into the internal form, never written back, correctly invisible. A
  growing minority are **migrations**: an old spelling rewritten because published
  artifacts carry it and cannot be edited. Each re-invented the same four things by
  hand — where to walk, how to report without blaming a dependency the author
  cannot fix, how an author is meant to _act_ on the warning, and when the code may
  be deleted. The last two were usually skipped: a deprecation warning told an
  author something was wrong and offered no repair but hand editing.

  Adding a migration is now one JSON file in `analyzer/migrations/`. **An entry
  contains no code** — both what a rule matches and what it patches are data, so
  one file is read identically by every kernel; a predicate expressed in one
  language would mean one artifact is read two ways, invisibly, since a migration
  that succeeds is silent. JSON rather than YAML because it is the only format all
  three runtimes embed with no generation step (Rust `include_str!`, Go
  `//go:embed`, TypeScript `resolveJsonModule` and nothing else).

  - **The patch names what it targets**: `rename-key`, `set-value`, `set-tag`,
    `insert-item`, `remove-entry`. Every operation has a known YAML edit form,
    which is what makes a migration applicable to a _file_ and what lets the driver
    **derive** whether a quick fix exists — read off the verb, never declared, so a
    missing repair is stated rather than silent. A lone `set-value` yields a
    `DiagnosticFix`; anything else says `no quick fix (removes an entry) — run
\`telo migrate\``instead of offering one that would corrupt the file. A
written value must be a scalar, refused when the entry is *read*: the file
applier re-quotes a value in the author's own style at the node's own span,
which has no meaning for a mapping, so accepting one would hide the limitation
until a user ran`telo migrate` and was told, permanently, to fix it by hand.
  - **The matcher's containment is positive and required**: `inKind` names the
    document kinds a rule may touch and `under` the region within them it may
    reach; nothing outside is reachable. `under` is **anchored at the document
    root** — it names top-level keys — which is what makes that claim true rather
    than decorative: a `Telo.Definition`'s `resources:` template body carries other
    kinds' configuration, so a rule matching "any path segment spelled `schema`"
    would reach the very user JSON blob the positive form exists to keep out.
    Walking everything and subtracting cannot be made sound — the set to subtract
    is unbounded, since any kind whose config carries a user JSON blob can hold
    something shaped like the node a rule looks for — and it cannot express the
    guarantee the module surface is promised to carry. Both halves are closed
    vocabularies at every level; an unknown token is refused, `$comment` aside.
    Both gates bound the _walk_ rather than filter its output, so a document no
    rule targets is never walked and a region no rule names is never descended
    into — this runs on the kernel's boot path for every file in the graph.
  - **The phase runs in the loader**, after parse and before both the CEL
    precompile and import desugaring, so a rule only ever matches author-written
    nodes — a synthetic import manifest has no YAML document to edit, would record
    a path the file never had, and shares `variables` / `secrets` by reference with
    the module doc.
  - **Composition is the driver's guarantee**: one pass with the match set frozen
    against the pre-migration tree, rules ordered within an entry, entries
    independent. Idempotency follows from that rather than from every author
    getting it right. A patch that cannot apply in full applies not at all. A
    frozen match reaches through a sequence by index, and an index is not an
    identity, so a match under an array a sibling patch resized is refused rather
    than rewriting the element that patch produced.
  - **Rewrite always, report locally.** Every file in the graph is rewritten, so a
    module published years ago keeps loading; only the entry module's own files
    report, because a published dependency is not the consumer's to fix.
    `LoadedGraph` gains `migrationDiagnostics`, `LoadedFile` gains `migrations`.
  - **Path provenance is in the driver's contract.** Each rewrite records the path
    it matched beside the migrated one, and every downstream diagnostic is mapped
    back through it before its position is resolved — without which a key rename
    would silently downgrade every squiggle on that node to a parent squiggle, and
    let a fix among them write across a parent's span. The general index is by
    FILE, so a diagnostic that names only its file (as many do) and a rewrite in a
    document with no `metadata.name` (every `Telo.Import`) are both reachable;
    resource identity narrows within a file rather than being the only key.
  - **A migration is reported everywhere the manifest is read.** `telo run` warns
    through the kernel logger, alongside the version-hoist warning it already
    emitted — otherwise the one command an author actually uses would be the only
    surface that rewrote their manifest silently. The SDK's `check` seam remaps
    paths like every other consumer, so a module acting on `path` and an editor
    rendering a squiggle never disagree about what a manifest says.
  - **`LoadOptions.migrate`** is a new, opt-in third cache axis beside `compile`
    and `desugarImports`. Every resolved consumer passes it; a round-trip view must
    not, since the editor writes its manifest/YAML pair back on save.
    `ctx.loadModule`'s `LoadOptions` (SDK) gains the same flag.
  - **`telo migrate <paths..>`** applies pending migrations to a file, through
    byte-level splices — comments, indentation, block scalars and quote style are
    preserved, exactly as `telo upgrade`'s rewrite already is. Imported modules are
    left alone. A location whose YAML cannot carry the edit is reported rather than
    silently skipped, since the diagnostic that sent the author here says to run
    this command. Removing a mapping entry that _opens_ a sequence item
    (`- type: string`, the shape a legacy `anyOf` branch takes) splices out to the
    following key instead of deleting the line, which would take the `- ` with it.

  - **The scalar re-quoting rule and the byte-splice loop are one primitive**
    (`yaml-source-edit.ts` in `@telorun/analyzer`, browser-safe), read by the
    migration applier, `@telorun/ide-support`'s quick fix and `telo upgrade`'s pin
    rewrite. Three surfaces now write repairs into the same files; two copies of a
    subtle quoting rule would eventually quote one value two ways and nothing would
    catch it. `@telorun/ide-support` re-exports `renderFixReplacement`,
    `quoteStyleOf` and `isPlainSafe` unchanged.

  **Breaking:** `normalizeRefSlots` is removed from `@telorun/templating`. It
  dropped the legacy scalar `type:` at an `x-telo-ref` slot at every
  schema-compile site, which the shipped `ref-slot-scalar-type` entry now does once
  at load. Keeping both would have left one rewrite with two traversals that match
  different node sets, and it falsified the design's own safety property — a
  consumer who forgot `migrate` behaved identically apart from the missing warning,
  so the entry could not prove the mechanism it demonstrates. Nothing outside this
  repo is known to call it; a manifest still carrying that spelling is repaired by
  the migration on every load, and `telo migrate` fixes the file.

- c8d457b: One value-type annotation: `x-telo-type` says what a value IS, and the
  vocabulary is data both runtimes read.

  Three annotations answered one question — _what is the value at this slot, beyond
  what JSON Schema's `type` vocabulary can say?_ — and each answered it
  differently: `x-telo-type: TcpPort` (a nominal brand from a closed kernel table),
  `x-telo-binary: true` (raw bytes, the one annotation that emitted validation
  code), `x-telo-stream: true` (a live handle, exempt from schema walks). They
  differ in _posture_ toward the JSON Schema layer — refine, replace, exempt — not
  in kind, so a fourth cost eleven files across four packages, and three defects
  followed from the spread: an unrecognized brand degraded silently, a byte slot's
  expression typed as `dyn` because nothing consulted `x-telo-binary`, and a module
  string-matched the keyword because a module may import `@telorun/sdk` and there
  was nothing there to read.

  - **The vocabulary is DATA; the binding to a language is not.** A type is one
    JSON file under `sdk/value-types/`, copied into the SDK by its `prepare` and
    embedded by Rust with `include_str!` — the `analyzer/migrations/` arrangement,
    for the same reason. An entry declares `name`, `representation` (`json` + a
    `base`, or `instance` + a symbolic `binding`), `live`, `parameters` and a
    `description`, and nothing about any runtime. Each runtime carries its own
    table mapping `binding` to its own identity; a binding with **no row is a hard
    startup error**, never a skipped assertion, because a type that cannot be
    asserted would silently exempt every slot declaring it.
  - **`registerTeloKeywords`** replaces five drifted AJV registration sites — the
    analyzer's `createAjv` and the kernel's `schema-validator`, `resource-context`,
    `observed-state` and `manifest-schemas`, which registered overlapping lists of
    twelve, four, one and one. Drift there is not cosmetic: a keyword that emits
    code was simply missing from any instance that forgot it, so one schema
    validated two ways depending on which AJV saw it.
  - **Exemption is a property of the TYPE, not of a position.** The old walk
    neutralized only a key it found in a `properties` map, so an array-of-streams
    element was reached and left constrained even though it descended into `items`.
    Reading liveness off the declared type makes an item, a union branch and a
    property one case. It is exemption from **validation**, never from **typing**:
    a live type's arguments still travel through every schema-typing walk.
  - **Value types are generic.** An entry declares named type parameters and the
    annotation's object form supplies arguments — `{ name: Telo.Stream, of:
Telo.Bytes }`. An argument is a schema node, so it nests with no new grammar,
    and a bare name is sugar for a node carrying only the annotation, normalized in
    the single reader. Comparison is **covariant and gradual**: an omitted argument
    is _any_ in both directions, so every producer and consumer that has not
    declared an element keeps checking exactly as it did. A definite conflict is
    `CEL_TYPE_ARGUMENT_MISMATCH`, reported where a produced value's schema meets a
    consuming slot's — a step's `inputs:` against the invoked target's contract,
    which is the one place both halves are in hand.
  - **A shape is named with `!ref`**, Telo's one reference grammar, and `use:
schema` has been in the `x-telo-ref` vocabulary for exactly this relation all
    along. The loader normalizes it to the canonical `telo:<module>/<Type>` `$ref`
    — authoring surface and internal form, the split `resolveRefSentinels` and
    `resolveSchemaRefKinds` already have. Normalizing rather than inlining is what
    preserves schema identity (the compiled-validator cache is keyed on it) and
    leaves a recursive shape expressible; carrying the owning module is what makes
    resolution alias-aware, where matching a bare `metadata.name` across a
    flattened list silently dropped the alias.
  - **A tag's produced type is declared by its ENGINE.** `TemplatingEngine` gains
    `producedType()`; `!include-bytes` declares `Telo.Bytes` and `!include-text`
    declares `type: string`, and `substituteCelFields` loses its tag-name branch —
    the only place a tag's produced type was written down, written in the consumer.
  - **`X_TELO_TYPE_UNKNOWN`** (Levenshtein-suggested) and
    **`X_TELO_TYPE_ARGUMENT_UNKNOWN`** replace the silent degrade, on every
    schema-bearing field of every manifest — not only definition docs, since an
    inline `inputType:` on an ordinary resource carries a schema too.
  - **The migration selector gains a schema region.** `inSchema: true` bounds a
    rule to the kernel's own schema-valued keys, and only with it may `inKind` /
    `under` be `["*"]`, and only for a rule keyed on an `x-telo-*` annotation. That
    pairing is the containment: an annotation keyword occurs in author-written
    schema fragments inside ordinary resource documents, and that set of kinds is
    open, so enumerating it would be both incomplete and a violation of the
    topology-driven constraint.

  **Breaking:** `x-telo-binary` and `x-telo-stream` are rewritten to `x-telo-type`
  at load by the `normalize-value-types` migration, so every published manifest
  keeps working and `telo migrate` repairs a file in place. `binaryKeyword` /
  `isBinarySlot` / `X_TELO_BINARY` are removed from `@telorun/analyzer` in favour
  of `registerTeloKeywords` and the SDK accessors; `withStreamPropertiesSkipped` is
  now `withLiveValuesSkipped`. Value brands are `Telo.`-qualified (`TcpPort` →
  `Telo.TcpPort`), which the same migration rewrites.

### Patch Changes

- Updated dependencies [a434722]
- Updated dependencies [c8d457b]
  - @telorun/analyzer@0.58.0
  - @telorun/templating@0.14.0

## 0.72.0

### Minor Changes

- 55a7bef: Make CEL diagnostics actionable, and let an instant leave an expression.

  cel-js reports one sentence for three unrelated mistakes, and two of the three
  readings actively mislead: `no matching overload for 'startsWith(dyn, string)'`
  names argument types, so the repair looks like a cast when the real fix is
  `key.startsWith('x')`; `no matching overload for 'now()'` reads as wrong arity
  when the function does not exist. Each wrong repair cost a full check cycle and
  landed back on the same message.

  Every call is now classified against the CEL function registry
  (`Environment.getDefinitions()`), which reports call form and parameters for
  cel-js built-ins and Telo's catalog alike. Name existence, call form and arity
  are decided by lookup, so nothing parses cel-js's message text and a cel-js
  version bump cannot silently degrade the classification. New codes:
  `CEL_UNKNOWN_FUNCTION`, `CEL_WRONG_CALL_FORM`, and
  `CEL_NONDETERMINISTIC_IN_COMPILE_FIELD` (a warning: `nowIso()` in an
  `x-telo-eval: compile` field bakes once at load).

  - **Breaking:** `TemplatingEngine.analyze` returns `AnalyzeResult`
    (`{ diagnostics, type?, calls }`) instead of `EngineDiagnostic[]`. The engine
    now owns the type-check, so one expression produces one verdict against one
    environment — previously two passes with two environments let the opaque
    residual survive beside the diagnostic that explained it, and left `${{ }}`
    interpolations chain-validated but never type-checked.
  - **Breaking:** CEL failures no longer report as `SCHEMA_VIOLATION`; the
    residual type error is `CEL_TYPE_ERROR`.
  - **Breaking:** `NormalizedDiagnostic.suggestions` entries are
    `kind: "replace"` (was `"replace-kind"`).
    Diagnostics with a decidable repair stamp a generic `fix` (`{ replacement }`
    — the whole corrected value, with no sub-range) that flows unchanged to CLI
    JSON and IDE CodeActions; `UNDEFINED_KIND`'s suggestion collapses into it.
  - The VS Code extension offers those repairs as quick fixes. `ide-support`
    gains `renderFixReplacement`, which re-quotes a replacement in the style the
    author used: the span a fix replaces is the value node as written, so it
    includes the scalar's quotes (the YAML tag sits outside it), and writing a
    bare CEL expression into a quoted span would unquote text that a `: ` or a
    trailing `#` stops parsing as one scalar. Shared with the Tauri editor so
    both surfaces write a repaired scalar identically. It refuses a multi-line
    span: a block scalar's span covers its `|`/`>-` indicator and its trailing
    newline, so a single-line replacement would delete the break that ended the
    mapping entry and glue the next key onto the value — the quick fix is simply
    not offered there.
  - `telo check -o json` diagnostics gain `resource`, `path` and `fix`.
  - `telo cel functions` lists CEL's own built-ins alongside Telo's catalog,
    grouped by receiver type (appended to the `--json` array as
    `category: "builtin"`, so an existing consumer keeps working). They were
    absent entirely — which is why an author could read that command end to end
    and still call a method as a global, and why every new diagnostic pointing at
    it would otherwise have pointed at a list missing the functions it was about.
  - `CheckDiagnostic` (the SDK's static-analysis seam, `ctx.runtime.check()`) gains
    `resource`, `path` and `fix`, so a module can act on a repair instead of
    recovering it from prose. `path` travels with `fix` because the repair
    replaces the value AT that path — a consumer holding only `line`/`column`
    could not apply it to a parsed manifest.
  - CEL gains `string(timestamp)` (RFC 3339) and `int(timestamp)` (epoch
    seconds), the two conversions cel-go defines and cel-js omits. Without them
    an expiry could be computed and not stored, which is also why three parallel
    encodings of "now" exist.
  - `UNCOVERED_THROW_CODE` reports one diagnostic per `catches:` block naming
    every uncovered code and the handler, instead of one per code.

- e801bd2: Embed a file that ships beside the manifest, with `!include-text` and `!include-bytes`.

  A brand font, a background SVG, a `.sql` file, a system prompt — each is a file
  next to `telo.yaml`, and until now there was no way to make one a manifest
  value. `Fs.File` reads at _invocation_ time, resolves against the process cwd
  rather than the module, and cannot supply a field read at construction; pasting
  base64 into a scalar is unreviewable and contradicts the rule `x-telo-binary`
  exists to enforce — that bytes always arrive by reference and are never authored
  inline.

  ```yaml
  kind: PdfMake.Document
  fonts:
    Brand:
      normal: !include-bytes assets/Brand-Regular.ttf
  background:
    svg: !include-text assets/page-background.svg
  ```

  - **Paths are module-root-relative**, never relative to the file the tag was
    written in. That is the rule a controller's `path=` qualifier and
    `files:`/`assets:` patterns already follow, and it is what makes a path mean
    the same thing after publish, which inlines every `include:` partial into a
    single published `telo.yaml` — a per-file-relative path would silently move,
    passing `telo check` locally and failing only for consumers.
  - **Confinement is decided from the written path alone** (`INCLUDE_PATH_INVALID`,
    `INCLUDE_PATH_ESCAPES_MODULE`), so the browser-side analyzer enforces it
    without a filesystem. The kernel re-checks rather than trusting that
    `telo check` ran. A computed path is deliberately not expressible: a file that
    ships inside the artifact has a name known at publish time, so the dynamic
    case belongs to `Fs.File`.
  - **The read happens when the resource holding it is created**, not at manifest
    load — `telo.yaml` is its own artifact layer precisely so reading a manifest
    cannot pull the payload, and an app loads every imported library's manifest.
    A `with:`-scoped resource pays only when its scope runs. An embed on a doc
    that is never instantiated is therefore read by nothing, and reported
    (`INCLUDE_OUTSIDE_RESOURCE`) rather than silently ignored.
  - **Publish adds a named file to the artifact automatically** — nothing is
    restated in `files:`.

  Payload membership is now one generic mechanism rather than two derivations that
  happened to agree:

  - `TemplatingEngine` gains an optional `fileClaims(source)` hook, so an engine
    declares what its tag embeds. The `ref-slot.ts` precedent: one accessor on the
    contract, no consumer pattern-matching a shape.
  - `collectModuleFileClaims` (`@telorun/analyzer`, browser-safe) is the single
    reader — engine claims plus the controller `path=`/`siblings=` claims, each
    carrying its path, layer role and selector. Deliberately **not** part of
    `analyze()`, whose pass is flattened and import-inclusive: its claims would
    mix in imported libraries' files and would make packaging depend on resolving
    the whole import graph.
  - **Breaking:** `partitionLayers` takes that claim set instead of manifest text,
    and `unmatchedSiblings` entries carry `origin` (was `purl`). `readControllerClaims`
    moves out of the CLI. Publish now recognises neither a PURL nor a YAML tag, and
    refuses to publish when a named file does not exist.

  **Fixed: an imported library measured module-relative files from the CONSUMER's
  directory.** An import's child `ModuleContext` carried the importing manifest's
  URL rather than the library's own, and `source` is what every module-relative
  reference resolves against. So a library reading its own asset looked in the
  app's directory — and if the app happened to have a file at the same relative
  path, it silently got the app's. This was never specific to embeds: it is the
  same `source` `ctx.resolveModuleFile` reads, so `Http.Static`, `mcp-client`,
  `assert`'s manifest loader and `Test.Suite` were mis-resolving for an imported
  library too, and one fix covers all of them. It also contradicted packaging,
  which is per-module and had already placed the library's file in the library's
  own artifact.

  **Fixed: a file embed's type is now checked statically.** `substituteCelFields`
  collapsed every tagged sentinel to a slot-shaped placeholder — right for `!cel`,
  whose type is only derivable from the expression, wrong for these two, whose
  result type is a constant of the tag. So `!include-bytes` at a `type: string`
  slot passed `telo check` and failed at resource creation, and the reverse did
  too. The substitution now uses the real type, and AJV plus the existing
  `x-telo-binary` keyword reject both directions with no new diagnostic code.

  Two latent bugs surfaced and are fixed, both from config-resident values that
  previously could not exist:

  - The CEL expansion walker rebuilt **any** object from its entries, so a byte
    buffer in a config field would have reached the controller as `{"0":137,…}`
    with nothing raising. It now recurses only into plain containers, the rule
    `precompileDoc` already followed.
  - The same rule fixes a stack overflow: a template kind expands
    `${{ self.connection }}` to a live `ResourceInstance`, whose object graph is
    cyclic.

  The Rust half mirrors the tag set and the path grammar, and resolves
  `!include-text` at resource creation. `!include-bytes` fails there with an
  explicit message: that kernel carries a manifest as JSON, which has no value for
  raw bytes.

### Patch Changes

- Updated dependencies [55a7bef]
- Updated dependencies [e801bd2]
  - @telorun/templating@0.13.0
  - @telorun/analyzer@0.57.0

## 0.70.0

### Minor Changes

- 0ea1b8b: A CEL integer crosses a JSON boundary without a cast.

  CEL models `int` as int64, which this runtime evaluates to a BigInt, and both doors out were shut. A JSON response body with no declared schema reached `JSON.stringify`, which throws on a BigInt; declaring the schema traded that for an AJV rejection (`must be integer` — its type check is `typeof data == "number"`) before the value was ever serialized. The only way through was `double(...)`, a cast that says "float" about a value that is an integer and silently truncates past 2^53 — and it had spread into the standard library's own examples, its docs, and the hub.

  The kernel now installs `BigInt.prototype.toJSON` at `boot()` (`enableBigIntJson`, exported from `@telorun/kernel` — installing a global is a composition-root action, not something a controller should reach for), built on `JSON.rawJSON` so a BigInt serializes as its exact decimal digits rather than a lossy Number or a type-changing string. The rule is normative in `kernel/specs/invocation-contract.md` §4.4, so a second-language runtime has something to implement against. That is not a new policy: it is what `fast-json-stringify` already emitted for a schema-typed `integer`, so the runtime's two JSON serializers now agree at every magnitude instead of only below 2^53. Being a process-global patch — in the same spirit as the existing `process.env` guardrail — it covers every JSON boundary in the process: the kernel's, the standard library's, a third-party module's, and one not yet written.

  The validator half moved with it. `ctx.validateSchema` and every `SchemaValidator.compile()` validator now check a BigInt-normalized view and merge the `useDefaults` fills back, so a computed integer satisfies a declared `integer` slot while the value that reaches the controller keeps its 64-bit range. That merge now recurses index-wise through arrays: AJV writes a default at every level it finds one, `items` included, and stopping at the array boundary dropped those fills silently. The contract binding no longer normalizes on its own — one layer owns the concern, and a contracted dispatch no longer walks its input and output trees twice.

  Serializers that deliberately encode a BigInt differently were updated to keep doing so, since `toJSON` runs before a replacer: `encodeJsonValue` still tags one so a persisted value replays as the same type, the `json` log encoding still quotes a value beyond the safe range as OTLP does for its 64-bit fields, and the `pretty` console encoding still renders one as text. `bigIntAt` is exported from `@telorun/sdk` for a sink or codec that needs the same.

### Patch Changes

- 07fca98: Controller log records carry their resource identity again, and a detached task failure is no longer invisible.

  `ResourceContextImpl.log` built the record's `resource` field by reading `metadata.kind` and `metadata.metadata.name`. But `metadata` is the resource's metadata **block** — `kind` is its sibling, not its member, and there is no nested `metadata` — so both reads were `undefined` and the field was dropped from every record a controller emitted. The identity now comes from the resolved kind, which is the canonical `<module>.<Kind>` produced by `resolveKind()`, so the recorded kind is independent of whatever alias the importer chose.

  The kind is passed to the context at construction rather than at `bindResourceIdentity`, which runs after `create()` returns. A controller that captures `ctx.log` in its constructor — the natural thing to do when the logger is handed to a helper that outlives the call — would otherwise hold an identity-less logger for the resource's whole life, and nothing would report that it had.

  `ctx.runDetached` routed a failure to the event bus alone. The bus short-circuits to zero cost with no subscriber, so in any run without a debug consumer attached a detached task could fail with nothing reported anywhere — it has no caller to throw to. The failure is now also logged at `error`, and `drainDetached` warns when it abandons tasks at the drain timeout, which its own comment already claimed it did.

- Updated dependencies [0ea1b8b]
  - @telorun/analyzer@0.56.1
  - @telorun/templating@0.12.0

## 0.69.0

### Minor Changes

- 8cede51: Add `x-telo-binary: true` — a declared identity for schema slots carrying raw bytes.

  Bytes have no JSON Schema type. `type: object` was the closest fit and it costs a real check: every object satisfies it, so a mistyped literal at a byte slot passed `telo check` and failed inside the controller. `type: binary` is not an alternative — AJV refuses to _compile_ an unknown type, with no setting to allow it, and a published `telo.yaml` would stop being JSON Schema for the hub, the editor and any third-party reader. An `x-` keyword is ignored by unaware tooling by specification, so it degrades to "unconstrained" instead of "cannot validate this kind at all".

  The accessor and the AJV keyword live in `analyzer/nodejs/src/binary-slot.ts` (browser-safe), registered by the analyzer's `createAjv()` and by every kernel AJV site. Three details are load-bearing: the keyword is AJV **codegen** rather than a `validate` function, so it inlines into the standalone validators the kernel compiles and caches; `celPlaceholderForSchema` hands a CEL leaf at a byte slot a real `Uint8Array`, so the static and runtime rules are one rule rather than two kept in step; and it is exempt from `stripTeloAnnotations`, whose premise was that no annotation affects the validator — stripping it would silently reduce the slot to an empty schema.

  What this buys is a check no JSON Schema type expresses: **bytes always arrive by reference**, so an inline literal at such a slot is rejected statically, and a non-byte value from a CEL expression is rejected by the input contract at dispatch instead of reaching a controller.

  Note for schema authors: a union with a byte branch must use `anyOf`, never `oneOf`. A consumer that does not know the keyword reads the branch as an empty schema matching everything, so under `oneOf` a plain string would match both branches and fail.

### Patch Changes

- Updated dependencies [8cede51]
  - @telorun/analyzer@0.56.0

## 0.68.0

### Minor Changes

- 2373398: `ctx.createSchemaValidator` no longer persists to the on-disk validator cache.

  The schema it compiles is author data in a **resource field**, which the build-time warm does not walk — so a disk entry for it could only ever miss and be rewritten on every boot, the last source of EACCES noise on a read-only image. `SchemaValidator.compile` takes a `persist: false` option that drops the disk layer in both directions; the in-memory layers still collapse a repeat compile within the process, but a non-persisted entry is tracked as such, so it can never suppress a later persisting caller's write of the same content. Compiling through the kernel's validator is unchanged, which is what keeps one engine — its formats, its `x-telo-*` keywords, its non-strict mode — for every schema in the process.

- 2373398: Close the validator-cache warm gaps that made `telo run` recompile — and try to rewrite — schema validators on every boot, producing EACCES noise on a read-only image even after `telo install` had warmed the cache.

  - The validator cache key now describes what AJV compiles, with `x-telo-*` annotations stripped before hashing. The analyzer canonicalizes `x-telo-ref.kind` to `<module>.<Kind>` and the warm pass bakes that view, while the kernel's controller registry keeps the authored `Self.<Kind>` — two keys for one validator, so every kind whose schema declares an alias-qualified ref missed on every boot. Data-bearing keywords (`const` / `default` / `enum` / `examples`) and name-keyed maps (`properties`, `$defs`, …) are exempt from the strip, so an annotation-shaped key inside a matched value or a property name survives.
  - Contract validators (`inputType` / `outputType`) are warmed from the resolved schema the runtime compiles, through the same resolver (`resolveTypeFieldSchema`, extracted from `ResourceContextImpl`) plus the `x-telo-stream` skip. The warm previously compiled the raw declaration — `{kind: Telo.JsonSchema, schema: …}`, not a JSON Schema — and baked a validator no dispatch would ask for. Resource-level narrowings are warmed too, not only kind-level declarations.
  - Named types are registered before the contract warm, from the module graph rather than the flattened view, so a contract written as a `$ref` to one resolves the way it will at runtime. Flatten forwards every module's definitions but only the entry's resource instances, and a named type is a resource instance — a library that declares its shapes once and `$ref`s them (`oauth-client`, `vector-store`) had no type doc in the warm's view at all.
  - `AnalysisRegistry.resolveSchemaTypeRefs(manifests)` canonicalizes `telo://Self/<type>` references in a caller's own projection of the manifest set, in each doc's declaring scope. `analyze()` already did this to its internal view; the warm holds a separate projection, where an un-canonicalized `$ref` resolved to nothing while the runtime resolved it fine.

### Patch Changes

- 2373398: Fix a gated boot target (`- ref: !ref X` with a `when:` guard) failing schema validation with `/targets/N/when must be string`.

  `when` is declared as a string, but the loader compiles a `!cel` leaf into a CompiledValue before the kernel validates the Application. The strip that restores the pre-CEL view bailed out of any slot annotated `x-telo-ref` — and that annotation sits on the targets ARRAY ITEM, so a bare `!ref Foo` target is accepted — leaving the guard a sentinel object that failed every `anyOf` branch. The bail is now driven by what the value IS rather than by the annotation alone: a reference (it carries a `kind`) and a live instance (not a plain object, or exposing a method) are still handed back untouched, while a step object carrying config beside the ref keeps being walked. Affects both gated shapes, `{ref, when}` and `{invoke, inputs, when}`.

- Updated dependencies [2373398]
  - @telorun/analyzer@0.55.0
  - @telorun/templating@0.12.0

## 0.67.0

### Minor Changes

- 8a9b494: Execution zones — a resource can declare that it must be reached through
  another resource's body (a transaction, a durable run, a batch), checked
  statically and enforced at dispatch. Normative contract in
  `kernel/specs/execution-zones.md`.

  **SDK.** `ZoneEntry` and `InvokeContext.zones` (the ambient zone stack, ordered
  outermost first); `deriveContext(base, overrides)`, the one way to build a
  context from another — a fresh object literal at a rebuild site drops every
  field it does not restate, which for `zones` would mean the stack surviving with
  tracing off and vanishing under `--debug`. `ResourceInstanceId` /
  `ResourceHandle` / `sameResource`: a kernel-minted per-instance identity that is
  a compared string rather than an object reference, so an entry crosses the ABI
  and no controller can read another module's instance off the stack. New
  `ResourceContext` members: `self`, `withZone(slot, fn)`, `requireZone(field)`,
  `findZone(field)`, `zonesFor(instance)`, `rootContext(opts?)`.

  **Kernel.** The handle is minted at `create()`, the single instance-production
  site, so an instance is never observable unbound; the instance → handle map has
  no reverse direction. `withZone` derives every field of the entry from the
  slot's `x-telo-provides-zone` annotation (resolved in the kind's _declaring_
  scope) — a controller names its own annotation site, never a kind, because it
  has no alias scope of its own. Clearing is the default state rather than a list
  of sites: `runDetached` already replaces the ambient context and a
  `Telo.Service`'s `run()` establishes none, so the only residue is a
  `trigger.inbound` registered from inside an invocation by a non-Service, which
  `rootContext()` names as a conformance obligation. `Http.Api`, `Mcp` tools and
  `Schedule.Cron` / `Interval` dispatch through it.

  **Analyzer.** `resolve-zone-requirements.ts`, a consumer of the call-graph
  service with no traversal of its own: requirements propagate along `call` edges,
  discharge at providing slots under the correlation rule (`extends`-aware), and
  fire at edges the runtime guarantees are cleared. `zone-slot.ts` is the single
  reader of both annotations, the `ref-slot.ts` precedent. Per-library export
  derivation runs as its own stage in `analyze()` over each library's full
  documents, cached in a host-lifetime cache the caller owns, keyed
  `(source identity, content signature)`. `validate-zone-slots.ts` is the strict half of the same accessor split
  `validate-ref-slots.ts` has, and is not optional: the two annotations fail in
  opposite directions (an unreadable requirement is silently unenforced, an
  unreadable provision invents failures), and a correlation key written as a bare
  field name would be read by the kernel's pointer walk but skipped by the
  checker — the two halves disagreeing about what a manifest means. New
  diagnostics: `ZONE_REQUIREMENT_UNSATISFIED` (error),
  `ZONE_REQUIREMENT_DEFERRED` (warning), `ZONE_EXPORT_UNSATISFIABLE` (error, at
  the exporting library only), `ZONE_PROVIDER_UNRESOLVED` (error),
  `ZONE_ANNOTATION_INVALID` (error).

  `ResourceContext.invoke`'s fourth parameter is now a typed
  `InvokeByNameOptions` bag (`{ ctx?, retry? }`) rather than `any`. It always
  carried `retry`; `ctx` joins it so an inbound registrant can seed the
  invocation context, which a positional parameter could not do safely —
  `ResourceContext` satisfies `InvokeStepContext` structurally, so a positional
  context would silently receive a step's retry options.

  Also fixes a latent bug in `buildCallGraph`: it resolved a resource's definition
  by raw kind, but a manifest carries the kind as authored (`Run.Sequence`) while
  the registry is keyed canonically (`run.Sequence`). Every alias-form kind — that
  is, every kind in a real manifest — missed silently, so step collection found no
  step list and a step's declared `use` never reached its edge, and a case map's
  selector found no schema `default`. Definitions now resolve in the scope of the
  module that declared the resource, matching `expandedFieldMapForResource`.

- e7853d5: Controller resolution is deferred to a kind's first instantiation, matching the
  Rust kernel. A `Telo.Definition` whose `controllers:` candidate list nothing in
  this environment can host now registers fine and errors — naming the kind —
  only when a resource of it is declared, instead of failing the whole module at
  boot. This is what lets both kernels load a partially-covered module (e.g.
  `console`, whose stream kinds have no Rust controller) and agree on when a
  partially-covered module fails. The import/eval half was already deferred; this
  moves the resolve (hostability check, cargo/source build, artifact-layer
  materialization) into the same lazy thunk.
- 0938ed4: A reference slot now declares what the declaring resource does with its target,
  and one shared graph answers "what calls what" for every analysis that needs it.

  `x-telo-ref` gains a structured form — `{kind, use, inputs?}` — alongside the
  bare string. `kind` takes one alias-qualified kind or a list of them, replacing
  the `anyOf` wrapping that multi-kind slots used; a schema branch per acceptable
  kind would let `use` disagree with itself, and which kinds are acceptable is a
  property of the target while `use` is a fact about the slot. `use` names when
  control reaches the target relative to the declaring resource's own invocation:
  `schema` (no instance exists), `dependency` (held and read), `call`, `detached`,
  `trigger.inbound`, `trigger.consumer`. It is a set, because one slot can
  dispatch its target more than one way in a single invocation — `Cache.View`
  calls inline on a miss and detached on a background revalidation — and a slot
  whose mode is chosen by configuration declares a map keyed on a sibling field
  (`Lease.Critical` is `call` or `detached` by its `detach:` value), whose
  selector must be statically resolvable.

  A new `Telo.Executable` built-in abstract is the parent of `Telo.Invocable` and
  `Telo.Runnable` — "control can be transferred to this" — collapsing every slot
  that spelled `Invocable | Runnable`. It is a slot constraint, never a lifecycle
  role, so `capability: Telo.Executable` remains invalid; and it never
  cross-constrains `use`, because `Ai.Model` declares `Telo.Provider` while
  exposing entry points by convention, so a nominal rule would reject a correct
  `use: call`. `Telo.Service` stays outside it: a service's `run()` is a lifecycle
  start the kernel dispatches without an ambient scope, and admitting it would
  make every step's `invoke:` accept a service.

  `buildCallGraph` builds one typed graph over two node kinds. Resource nodes
  carry declaration-site identity; step nodes carry name, lexical order, enclosing
  array and nesting parent, and only optionally an edge — a pure `value:` step
  produces a result while referencing nothing, so a graph of reference edges alone
  could not see it. Edges are `(from, slot, to, use)` and the graph is a
  multigraph: the slot path is part of an edge's identity, so `Cache.View` holding
  its `store:` as a dependency and calling its `invoke:` are two distinct edges
  even when both name the same resource. The init-order consumer projects down to
  unique pairs itself, since it is the only one for which that distinction does
  not matter.

  The dependency graph, run-reachability, and the step-invoke check now read that
  graph instead of building private walkers. Two unsound inferences go with them:
  run-reachability had been two independent over-approximations that had to agree
  by coincidence, and the step-invoke check maintained a set of capabilities it
  believed could never be invoked — a set listing `Telo.Provider`, which rejected
  the shipped `Ai.Model` wiring. Capability now decides what a resource can do; it
  no longer decides whether a slot transfers control.

  One accessor reads the annotation for every surface — the analyzer, the kernel's
  Phase-5 injection, the GUI editor's reference picker, and `ide-support`'s
  completions, hover and go-to-definition — because making the annotation
  structured changes how a slot is _recognised_, and four surfaces recognised it
  by string-matching. That fixes two pre-existing divergences: hover never peeled
  `anyOf` branches, so a multi-kind slot showed no reference at all, and
  completion stopped at the first branch, offering only an `Invocable | Runnable`
  slot's invocables.

  The annotation's own validity is enforced (`validate-ref-slots.ts`): an
  unrecognized `use` token, a structured annotation missing `kind` or `use`,
  `anyOf` branches whose uses disagree, and a case-map selector written in CEL
  are diagnostics — a typo would otherwise silently degrade a slot to the legacy
  unannotated reading, and a call graph known only at runtime is not statically
  analyzable. A case-map selector that is omitted takes its schema `default:`,
  so the common spelling (`Lease.Critical` with no `detach:`) resolves statically.

  The graph also discovers refs by value-tree scan (a `!ref` in a structure no
  annotation anticipated is an edge, read conservatively) and descends
  `x-telo-scope` arrays (a `with:`-scoped resource is a node whose own slots are
  walked, scope-local names resolving first). Init order keys on whether a site
  is a Phase-5 injection site — never on node kind — so an Application's inline
  `targets[].invoke` and gated `{ref, when}` entries order boot exactly as
  before.

  `@telorun/templating`'s `normalizeRefSlots` recognises the structured
  annotation (a presence test instead of `typeof === "string"`), so a structured
  slot's stale scalar `type` is dropped the same way a bare-string slot's is.

  The kernel rejects `capability: Telo.Executable` on a definition — it is an
  `x-telo-ref` slot constraint (the parent Telo.Invocable and Telo.Runnable
  extend), not a lifecycle role — with a named error at `create()` instead of an
  anonymous `oneOf` failure; the analyzer reports the same mistake statically as
  `CAPABILITY_NOT_DECLARABLE`.

### Patch Changes

- Updated dependencies [8a9b494]
- Updated dependencies [0938ed4]
  - @telorun/analyzer@0.54.0
  - @telorun/templating@0.12.0

## 0.66.0

### Patch Changes

- 0b971d6: `ctx.runtime.check()` no longer analyzes a manifest that failed to parse, and no
  longer drops the loader's version-reconciliation findings.

  A file with a YAML syntax error still reaches the flattened manifest list as a
  mangled `toJSON()` tree. Analyzing that produced diagnostics that existed only
  because the parse failed — a stray key surfacing as `SCHEMA_VIOLATION`, for
  instance — while the real `MANIFEST_PARSE_FAILED` never appeared at all, since
  parse findings come from the loader and never reach `analyze()`. `check()` now
  reports the parse findings and stops, the policy `load()` already applies by
  treating a parse failure as fatal before analysis.

  `versionDiagnostics` are merged in for the same reason: they are the loader's,
  not `analyze()`'s, so without them a `MODULE_VERSION_CONFLICT` — which `load()`
  refuses to boot on — checked completely clean.

  Both are visible through `Assert.Manifest`, which reports whatever `check()`
  returns.

- Updated dependencies [3bd2de9]
  - @telorun/analyzer@0.53.0

## 0.65.0

### Minor Changes

- 0bbbc3f: Named CEL bindings: a kind can declare a `bindings:` map whose names are in scope inside its own expressions.

  A kind opts in with `x-telo-bindings-from: "<field>"` on the `x-telo-context` node of every field that sees the names — the same annotation family as `x-telo-context-from` / `x-telo-context-element-from`, so no kind is named in analyzer code. `analyzer/nodejs/src/cel-bindings.ts` (exported as `resolveBindingOrder` / `findBindingSites` / `bindingContextProperties` / `bindingPathChain` / `schemaAtChain`) derives each binding's dependencies from the **root of every member-access chain its expression parses to** — never from a token scan, which would read `inputs.total` as depending on a sibling binding named `total` and reject a correct manifest — merges the names into the CEL context so they type-check, and reports `BINDING_CYCLE`, `BINDING_NAME_RESERVED` (any name `buildCelEnvironment` already binds at that site, kernel globals included, plus CEL's keywords, which can never be read as a reference) and `BINDING_FIELD_AMBIGUOUS` (a kind whose contexts point the annotation at two different fields).

  The kernel adds `ctx.bindScope(bindings, scope)` (`ControllerContext` / `EvaluationContext`), which extends a scope with accessor properties evaluated lazily and memoised per returned scope, so a binding nothing reads is never evaluated and one read repeatedly is computed once. `expandWith` merges such a scope by property descriptor rather than by value — copying the values would force every getter at merge time — so the returned scope must reach `expandValue` by identity. A name already in scope is skipped, the caller's own and the **ambient globals on the context** alike, which bounds a reserved name the static check did not foresee to a dead binding rather than a hijacked global. A binding that reaches itself raises `ERR_BINDING_CYCLE`.

  `x-telo-step-context` accepts an optional `value` field naming the step key that produces a result without dispatching. Such a step registers `steps.<name>.result` typed from its expression when that expression is a plain chain into something already typed (an earlier step's result, the kind's `inputType`), and permissively otherwise.

### Patch Changes

- Updated dependencies [bd6398e]
- Updated dependencies [f94ff85]
- Updated dependencies [0bbbc3f]
  - @telorun/analyzer@0.52.0
  - @telorun/templating@0.11.1

## 0.64.0

### Minor Changes

- a8402d9: Select the Rust SDK's controller backend explicitly when building a `pkg:cargo` controller.

  `telorun-sdk` no longer declares a default backend feature. A controller crate carries no `[features]` block, so a backend can only be chosen as a dependency feature from the build that hosts it — `--no-default-features` would apply to the controller crate rather than to the SDK. `NapiControllerLoader` now passes `--features telorun-sdk/napi`, which is what lets the new Rust kernel pass `--features telorun-sdk/native` for the same unchanged crate.

### Patch Changes

- Updated dependencies [424aacf]
  - @telorun/analyzer@0.51.0
  - @telorun/templating@0.11.1

## 0.63.0

### Minor Changes

- e52a2bf: Add `ctx.runtime` — the host's own manifest machinery, exposed to controllers as a versioned SDK contract.

  `ctx.runtime.run(source, { env })` loads and starts a child manifest isolated from the caller's, resolving as soon as it has **started** with `{ stdout, stderr, exitCode, cancel }`: the two streams are `Stream<string>`, `exitCode` settles at completion, and `cancel()` stops the child and resolves once it has torn down. `ctx.runtime.check(source, { desugarImports })` runs the static-analysis pass and resolves to plain-data diagnostics plus a `loadError`.

  This exists so a module that needs either — `test` runs child manifests, `assert`'s `Manifest` kind analyzes one — stops importing `@telorun/kernel` / `@telorun/analyzer`. Importing them made kernel internals an unversioned ABI between a published artifact and whatever kernel loaded it, with a mismatch surfacing as a `TypeError` inside a controller. Every shape crossing the seam is serializable data or a `Stream`, so a kernel in any language can implement it, and isolation stays the kernel's choice (an in-process child kernel today, a subprocess later).

  Output is a stream rather than captured text because forwarding it live and retaining it to print on failure are both the caller's to choose, and a value produced at the end forecloses one of them. A stream does not by itself bound the host's memory — an unread one still accumulates — which is why `cancel()` is on the contract from the start rather than added later: it is both the way to stop an open-ended sub-manifest and the only real bound on its output.

  `RecordBuffer` — the bounded sink buffer of logging spec §10.3 — moves from `@telorun/kernel` to `@telorun/sdk`, beside the sink contract it composes with. A third-party sink is an ordinary module, so the piece it needs to honour `on_full` belongs on the module-author surface. The kernel re-exports it through `logging/log-sink.ts`, so its own sinks keep one spelling.

  The bundled-controller loader learns a `local_path` qualifier naming the TypeScript source `path=` was built from. When the declaring module carries **no artifact handle**, that source resolves on disk, and esbuild is available, the kernel builds it and imports the result — so a checkout runs with no build step, and editing a controller and re-running picks the edit up. The guard is the absence of an artifact rather than the shape of the base URI: a published module served from the on-disk manifest cache also has a local base, and its payload is still its layer.

  esbuild is checked at resolve time, so an install that skipped optional dependencies selects the prebuilt `path=` file instead of failing — the fallback belongs to this same PURL, and a candidate list could not supply it. A build _failure_ still surfaces; only a missing bundler falls back.

  Workspace TS libraries are inlined from their `source` export condition rather than their `dist/`, so building a controller does not depend on having built every library it inlines. Builds are cached under `<entry-dir>/.telo/controller-src/`, keyed on a signature over every input esbuild reported plus the build options, so a changed input is a different key rather than something to invalidate, and concurrent kernel processes write identical bytes to identical paths. Each build prunes the bundle it replaced. `telo run --watch` takes its watch set from that same input list, so an edit to a shared library one directory over restarts the run.

### Patch Changes

- Updated dependencies [e52a2bf]
- Updated dependencies [3e9f802]
  - @telorun/analyzer@0.50.0
  - @telorun/templating@0.11.1

## 0.62.0

### Patch Changes

- 15acf14: `telo check` no longer re-downloads every import on every run.

  It built its `Loader` from `[LocalFileSource, ...transports]` — `LocalManifestCacheSource` was absent, and nothing wrote the cache afterwards. So every `oci://` and registry import was pulled from the origin on every invocation, including fully digest-pinned ones whose bytes cannot change. The loader was also constructed per input path, so one `telo check a b c` re-fetched a module shared between them once per file. Checking the repo's examples took 41s of which 35s was network, with `http-server` and `console` each fetched six times inside a single process.

  `check` now registers the same manifest cache `run` reads and write-throughs after a successful load, and shares one loader across every input path (its `urlToSource` / `fileCache` dedupe by canonical URL, so the resolution result never depended on which entry asked). A cache source is registered per input path's cache root; entries are content-addressed, so a hit under any root is as good as a hit under the one that path would write to.

  Freshness is kept honest rather than assumed, per cache-key shape:

  - A **pinned** import — what `telo install` writes and what every published manifest carries — is verified against its inline `sha256-` hash on read, so it needs no network at all.
  - An import naming a **mutable OCI tag** is revalidated with one `HEAD` per reference (once per invocation, not once per input path) against the digest that produced the cached copy, recorded in `.telo/manifests/.origins.json`. A tag that has moved, or was never recorded — e.g. a cache written by `telo run` — drops that one entry and reloads it.
  - A **registry** ref is always version-segmented, and a published version is immutable by the same convention npm relies on, so it is served without revalidation. This is a deliberate call: the registry origin has no cheap freshness probe (`digest()` downloads the manifest to hash it), so revalidating would cost exactly what re-fetching costs.
  - An arbitrary **HTTP(S) URL** import is never read from the cache by `check`. Its key carries no version segment — one URL is one path forever — so a hit would be served for the lifetime of the directory regardless of what the server now returns. Re-fetching costs one request, which is exactly what revalidating would cost, so the honest option is also the cheap one. `check` still writes these entries, since `telo run` reads them.

  So `check` cannot report a clean bill of health against a manifest that has changed upstream.

  On the kernel side, read-side `OciClient`s are pooled per `(host, repo)` on the `OciTransport` instance instead of built per operation. The client caches bearer tokens per scope, but a per-operation client discarded that cache immediately, so every manifest and every blob paid its own 401→challenge→token round trip plus a `~/.docker/config.json` read and possibly a credential-helper subprocess. An expired token still self-heals through the existing 401 retry. The pool belongs to the instance rather than the module so a second transport — a test, or a second in-process kernel — never inherits another's credentials; `defaultTransportRegistry` is memoized per registry URL, so the production lifetime is unchanged. Publishing keeps its own client.

  `Loader.forget(url)` drops one file's memo (every parse variant, plus every request URL that canonicalised to it) so a single stale manifest can be re-resolved without discarding the whole loader and every unrelated file's cached resolution with it. The loader already documented needing this for watch mode.

  Checking the examples now takes 1.2s warm; a single pinned manifest resolves with no network at all.

- 89ffea7: The npm install root no longer evicts every controller when the kernel's realm changes.

  `materializeInstallRoot` wrote the root's `package.json` from scratch, containing only the realm-collapse deps (`@telorun/sdk` as a `file:` ref). Every controller alias a previous `installPackage --save` had recorded was dropped from that file, so the `npm install` that followed pruned their `node_modules` folders — and each controller then reinstalled itself, one `--save` at a time.

  That install runs whenever the recorded root identity does not match, and the identity is a hash of the realm deps — which include the SDK's absolute path. Two kernels addressing the same app legitimately resolve `@telorun/sdk` to different paths: a globally installed `@telorun/cli` and a repo checkout. Alternating between them flipped the hash on every run, so every run reinstalled every controller and the cache never appeared to take effect.

  The rewrite now merges: existing dependencies are preserved and the realm deps written over them, so the install relinks the SDK and leaves the controllers alone. The recorded identity still hashes the realm deps only — hashing the aliases too would make each controller install invalidate the root and trigger another root install.

  Preserved entries are pruned first: a `file:` spec whose target no longer exists (the app was run from a checkout that has since moved, or its `.telo/` was copied without it) and an alias with no folder in `node_modules` are both dropped. Dropping them is free — `installPackage` reinstalls a controller the moment something asks for it — and carrying them is not: the package manager resolves every recorded entry, so under pnpm one dead `file:` record fails the whole root install with an error that names nothing in the manifest, and the state file is written only after a successful install, so every later run would repeat it. The prune is also what stops aliases accumulating now that the rewrite preserves them: a controller version an app has moved off drops out at the next root install.

- 89ffea7: A controller that was already on disk no longer reports itself as work.

  The bundle loader reported `source: "bundle"` for every resolve, whether it had just pulled the module's controller layer down or found it extracted from a previous run. The CLI's progress trail silences the sources that mean "nothing happened" (`cache`, `local`) and prints the rest, so an app with a dozen bundled controllers printed a dozen `✓ … (bundle, 0ms)` lines on every warm start — a download report for a transfer nobody waited for.

  `materializeController` now returns `{ layer, transferred }`, with `transferred` set by the branch that actually did the transfer: the on-disk marker fast path and the in-lock re-check report `false`, and a caller that joined a transfer already in flight reports `false` too, so several controller candidates sharing one layer produce one line rather than one each. It is out of band rather than a field on `MaterializedLayer` because it describes the call, not the layer — the layer value is memoized and shared, so the flag would be meaningless to every other caller. The bundle loader maps it to a source — `local` for a module sitting beside its manifest, `cache` for an extracted layer, `bundle` only for a fetch — and `materializeController` folds in the `common` layer it pulls along, since either half fetching is a wait.

  The npm loader had the same mislabel in a narrower spot: when the re-check inside the install lock found a peer had already installed the package, it still reported `npm-install`. It now reports `cache`, because nothing was installed.

- 89ffea7: `telo run` points a manifest error at its line again, exactly as `telo check` does.

  A failure the kernel raises from static analysis converted the analyzer's diagnostics into `RuntimeDiagnostic`s while dropping their `data` — the file, the field path within it, and the owning resource. That is precisely what `findPositions` resolves a position from, so the CLI had nothing left to locate and printed the message alone. The same manifest checked with `telo check` still named the line, which made the two commands disagree about the same error.

  `RuntimeDiagnostic` gains `origin` (`DiagnosticOrigin`: `filePath`, field `path`, `resource`, and the diagnostic's own `range`), carried through verbatim so a renderer resolves `file:line:col` against the loaded graph rather than re-parsing a rendered message. `range` is what locates a failure with no field path to look up: a YAML parse error knows where the syntax broke but has no parsed tree to index.

  All four raise sites now go through one mapper (`static-analysis-diagnostics.ts`, sibling of the init-failure one): the pre-flight validation pass, Phase-3 reference resolution, YAML parse failures, and major-version conflicts. The last two used to flatten their diagnostics into a joined message string, so a syntax error and a bad `imports:` pin were the two failures `run` could not locate at all. Their `error.message` is unchanged for consumers that only read it. The loaded graph is now recorded before the parse-failure throw, since that is the failure that most needs to name a line.

  The position itself comes from `resolveRange`, the rule the VS Code extension already uses, rather than a third copy of it in the CLI: it walks parent paths when the exact field path is absent from the index (an `imports.<alias>` conflict lands on the import entry) and prefers an entry's key over its value. `resolveRange` now takes just the position half of a `DiagnosticContext`, so a caller holding only a located file does not have to invent an `AnalysisRegistry` to reuse it. A located static failure renders byte-identically under `run` and `check`. A diagnostic nothing can locate falls back to naming the resource rather than pointing at line 1 — a wrong line sends the reader somewhere the error is not. Runtime failures are unchanged: they are pinned to a resource, not to a spot in the YAML, and keep the kind + name form.

- Updated dependencies [15acf14]
- Updated dependencies [89ffea7]
  - @telorun/analyzer@0.49.1
  - @telorun/templating@0.11.1

## 0.61.0

### Minor Changes

- bf324d2: Init failures now report the root cause instead of the whole cascade.

  When a resource fails to initialize, every resource downstream of it is unfinished too, and the multi-pass init loop used to report all of them flat — shadows first, since a resource that never got created was listed before one whose `init()` threw. A ten-resource chain printed one actionable line buried under nine repetitions of it.

  The kernel now classifies the failure set before raising `ERR_RESOURCE_INITIALIZATION_FAILED`. An entry is **derived** — collapsible — only when it carries `ERR_LOCAL_REF_PENDING` or `ERR_CROSS_MODULE_REF_PENDING`: a deferral, which says the resource never ran and so has nothing of its own to report. A reference edge into the failure set is **attribution only**, never grounds for collapsing: it proves an edge exists, not that this entry's failure came from it, so a resource that references a failed dependency _and_ fails its own validation keeps its line. `RuntimeDiagnostic` gains `derived` and `blockedBy` — the **root** of the chain, not the immediate blocker, since that is the name to go fix. If no entry survives as a root, the whole set is reported unclassified rather than collapsed to nothing.

  A nested context's failures — an import initializing its library's resources — are attached to the importing entry as `RuntimeDiagnostic.children` instead of being flattened into its message, so the child's own root causes stay distinguishable from the child's cascade and the CLI's error count reflects the real leaves rather than one `Telo.Import`. They are reported even when the wrapping entry is itself collapsed.

  `ModuleContext.getInstance` no longer reports a declared-but-uninitialized resource as `Resource 'X' not found in module context. Available resources: …`. That message listed the module's imports and read as a typo in a name that was in fact declared right there. While the context is still initializing the name now defers with `ERR_LOCAL_REF_PENDING`, exactly as Phase-5 injection does, so the loop retries and the failure is attributed to the dependency. **After** init — at dispatch, where no later pass is coming — it raises `ERR_RESOURCE_NOT_FOUND` saying the resource was declared but never initialized, rather than promising a retry that will never happen. An unknown name still gets the original message.

  The CLI prints root causes in full and collapses each blocked chain to a single line (`3 resources blocked by GrantDb: GrantStore, GuardedWork, OnceWork`); `--verbose` prints every entry.

- 2ee3598: A resource's declared invocation contract is now enforced.

  `inputType` / `outputType` were declared all over the standard library and read almost nowhere: a declared `default:` never applied, a misspelled input, a wrong-typed value and a misread result field were all silent, and three modules of roughly forty validated anything at all — each re-deciding it for itself. Underneath was a naming collision: `inputs:` meant _a schema_ on the six `modules/run` kinds and _values_ at every call site, so the run kinds' whole declared contract was inert.

  One invariant now holds everywhere: **`inputs`/`outputs` are values; `inputType`/`outputType` are schemas.** The normative rules are in `kernel/specs/invocation-contract.md`.

  **Resolution.** A shared resolver answers "what is this target's contract" for both halves — `telo check` and the runtime — layering the instance's own declaration over the kind's. A kind's contract resolves to the **nearest declaration along `extends`** and **replaces** rather than merges: config and observed state merge because construction and reported state are additive, but a call signature is not, and merging a child's required inputs into its parent's yields a union no caller can satisfy. This also fixes multi-level chains, which previously resolved to nothing.

  A child that inherits its controller and declares its own contract must bridge it — `inputType` needs `inputs:`, `outputType` needs `result:` — because the inherited controller understands only the shape it was written for. That combination used to pass `telo check`, run, exit 0 and do nothing at all.

  **Enforcement.** The kernel binds the resolved contract to the instance at creation, so **an instance is never observable unbound**. Enforcing at a handoff would have meant enforcing at every handoff — injection, explicit resolution, scope handles, template dispatch, the chokepoint — and the dominant path is injection: a consumer reads the reference off its own config and invokes it directly. `invoke` and `provide` are bound; `run()` is parameterless and void, so a resource whose contract requires inputs is rejected statically at a run site. Defaults are filled and both directions validated on every call, skipping `x-telo-stream` properties in **both** directions.

  Violations raise the ambient `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` as structured errors: catchable and typo-checked by name in a `catches:` block, never counted toward a kind's own declared union. `JS.Script`, `Starlark.Script` and `Run.Choice` drop their controller-side validators, and `Run.Choice`'s duplicate `ERR_OUTPUT_INVALID` declaration goes with them; `Image.Blank`, `Image.Overlay`, `Pdf.Rasterizer` and `Pdf.FormFields` drop the input guards that duplicated their own declared bounds, keeping only what a schema cannot express (a CSS colour's validity, a PDF's decodability, a page against the document's real page count).

  **`Telo.JsonSchema` is now a kernel built-in.** Declaring a data shape stopped being optional once any kind can carry a contract: writing `inputType:` should not require an import, and a library declaring its own contract should not import a module purely to describe itself — the same reasoning that keeps the mandatory log sinks in the kernel. `modules/type` is deprecated and unchanged, so `Type.JsonSchema` and every published manifest importing it keep working; the standard library, examples and templates now write the built-in and have dropped the import.

  The six `modules/run` kinds declare `inputType:` / `outputType:` in place of the `inputs:` property map, and each result slot is annotated `x-telo-value-schema-from: outputType` so every branch is checked statically — including ones no input selects. Consumers in this repo are migrated; a manifest pinning a published `run` by digest keeps the old spelling and keeps working.

  A `Telo.JsonSchema` rule's declared `code:` now reaches a `catch` block. Rules raise an error that carries a code but not the marker a catch matches on, so `error.code` was the generic plain-failure code and every `catches:` entry naming a rule code silently never matched — the behaviour `modules/type` has always documented was never the behaviour. Contract enforcement re-raises a rule failure structurally, preserving the author's code; only a structural schema failure becomes the ambient contract code.

  CEL evaluates an integer literal to a BigInt, which a JSON Schema validator does not accept as `integer` — so with enforcement on, every computed integer reaching a declared integer input would have been rejected for a reason no author could act on. Validation runs against a view where those read as ordinary numbers while the callee still receives the original values, and `Assert.Equals` no longer throws while rendering one.

  `Type.JsonSchema` is now a controller-less `extends: Telo.JsonSchema` alias rather than a second copy of the same controller, so the deprecated module has no implementation left to drift.

  **Statically**, `telo check` now validates each call site's `inputs:` against the target's contract, rejects an unmapped contract replacement, rejects a contract-requiring resource wired where the caller cannot supply arguments, and rejects a contract naming a type that is not declared in scope — which the runtime would otherwise only discover at the first dispatch through it, and which was invisible on a KIND because `Telo.Definition` is excluded from ordinary reference validation.

  Several latent bugs surfaced and are fixed. A wrapped `invoke` dropped every argument after the first, discarding the InvokeContext — so a detached body never observed cancellation and anything holding a resource across it was never released. `base:` validation demanded `metadata` and then rejected it, making any `base:` child of `JS.Script` impossible. The canonical type-schema id carried a URI authority (`telo://<module>/<Type>`), which no JSON Schema validator can resolve, so a `$ref`-based contract was uncompilable; the internal id is now authority-free, with the authored form unchanged.

  CEL placeholder substitution — how the checker avoids judging a value it cannot know — gained the same discipline: bounds it ignored (`exclusiveMinimum`, `minLength`, `minItems`, `required`, `allOf`-inherited constraints) are now honoured, a `oneOf` / `anyOf` is resolved to the single branch a value is written against so leaves underneath are typed rather than nulled, and a finding located AT a substituted path is dropped outright — a `pattern`-constrained string cannot be satisfied by any stand-in, so the checker declines to judge it. Structural findings survive, because they are located at the container.

### Patch Changes

- bf324d2: Fix `with:`-scoped resources in an imported library resolving their kinds against the **application's** import aliases.

  A `Run.Sequence` declared in a library can open a scope over kinds the library imports:

  ```yaml
  kind: Run.Sequence
  metadata: { name: Authorize }
  with:
    - kind: OAuth.RedirectListener # `OAuth` is an alias of THIS library
      metadata: { name: SignInListener }
  ```

  Phase-5 injection built the scope handle with `this.rootContext.createScopeHandle(...)` — the root context, unconditionally — so when the scope opened, its inline declarations resolved their kinds through the **root Application's** aliases. A library kind the app does not import failed with `Kind 'OAuth.RedirectListener': no module imported with alias 'OAuth'. Known aliases: Telo, SheetRows, Console, Run`, naming aliases from a file that never declared the resource. Only an app that happened to import the same modules under the same alias spellings worked.

  The scope handle now hangs off the context that OWNS the resource, matching the rule the rest of the kernel already follows ("a controller's `ctx` is scoped to the context that owns its resource"). `PreInitHook` gains a fourth `owner: EvaluationContext` argument carrying it; a scope nested inside a scoped resource forwards its opening scope's context rather than replacing it, so kinds keep resolving through the declaring module at any depth.

  `PreInitHook` is a kernel-internal contract — only the kernel installs one — so the added argument affects no module author.

- bf324d2: Fix `Maximum call stack size exceeded` when a template passes its caller's resource down to a child.

  A `Telo.Definition` whose `resources:` body forwards a ref slot through CEL — `client: !cel "self.client"` — hands the child the **live instance** Phase-5 injection put on the parent, by design (`resource-template-controller` resolves a pure `self.<path>` by navigating the resource rather than through CEL, which rejects live instances). The child's manifest therefore reaches schema validation with a controller's object graph sitting in its `client` slot, and `stripCompiledValues` walked it with no guard. A client whose graph points back at itself overflowed the stack, and the overflow surfaced as `Resource does not match schema for kind Http.Request: Maximum call stack size exceeded [ERR_RESOURCE_SCHEMA_VALIDATION_FAILED]` — a `RangeError` wearing a schema violation's clothes, pointing at a manifest with nothing wrong in it.

  The walk now stops where `buildResolvedProperties` already stopped:

  - a slot the schema declares with `x-telo-ref` is returned as-is — it holds a `{kind, name}` ref or the instance that replaced it, and the schema declares no shape for either;
  - a class instance is returned as-is — it carries no compiled values and copying it is pure risk;
  - a genuine cycle (ancestor-scoped, so a sub-object that merely appears twice still strips at both sites) is returned as-is instead of recursed into.

  Affects any templated kind forwarding a reference, including the `std/crud` kinds and Google Sheets' `GetSpreadsheet` / `GetValues`.

- Updated dependencies [2ee3598]
  - @telorun/analyzer@0.49.0
  - @telorun/templating@0.11.0

## 0.60.0

### Minor Changes

- d23de89: Layered module artifacts: a published module is now one artifact of several layers instead of one tarball, and each layer is materialized only when something needs it.

  `telo.yaml` gets its own layer, so reading a manifest no longer downloads (and discards) the whole payload. The rest of `files:` is partitioned into one layer per bundled-controller selector — `format` plus optional `os`/`arch`/`libc` PURL qualifiers — plus an `assets` layer for what the new optional `assets:` list claims and a `common` layer for everything else. A Node kernel never fetches a `napi` layer, a `linux/amd64` host never fetches the `darwin/arm64` binary, and an app that imports a module for its API alone never fetches its frontend.

  This fixes a cold-start failure: bundled controllers used to resolve against an `oci://` base URI that was read as a filesystem path, because the payload was written to disk by a CLI hook running _after_ `kernel.load()`. The first run of any OCI-imported module with bundled controllers failed and the second succeeded. Controller layers now materialize at resolve time through a module-scoped `ModuleArtifact`, built during load where the pinned import ref and the verified manifest are both available — so verification stays anchored to the importer's `#sha256-` pin rather than to whatever is in the cache.

  `ctx.resolveModuleFile(relative)` is the new, URI-returning way to reach a file that ships with a module; it materializes the asset layer on first use. `Http.Static`, `mcp-client`, `assert`'s manifest loader and `Test.Suite` all use it, which also fixes a silent bug where a non-`file://` module resolved a relative root against the process working directory and served the wrong directory instead of failing.

  Also: `telo install --platform os/arch[/libc]` pre-fetches layers for a platform other than the build machine's, the layer index and selector grammar are specified normatively in `kernel/specs/module-artifact.md`, and the cross-process cache lock is shared between the npm loader and layer materialization instead of duplicated.

  Modules published before layers keep resolving: the manifest read path still accepts a single-blob artifact, which contains `telo.yaml` — so nothing that ships no payload needs anything done to it, and npm-backed modules are entirely unaffected. What such an artifact cannot supply is a layer index, so a module that _does_ ship a payload resolves its manifest and then fails at the controller with an actionable "republish" error. That is the six modules shipping `files:` — `oauth-client`, `scheduler`, `kv-store-memory`, `kv-store-redis`, `kv-store-sql`, `idempotency` — which must be republished, with consumers bumping to the new versions.

### Patch Changes

- Updated dependencies [d23de89]
  - @telorun/analyzer@0.48.0
  - @telorun/templating@0.11.0

## 0.59.0

### Minor Changes

- 6376a66: Authenticate HTTP requests through the client, and resolve `!ref` inside a scope.

  `http-client` gains an `Http.Credential` abstract and a `credential` slot on
  `Http.Client`. A credential is consulted once per request and receives the request
  about to be sent — method, URL, headers, query — so a scheme that signs the request
  satisfies the same contract as one that adds a bearer token; what it returns is
  merged into the outgoing request. A `401` re-invokes it with `forceRefresh: true`
  and retries the call once, so every credential type inherits that behaviour rather
  than re-expressing it.

  The analyzer now types a route's `result` from the referenced handler's **kind**
  when the handler instance declares no `outputType`, the same layering
  `steps.<name>.result` already applies. A kind with one fixed output shape declares
  it once on its `Telo.Definition` and every `returns[].when` reading it is
  checked — previously such a handler fell back to an open schema and typos passed.

  `ctx.resolveRef` and `resolveInvocableDispatcher` both resolve a `!ref` that
  reaches a controller unrewritten inside an `x-telo-scope` array, and resolve a bare
  name scope-local first with the enclosing module as the fallback — matching
  `ScopeContext.getInstance` and the CEL `resources` layering, so a `with:`-scoped
  resource can reference a scoped sibling. `RefResolveContext` gains an optional
  `resolveLocalInstance` hook and `DispatchContext` an optional `ensureKindRef`, so
  neither resolution path is rescued while the other is not.

  The analyzer now applies that same precedence, in both the reference diagnostics
  and the Phase 2.5 sentinel rewrite. Previously it resolved a scoped bare name
  against the module-level resource while the runtime bound the scope-local one, so a
  shadowed name could type-check against a resource that never runs (or be reported
  as a kind mismatch naming one).

- 6376a66: Fix a `with:`-scoped resource that shares a name with a module-level one.

  Three defects, all reachable together and none of them loud:

  - **Phase 5 injected the shadowed outer instance.** The scope child's injection
    hook fell through to the enclosing module whenever a scope-local resource of the
    same name was merely not initialized yet, so which instance a `!ref` bound
    depended on the scope's init order. A name the scope declares now resolves to the
    scope's instance or defers as pending — never to the resource it shadows.

  - **`Run.Sequence` rejected an injected scope target.** `scopeTargetName` read only
    `{name}` and `!ref` sentinels. When a module-level resource shares the scoped
    name the entry _is_ injected as a live instance, which it treated as an
    unrecognized shape. It now recovers the name from the identity the kernel stamps
    at injection.

  - **The error path crashed on the error value.** That same rejection built its
    message with `JSON.stringify(target)`, and a live instance holds sockets and
    parent back-references — so the failure surfaced as `cannot serialize cyclic
structures` from inside the error handler, burying what actually went wrong. It
    now describes the value structurally without walking it.

### Patch Changes

- Updated dependencies [6376a66]
- Updated dependencies [6376a66]
  - @telorun/analyzer@0.47.0
  - @telorun/templating@0.11.0

## 0.58.0

### Minor Changes

- 8353d0e: Resources can now declare and report **observed state** — what they learn while running, as opposed to what their author configured. A kind declares it with a `status:` JSON Schema block on its `Telo.Definition` (or `Telo.Abstract`, so a contract can mandate what its implementations report); a controller returns it under the reserved `status` key of `snapshot()`; the kernel publishes it at `resources.<name>.status.<field>`. The flat half — `resources.<name>.<field>` — keeps whatever meaning it has today and is neither typed nor changed. Documented in `kernel/docs/observed-state.md`.

  Configured state is pulled, observed state is pushed, and they never share a payload. `snapshot()` returns what the author configured and the kernel pulls it whenever it needs it — it is a function of the manifest, so re-deriving it is always correct. What a resource LEARNS goes the other way: `ResourceContext.setStatus(...)` reports it at the moment it is known, because nothing but the controller knows when that is. Splitting the two is what keeps each shape described in one place — a controller never rebuilds observed state inside `snapshot()` from a field it stashed only for that purpose, and with two channels there is no reserved key to collide over. Reporting replaces rather than merges, is AJV-checked against `status:` at the call that made it, and is an error before the resource has started (`ERR_OBSERVED_STATE_BEFORE_START`) — `init()` performs no I/O, so nothing is observed there. The reading is sticky: the kernel holds it until teardown, so a dispatch that reports nothing leaves a listener's bound address in place rather than blanking it. A kind that declares `status:` may not also return a flat `status` field (`ERR_OBSERVED_STATE_KEY_COLLISION`); one that declares none may use the name freely. A publication is now a reading rather than a live window: the published value is detached from what the controller returned (plain objects and arrays are rebuilt; class instances and functions pass through, since copying one would break it), so a controller that mutates the structure it reported cannot rewrite an already-published value. Previously the only mechanism for reporting anything learned at runtime was that aliasing accident — the kernel stored the props object by reference, and no schema check could catch a value rewritten behind CEL's back because the shape never changed.

  The segment exists only once the resource reports. Defaulting every field in `snapshot()` (`?? ""` / `?? 0`) is the prevailing controller style, and a pull-based design would publish that from `init()` as placeholders indistinguishable from a real report — the exact failure this replaces. With reporting pushed, there is nothing to withhold: no call, no segment.

  The `status:` chain is folded in the scope that DECLARED each definition, never the consumer's — an `extends` alias belongs to the file it was written in. The kernel stamps the folded block onto the definition at registration (in the defining module context, beside the existing `effectiveAuthorSchema` stamping); the analyzer re-scopes per declaring module. Without that, an abstract's `status:` would vanish for any consumer importing only the implementation — the sanctioned "one import instead of two" — and the reserved-key check, which keys off exactly that, would then reject a correct manifest. Stamping also makes the folded schema a stable object, so the publication path's AJV validator cache hits instead of recompiling on every snapshot.

  Reads are checked statically. `OBSERVED_STATE_IN_STARTUP_FIELD` rejects any path through `.status` in a field that resolves at startup (`x-telo-eval: compile`, or implied by `Telo.Provider`) — a purely syntactic rule, so it covers kinds that declare nothing. `OBSERVED_STATE_NEVER_RUN` rejects a read of a resource nothing can start: reachability is computed from every slot that can reach `run()` — a `targets:` entry and a step's `invoke:`, both keyed on the declared `Telo.Runnable` / `Telo.Service` contract rather than on any field name or kind. Fields under `.status` are type-checked — including cross-module, where an import's exported instances are indexed under `resources.<Alias>.<name>` so a typo fails exactly where a local one does — so a typo is `CEL_UNKNOWN_FIELD` instead of resolving to nothing; the `resources` root and every resource node stay permissive, so no read that validates today can begin to fail. `required:` inside `status:` is `OBSERVED_STATE_REQUIRED_FORBIDDEN`, a dedicated diagnostic naming the rule and the fix rather than an AJV `not:` that could only say "must NOT be valid" — every declared field is mandatory once the resource has run, and a sometimes-absent one is declared with a nullable type, which `CEL_NULLABLE_ACCESS` already guards.

  What genuine ordering leaves is three runtime errors rather than one hedge, because each needs a different action and only the kernel can tell them apart: a resource that has not started names the `targets:` to fix; one that started but whose `run()` has not returned raced a service still coming up; and one whose `run()` returned while a declared field is still missing is a defect in the producing module, which the message names. That last case is unreachable for a long-lived Service, whose `run()` never returns — so a slow bind is never blamed on someone else's code. None yields an empty value or a bare `No such key`.

  `with:`-scoped resources now publish like any other. Each `ScopeHandle.run()` gets its own map of the scope's resources, layered at read time over the enclosing module's — read time, not scope entry, because `setResource` replaces the module's map wholesale on every publish, so a copy would go stale the moment an outer resource republished — with scope-local names winning — matching `ScopeContext.getInstance`'s resolution order, so CEL and `!ref` never disagree, and two concurrent runs of the same sequence never observe each other. `ScopeContext` gains `run(name)`, which dispatches a scope target through the kernel's chokepoint (traced, records that it started, publishes its snapshot) instead of calling `instance.run()` directly, and `resources`, the map itself. `Run.Sequence` uses both. Previously `resources.<scopedName>` resolved to nothing at all.

  Fix a controller's `ctx` targeting the wrong context for a `with:`-scoped resource. `ResourceContextImpl` resolved everything through the enclosing MODULE context, but a scoped resource is owned by the per-run scope child — so registering a manifest, resolving a sibling by name, expanding CEL, spawning a child context and dispatching all went to the wrong place. Registration was the visible one: an inline definition a scoped resource resolves during `init()` landed in the module's pending queue, which the module's init loop had already drained at boot, so the resource was never created and the dispatch failed with `ERR_RESOURCE_NOT_FOUND`. Those members now go through the owning context; `ctx.moduleContext` keeps its meaning and is reserved for what genuinely belongs to the module — imports, the controller policy, and the logging scope, all of which a scope child inherits rather than owns. By-NAME lookup (dispatch, `getResourcesByName`, kind resolution) resolves scope-local first and falls back to the enclosing module, the order `ScopeContext.getInstance` and the CEL `resources` layering already use — a scoped `Http.Server` whose `notFoundHandler` targets a module-level invocable still finds it. Registration deliberately does not fall back: a new manifest belongs to the context that owns the resource creating it.

### Patch Changes

- Updated dependencies [8353d0e]
  - @telorun/analyzer@0.46.0
  - @telorun/templating@0.11.0

## 0.57.0

### Minor Changes

- 3729559: Add `parseVersionedRef` / `withRefVersion` — the browser-safe, transport-neutral half of an import upgrade (split a ref into `{ baseRef, version, integrity }`, re-point it at a new version). The OCI and registry transports' `refVersion` / `withVersion` now delegate to it, so the ref grammar has one implementation shared by `telo upgrade` and hosts that have no transport at all (the telo editor, which reads versions from the hub instead). `withRefVersion` throws for a ref whose grammar carries no version segment (a relative path, a bare `https://` URL) rather than fabricating one, matching the transport-specific parsers it replaces.

  Export the SemVer ordering that version reconciliation already used — `parseModuleVersion`, `compareModuleVersions`, `isNewerModuleVersion`, `isSameModuleVersion` — from `module-version-order.ts`. Still pure and dependency-free, so it stays browser-safe; it is now the one version-precedence rule available to every host rather than being private to `reconcile-module-versions.ts`.

### Patch Changes

- Updated dependencies [3729559]
  - @telorun/analyzer@0.45.0

## 0.56.0

### Minor Changes

- f3b044d: Remove `metadata.namespace` as a structural field. Five subsystems read it;
  each now uses something the module already has.

  `x-telo-ref` names its target as an **alias-qualified kind** — the same grammar
  `kind:` and `extends:` use: `KvStore.Store` for a module in this file's
  `imports:` map, `Self.Store` for a kind in this library, `Telo.Invocable` for a
  built-in. The analyzer canonicalizes each constraint in the _declaring_ module's
  scope before registration, so the definition registry answers ref queries with
  no module context and a constraint stays correct whatever alias a consumer
  picks. The legacy `"<namespace>/<module>#<Kind>"` identity form still resolves
  for already-published module versions and now warns as
  `X_TELO_REF_LEGACY_IDENTITY`; `metadata.namespace` feeds nothing else.

  A constraint whose prefix names no alias is now `X_TELO_REF_UNRESOLVED` (or
  `KIND_NOT_EXPORTED` when the alias is known but the target gates the kind),
  quoting the slot's path and the aliases in scope. Previously — and for the old
  identity form before it — an unresolvable constraint made the reference check
  treat the slot as partial context and skip it, so a typo silently let the slot
  accept any resource. All three diagnostics are scoped to the modules the author
  can edit, so a published dependency never reports against its consumers.

  Definition schema `$id`s move onto `telo://<module>/<Name>`, the scheme named
  `Telo.Type`s already register under. One id space per module means a kind and a
  named type may no longer share a name; that collision is reported as
  `DUPLICATE_SCHEMA_ID` rather than silently dropping the type's schema.

  Version reconciliation keys on the **import ref minus its version** rather than
  `<namespace>/<name>`, so OCI and `https://` modules are hoisted for the first
  time and two same-named modules published to different origins are no longer
  conflated. A relative path addresses one file on disk, not a published
  location, and is not reconciled.

  `Transport.cacheLocation` is replaced by `Transport.cacheCoords`, returning the
  `{ transport, host, path, version }` coordinates that `manifestCacheKey`
  renders. The local manifest cache therefore uses the same layout as the
  discovery hub's static bucket:
  `.telo/manifests/<transport>/<host>/<path…>/<version>/<file>`. Registry entries
  now carry the registry host, so two registries' copies of one path and version
  no longer share a cache entry. **Existing `.telo/manifests` trees are orphaned
  by the new layout and are re-downloaded on the next `telo install`.**

  `telo publish` derives a relative sibling import's ref from the publish
  destination — the destination's last segment is the module's own directory, so
  `../bar` under `oci://ghcr.io/acme/foo` resolves to `oci://ghcr.io/acme/bar` —
  and reads only the sibling's version from its manifest. `SiblingIdentity` is
  gone.

### Patch Changes

- Updated dependencies [f3b044d]
  - @telorun/analyzer@0.44.0
  - @telorun/templating@0.11.0

## 0.55.0

### Minor Changes

- cae53b0: Allow `metadata.categories` on module and kind docs — an unordered list of
  domain display labels (`[AI, Storage]`) the hub groups its browse view by and
  the editor filters its resource picker with. The vocabulary is open: the schema
  constrains the shape (an array of strings) and nothing validates the values, so
  a module can name a domain the standard library never anticipated. Consumers
  that match across authorship boundaries derive their own key from the label —
  the hub slugifies at index time, so `AI` and `ai` are one group.

## 0.54.0

### Minor Changes

- 942c176: Rename `ctx.resolveChildren` to `ctx.ensureKindRef`. The old name stays as a
  deprecated delegate.

  The method never resolved anything: it takes a nested slot value — an inline
  `{ kind, …config }` definition, a `{ kind, name }` ref, or a `!ref` sentinel —
  and produces a `KindRef`, registering the inline case as a manifest (under a
  supplied or generated name) on the way. `ensure` carries that create-if-needed
  side effect; `KindRef` is what comes back.

  It also reads correctly next to `ctx.resolveRef`, which runs the other direction
  — ref to live instance. Two `resolve*` methods on one interface returning
  opposite categories was the ambiguity; this fixes it at the source rather than
  lengthening the name of the method that was right.

- adc8459: Add `ctx.resolveRef<T>(value, guard, describe, expects?)` on `ResourceContext` —
  resolve a `!ref` config field to a live instance. The standalone
  `resolveRefInstance(value, ctx, guard, describe, expects?)` remains exported for
  callers that hold only a `{ moduleContext }` slice; the method delegates to it,
  and `resolveInvocableDispatcher` now resolves through it too, so alias semantics
  live in exactly one place.

  Failures are coded and name the contract: `ERR_REF_REQUIRED` for an unset slot,
  `ERR_REF_UNRESOLVED` for one that is set but does not resolve — e.g.
  ``Cache.Entry "page": 'store' reference 'Redis.store' did not resolve to a
resource satisfying `std/cache#Store` ``.

  Phase 5 injection normally replaces the slot with the live instance (local and
  cross-module refs alike), so the common path is the guard short-circuit. A raw
  `KindRef` still reaches a controller where injection does not reach the slot — a
  kind whose definition yields no field map, or a ref obtained via
  `ctx.resolveChildren`. Both are gaps worth closing in the kernel; until they are,
  this helper is the single place that handles the fallback.

### Patch Changes

- Updated dependencies [adc8459]
  - @telorun/analyzer@0.43.0
  - @telorun/templating@0.11.0

## 0.53.0

### Minor Changes

- de6c2aa: Reject `!ref` references in `x-telo-scope` fields (e.g. `Run.Sequence`'s `with:`). Such an entry previously registered a config-less resource and failed deep in the controller with a misleading schema error; the kernel now throws `ERR_SCOPE_ENTRY_NOT_INLINE` and `telo check` flags it statically as `SCOPE_ENTRY_NOT_INLINE`, pointing at the offending entry. Scope fields declare inline resource definitions; reference an outer resource from a sibling field like `targets:` instead.

  Also remove the unwired `keepAlive` field from the `Telo.Application` schema — process liveness is governed by resources acquiring a kernel hold (e.g. an HTTP server), not by this flag, which had no runtime effect.

### Patch Changes

- Updated dependencies [de6c2aa]
  - @telorun/analyzer@0.42.0

## 0.52.0

### Minor Changes

- 84002d3: Remove the Telo module registry as a publish/discovery surface; the hub is now the discovery path.

  The `registry.telo.run` origin stays a read-only resolution source, so apps that
  import bare `namespace/name@version` refs keep resolving and running unchanged.
  `telo run` / `install` / `check` / `module` / `upgrade` are unaffected — they
  resolve and enumerate versions against the still-deployed origin. What is removed:

  - **`telo publish` targets OCI only.** A non-OCI (HTTP registry / bare-host)
    destination is rejected with a clear error; publish to `oci://host/repo`.
    `--registry` remains, used solely to resolve/pin dependencies read-only.
  - **`RegistryTransport.publish()` now throws** — the transport is read/resolve
    only. Resolution, cache placement, version listing, digest, and manifest
    hashing are unchanged.

### Patch Changes

- Updated dependencies [ab4a911]
  - @telorun/templating@0.11.0
  - @telorun/analyzer@0.41.1

## 0.51.2

### Patch Changes

- Updated dependencies [0c1c8fd]
  - @telorun/analyzer@0.41.0

## 0.51.0

### Minor Changes

- 6418e2a: `telo check` now resolves every import scheme the runtime does — `oci://`
  included — and reports locations as CWD-relative paths.

  `check` built its loader from the analyzer's browser-safe `defaultSources()`
  (HTTP + registry only), so an `oci://` import failed with "No source found for".
  It now uses the kernel's `defaultTransportRegistry(registryUrl).sources()` — the
  same origin-direct chain `install` / `run` use — so OCI resolves straight from
  the origin registry, never through the hub cache (the discovery plan's invariant:
  CLI resolution never routes through the hub; the `manifests.telo.sh` cache is the
  browser editor's read path only). A `--registry-url` option is added, matching
  the `--registry-url → TELO_REGISTRY_URL → https://registry.telo.run` fallback of
  `run` / `install` / `upgrade`.

  Diagnostic locations for on-disk manifests are now printed relative to the
  working directory (e.g. `examples/hello-world/telo.yaml:12:12`) instead of an
  absolute `file://` URL; genuine `http(s)://` sources stay absolute.

  `@telorun/kernel` gains a `./transports` subpath export (re-exporting
  `defaultTransportRegistry` and the transport registry) and a
  `./manifest-sources/local-file-source` subpath so a Node consumer can pull just
  the transport-resolution sources and the local-file source without the
  controller/bundler machinery the package root drags in. `telo check` and the VS
  Code host both import through these subpaths.

- 6418e2a: `telo upgrade` now upgrades OCI imports and can follow relative imports
  recursively.

  Version enumeration, ref reconstruction, and integrity hashing during an
  upgrade are delegated to the transport that owns each ref's scheme, so every
  backend the kernel can resolve is also upgradeable. Previously the command used
  a registry-only ref classifier that skipped `oci://host/repo@tag` imports as
  "not a registry ref"; they are now bumped in place like registry refs. The
  `Transport` interface gains two methods for this — `refVersion(ref)` (the
  version segment currently named) and `withVersion(ref, version)` (the ref
  rewritten at a new version) — implemented by `RegistryTransport` and
  `OciTransport`.

  A new `--recursive` / `-r` flag follows relative (local) imports into their
  sibling manifests and upgrades those too. It is cycle-safe and upgrades each
  file at most once even when a sibling is reached from several manifests. Remote
  refs are always upgraded in place; recursion only descends into on-disk
  siblings. Without the flag, a relative import is reported skipped with a hint to
  use `--recursive`.

### Patch Changes

- Updated dependencies [6418e2a]
  - @telorun/analyzer@0.40.0

## 0.50.0

### Minor Changes

- c1fef72: Implement the structured logging specification (`kernel/specs/logging.md`).

  Records carry an OTel severity number, a message, structured attributes, the
  emitting resource's identity, its import-alias scope, and the active dispatch
  span's trace and span ids — all attached automatically. Controllers emit through
  the new ambient `ctx.log`.

  Logging is configured by a `logging:` block on the root `Telo.Application`:
  `level`, `attributes`, `redact`, `sampling`, and a `sinks:` list of ref-or-inline
  entries. `Telo.ConsoleSink` and `Telo.FileSink` are kernel built-ins resolvable
  without an import; omitting `sinks:` yields exactly one console sink, so the
  zero-config case stays "pretty on a terminal, JSON when piped". An `imports:`
  entry may carry its own `logging:` block to raise verbosity for that dependency's
  subtree; config cascades and may be narrowed at each hop. There is no
  `TELO_LOG_*` variable and no logging CLI flag — a level derived from the host
  environment goes through a `variables:` entry read with `!cel`.

  New `Telo.Sink` capability and `Telo.LogSink` abstract, so the sink set is open
  to the ecosystem: a third party ships a sink by publishing a module whose kind
  extends `Telo.LogSink`. The new `std/otlp` module does exactly that.

  Behaviour changes:

  - The CLI now honours `NO_COLOR` and implements the spec's full color-precedence
    order. `FORCE_COLOR=0` disables color rather than enabling it.
  - `TracePayload.spanId` / `parentSpanId` on the debug wire are now 16-character
    lowercase hex strings rather than numeric counters, matching the ids log
    records carry. The internal counter is unchanged; hex is rendered only at the
    encoding boundary and is salted per process so two services in one distributed
    trace cannot mint the same id.
  - `Http.Server`'s `logger:` field now means "enable request logging" rather than
    being a raw Fastify passthrough. Fastify's Pino instance is replaced with a
    Telo-backed adapter, so request records inherit the root `logging:` block's
    level, encoding, redaction, and sinks.
  - The kernel no longer writes diagnostics to `process.stderr` or `console.*`;
    everything routes through the logger. The ad-hoc `TELO_BUNDLE_DEBUG` env var is
    replaced by ordinary trace-level records.
  - `on_full: block` and invalid redaction paths are now caught by `telo check`
    (static analysis), not only at boot — `on_full: block` is unimplementable on a
    single-threaded runtime and a bad redaction path would otherwise silently fail
    to redact. Both remain enforced at runtime as a backstop.

  Two pre-existing bugs fixed along the way:

  - A CEL expression feeding **any** enum-constrained field produced a spurious
    `SCHEMA_VIOLATION`, because the placeholder substituted for the expression
    satisfied `type` but violated `enum`. Fixed in both the analyzer and the
    kernel.
  - `teardownResources` aborted the whole cascade on the first throwing resource,
    with no aggregation and no reporting. Failures are now collected into
    `ERR_TEARDOWN_FAILED` so one bad teardown cannot skip the rest — including the
    log sinks, which are pinned to tear down last.
  - The inline `imports:` desugaring silently dropped unknown entry fields, so a
    per-import `logging:` block never reached the import controller.

### Patch Changes

- Updated dependencies [c1fef72]
  - @telorun/analyzer@0.39.0
  - @telorun/templating@0.10.1

## 0.49.0

### Minor Changes

- 2395a4a: Make network failures actionable instead of `fetch failed`.

  `fetch` rejects with an opaque `TypeError: fetch failed` for DNS, connection
  refusal, and TLS alike; the real cause (`ENOTFOUND`, `ECONNREFUSED`, …) sits on
  `error.cause`, which nothing in the repo read. A misconfigured host surfaced as
  `INTERNAL_ERROR: fetch failed` with nothing to act on — no host, no reason, no
  indication of which manifest field was wrong.

  `fetchOrThrow` in `@telorun/sdk` wraps a transport failure as an `InvokeError`
  with code `ERR_NETWORK_UNREACHABLE`, carrying structured `data` — `operation`,
  `url`, `host`, `port`, `cause`, the underlying `detail`, and the `resource` +
  `setting` to change — plus a default message composed from them. A non-OK
  response is returned untouched — a status code is a reply the caller interprets,
  often from the provider's own error body — so it drops into existing call sites
  without changing status handling. Cancellation is re-thrown as-is.

  Every part is structured, including the actionable one: a call site passes
  `resource` (the instance's `metadata.name`) and `setting` (`baseUrl`) as bare
  identifiers, and the sentence is composed in one place. Prose at the call site
  would be exactly what another language's SDK has to retype and keep in sync,
  whereas `cause: "ENOTFOUND"` and `setting: "baseUrl"` are the same symbols
  everywhere — so a kernel-side renderer can later format from `data` without any
  SDK changing.

  Wrapping never loses what was thrown: the original error is preserved as
  `cause` (`InvokeError` gained an optional `{ cause }`), its message is kept in
  `data.detail`, and for a code the mapping does not recognise that message is
  appended to the rendered text — so an unmapped code reads as strictly more than
  the raw `fetch failed` it replaces, never less.

  Also fixes a live misclassification in `Http.Request`: `mapNetworkError`
  selected its error kind by substring-matching the message, but the message is
  always the literal `"fetch failed"`, so `enotfound`/`ssl` never matched and every
  network failure — DNS and TLS included — was reported as `CONNECTION_REFUSED`.
  It now classifies on the cause chain's code, via the exported `networkCauseCode`.
  `Mcp.Client` had the same opaque-message problem in its transport error and is
  fixed the same way.

### Patch Changes

- @telorun/analyzer@0.38.0
- @telorun/templating@0.10.1

## 0.48.0

### Minor Changes

- 8af345f: The `Telo.Definition` schema is now the sole resource-config contract.

  A controller module's exports become the controller instance verbatim, so an
  `export const schema` silently won over the manifest's `schema:`. The analyzer
  never loads controllers, so those overrides were invisible to `telo check` and
  to the editor, could not be pre-compiled by the validator warm (recompiling on
  every boot, and failing to persist on a read-only image), and were free to drift
  from the manifest they shadowed.

  `ControllerInstance.schema` is removed, and the kernel now validates every
  resource against its definition's schema. All 35 controller-exported schemas are
  gone: 26 were `additionalProperties: true` catch-alls that merely _disabled_ the
  manifest's stricter validation, and 9 kept their TypeBox for `Static<typeof …>`
  typing but no longer export it.

  Two manifests had already drifted and are corrected:

  - `S3.Bucket` was missing `accessKeyId` / `secretAccessKey` entirely, though its
    controller required both. They are now declared (and required) in the manifest.
  - `Assert.ModuleContext` was missing `resources` / `variables` / `secrets`.

  Controller authors: declare config in `telo.yaml`, not in code. An
  `export const schema` is now inert.

- 0368e6f: Declare module provenance in `metadata`, projected into OCI annotations.

  `Telo.Application` and `Telo.Library` metadata now accept four optional
  descriptive fields: `description`, `repository` (the module's source-code URL),
  `license`, and `documentation`. An OCI publish maps them onto the standard
  `org.opencontainers.image.*` annotations (`repository` → `source`, `license` →
  `licenses`), which is the only metadata channel GHCR exposes — it does not serve
  the referrers API. Fields a module does not declare are omitted rather than
  written empty. An HTTP registry publish stores the manifest verbatim, so nothing
  needs translating there.

  These are descriptive, never addressing: nothing resolves, fetches, caches, or
  publishes by them, so identity remains the ref. The field is `repository` rather
  than `source` because `source:` already means "where to fetch a dependency from"
  inside the `imports` map.

- 0368e6f: Require a full repository in an OCI publish destination.

  `telo publish oci://<host>` used to default the repository to
  `<metadata.namespace>/<metadata.name>`. That contradicts identity-is-the-ref:
  the repo is a location and the manifest's namespace/name is a label, so the
  default was wrong whenever the two differ — and it silently pushed to a
  namespace derived from metadata rather than one the publisher owns. Publishing
  `std/console` to `oci://ghcr.io` aimed at `ghcr.io/std/console`, under a `std`
  org nobody controls.

  A host-only destination is now a hard error naming the expected form, so the
  repository is always stated explicitly.

- 0368e6f: Pin `oci://` imports on publish, restoring the integrity chain for OCI modules.

  `fetchManifestHash` recognised only bare registry refs and `http(s)` URLs, so an
  `oci://` import fell through to "cannot hash non-remote import" and `telo
publish` skipped it as best-effort-unresolved. Published OCI artifacts therefore
  carried unpinned dependencies, and the Merkle chain that makes an importer's
  hash transitively cover its dependencies stopped at the first OCI ref — leaving
  integrity to rest on registry trust alone, contrary to the inline hash being
  authoritative across transports.

  Hashing moves onto the `Transport` interface as `manifestHash(ref)`, so each
  transport hashes exactly what its own `read()` verifies — registry/HTTP the raw
  response bytes, OCI the UTF-8 encoding of the `telo.yaml` extracted from the tar
  layer — and a pin written at publish always matches at import. `fetchManifestHash`
  is now transport dispatch rather than a scheme chain.

  That placement is the actual fix. The bug was the failure mode of a caller-side
  `isRegistryRef`/`http(s)`/else chain: a ref whose scheme nobody had added a branch
  for degraded silently to best-effort-unresolved. A fourth transport would have
  reproduced it identically. Since `manifestHash` is required on the interface, one
  cannot now be added without deciding what it hashes.

### Patch Changes

- 8af345f: Stop `telo install` printing a wait notice per controller.

  Package installs dedupe per alias, so N controllers are N `withInstallLock`
  calls against the same install root. They all contended through the filesystem
  lock: one won, and the rest polled `fs.open` for the duration of the install,
  each crossing the notice threshold and printing "waiting for controller install
  lock". A 52-controller `telo install` emitted 51 of them — while the holder was
  the very same process, which is not what the notice means.

  Same-process callers now queue in memory ahead of the filesystem lock, so
  exactly one reaches it per process. The notice regains its cross-process
  meaning, and the queued callers do no lock I/O at all.

- 8af345f: Bake `extends`-resolved schemas in the build-time validator warm.

  A `base:`-less `extends` child is validated at runtime against
  `merge(parent, own)`, but the warm pass compiled only the raw `schema:`. The
  validator cache is content-addressed, so those are different keys — every
  inheriting kind missed the warm on every boot, recompiling its validator and,
  on a read-only image, failing to persist it (`EACCES` writing
  `.telo/manifests/__validators/`).

  `precompileDefinitionSchemas` now also compiles the inheritance-resolved form,
  sharing `effectiveAuthorSchema` with the runtime stamp so the two keys cannot
  drift. The raw schema is still baked — it backs definitions that don't inherit
  and the `controller.schema` fallback path.

  The parent is resolved through the new `AnalysisRegistry.resolverForDefinition`,
  scoped to the DECLARING module. `extends` aliases are lexically scoped — a
  library writes `extends: Cache.Store` against its own import map and `Self.Host`
  against its own name — so a global resolver silently fails on both and bakes the
  un-merged schema, reintroducing the miss.

- Updated dependencies [0368e6f]
- Updated dependencies [8af345f]
  - @telorun/analyzer@0.38.0
  - @telorun/templating@0.10.1

## 0.47.0

### Minor Changes

- ec524cd: Enforce the `exports.kinds` gate statically. The analyzer's gate was dead code — it read `exports.kinds` off the `Telo.Import` doc, which has no such field, so the list was always empty and no unexported kind was ever rejected. `flattenForAnalyzer` now stamps the target library's resolved `exports.kinds` (re-exports included) onto each `Telo.Import` as `metadata.exportedKinds`, and the analyzer registers it, so `telo check` agrees with the kernel instead of being silently more permissive.

  An unexported kind now reports `KIND_NOT_EXPORTED` naming the module and its exported kinds, rather than an `UNDEFINED_KIND` whose "did you mean" echoed back the kind just rejected.

  `registerImport` / `registerModuleImport` take `kinds?: readonly string[]`, separating cases the previous empty array conflated: a declared gate (`["A"]`), a gate that exports nothing (`[]`), and a target declaring no `exports.kinds` at all (`undefined`, the legacy permissive default). This is the groundwork for making kinds private by default; that default is unchanged for now, since already-published module versions cannot gain the block retroactively.

  The gate is consulted before any definition-registry lookup. The registry is keyed `<module>.<Kind>`, so a library whose `metadata.name` equals the alias it is imported under made the raw kind string a valid key — the definition resolved directly and an unexported kind was accepted, while the kernel threw at boot.

  `resolveExportedKinds` distinguishes a module that declares no `exports.kinds` from one that declares an empty list, so a re-export (`exports.kinds: [Alias.Kind]`) whose source module is ungated still resolves, matching the kernel instead of rejecting a manifest that runs.

  `registerUngatedAlias` replaces the ungated form of `registerImport` for `Self` and the `Telo` built-ins. Those cross no import boundary and must never be gated; keeping them on a separate method leaves the legacy permissive import as the only remaining ungated `registerImport` call, so making kinds private by default is a single greppable site.

  `AnalysisRegistry.registerImport` takes the gate as optional too, and gains `registerUngatedAlias`, so IDE/editor consumers express the same three intents as the kernel.

### Patch Changes

- Updated dependencies [ec524cd]
  - @telorun/analyzer@0.37.0
  - @telorun/templating@0.10.1

## 0.46.0

### Minor Changes

- bd4f3ac: Add `queryPrompt` / `passagePrompt` to the `Embedding.Model` abstract.

  Prompt-tuned retrieval checkpoints (embeddinggemma, E5, BGE) expect each text
  wrapped in a fixed instruction that differs by retrieval intent. Feeding them
  raw text does not fail — it collapses the similarity spread, so ranking
  degenerates into noise. The templates are declared on the model, so the query
  and passage sides cannot drift apart, and backends apply them through the
  shared `applyEmbeddingPrompt` / `resolveEmbeddingPrompts` helpers. A template
  missing the `{text}` placeholder is rejected at boot.

  The kernel now stamps the inheritance-resolved author schema onto a definition
  that `extends` another kind, reusing the analyzer's `effectiveAuthorSchema`.
  Previously the analyzer accepted a field inherited from an `extends` parent
  while the kernel — validating against the child's own schema only — rejected
  the same resource at `create()`.

### Patch Changes

- Updated dependencies [bd4f3ac]
  - @telorun/analyzer@0.36.0

## 0.45.0

### Minor Changes

- d88a397: Federated discovery, phase 1 — the ingest/search spine behind the telo hub.

  - **analyzer**: browser-safe `manifestCacheKey` / `manifestCacheUrl` /
    `ociManifestCacheCoords` helpers plus `ManifestCacheSource`, resolving
    `oci://` imports against the hub's static manifest cache
    (`manifests.telo.sh`) with `#sha256-…` verification for pinned refs. The OCI
    ref grammar (`parseOciRef` / `isOciRef` / `OCI_SCHEME`) moves here from the
    kernel so the tracker's write key and the editor's read key share one source
    of truth. The throws-coverage check now reads `when:` clauses written with
    the `!cel` tag (previously only the inline `${{ }}` string form parsed).
  - **kernel**: `Transport.digest(ref)` — a cheap content-identity digest per
    version (OCI: `Docker-Content-Digest` via HEAD; HTTP: hash of the
    `telo.yaml` bytes) so the discovery tracker can detect re-pushed tags
    without re-downloading. OCI `tags/list` now follows pagination `Link`
    headers. New `TELO_EGRESS=public-only` egress guard refuses transport
    fetches to private/loopback/link-local/CGNAT hosts (SSRF guard for
    deployments that fetch registered, attacker-suppliable refs).
  - **cli**: `telo module digest <ref>` (the digest verb the tracker records and
    re-checks), `telo module manifest --json` (emits `{ ref, cacheKey,
manifest }` with the shared cache key), and `telo search "<query>"` /
    `telo search --kinds` — a thin client of the hub's `/search/*` endpoints
    (`TELO_HUB_URL`, default `https://telo.sh`).

### Patch Changes

- d88a397: Make the controller-install lock (`.telo/npm/.lock`) robust in containers.

  The staleness check probed the recorded holder PID for liveness, but PID
  identity is unreliable across container restarts and PID namespaces —
  deterministic PID reuse made an unrelated process (often the very process
  trying to acquire the lock) look like the dead holder on the same hostname, so
  a stale lock either deadlocked the boot or burned the full 5-minute wait before
  failing, all silently.

  The lock is now heartbeat-based: the holder refreshes the lock file's mtime
  every 5s while it works, and a waiter reclaims any lock whose mtime is older
  than 30s (holder crashed/killed/vanished). mtime age is the only reclaim
  signal — the `{pid, host}` in the lock body is diagnostics, never probed.
  Reclaim is an atomic `rename` to a unique tombstone, so two waiters that both
  observe a stale lock can't both reclaim it. A wait longer than 2s now prints a
  stderr notice instead of looking like a hang.

- Updated dependencies [56c810b]
- Updated dependencies [d88a397]
  - @telorun/analyzer@0.35.0

## 0.44.1

### Patch Changes

- Updated dependencies [cd3ec0b]
  - @telorun/analyzer@0.34.1

## 0.44.0

### Minor Changes

- 8c24da2: General kind inheritance: a `Telo.Definition` may now `extends` **any** kind —
  concrete or abstract — with single inheritance. A child that declares no own
  `controllers:`/template body inherits the parent's controller by delegation: the
  kernel evaluates the child's new `base:` mapping (CEL over `self`) and returns the
  native parent instance verbatim, so the child duck-types as its parent. Capability
  is inherited and immutable (`EXTENDS_CAPABILITY_MISMATCH` on a conflicting
  restatement); `x-telo-ref` slots accept a target kind and every kind that
  transitively extends it (Liskov-substitutable). With `base:`, the child's
  author-facing schema narrows to its own; without it, it is `merge(parent, own)`.
  `Telo.Abstract` is retained as the non-instantiable base. `EXTENDS_NON_ABSTRACT`
  is removed. Both paths run end-to-end: `base:` narrowing and the no-`base:`
  additive merge (the child carries the parent's config fields directly). The
  analyzer statically validates `base:` against the parent config schema
  (`BASE_MISSING_REQUIRED` / `BASE_UNKNOWN_FIELD` / `BASE_SCHEMA_MISMATCH`), and the
  field map, `self` typing, and per-instance validation all resolve against the
  effective (inheritance-aware) schema. The http-client request controller now
  resolves a `client` slot through the live instance so an inherited Client works
  inside a scope.

### Patch Changes

- Updated dependencies [8c24da2]
  - @telorun/analyzer@0.34.0
  - @telorun/templating@0.10.1

## 0.43.0

### Minor Changes

- 9a92bf1: Add a `Transport` abstraction that owns everything ref-scheme-specific about a
  module's lifecycle — manifest read, full-artifact fetch, cache path, version
  list, and publish — and ship two implementations behind it: the existing HTTP
  registry (`RegistryTransport`) and a new OCI transport (`OciTransport`). The
  loader, cache, `telo upgrade`, `telo install`, and `telo publish` no longer
  branch on ref shape; they ask the transport registry which transport owns a ref
  and delegate, so adding a backend is "implement one interface and register it."

  `OciTransport` resolves and publishes `oci://host/repo@version` modules to any
  OCI distribution registry (GHCR / ECR / Docker Hub / Harbor) over a hand-rolled
  minimal client — pull/push manifest + blob, the `WWW-Authenticate` token
  handshake, and the ambient Docker credential chain (`~/.docker/config.json` +
  `docker-credential-*`). A module is one artifact: a single tar blob carrying
  `telo.yaml` and the `files:` payload, pushed under a standard OCI artifact
  manifest (`artifactType: application/vnd.telo.module.v1+tar`).

  `telo publish` gains a destination-first positional — `telo publish
<destination?> <paths…>` — whose scheme selects the transport (`oci://` → OCI,
  `https://` / bare host → HTTP registry, omitted → the default registry). Bare
  `telo publish .` is unchanged. Relative sibling imports are canonicalized
  against the destination (OCI: via the destination repo; HTTP: the sibling's
  `<namespace>/<name>`), pinned to the sibling's own version, and every derived
  ref is verified to resolve at its published location before publishing.

  Telo's inline `#sha256-…` hash stays authoritative across transports: the
  manifest is verified against it and the payload against the manifest's
  `filesIntegrity`, the same Merkle chain regardless of backend. A tamper failure
  is a distinct `IntegrityError` (always terminal, never a best-effort skip). The
  `isRegistryRef` shape-test now rejects any `scheme://`, so an `oci://…` ref can
  never be misrouted to the default registry or a garbage cache path. The tar and
  `filesIntegrity` helpers moved from the CLI into the kernel so both transports
  share one implementation.

### Patch Changes

- Updated dependencies [3961e35]
- Updated dependencies [b5a325f]
- Updated dependencies [9a92bf1]
- Updated dependencies [9a92bf1]
  - @telorun/analyzer@0.33.0
  - @telorun/templating@0.10.1

## 0.42.0

### Minor Changes

- 2ff9027: Add inline module integrity — remote imports may carry a `#sha256-<base64url>`
  fragment (or an `integrity:` sibling on the object form) that pins the fetched
  `telo.yaml` bytes. Every source `read()` (registry, HTTP, and the kernel's
  on-disk manifest cache) hashes the fetched bytes and fails the load on a
  mismatch — a terminal error, never a self-healing cache miss. A canonical
  `parseModuleRef`/`splitIntegrity` in the analyzer strips the fragment at every
  path-building site so it never pollutes fetch URLs or cache paths.

  Bundle modules (`files:` → `module.tar.gz`) pin their payload with a
  `filesIntegrity` field on the manifest — a canonical per-file content digest
  that `telo publish` writes and `extract` verifies before unpacking. Because the
  importer's hash covers the manifest, the payload is pinned transitively.

  `telo publish` pins each remote import to its dependency's hash (best-effort:
  unresolvable imports are warned, not fatal; `--frozen` makes them hard errors).
  `telo upgrade` re-pins on a version change and also pins already-current imports
  in place (so a rarely-changing module whose version never moves still gets a
  hash), both best-effort.

### Patch Changes

- b7d378a: Fix controller bundling still splitting a package's shared module when the
  package is loaded from its TypeScript source (`src/*.ts`). The shared-module
  externalization only kept `.js`/`.mjs`/`.cjs` siblings loose and inlined `.ts`
  ones — but published modules are loaded from `src/*.ts` under Bun, so a shared
  `.ts` module (e.g. record-stream's `journal-store`) was inlined per controller,
  giving each its own class copy. `instanceof` across the package's controllers
  then failed, surfacing at runtime as `RecordStream: invalid journal reference`.
  TypeScript extensions are now externalized like JS: the loose file is loaded by
  the same (TS-aware) runtime as the bundle, so a `.ts` sibling resolves and keeps
  one identity across the package's controllers.
- Updated dependencies [2ff9027]
  - @telorun/analyzer@0.32.0

## 0.41.0

### Patch Changes

- 721a241: Fix controller bundling duplicating a package's own shared modules. `telo install`
  bundles each controller entry separately, and the bundler inlined the package's
  relative imports — so a module shared across a package's controllers (e.g.
  `record-stream`'s `journal-store`, holding the `JournalStore` class and its
  process-local buffers) got a **separate copy per controller bundle**. `instanceof`
  across the package's controllers then failed and shared state split, surfacing at
  runtime as `RecordStream: invalid journal reference` when a `JournalSource` rejected
  a store created by the `Journal` provider.

  The bundler now externalizes the controller **package's own** relative modules —
  resolved to their real, runtime-loadable `.js` file and left loose beside the
  bundle — so Node loads one shared copy across every controller of the package (the
  intra-package analogue of the existing `@telorun/*` realm externalization). A
  dependency's own internal relative imports stay inlined (bundled), and any relative
  import that doesn't resolve to a loadable JS file is left to inline, so bundles
  never emit an unresolvable import. `node_modules` deps are still bundled (the
  cold-start target).

  - @telorun/analyzer@0.31.0
  - @telorun/templating@0.10.0

## 0.40.2

### Patch Changes

- 36af5f5: Surface YAML parse failures as error diagnostics. A document that fails to
  parse (e.g. an unquoted scalar containing `: ` that the parser reads as a
  nested mapping) previously produced a mangled `toJSON()` projection that
  static analysis silently accepted — `telo check` reported "passed" while the
  registry rejected the same file on push. The loader now aggregates every
  file's YAML `parseErrors` into `LoadedGraph.parseDiagnostics` (fatal `Error`
  diagnostics carrying the parser's line/column range), surfaced by `telo check`
  / `telo publish` / the editor / VS Code and treated as fatal by the kernel at
  load.
- Updated dependencies [36af5f5]
  - @telorun/analyzer@0.31.0

## 0.40.1

### Patch Changes

- Updated dependencies [5dd71ee]
  - @telorun/analyzer@0.30.1

## 0.40.0

### Minor Changes

- 4e5d861: Guard `process.env` against controllers bypassing declared bindings. Once the
  kernel boots it replaces the global `process.env` with a guardrail Proxy whose
  denied set is **derived from the manifest**: exactly the host env-var names the
  root Application binds via `variables` / `secrets` / `ports` (their `env:` keys).
  Such a key reads back `undefined` (and `'FOO' in process.env` / enumeration see
  nothing) even when the variable is set, and the first read of each logs a
  warning. Controllers must read those through `ctx.env` (the sanctioned snapshot
  the kernel threads in) or, preferably, the declared `variables` / `secrets`.

  Every **other** key passes through transparently (real value, no warning) — the
  kernel carries no allowlist of vendor env conventions. A bundled SDK reading its
  own configuration (`NODE_ENV`, `AWS_PROFILE` / `AWS_*` / `SMITHY_*`, `~/.aws`
  path lookups, `BUN_*`, the AWS Lambda execution-environment context, …) is
  undeclared, so it is untouched. The guarantee is narrow and honest: a controller
  cannot bypass a _declared_ binding by reading its raw env var. This is a
  guardrail, not an isolation boundary — in-process controllers can still reach the
  OS environment by other means; the `process.env` property is left non-writable so
  a casual `process.env = {…}` cannot drop it.

  The denied set is process-global and additive: several `Kernel` instances can
  boot in one process (the test suite runs child kernels in-process), and each
  unions its declared keys into the shared set even after the Proxy is installed.

  The kernel's own `TELO_*` / cache reads and its subprocess spawns (`npm`,
  `cargo`/`rustc`) use the real environment captured before the lock — shared on
  `globalThis` so a second in-process `@telorun/kernel` copy (the test suite loads
  its own to spawn child kernels) recovers it even when loaded after the lock,
  rather than capturing the Proxy and handing child spawns an env missing the
  denied keys. `analyzeOnly` loads never boot, so `telo check` / the editor / the
  analyzer are unaffected.

  The stdlib controllers that read host env use `ctx.env`: `config`
  (`Config.EnvironmentVariableStore`), `lambda` (Lambda mode detection),
  `mcp-client` (the spawned stdio child's environment), and `test` (the env the
  suite forwards to each spawned test kernel). These keep their existing behaviour
  and remain compatible with older kernels.

- 4e5d861: Remove the `env` CEL global. Manifests can no longer read raw host environment
  variables via `${{ env.X }}` — that path was long superseded by per-field `env:`
  bindings on typed `variables:` / `secrets:` / `ports:` entries.

  To reach a host variable, declare a typed root entry bound to it and reference
  the resolved value:

  ```yaml
  secrets:
    apiKey: { env: OPENAI_API_KEY, type: string, default: "" }
  # then: !cel "secrets.apiKey"
  ```

  The kernel no longer forwards `process.env` into the root module's CEL scope
  (`this.env` still feeds `variables`/`secrets`/`ports` resolution and the
  controller `ResourceContext`), and the analyzer drops `env` from the kernel
  globals, so `env.X` now fails static analysis as an undeclared reference. No
  deprecation shim — references must migrate to a declared `variables:`/`secrets:`
  entry.

### Patch Changes

- Updated dependencies [2d9323c]
- Updated dependencies [4e5d861]
  - @telorun/analyzer@0.30.0

## 0.39.1

### Patch Changes

- ef511d9: Fix `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` at resource init for any kind whose
  `Telo.Definition` schema carries an inline `${{ }}` template (commonly inside a
  field's `description` / `examples`) and whose controller does not export its own
  schema. The loader precompiles such templates into CompiledValue sentinels, so
  the schema reaching AJV held a non-string `description` and meta-validation
  threw "schema is invalid: …/description must be string" on a cache miss. The
  schema validator now canonicalizes CEL/template carriers to their bare source
  text before AJV compilation: sentinels collapse to their `source`, and a raw
  exact-form `"${{ expr }}"` string is reduced to the same bare `expr`. This both
  makes the schema AJV-valid and converges the build-time warm pass (raw strings)
  and the runtime (precompiled sentinels) onto one cache key, so the runtime hits
  the warmed `__validators` entry instead of recompiling — and failing to persist
  on a read-only image — every boot. Surfaced by `std/embedding-openai`
  `EmbedOpenai.Model`.

## 0.39.0

### Patch Changes

- ebca26a: Add a `CEL_IN_NON_EVAL_FIELD` analyzer diagnostic: a `!cel` (or `${{ }}`) in a field the runtime never evaluates — one with no `x-telo-eval` and outside every `x-telo-context` / `x-telo-step-context` / `x-telo-error-context` region — is now an error instead of passing silently. This closes the static gap that let a `!cel` `concurrency` on `Run.Projection`/`Run.Iteration` read as a literal and degrade to `[null, …]` at runtime. The check resolves eval-paths from both the resource's own schema and its capability abstract (so provider fields, all implicitly `x-telo-eval`, stay live) and stops at nested inline `{ kind }` resource boundaries (their CEL is governed by their own kind).

  `x-telo-eval` path handling now lives in `@telorun/analyzer` and is re-imported by the kernel, so the runtime and the analyzer share it rather than re-implementing it. Both halves are shared: `buildEvalPaths` (schema → eval paths) and the containment rule `evalPathCovers` (does an eval path cover a concrete path). The analyzer's coverage check (`evalPathsCover`) and the kernel's compile/runtime exclusion (`isExcluded`) both route through `evalPathCovers`, so a change to the matching semantics applies to both at once. The kernel's `expandPaths` keeps its own tree-walk for expansion (it mutates the value tree, not a coverage test), structurally consistent with the shared rule because eval paths are property-only.

- d84a585: Unify glob matching across the monorepo onto a single dependency-free engine in a new `@telorun/glob` package. It exports `selectByPatterns` (plus `HARD_IGNORE` / `DEFAULT_IGNORE` / `GLOB_PRUNE_DIRS`) as the one matcher used everywhere a `.gitignore`-style pattern set is resolved: `files:` bundling (`telo publish` + the editor run bundle), `include:` expansion (kernel `LocalFileSource` + the editor adapters), and test discovery (`@telorun/test`).

  This removes four divergent implementations — the kernel's `minimatch`, the editor's hand-rolled glob→regex, the test runner's own `globToRegex`, and an `ignore`-based pass — in favor of a small matcher implementing a documented **Telo glob** subset of gitignore. The subset and its exact behavior are pinned by a language-neutral conformance suite (`packages/glob/conformance/glob.json` + `README.md`) so any runtime (Node today; Rust / Go later) can reimplement it identically rather than chasing one library's quirks. The kernel drops `minimatch` and the CLI drops its direct `ignore` dependency; the matcher lives in its own package rather than the static analyzer, so consumers depend on it directly instead of reaching into `@telorun/analyzer` for a non-analysis primitive.

  The deny set is split into a non-overridable **hard** tier (`node_modules`/`.git`/`.telo`) and a soft, opt-out-able tier (`.telobundle.*`). `applyDefaultIgnore: false` (used by `include:` resolution to reach co-located partials) now only skips the soft tier — a broad `**` `include:` can no longer recurse into the manifest cache, and resolves identically in the kernel and the editor.

- Updated dependencies [ebca26a]
- Updated dependencies [d84a585]
  - @telorun/analyzer@0.29.0
  - @telorun/glob@0.2.0

## 0.38.0

### Minor Changes

- a125804: Give resources spawned by a templated kind a hierarchical identity, so the debug graph nests them under their parent and stops collapsing collisions.

  A `Telo.Definition` with a `resources:` block (e.g. `std/crud`'s `Crud.Resource`) expands into child resources whose `kind` + `name` are identical across every instance of the kind — two `Crud.Resource`s both spawn `SqlRepo.Read.reader`. The debug stream keyed nodes by name, so those children collided and only one appeared, with no link back to the owning resource.

  - **Kernel / SDK**: every resource now carries a full hierarchical `id` (`<owner.id>/<kind>.<name>`, or `<kind>.<name>` at the top level). A template controller stamps the owning resource onto the child context it registers its `resources:` into (`EvaluationContext.owner`), so the children's `Created` / `Initialized` / `Teardown` and dispatch events carry that `owner` and a unique `id`; dependency edges are id-qualified too. `ResourceContext.ownerPrefix` exposes the composing prefix so the identity stays unique when templates nest. The dependency-edge collector also skips `schema` for the system kinds whose `schema:` is definitionally a JSON-Schema contract (`Telo.Definition` / `Telo.Abstract` / `Telo.Type`): a `{kind, name}`-shaped value in a schema `examples` block is documentation data, not a `!ref`, and previously surfaced as a phantom dependency edge (e.g. every `Telo.Definition` wiring itself to a resource named in its example). Other kinds' `schema` fields are still walked, so a genuine `schema: !ref X` resolves.
  - **Resolved properties**: each `Created` event now also carries `properties` — the resource's config "after templating", with compile-time `${{ }}` / `!cel` reduced to concrete values, resolved `!ref`s (and injected live instances) shown as `{kind,name}`, deferred runtime expressions as their `${{ source }}` text, and known secret values scrubbed to `[secret]`. The node detail panel renders it as a **Properties** section above Inputs/Outputs.
  - **Wire** (`@telorun/debug-wire`): lifecycle and dispatch payloads gain `id` on the resource `ref` and an optional `owner` pointer (`WireOwner`, `WireResourceRef`, `LifecyclePayload`); `Created` adds `properties`. Additive — a legacy producer that omits `id` falls back to name-keyed identity.
  - **Debug UI**: the Graph view keys nodes by `id` and renders a templated resource as one node with an "n internal" badge. Clicking it opens a drill-down panel showing that resource plus the children it spawned (`subtreeGraph`), wired into a tree — the children connected by their own dependency edges, and the parent linked by a dashed ownership edge only to children not already reached through a sibling (so a handler reached via the Http.Api isn't also tied directly to the parent). Drilling into a child pushes another panel onto a cascading stack (recursive to any depth); panels beneath peek out on the left and click to pop back, so the main canvas never reflows. The node-detail aside now scrolls as one unit — previously its flex body collapsed each inputs/outputs payload into a tiny nested scrollbar.

### Patch Changes

- Updated dependencies [a9ac4ba]
  - @telorun/analyzer@0.28.1
  - @telorun/templating@0.10.0

## 0.37.0

### Minor Changes

- 5ea5ff3: Reconcile module versions to one version per identity within an import graph.

  When the same `<namespace>/<module-name>` is reached at multiple versions (a diamond import), the loader now collapses them onto a single version before any controller, definition, or kind is registered — fixing the spurious `DUPLICATE_IMPORT_ALIAS` and the silent last-writer-wins controller collision that two versions of one module previously caused.

  - Same major → the highest version wins (a non-lossy hoist given the additive-only pre-1.0 policy), reported as a `MODULE_VERSION_HOISTED` warning on the lower-version import line.
  - Different major → a fatal `MODULE_VERSION_CONFLICT`; `telo run` refuses to start and `telo check` errors.
  - Same version from two sources with differing content → a `MODULE_VERSION_HOISTED` warning; identical content is deduplicated silently.

  Reconciliation lives in the shared analyzer loader, so `telo check`, the kernel runtime, and the editor all resolve the same single version. `LoadedGraph` gains `overrides` and `versionDiagnostics`.

### Patch Changes

- 5ea5ff3: Inject manifest sources into the `Loader` constructor instead of constructing built-ins inside it.

  `new Loader(...)` now takes `(sources: ManifestSource[], options?: { celHandlers? })` — the caller (composition root) decides which concrete sources exist and supplies them. The previous behaviour of self-constructing `HttpSource`/`RegistrySource` (gated by `includeHttpSource`/`includeRegistrySource` flags) and the `extraSources`/`registryUrl` init options are removed. A new exported `defaultSources(registryUrl?)` bundles the browser-safe built-ins (HTTP + registry) for the common case, so consumers compose them explicitly: `new Loader([localFileSource, ...defaultSources(registryUrl)])`.

  This removes a dependency-inversion violation: the `Loader` now depends only on the `ManifestSource` abstraction and no longer imports concrete source implementations.

- Updated dependencies [5ea5ff3]
- Updated dependencies [5ea5ff3]
  - @telorun/analyzer@0.28.0

## 0.36.0

### Minor Changes

- dded615: Templated definitions can now produce a mountable HTTP surface, and their dispatch targets are created once instead of per call.

  - **`mount:` template dispatch** — a `Telo.Definition` with `capability: Telo.Mount` may declare `mount: <child>` (sibling to `invoke:` / `run:` / `provide:`) naming a `resources:` entry that is itself a `Telo.Mount` (e.g. an `Http.Api`). The template instance's `register()` delegates to that persistent child, so a library can ship a self-contained, declarative HTTP resource. The analyzer validates the new field (`MOUNT_ON_NON_MOUNT`, `MOUNT_DISPATCHER_CONFLICT`, `MOUNT_TARGET_UNKNOWN`, `MOUNT_TARGET_NOT_MOUNTABLE`).
  - **Persistent dispatch targets** — the template controller no longer re-creates its `invoke:` / `run:` / `provide:` target on every call (`withEphemeral` is removed). Every `resources:` entry is created once at `init()` and reused; per-call data flows exclusively through the top-level `inputs:` sibling. A resource body may reference only `self`; `${{ inputs.* }}` inside a target body is no longer supported (move it to the top-level `inputs:`).
  - **Library-scoped child resolution** — a template's `resources:` are spawned in a child context rooted on the _defining_ library's module context (new `EvaluationContext.spawnChildContext()`), so their internal kind aliases and `!ref`s resolve against the library's own imports rather than the consumer's.
  - **http-server** — a route declared at `/` now sits at the mount root (`/todos` + `/` → `/todos`) instead of a trailing-slash variant Fastify treats as a distinct, unmatched URL, so collection-style mounts respond at the mount path itself.

### Patch Changes

- Updated dependencies [dded615]
  - @telorun/analyzer@0.27.0
  - @telorun/templating@0.10.0

## 0.35.0

### Patch Changes

- Updated dependencies [12f6d6f]
  - @telorun/analyzer@0.26.0

## 0.34.0

### Patch Changes

- Updated dependencies [d7fda97]
  - @telorun/analyzer@0.25.0
  - @telorun/templating@0.10.0

## 0.33.0

### Minor Changes

- 95f168e: Cache, rate-limit, and background-task primitives, plus a comprehensive URL-shortener example.

  - New `cache` family: the backend-pluggable `Cache.Store` abstract with `Cache.Lookup` / `Cache.Entry` (freshness-aware: `ttl` fresh window + optional `staleTtl` grace window, `state` of `miss`/`fresh`/`stale`) and the `Cache.View` read-through decorator (single-flight background revalidation). Backends ship as `cache-memory` (`CacheMemory.Store`) and `cache-redis` (`CacheRedis.Store`, with observable degrade-to-`fallback`).
  - New `rate-limit` module: `RateLimit.Guard`, a non-throwing sliding-window limiter whose counters live in any `Cache.Store`.
  - `run` gains `Run.Detach` (generic, zero-config fire-and-forget).
  - SDK + kernel: `ResourceContext.runDetached(fn)` runs a function detached from the caller's cancellation/trace scope; the kernel tracks each detached task against its owning resource and drains it (bounded) when that resource tears down, routing failures to the EventBus. Used by `Run.Detach` and `Cache.View`'s background revalidation.
  - `http-server`: `Http.Server.trustProxy` and a derived `request.ip` in the handler CEL context (canonical client address for rate-limit keys).

### Patch Changes

- 95f168e: Fix `ERR_RESOURCE_NOT_INVOKABLE` when mounting an imported library's `Http.Api` whose route handler is a library-internal resource.

  Phase-5 dependency injection now defers a resource whose **local** (`!ref name`) reference points at another resource that is registered in the same context but not yet initialized, mirroring the existing cross-module (`!ref Alias.name`) deferral. Previously such a local ref was silently left unresolved when create-success order diverged from init order — e.g. an importer that preloads the `Http.Api` controller lets the API create and inject before its internal handler's controller has loaded — leaving the handler slot as a raw `{kind, name}` sentinel that failed at request time. `PreInitHook` gains an `isPending` predicate so the injection walk can tell a pending dependency apart from a genuinely absent reference.

  - @telorun/analyzer@0.24.1
  - @telorun/templating@0.10.0

## 0.32.0

### Minor Changes

- a8c99ab: Generic dispatch tracing: trace every capability dispatch (invoke and run) through one instrumented chokepoint and carry trace data in a structured event payload instead of the event name.

  - Dispatch events drop the kind from the name (`<name>.Invoked` / `.Run`, plus error/cancel variants). The payload now carries `{ spanId, parentSpanId, capability, phase, outcome, ref: { kind, name }, … }`; consumers read the payload and never parse the dotted name. Lifecycle events (`Kind.name.Created` / `.Initialized` / `.Teardown`) are unchanged.
  - `run()` is now span-instrumented like `invoke()`: it mints and propagates a trace id, so Runnables (e.g. a `Run.Sequence` boot target) appear in the trace and their nested invokes re-parent correctly instead of detaching as false roots. Long-lived Services emit a `<name>.Running` start span. Run failures emit `<name>.RunFailed` (rethrown, never swallowed).
  - Invoke/run emit a `<name>.Invoking` / `.Running` start span when tracing is on.
  - SDK: new `REF_IDENTITY` / `stampRefIdentity` / `getRefIdentity`. The kernel stamps a resolved `!ref`'s kind+name onto the injected instance so `executeInvokeStep` routes pre-injected live instances through the traced chokepoint instead of calling `.invoke()` directly and escaping instrumentation.
  - The boot `targets` run is wrapped in an application span (`<appName>.Run`, `ref.kind: "Telo.Application"`), so the application is the trace root with its targets nested beneath. Pre-resolved `!ref` boot targets now dispatch through a new `EvaluationContext.runResolved` (the `run()` analog of `invokeResolved`) instead of calling `instance.run()` directly, so they emit their own run spans nested under the app.
  - A `Telo.Service`'s long-lived `run()` no longer establishes the cancellation/trace ALS scope (its token is delivered via the explicit `run(invokeCtx)` argument instead). This stops the boot scope leaking onto async resources the service creates — e.g. an HTTP server's socket — so inbound work (each request) starts as its own root trace with no inherited boot cancellation token, instead of nesting under the bootstrap trace. Runnables keep the ALS scope so their steps still nest and inherit cancellation.
  - `EventBus.emit` short-circuits in O(1) when there are no subscribers, keeping the always-through-the-chokepoint dispatch effectively free when nobody is listening.
  - OpenTelemetry-ready trace model: every span carries a `traceId` (OTel-compatible 16-byte hex), minted at the root and inherited by descendants, so an exporter groups a trace without walking the parent chain. New generic `ctx.openSpan(base, { ref, label, attributes, inbound? })` primitive opens an inbound-boundary span (capability `"request"`) that roots its own trace; `inbound` allows continuing an upstream distributed trace later. The `TracePayload` gains `traceId`, `label`, and `attributes`.
  - `http-server`: each inbound request opens a request span attributed to the `Http.Api` and labelled with the route (`"POST /feedback"`, attributes `{ method, path }`); the handler invoke and its subtree nest under it, as a trace separate from the bootstrap.
  - Trace context capture: a trace's root span carries `payload.context` — a redacted snapshot of the CEL root scope available to the trace (`variables`, `resources` snapshots, `ports`, and `secrets` with values masked to `"[secret]"`; host `env` omitted). Lets a debug consumer see what data an execution could reference beyond its own inputs/outputs. The UI renders it as an "Available context" section on the root node.

### Patch Changes

- @telorun/analyzer@0.24.1
- @telorun/templating@0.10.0

## 0.31.0

### Minor Changes

- b41012f: kernel: invocation events now carry richer debug data. `<Kind>.<Name>.Invoked` is now `{ inputs, outputs }`, and the failure/cancellation events (`InvokeFailed`, `InvokeRejected`[`.Undeclared`], `InvokeCancelled`) gain an `inputs` field — so a consumer sees what a call was given on both the success and failure paths.

  Additionally, a new opt-in **invocation tracer** (`Kernel.setTracing(true)`, flipped on by the CLI debug server while attached) mints a monotonic `invocationId` per call and emits `invocationId` / `parentInvocationId` in event **metadata**, letting a consumer rebuild the call tree. Tracing is off by default and costs nothing — the zero-allocation dispatch fast path is preserved when no consumer is watching.

  Existing event fields are unchanged, but note the **exposure expansion**: `inputs` now joins `outputs` in what a `*` event consumer receives and what the CLI's `--debug` writes to `.telo.debug.jsonl`. Payloads are not secret-redacted (the `--inspect` endpoint already warns of this), so an invoke argument carrying a resolved secret — a DB password, an API key — is now persisted where before only outputs were. This is gated on a debug consumer being attached, but it is a real widening of the on-disk surface; redaction driven by the kernel's `secretValues` is a possible follow-up.

### Patch Changes

- @telorun/analyzer@0.24.1
- @telorun/templating@0.10.0

## 0.30.2

### Patch Changes

- 912044a: Controller bundles now define `require` via a `createRequire` banner, so a bundled CJS dependency that calls `require()` of a Node builtin (e.g. `tar-stream`'s `require("events")`, `yaml`'s `require("process")`) no longer throws "Dynamic require of X is not supported" when the ESM bundle is imported. The directory-relative safety guard runs against esbuild's raw output, before the banner is prepended, so it is unaffected.

## 0.30.1

### Patch Changes

- Updated dependencies [0c16f41]
  - @telorun/templating@0.10.0
  - @telorun/analyzer@0.24.1

## 0.30.0

### Minor Changes

- cce2caa: Transparent npm-controller bundling, on by default (kill-switch: `TELO_CONTROLLER_BUNDLE=0`). The npm loader collapses a controller's loose `node_modules` dependency tree into one esbuild bundle, written next to the controller's entry, so cold-start import reads a single file instead of hundreds — cutting the boot latency that dominates baked images. The controller PURL is unchanged (`pkg:npm/...`); bundling is a load-time cache over npm resolution, not a delivery format. Native packages (and the `@telorun/*` framework + the realm `@telorun/sdk`) are auto-externalized and resolve at runtime through the entry's own `node_modules`, so the full install is kept and externals can't diverge. It's a pure accelerator: esbuild is an optional dependency imported on demand, and any miss falls back to the loose import with identical behavior — esbuild absent, a read-only cache, a symlinked (`local_path`) dev install whose realpath escapes the install root, a CJS controller entry (whose named exports esbuild can't lift), an unbundleable controller, or a controller whose bundle would resolve assets relative to its own directory (`import.meta.url` / `__dirname`), which can't be safely relocated. Cached bundles are re-checked against that last guard on load, so an unsafe one self-heals to the loose import.

### Patch Changes

- Updated dependencies [aaa760d]
- Updated dependencies [aaa760d]
  - @telorun/analyzer@0.24.0
  - @telorun/templating@0.9.0

## 0.29.0

### Minor Changes

- b4e6ac8: Lazy controller loading. A `Telo.Definition`'s controller is now imported on the first instantiation of its kind rather than eagerly at definition-init, so a manifest that imports a broad module (e.g. one declaring both a Postgres and a SQLite connection kind) no longer pays the import/eval cost of controllers it never instantiates — cutting cold-start boot latency. Hostability is still verified eagerly at definition-init (the package/bundle must resolve), so a controller that can't load at all still fails fast at boot; only the expensive `import()` and the controller's `register()` hook are deferred. The `ControllerLoading`/`ControllerLoaded` events for a kind now fire on its first instantiation, with the duration measuring just the import. `ControllerLoader` gains a `resolve()` method (resolve without importing) alongside `load()`.

## 0.28.0

### Minor Changes

- d59e847: Debug UI now links to the running application's exposed ports.

  - `@telorun/debug-ui`: `DebugPanel` takes an `endpoints` prop and renders each as
    a link in its header (tcp → clickable `http://host:port`, udp → plain label).
    New `AppEndpoint` type + `endpointHref` / `endpointLabel` helpers (browser-safe,
    no runner/kernel dependency). The standalone `DebugWatcher` sources endpoints
    from the producer's `/json/version` handshake, filling a blank host from the
    page origin so the link points where the viewer reached the server (localhost
    locally, the bound host remotely).
  - `@telorun/kernel`: new `Kernel.getResolvedPorts()` — the root Application's
    resolved `ports:` (integer + declared protocol per name), available after
    `load()`. Empty when the root declares no ports.
  - `@telorun/cli`: the `--inspect` server advertises the app's resolved ports as
    `appEndpoints` in its `/json/version` handshake. The UI now opens once the
    ports are known (deferred from server start to first load), so the discovery
    handshake already carries the endpoints.

  The editor (private) renders the same links inside `DebugPanel` from its resolved
  run endpoints, replacing the separate chips in the run-view header.

### Patch Changes

- Updated dependencies [d59e847]
  - @telorun/analyzer@0.23.2

## 0.27.0

### Minor Changes

- 9ef48a6: Move the `--debug` event log out of the kernel into the CLI. The kernel no
  longer monkeypatches `EventBus.emit` with an always-installed streaming wrapper;
  debugging is now a plain `kernel.on("*", …)` subscriber (`DebugEventSubscriber`,
  attached by the CLI only when `--debug` is set). A normal run registers no `*`
  listener, so the event bus carries zero added overhead.

  Serialization is cycle- and value-safe and logs only plain data. Stream-bearing
  payloads (e.g. an Invocable's `{ outputs: { output: Stream } }`) whose
  async-generator closures form reference cycles previously threw `cannot serialize
cyclic structures` and dropped the event. Live runtime objects — a resolved
  `!ref` is a controller instance whose `.ctx` back-references the whole Kernel —
  previously serialized into multi-megabyte heap dumps. Now: a resolved `!ref`
  renders as the `{ kind, name }` reference it stands for; every other live object
  collapses to a one-token `[ClassName]` / `[Stream]` / `[Circular]` marker;
  object/array literals still log in full.

  BREAKING (kernel public API): `EventStream`, `Kernel.enableEventStream`,
  `Kernel.disableEventStream`, and `Kernel.getEventStream` are removed. The CLI was
  the only consumer.

- 9ef48a6: Emit symmetric resource lifecycle events during init. Each resource now emits
  `<Kind>.<Name>.Created` after its instance is constructed and
  `<Kind>.<Name>.Initialized` after `init()` + `snapshot()` complete, mirroring the
  existing `<Kind>.<Name>.Teardown`. The debug event stream previously showed only
  teardown for individual resources, never their creation/initialization.

  The `Created` event advertises the resource — `{ resource: { kind, name, module },
dependencies: [{ kind, name, alias? }] }` — where `dependencies` are the resolved
  `!ref` targets in the resource's config. This is the data a debug-UI resource
  graph is built from.

## 0.26.1

### Patch Changes

- 5973024: Fix scope resolution for route handlers of an `Http.Api` (or any composer) that
  is defined in a library and mounted/consumed by another module. The library's
  inline `kind:` handlers and their `!ref`s are anonymous children of the
  declaring document and now resolve against that library's import map rather than
  the consumer's.

  - Analyzer: top-level kind validation and throws-union/`catches:` coverage now
    resolve a resource's kind aliases in its own `metadata.module` scope (falling
    back to the consumer's), mirroring the existing nested-inline and reference
    paths. This removes false `UNDEFINED_KIND` and `UNBOUNDED_UNION_NEEDS_CATCHALL`
    diagnostics for imported-library handlers.
  - Kernel: imported libraries now initialize their resources in dependency
    (topological) order, like the root context, so a dependent (e.g. an `Http.Api`
    whose inline handler is extracted to a sibling resource) no longer runs Phase 5
    injection before its dependency is created — which previously left the handler
    ref unresolved and produced `ERR_RESOURCE_NOT_INVOKABLE` at request time. A
    circular dependency purely among a library's own resources (invisible to the
    root graph) is now surfaced as `ERR_CIRCULAR_DEPENDENCY`, mirroring the root.

- a592710: Apply a `Telo.Library`'s declared `variables` / `secrets` `default:` values when
  the importer provides no override. Previously the import controller seeded the
  child scope only from the importer-supplied inputs, so a contract variable with a
  `default:` but no override reached the library's `${{ variables.X }}` templates as
  a missing key (`No such key: X` — value was an empty object `{}`), even though
  static analysis validated the reference against the defaulted contract. This
  mirrors the root Application's env defaulting; child modules remain isolated from
  the host environment, so the resolved value is the importer's override else the
  library default.
- Updated dependencies [5973024]
  - @telorun/analyzer@0.23.1

## 0.26.0

### Minor Changes

- 1ddd803: Add a single, threaded cache-root resolution and a read-only cache mode for ephemeral runs.

  - **`TELO_CACHE_DIR` reinstated** as the override for the `.telo` cache root, resolved once per load via the new `resolveCacheRoot(entryUrl)` and threaded to the manifest cache, compiled validators, analysis stamp, and npm install root — no consumer re-derives it or reads the env independently. `Kernel.load` gains a `cacheDir` option so a CLI caller resolves it once and the kernel reads no env.
  - **`telo run --no-cache-write`** (kernel `writeCache: false`) keeps the cache read-only: baked validators/manifests are still loaded, anything uncached validates in-memory, and nothing is persisted — so a read-only, ephemeral session rootfs validates without touching (or failing to write) the cache. Validation errors still surface normally.
  - **SDK**: `ResourceContext` gains `getInstallRoot()`, the threaded npm install root, so controllers honour a relocated cache root.

### Patch Changes

- @telorun/analyzer@0.23.0
- @telorun/templating@0.8.0

## 0.25.0

### Minor Changes

- c89e79b: feat(kernel,analyzer): transitive re-export of exported instances and kinds

  A `Telo.Library` may now re-export both an instance and a kind it reaches through one
  of its own imports, using plain dotted names (the `!ref` tag is not allowed in
  `exports.resources`):

  ```yaml
  exports:
    resources:
      - Migrate # export a locally-owned instance
      - Domain.Db # re-export the instance reached via this lib's `Domain` import
    kinds:
      - Greeting # export a locally-defined kind
      - Domain.Thing # re-export a kind imported from `Domain`
  ```

  A consumer importing the library as `Api` then references `!ref Api.Db` /
  `kind: Api.Thing`. Re-export composes to arbitrary depth (`app → api → domain → …`)
  because each hop just re-declares `<PrevAlias>.<Name>` / `<PrevAlias>.<Kind>`,
  and resolution stays O(1) regardless of depth: each import builds flattened export
  tables that copy the owner's terminal getter / canonical kind by reference, so a
  lookup never walks the chain. The analyzer forwards re-exported instances and kinds
  transitively (fixpoint over the import graph) so `telo check` resolves them too,
  keeping static analysis and runtime in agreement, and the `exports.kinds` gate still
  rejects kinds that aren't re-exported. Bare-string `exports.resources` entries keep
  working as local exports.

### Patch Changes

- c89e79b: fix(kernel,sql): resolve cross-module/runnable boot & step targets that passed `telo check` but failed at runtime

  Three "green check, red run" defects in cross-module dispatch:

  - A boot `target` that is a `!ref` to a `Run.Sequence` threw `Resource not found
for invocation: undefined.invoke`. The boot runner matched the inline-invoke
    branch on any target exposing `invoke()` before the runnable branch — but a
    live `Run.Sequence` instance exposes both `run()` and `invoke()`. Guard the
    inline-invoke branch with `!isRunnableInstance(target)` so a live instance runs
    via `run()`.
  - A `Run.Sequence` step `invoke: !ref X` (or boot inline-invoke) targeting a pure
    `Telo.Runnable` threw `does not have an invoke method`, even though the step
    schema explicitly accepts `telo#Runnable`. `invoke`/`invokeResolved` now fall
    back to `run()` when the resolved instance has no `invoke()` (side effects only,
    no result), honoring the declared contract.
  - `Sql` connection refs (`connection: !ref Domain.Db`) reached through a nested
    import boundary failed with `Resource 'Db' not found in module context`. The
    resolver ignored the `alias` on a cross-module ref and did a bare local lookup;
    it now routes alias-qualified refs through `resolveImportedInstance` (mirroring
    the http-client client ref).

- 1098ad0: fix(kernel): version-scope controller installs and fully warm the validator cache so read-only (k8s) boots write nothing

  Two "green install, red run" defects surfaced when running a baked image on a
  read-only rootfs (the k8s runner), where any post-`telo install` write is fatal
  (`EROFS`):

  - **Version collision in the flat install root.** When a manifest graph
    referenced the same controller npm package at two versions (e.g. an app using
    `@telorun/mcp-client@0.4.0` directly while an imported library pins `0.3.1`),
    the single flat `node_modules` could hold only one — the last `npm install
--save` clobbered the other. At runtime the definitions pinned to the missing
    version failed the install fast-path and fell into `withInstallLock`, writing
    `<root>/.lock` and aborting the boot. Each `name@version` is now installed
    under a distinct npm alias (`npm install <alias>@npm:<name>@<version>`), so all
    versions coexist in one install root — mirroring the per-`(name, version)`
    identity of a Telo module singleton, and how npm/cargo/go coexist incompatible
    versions. `@telorun/sdk` stays exempt (real name, single hoisted copy) so
    realm-collapse is unaffected.

  - **Validator cache under-warmed.** `telo install`'s analyze-only warm compiled
    only the static-analysis validators, so the runtime recompiled every
    per-resource config validator during instantiation and failed to persist them
    read-only (noisy `validator cache write failed` on stderr). The warm pass now
    pre-compiles every `Telo.Definition` schema (from the static manifests) plus
    the framework/builtin controller schemas (from the registry). The validator
    cache _key_ also normalizes CEL/template sentinels to their original `source`,
    so a schema that embeds `!cel`/`!sql` tags (in `examples`, `description`, or
    anywhere else) hashes identically whether it arrived as parse-time
    `{__tagged}` sentinels (build-time warm, raw analysis graph) or compile-loader
    `{__compiled}` values (runtime). Only the key is normalized — AJV still
    compiles the full schema, and structural keys are never dropped, so a property
    literally named `description`/`examples` keeps its own schema in the key.

- 4794671: fix(kernel,analyzer): evaluate import `variables`/`secrets` against the importer's config

  An import's `variables:`/`secrets:` values that contained CEL expressions (`${{ }}` or
  `!cel`) were baked into the child library context **verbatim** — as unevaluated
  compiled-value objects — instead of being evaluated against the importing module. So
  config could not flow from an application through intermediate libraries into leaf
  libraries: a nested `dbFile: "${{ variables.dbFile }}"` reached the leaf as an object and
  crashed the consumer (e.g. `Sql.SqliteConnection`: `path must be of type string, got
object`).

  Import inputs are now evaluated against the **importing module's `variables`/`secrets`**.
  Resolution is eager and per-hop — each importer resolves its child's inputs from its own
  already-settled config — so a value flows `app -> lib -> lib` at any nesting depth and a
  leaf reads `variables.X` as an O(1) concrete lookup, with no chain-walk.

  Import inputs are a config-only contract: the analyzer now type-checks these expressions
  against the importer's `variables`/`secrets` (catching typos and fixing the prior
  wrong-scope `!cel` false positive), and rejects `resources`/`env`/`ports` references —
  runtime value-flow surfaces are deliberately out of scope here. To pass an env-derived
  value into a library, bind it to a typed root `variables:`/`secrets:` entry and forward
  `${{ variables.X }}` / `${{ secrets.X }}`.

- Updated dependencies [c89e79b]
- Updated dependencies [4794671]
  - @telorun/analyzer@0.23.0

## 0.24.2

### Patch Changes

- 004a848: Warm analysis caches at `telo install` time so a prebuilt image boots without re-deriving them.

  `kernel.load` now accepts an `analyzeOnly` option that runs the static-analysis pre-flight and persists its caches (the `.validated.json` analysis stamp and the compiled `__validators/` schema cache) but stops before module instantiation, target wiring, and application-env resolution. It also pre-compiles the application-env residual validators (`variables`/`secrets`/`ports`), which the runtime would otherwise recompile on every boot. `telo install` invokes this offline `kernel.load` to bake the caches onto a writable filesystem, so the runtime `load()` on a read-only session rootfs hits the stamp and skips the validation walk instead of failing to persist the caches (EROFS/ENOENT) on every boot.

## 0.24.1

### Patch Changes

- 9a305e6: Resolve `!ref` sentinels inside imported `Telo.Library` resources. The
  import-controller registered a library's runtime manifests without running the
  normalization pass the root load performs, so a `!ref` between two resources in
  the same library (e.g. `Sql.Migrations.connection: !ref Db`) reached its
  controller as a raw `{__tagged, engine: "ref", source}` sentinel and Phase-5
  injection silently skipped it. The controller now normalizes child manifests in
  the library's own alias scope before registering them, threading the
  analysis-flattened graph as cross-module resolution targets so a library that
  references its own sub-imports' exports (`!ref SubAlias.name`) resolves too.

## 0.24.0

### Minor Changes

- ee8926f: Unify resource references on the `!ref` YAML tag. The object form `{ kind, name }`
  and bare-string references are removed: the analyzer rejects them up front
  (`INVALID_REFERENCE_FORM`) and `!ref <name>` / `!ref <Alias>.<name>` is the only
  authored shape. `resolveRefSentinels` now resolves `!ref` sentinels across the
  whole manifest tree (including step `invoke`s and refs nested in inline
  definitions), so every consumer sees the uniform resolved shape. The
  http-server mount slot is renamed `mounts[].type` → `mounts[].mount`, and the
  mcp transports / clients read their Phase-5-injected ref instances directly.

  Schema validation (analyzer and kernel) now drops the stale scalar `type` a ref
  slot may still pin (older published modules encode references as `type: string`)
  before running AJV, so a resolved reference object validates against a legacy
  `x-telo-ref` slot. This keeps an app that consumes a not-yet-republished
  dependency analyzable and bootable during the migration. Object-typed ref slots
  that also accept an inline value (e.g. `inputType` / `outputType`) are left
  untouched.

  `Run.Sequence` reference slots are brought onto the same enforcement path: a
  step `invoke` and a scope `targets` entry now require a `!ref` (the `targets`
  slot gains an `x-telo-ref` constraint and the `with` scope's visibility extends
  to `/targets`), so a bare-string ref at either is rejected with
  `INVALID_REFERENCE_FORM` at `telo check` — uniform with `Telo.Application`
  targets — instead of failing as an obscure runtime error. The controller reads
  the resolved reference rather than a bare name.

### Patch Changes

- ee8926f: Bundle controller loader: self-heal a stale `node_modules/@telorun/sdk` realm
  symlink instead of leaving it broken. A link that points somewhere other than
  this kernel's SDK copy — e.g. the absolute host symlink a local run writes, then
  bind-mounts into a container where that target path is absent — is now detected
  (via `lstat`/`readlink`, which `existsSync` couldn't, since it follows the link)
  and replaced. Fixes `pkg:telo/local/js` bundled controllers failing to load with
  `Cannot find package '@telorun/sdk'` under `pnpm run test:docker` after a local
  test run.
- Updated dependencies [ee8926f]
  - @telorun/templating@0.8.0
  - @telorun/analyzer@0.22.0

## 0.23.0

### Minor Changes

- 8586b39: Resolve resource references uniformly across import boundaries and execution scopes.

  - **http-server**: `mounts[].type` is now an injected `Telo.Mount` reference (`!ref <name>`, or `!ref <Alias>.<name>` for a mount exported by an imported library) instead of a dotted kind-string. The server consumes the live injected instance, so an `Http.Api` / `Mcp.HttpEndpoint` defined in another library can be mounted across the boundary. The bare `Kind.Name` string form is removed.
  - **s3**: `bucketRef` is now an `x-telo-ref: "std/s3#Bucket"` slot (`!ref <bucket>` / `!ref <Alias>.<bucket>`); controllers consume the injected `S3.Bucket` instance, so S3 operations can reference a bucket exported by another library. The `{ name }` form is removed.
  - **analyzer**: `resolveRefSentinels` recurses into `x-telo-scope` resources, so a `!ref` inside a scoped resource (e.g. a `Run.Sequence` `with:` server's mount) is canonicalized to `{kind, name}` like any top-level slot.
  - **kernel**: Phase-5 dependency injection targets the (compile-CEL-expanded) resource the controller actually receives, so injected instances reach reference fields that also carry `x-telo-eval: compile` (e.g. `Http.Server.mounts`).
  - **sdk**: `CreatedResource` gains an optional `resource`, letting a factory return the expanded manifest the controller was created with.

- 2292a84: Upgraded cel-js package to 7.6.1

### Patch Changes

- Updated dependencies [8586b39]
- Updated dependencies [2292a84]
  - @telorun/analyzer@0.21.0
  - @telorun/templating@0.7.0

## 0.22.0

### Minor Changes

- 06cfcbf: Add `telo cel functions` (list the CEL standard library — `--json` for tooling) and `telo cel eval "<expr>" [--context <json>]` (evaluate a CEL expression with the real Node handlers). Backed by a single-source CEL catalog: `@telorun/templating` now exports `celFunctionCatalog()` / `CEL_FUNCTIONS`, and `buildCelEnvironment` registers from it so the documented surface can't drift from what's registered. `@telorun/kernel` exports `nodeCelHandlers` (the Node `crypto`/`Buffer` implementations) so the CLI's eval matches a real run.

### Patch Changes

- 06cfcbf: Instantiating an abstract kind directly (e.g. `kind: Sql.Connection`) now fails with a clear message — "Kind 'X' is abstract and cannot be instantiated directly; instantiate a concrete implementation: …" — listing the concrete kinds that extend it, instead of the generic "No controller registered". Adds `AnalysisRegistry.implementationsOf(kind)`.
- 06cfcbf: Expand the CEL stdlib:

  - **Time:** `nowIso(tz?)` (ISO-8601, UTC by default or in an IANA timezone), `today(tz?)` (`YYYY-MM-DD` in that zone), `nowMillis()` / `nowSeconds()` (absolute epoch int).
  - **UUID:** `uuidv1/3/4/5/6/7()`, `uuidValidate(s)`, `uuidVersion(s)`.
  - **Strings:** `lower`, `upper`, `trim`, `replace(s, old, new)`, `split(s, sep)`.
  - **Math:** `abs`, `floor`, `ceil`, `round`, `min(list)`, `max(list)`.
  - **Collections:** `distinct`, `sort`, `reverse`, `flatten`.
  - **JSON / encoding:** `parseJson(s)`, `base64Encode/Decode`, `urlEncode/Decode`.
  - **Hashing:** `md5`, `sha1`, `sha512`, `hmac(algorithm, key, message)` (host-injected alongside `sha256`).
  - **Null handling:** `default(value, fallback)`, `coalesce(list)` — CEL has no `??`.

  Time/UUID/`nowMillis` are non-deterministic: in an `x-telo-eval: compile` field they bake once at load; use a runtime field for a fresh value per evaluation. Hashing and base64 are host-injected to keep `@telorun/templating` browser-safe (the kernel supplies Node `crypto`/`Buffer`); `buildCelEnvironment` now accepts a partial handler map. Adds `uuid` as a dependency.

- Updated dependencies [06cfcbf]
- Updated dependencies [06cfcbf]
- Updated dependencies [06cfcbf]
  - @telorun/analyzer@0.20.0
  - @telorun/templating@0.6.0

## 0.21.0

### Patch Changes

- Updated dependencies [64debb5]
  - @telorun/templating@0.5.0
  - @telorun/analyzer@0.19.1

## 0.20.1

### Patch Changes

- Updated dependencies [81ebf47]
- Updated dependencies [ea57e10]
- Updated dependencies [81ebf47]
  - @telorun/analyzer@0.19.0

## 0.20.0

### Minor Changes

- 2864c4d: Add `pkg:telo` bundled controllers. A `Telo.Definition` can declare its controller as a bundle shipped inside the module's own artifact (the Telo registry tar.gz), not fetched from an external package registry — `pkg:telo/<ns>/<name>@<ver>?format=js&path=./nodejs/script.mjs#export`. `pkg:telo` names the delivery only; the runtime is carried by `?format=` (because bundling is the one delivery not tied to an ecosystem's runtime), and the new `BundleControllerLoader` dispatches on it: `format=js` is `import()`ed directly (no install, no node_modules); `napi`/`wasm` are recognized but env-missing on this kernel today, so a mixed candidate list falls through to a sibling here or a candidate another runtime's kernel can load. Selected via the default policy's `*` wildcard (no `runtime: bundle` label — bundling isn't a runtime). Authors write a normal `import { Stream } from "@telorun/sdk"`: the loader symlinks the realm-collapse names into a `node_modules/` next to the bundle, pointing at the kernel's own copy, so standard resolution finds them on both Node and Bun (ESM resolve hooks and Bun plugins don't intercept runtime imports portably; a symlink does). The bare import resolves with no per-bundle node_modules to author and `Stream`/`InvokeError` are the kernel's own instances. (The SDK's globalThis/`Symbol.for` singletons also keep identity correct if a publish step inlines the SDK instead.)

## 0.19.0

### Minor Changes

- 5331205: Add cooperative invoke cancellation via an out-of-band `InvokeContext`.

  Every `invoke(inputs, ctx?)` now receives a second argument carrying a read-only
  cancellation token (`ctx.cancellation`): poll `isCancelled`, subscribe via
  `onCancelled`, bail with `throwIfCancelled`, or hand its `signal` to a Web API.
  The SDK exposes the source/token split (`createCancellationSource`,
  `CancellationSource`/`CancellationToken`), a never-cancellable sentinel, and the
  `isCancellationError` helper. Deadlines are scheduled cancellation
  (`source.cancelAt(epochMs)` / `cancelAfter(ms)`).

  The kernel mints one cancellation scope per invocation tree (inherited by nested
  invokes via a kernel-internal `AsyncLocalStorage`, always passed to controllers
  as the explicit argument), refuses a not-yet-dispatched invoke whose tree was
  cancelled with `ERR_INVOKE_CANCELLED`, and emits a scoped `InvokeCancelled`
  event. `Kernel.invoke(ref, inputs, opts?)` accepts `{ signal, deadlineAt }`.
  Sources are allocated lazily, so invokes that never touch cancellation pay no
  extra allocation.

  The boot `targets` run is also cancellable: `Runnable.run(ctx?)` now receives
  the token, `Kernel.cancel(reason?)` cancels the boot scope, and the CLI's
  SIGINT/SIGTERM handler calls it so Ctrl-C cooperatively stops honoring targets
  and in-flight invoke trees (then unblocks graceful exit via `forceIdle`).

  Honoring leaves: `Ai.Text` / `Ai.TextStream` / `Ai.Agent` forward the token's
  signal into the model (aborting a live LLM stream on cancel); `http-client`
  merges it with its request timeout. Triggers: `http-server` cancels on client
  disconnect and returns 499; `lambda` arms cancellation at the AWS deadline.

### Patch Changes

- @telorun/analyzer@0.18.0
- @telorun/templating@0.4.1

## 0.18.0

### Patch Changes

- Updated dependencies [d2294de]
  - @telorun/analyzer@0.18.0
  - @telorun/templating@0.4.1

## 0.17.3

### Patch Changes

- Updated dependencies [69a0a8d]
  - @telorun/analyzer@0.17.0

## 0.17.1

### Patch Changes

- Updated dependencies [c1432a6]
  - @telorun/analyzer@0.16.1

## 0.17.0

### Minor Changes

- 0cd36a1: inline imports — `imports:` map on Telo.Application / Telo.Library

  Add an optional name-keyed `imports:` map to `Telo.Application` and
  `Telo.Library` as additive sugar for separate `Telo.Import` documents. Each
  entry's key is the PascalCase alias; its value is either a bare source string
  (`Console: std/console@1.2.3`, shorthand for `{ source }`) or the full object
  form carrying `variables` / `secrets` / `runtime`. Authored `Telo.Import`
  documents keep working unchanged and both forms may coexist.

  The loader desugars inline entries into synthetic `Telo.Import` manifests via a
  new `desugarImports` `LoadOptions` flag (folded into the file cache key; mirrored
  on the SDK's `ResourceContext.loadModule` options). The flag is on for every
  resolved consumer — the kernel's analysis and runtime loads, the
  import-controller's child-module load, the analyzer, `telo check`, and the
  `Assert.Manifest` test helper — and off for the editor's round-trip view, which
  reads the raw `imports:` map and pairs manifests to YAML nodes by index. Inline
  imports therefore resolve and execute identically to authored docs.

  Adds a `DUPLICATE_IMPORT_ALIAS` diagnostic: an alias declared twice in one
  module scope (across either form) is now an error instead of silently
  shadowing.

### Patch Changes

- Updated dependencies [0cd36a1]
  - @telorun/analyzer@0.16.0
  - @telorun/templating@0.4.1

## 0.16.1

### Patch Changes

- acb8996: Make the controller installer ignore declared `peerDependencies` ranges

  The npm controller loader now passes `--legacy-peer-deps` (npm) /
  `--no-strict-peer-dependencies` (pnpm) to its `install` invocations. A pinned
  controller tarball is immutable and carries whatever `@telorun/sdk` peer range
  was current when it was published; the install root provides the kernel's own
  (newer) sdk as a `file:` dep for realm-collapse, so npm 7+'s strict peer
  resolver `ERESOLVE`-aborted when that version fell outside the old range — even
  though the sdk surface is backward compatible and the controller runs fine.
  Disregarding declared peers restores npm ≤6 behavior: the provided sdk is used
  and old version pins install regardless of how far the kernel/sdk have moved.

## 0.16.0

### Minor Changes

- 55b4ec5: Add exported resource instances: a `Telo.Library` can declare a resource and export it as a ready-made singleton via `exports.resources`, and consumers reference it across the import boundary with `!ref Alias.name` (and read value-flow exports in CEL as `${{ resources.Alias.name }}`). `std/console` now exports `writeLine` / `readLine` singletons, so a consumer can `!ref Console.writeLine` instead of declaring its own `Console.WriteLine` instance.

  Reference grammar: every `!ref` is `<Alias>.<name>`, split on the first dot — a bare name (or `Self.`-qualified) resolves locally; a non-`Self` alias resolves into that import's `exports.resources`. A resource name may no longer contain a dot (new `INVALID_RESOURCE_NAME` diagnostic), since the dot separates alias from name.

  `Self` now resolves a library's own kinds **ungated** (no longer bound to `exports.kinds`) — `exports` gates importers, not internal use — and the kernel registers `Self` in each import's child context, so a library can declare an instance of a kind it doesn't export (`kind: Self.WriteLine`).

  `std/assert` likewise exports its config-free assertions (`equals`, `matches`, `contains`) as singletons, so a test can `!ref Assert.equals` — including inside a `Run.Sequence` step — instead of declaring an `Assert.Equals` instance.

  Mechanics: the analyzer forwards a library's exported instances across the import boundary (gate = what's forwarded), and the kernel injects/boots them from the import's child context. Cross-module refs resolve on every consumption surface — Phase 5 injection (threads the alias; an unresolved ref defers to a later init pass), flat boot targets, `Run.Sequence` step invokes (via `resolveChildren` + `executeInvokeStep`), and CEL `${{ resources.Alias.name }}`. Lifecycle is unchanged — an exported instance is the import child context's existing singleton.

### Patch Changes

- adc248b: Loosen the `@telorun/sdk` peer dependency range from an exact pin to `*`.

  The sdk is a host-provided peer (the kernel supplies the single shared instance, so `Stream` and other sdk class identities stay intact for CEL's runtime type-checker). Pinning it via `workspace:*` published as an exact version, which made every sdk release fall out of range and forced a spurious major bump of all peer-dependents. Declaring the peer range as `*` (with a `workspace:*` devDependency to preserve local linking) keeps the single-instance guarantee while preventing the false major-bump cascade.

- Updated dependencies [55b4ec5]
- Updated dependencies [adc248b]
  - @telorun/analyzer@0.15.0
  - @telorun/templating@0.4.1

## 0.15.0

### Minor Changes

- ae0bf77: Add flat invoke steps and conditional `when` guards to Application `targets`, so a
  runnable app can sequence and gate boot-time work without importing `std/run`.

  Alongside the existing bare reference, a `targets` entry now accepts:

  - a gated reference `{ ref: <Runnable/Service>, when?: <CEL> }` — `run()` only when
    the guard holds;
  - an inline invoke step `{ name?, invoke: <Invocable/Runnable ref>, inputs?, when? }`
    — call an Invocable on boot, with `steps.<name>.result` plumbed into later
    targets and an optional `when` guard.

  The flat invoke leaf (`when` + `inputs` expansion + ref resolution + `retry` +
  `steps.<name>.result`) is now a single shared primitive `executeInvokeStep` in
  `@telorun/sdk`. The kernel boot runner and the `Run.Sequence` controller both
  consume it, so the leaf semantics are single-sourced — `Run.Sequence` keeps
  control flow (`if`/`while`/`switch`/`try`), `with:` scopes, and the callable
  `inputs`/`outputs` wrapper.

  The analyzer's reference-field-map descends into object `anyOf` variants on a ref
  node, so nested refs like `targets[].invoke` register and resolve; reference
  validation skips the item-level `{kind, name}` check for the inline/gated object
  forms.

  `targets` are ref-only for now: inline targets reference declared resources
  (`!ref` / `{kind, name}`); inline resource definitions remain a `Run.Sequence`
  feature. Static CEL type-checking of target `when`/`inputs` and editor support
  for the new target forms are follow-ups.

### Patch Changes

- Updated dependencies [ae0bf77]
- Updated dependencies [222b3d6]
  - @telorun/sdk@0.13.0
  - @telorun/analyzer@0.14.0
  - @telorun/templating@0.4.0

## 0.14.0

### Minor Changes

- bfe4967: Add a `ports` declaration to `Telo.Application`. `ports` is a name-keyed map
  (sibling of `variables` / `secrets`) where each entry binds a host env var to
  an inbound port the app listens on: `{ env, protocol?, default? }`, implicitly
  typed as an integer in the 1–65535 range. Values resolve at `kernel.load()` —
  mirroring the variables env-resolution path, with the same
  `ERR_MANIFEST_VALIDATION_FAILED` aggregation — and surface in a new
  `ports.<name>` CEL scope, so a binding resource reads `${{ ports.http }}` from
  a single declared source. A runner or the editor can read the exposed ports
  (and the env var that configures each) before the app starts. Application-only;
  `Telo.Library` does not declare ports.

  Also adds `x-telo-type`, a general analyzer-only value-brand annotation. A
  port's transport brands its value (`tcp → TcpPort`, `udp → UdpPort`) as a
  nominal CEL type, and a resource field can declare which brand it accepts
  (`http-server`'s `port` is branded `TcpPort`). Wiring a `UdpPort` into a
  `TcpPort`-branded field is a static analyzer error. Brands are analyzer-only —
  the value flows as a plain integer at runtime, so there is no runtime cost.

  Adds an `UNUSED_DECLARATION` warning: a declared `variables` / `secrets` /
  `ports` entry that no CEL expression references is flagged (a generic,
  table-driven pass across the three namespaces). Application-only — a
  `Telo.Library`'s `variables` / `secrets` are a controller-consumed public
  contract and are not flagged.

### Patch Changes

- Updated dependencies [bfe4967]
- Updated dependencies [1c37ee1]
  - @telorun/analyzer@0.13.0
  - @telorun/templating@0.3.1

## 0.13.2

### Patch Changes

- Updated dependencies [6ce1a52]
- Updated dependencies [6ce1a52]
  - @telorun/analyzer@0.12.1

## 0.13.0

### Minor Changes

- 7889023: Add `!ref <name>` YAML tag for resource references (additive foundation).

  - **templating**: Register a new `ref` engine alongside `cel` and `literal` so `!ref <name>` parses to a `TaggedSentinel` with `engine: "ref"` and the bare resource name as `source`. Adds `isRefSentinel(v)` to detect ref-tag sentinels. Adds a shared `ResourceRefSchema` fragment plus `MANIFEST_SCHEMA_URI` (`telo://manifest`) and `ManifestRootSchema` — the canonical JSON-Schema home for ref-shape definitions that module YAMLs can `$ref` into. The symbols intentionally omit a host-specific prefix since they live in the templating package (the only layer both analyzer and kernel depend on); the URI is the contract.
  - **analyzer**: Recognises `!ref` sentinels at every `x-telo-ref` slot. A new `resolveRefSentinels` pass runs after inline normalization and substitutes each sentinel in-place with `{kind, name}` so downstream phases (reference validation, dependency graph, kernel controllers) see a uniform shape regardless of which surface the user picked. The substitution descends the manifest tree directly and mutates the parent container — no concrete-path string round-trip — so a future change to the field-path encoding can't silently break the writer. `validate-references` emits `UNRESOLVED_REFERENCE` when a sentinel doesn't resolve locally; `dependency-graph` adds boot-order edges for sentinel-named targets. `precompile` leaves ref sentinels intact (they are identity markers, not templating values, and must reach the resolution pass before being collapsed). A new `system-kinds.ts` consolidates the kind-skip sets the three passes (`REF_VALIDATION_SKIP_KINDS`, `DEPENDENCY_GRAPH_SKIP_KINDS`, `REF_RESOLUTION_SKIP_KINDS`) draw from so the asymmetries are named, not implicit. The analyzer's AJV instance now registers `ManifestRootSchema` under `telo://manifest` so module schemas can `$ref` shared fragments without bundling their own copy. The `Telo.Application.targets[]` schema admits both the legacy string form and the post-resolution `{kind, name}` object form, so `!ref <name>` works at that slot too.
  - **kernel**: `SchemaValidator` registers the same `telo://manifest` root so resource-config validators resolve the shared `$ref`. `ResourceContext.resolveChildren` handles `!ref` sentinels that reach a controller directly — currently a stopgap for slots hidden behind a local `$ref: "#/$defs/..."` that the analyzer's field-map walker doesn't descend; see follow-up below. `Kernel.load()` normalises `Telo.Application.targets[]` entries down to bare resource names whether the source surface was a string or a sentinel-resolved `{kind, name}` object — and now throws `ERR_INVALID_VALUE` on an entry it can't normalize rather than silently dropping it.

  **Follow-up (separate PR):** enable the analyzer's reference-field-map walker to follow local `#/$defs/<name>` refs. The walker already descends `oneOf`/`anyOf`/`allOf` variant properties in this PR; the remaining gap is the early-return on `$ref` (the recursion + cycle-detection plumbing is in place but the descent branch is disabled). Turning it on without first updating `Run.Sequence`'s controller (and any other dispatcher with the same pattern) to route through `EvaluationContext.invokeResolved` regardless of Phase-5 instance injection regresses the kernel's `<Kind>.<Name>.Invoked` event emission — sequence steps call `instance.invoke()` directly when handed a live instance, bypassing the kernel's emit path. The walker fix and the dispatcher fix have to land together; once they do, the `!ref` fallback in `ResourceContext.resolveChildren` becomes dead code and can be removed (preserving the polyglot contract where every controller — Node or otherwise — sees only `{kind, name}` at ref slots).

  The legacy ref shapes (bare-name strings and `{kind, name}` objects) are unchanged and continue to work. This change is non-breaking — no existing manifests, schemas, or controllers need to migrate yet. A subsequent migration sweep will convert every module schema to `$ref: "telo://manifest#/$defs/ResourceRef"` and rewrite example/test manifests to `!ref`, after which the legacy paths can be removed.

- f3e5fbc: Make warm `telo run` ~3× faster by populating the local manifest cache automatically and deduplicating loader reads.

  - **analyzer**: `Loader.loadFile` now keys a fast path on the request URL, skipping the source `read()` round-trip when the same URL is loaded twice in one kernel lifetime. When the cache has the file in the other compile mode it reparses from cached text instead of re-reading. Previously every duplicate request re-ran the underlying `read()` — a `fetch` for `RegistrySource`, a disk read for `LocalFileSource`.
  - **kernel**: `Kernel.load()` retains the full `LoadedGraph` and exposes it via `kernel.getLoadedGraph()` so the CLI can hand it to `writeManifestCache` without re-walking the graph.
  - **cli**: `telo run` now writes through to `<entry-dir>/.telo/manifests/` after a successful first load, reusing the same `writeManifestCache` path `telo install` already uses. Subsequent runs hit the local cache and skip the registry round-trip — without requiring an explicit `telo install`. Cache writes are best-effort: read-only filesystems (e.g. baked Docker images) log a warning and continue.

- f3e5fbc: Three further warm-startup optimisations that, layered on top of the manifest-cache write-through, pull warm `telo run hello-world` from ~300 ms to ~215 ms.

  - **#1 — analyzer / kernel**: the kernel exposes a `BuiltinControllerContext.isImportValidatedAtLoad(url)` (kernel-internal, not on the public `ResourceContext`) so built-in controllers can ask whether the kernel's load-time analyzer pass already covered a URL. The `Telo.Import` controller now skips its per-import `new StaticAnalyzer().analyze(...)` when the import was part of the entry graph (the common case — every transitive import is). Adds `Loader.canonicalize(url)` and `Kernel.isImportValidatedAtLoad(url)` as the underlying primitives.
  - **#9 — analyzer / kernel**: hash-keyed analysis cache. `analyzer.analyze` accepts a new `skipValidation` option that runs only the state-mutating setup (identity / alias / definition registration + `normalizeInlineResources`) and elides every diagnostic-producing pass. The kernel stamps `<entry-dir>/.telo/manifests/.validated.json` with a content signature of the full LoadedGraph (manifest bytes + `@telorun/kernel` + `@telorun/analyzer` versions) after each successful validation; the next load with the same signature skips the per-resource validation walk (≈25 ms warm on hello-world).
  - **#4 — kernel**: persistent AJV validator cache. `SchemaValidator` writes compiled validators as standalone CJS modules under `<entry-dir>/.telo/manifests/__validators/<schema-hash>.cjs` and reloads them through a `createRequire` anchored at the kernel package so embedded `require("ajv/...")` / `require("ajv-formats/...")` calls keep resolving. Drops total `ajv.compile` calls during a warm hello-world from 9 to 1 (the remaining one is now lazy — only paid when a `Telo.Definition` document is actually validated). Also removes the unused `validateRuntimeResource` validator (10–15 ms of dead module-init compile time).

- 39aef08: `Telo.Application` accepts `variables:` / `secrets:` with per-field `env:` mapping; values resolve at `kernel.load()` into the root `variables.X` / `secrets.X` CEL scope before any controller or import initialises. `type:` supports `string | integer | number | boolean | object | array` — object and array values are JSON-decoded from a single env var. Coercion / schema / missing-required failures aggregate into one `ERR_MANIFEST_VALIDATION_FAILED` at load.

  `Telo.Library` variables / secrets remain pure JSON Schema property maps. An `env:` key on a Library entry is now rejected at load time with a `LIBRARY_ENV_KEY_REJECTED` diagnostic that explains importers must supply the value.

  The Telo editor's Deployment tab now renders the Application's declared environment contract above the free-form env vars list, so authors see exactly which env vars the manifest binds. The tab still drives the existing Run feature's env wiring — no manifest mutation.

  `Config.Env` is deprecated in favour of the new Application-level shape. The kind continues to work; the controller logs a deprecation notice at init and the docs page is marked deprecated. Migrating consumers is recommended but not forced.

  Diagnostics that target a missing child property now squiggle just the parent key identifier instead of the whole value block. `buildPositionIndex` additionally records map keys under the `@key:<path>` namespace, and the IDE range resolver prefers that key range when the leaf path isn't indexed.

- 849f57a: Add `provide:` template target to `Telo.Definition` and an optional typed `provide()` member to `Telo.Provider`.

  Manifest authors can now declare a `Telo.Provider` in pure YAML without a TypeScript controller:

  ```yaml
  kind: Telo.Definition
  metadata: { name: TokenProvider }
  capability: Telo.Provider
  extends: Auth.SessionProvider
  resources:
    - kind: Http.Request
      metadata: { name: "${{ self.name }}-read" }
      inputs: { url: "https://vault/v1/secret/${{ self.vaultPath }}" }
  provide:
    kind: Http.Request
    name: "${{ self.name }}-read"
  result:
    sessionId: "${{ result.body.data.session_id }}"
  ```

  The synthesized `provide()` spawns the dispatch target as an ephemeral, calls its `invoke()` with the top-level `inputs:` map (CEL-expanded against `{ self, variables, secrets, resources.* }`), optionally reshapes the result via the top-level `result:` map (CEL-expanded against `{ self, result }` where `result` is typed from the target's `outputType`), and tears the ephemeral down. No caching: each call re-runs the target.

  `Telo.Provider`'s `ProviderInstance` gains an optional `provide?(): Promise<T>` member, where `T` is JSON-schema-typed via the abstract's `outputType` when the definition `extends` one. Existing handle-shaped Providers (Sql.Connection, Http.Client, etc.) continue to work unchanged — they don't implement `provide()` and remain outside the typed value-flow contract.

  Analyzer coherence validators reject:

  - `PROVIDE_ON_NON_PROVIDER` — `provide:` on a non-`Telo.Provider` definition.
  - `PROVIDE_DISPATCHER_CONFLICT` — `provide:` co-existing with `invoke:` or `run:`.
  - `PROVIDE_TARGET_UNKNOWN` — `provide.name` not matching any `resources:` entry.
  - `PROVIDE_TARGET_NOT_INVOCABLE` — `provide:` target resolving to a non-`Telo.Invocable` kind.
  - `PROVIDER_MISSING_IMPLEMENTATION` — `Telo.Provider` definition lacking both `controllers:` and `provide:`.

  Top-level `result:` is a general post-call mapping: it works as a sibling of either `provide:` or `invoke:`. The kernel applies it after the inner invoke returns; the analyzer types `result` inside CEL from the dispatch target's `outputType` (looked up via `provide.kind` first, falling back to `invoke.kind`) and validates the produced mapping against the abstract's `outputType` when the definition `extends` one. `x-telo-context-from-ref-kind` now accepts either a single path or an array of fallback paths.

- be79957: Move `@telorun/sdk` to `peerDependencies` across the kernel, analyzer, templating, and every module.

  The SDK carries the `Stream` class registered with `@marcbachmann/cel-js` for stream-typed CEL values. cel-js identifies object types by constructor identity, so a second copy of `@telorun/sdk` in the install tree silently breaks streaming-typed evaluations with `Unsupported type: Stream`. The contract was previously enforced with three layered mechanisms (a generated `dist/generated/runtime-deps.json` driving install-root `dependencies`, `overrides` + `pnpm.overrides` blocks, and a `globalThis`-keyed singleton in `stream.ts`); the build artifact silently degraded when the kernel was run without a build step, defeating the layering.

  The new shape:

  - Every package that imports `@telorun/sdk` declares it as a `peerDependency`. Consumers (the kernel's install root, the CLI, apps) provide a single copy and `peerDependencies` cause npm/pnpm to resolve every transitive import to it.
  - The kernel's `NpmControllerLoader` no longer reads `runtime-deps.json`; the realm-collapse name list is a hardcoded constant (`REALM_COLLAPSE_NAMES = ["@telorun/sdk"]`) in `npm-loader.ts`. The install-root `package.json` it writes drops the `overrides` and `pnpm.overrides` blocks — peer-dep resolution makes them redundant.
  - `scripts/generate-runtime-deps.mjs` and the generated artifact are removed; `scripts/prepack-bake-overrides.mjs` no longer chains the runtime-deps regeneration.
  - The `globalThis` singleton in `sdk/nodejs/src/stream.ts` is **kept** as a safety net for environments that still end up with mismatched SDK copies (e.g. a controller install from a tarball that predates this change).

  Consumers installing `@telorun/kernel` or any module directly must now ensure `@telorun/sdk` is present in their dependency tree. The kernel already lists it via the install root for any manifest it boots, so kernel-driven usage is unaffected.

### Patch Changes

- Updated dependencies [c0129c0]

  - @telorun/analyzer@0.12.0

- 0331069: Fix loading manifests from `http(s)://` URLs as the entry point.

  The npm controller loader previously required the entry URL to be a local path or `file://` URL so the per-kernel install root could be anchored at `<entry-dir>/.telo/npm/`. HTTP-sourced manifests were rejected with `ControllerEnvMissingError`, so `pnpm run telo https://…/manifest.yaml` failed before any controller could be installed.

  The loader now picks an install root based on the entry URL scheme:

  - `file://` URL or bare filesystem path → unchanged (`<entry-dir>/.telo/npm/`)
  - `http://` / `https://` URL → user-level cache keyed by `sha256(entryUrl)` at `$TELO_NPM_CACHE_DIR` (override) or `$XDG_CACHE_HOME/telo/remote` or `~/.cache/telo/remote`. Repeat runs of the same URL hit the same cache; distinct URLs get isolated trees so two unrelated remote apps don't share `node_modules`.

  Single-realm install semantics are preserved: each kernel process still uses exactly one install root that pins `@telorun/sdk` (and every other realm-collapse name) to the kernel's own resolution via a `file:` dep, so class identity (`Stream`, etc.) is the same across the kernel/controller boundary regardless of where the install root physically lives.

- Updated dependencies [0331069]

  - @telorun/analyzer@0.12.0

- Updated dependencies [77c1c86]
- Updated dependencies [7889023]

  - @telorun/analyzer@0.12.0
  - @telorun/templating@0.3.0

- Updated dependencies [f3e5fbc]
- Updated dependencies [f3e5fbc]

  - @telorun/analyzer@0.12.0

- Updated dependencies [39aef08]

  - @telorun/analyzer@0.12.0

- Updated dependencies [849f57a]
- Updated dependencies [e411584]
- Updated dependencies [e411584]
- Updated dependencies [be79957]
  - @telorun/sdk@0.12.0
  - @telorun/analyzer@0.12.0

## 0.12.0

### Minor Changes

- 0f80fc5: `Bench.Suite.scenarios[*]` and `Http.Server.notFoundHandler` follow the canonical sibling shape: `invoke:` describes the dispatch target only; `inputs:` carries the call-time arguments as a sibling. The previously-accepted nested `invoke.inputs` form is gone — the benchmark runtime now reads `scenario.inputs` and the http-server runtime now reads `notFoundHandler.inputs`. Five benchmark manifests, one example, and `apps/registry/telo.yaml` migrated to the sibling form.

  Statically validate CEL expressions inside `Telo.Definition` template bodies. The analyzer now registers `self` (typed from the definition's `schema:`) and `inputs` (typed from `inputType:`, falling back to the `extends:`-declared abstract's `inputType:`) as available variables in `resources:` / `invoke:` / `run:` / `provide:` / top-level `inputs:` / top-level `result:` fields, catching typos at load time instead of first invocation.

  Aligns Telo.Definition's template-body shape with how Run.Sequence steps factor dispatch from data: `invoke:` / `provide:` / `run:` describe the dispatch target only; `inputs:` (values passed to the target) and `result:` (provide-only post-call mapping) live as top-level siblings on the definition. The previous nested `invoke.inputs` shape is gone — the kernel template controller now reads `definition.inputs`, and `modules/sql-repository/Read` migrates to the sibling form.

  Inside top-level `result:`, the `result` CEL variable is typed from the dispatch target's `outputType:`. The produced top-level `result` value is also AJV-checked against the abstract this definition `extends` (`outputType`); top-level `inputs` is AJV-checked against the dispatch target's `inputType` when declared. Mismatches surface as a new `TEMPLATE_TARGET_MISMATCH` diagnostic.

  Adds two reusable context-annotation forms used by the `Telo.Definition` builtin schema and available to any module that needs the same capabilities:

  - `x-telo-context-from-root: "<path>"` — root-anchored navigation (replace semantics), used to type variables sourced from a top-level field regardless of where the CEL appears.
  - `x-telo-context-from-ref-kind: "<refPath>#<field>"` — reads a kind name from `manifestRoot.<refPath>`, resolves it via the definition registry, and returns that kind's `<field>` schema.

  Schema-extracted contexts are now sorted by scope specificity (longest first) so the first-match-wins resolver picks the most-specific context. No existing module relied on the previous ordering (no overlapping scopes), so this change is observably backward-compatible.

### Patch Changes

- 67a9b31: Skip `npm install` for controller packages that are already present in `.telo/npm/node_modules/<pkg>` with the requested version. The previous fast path in `NpmControllerLoader.installPackage` compared the requested install spec (`@scope/pkg@0.3.4`) against the install root's `dependencies[<pkg>]` entry, but npm rewrites registry specs on `--save` (e.g. to `^0.3.4`), so the comparison never matched. Because a fresh `NpmControllerLoader` is constructed per `Telo.Definition.init`, every definition fell through to a no-op-but-~200ms `npm install --save <spec>` on every rerun, and each one emitted a `(npm-install, …ms)` line for its controller. The new path reads the installed package's own `package.json` `version` field and returns `"cache"` when it matches the PURL version — the CLI progress renderer already silences cache hits, so a warm rerun emits zero install lines, and a cold install emits one line per npm package rather than one per Telo resource sharing it.
- Updated dependencies [0f80fc5]
  - @telorun/analyzer@0.11.0

## 0.11.1

### Patch Changes

- 58362c4: Enrich CEL "No such key" errors with the failing access location and the actual shape at that point. When a `${{ … }}` expression like `steps.call.result.result.content[0].type` throws `No such key: content`, the kernel now appends a hint such as `at steps.call.result.result: cannot read 'content' — value is an empty object {}` (or `available keys: …` / `value is null` / `value is an array of length N`, etc.), so developers can immediately see which segment of the chain produced an unexpected shape instead of having to bisect the path by hand.
- Updated dependencies [58362c4]
  - @telorun/sdk@0.11.1
  - @telorun/analyzer@0.10.1

## 0.11.0

### Minor Changes

- f61b36a: `telo install` now also persists every imported manifest's YAML to `<entry-dir>/.telo/manifests/` (registry refs under `<namespace>/<name>/<version>/telo.yaml`, HTTP imports under `__http/<host>/<pathname>`). `telo run` registers a new `LocalManifestCacheSource` ahead of the registry / HTTP sources, so production images that ran `telo install` at build time boot with zero registry network I/O — fixing the self-bootstrap loop in the registry image and unblocking air-gapped deploys. Cache misses fall through to the network source transparently; dev runs without a prior install are unchanged. New CLI flag `telo install --registry-url <url>` mirrors `telo run` for consistency.

  The reader and writer share a single URL→path function so direct-URL imports of a registry-served manifest (`source: https://registry.telo.run/...`) hit the same cache file as the corresponding `source: namespace/name@version` ref. HTTP URLs with a query string or fragment are disambiguated with a 12-char content hash on the filename so two different manifests never collide. All cache paths are validated to stay under the cache root, guarding against `..` segments in module refs.

  - `@telorun/kernel`: adds `LocalManifestCacheSource`, `writeManifestCache`, `cachePathForCanonical`, and `resolveEntryDir` exports.
  - `@telorun/cli`: `telo install` writes the manifest cache; `telo run` registers the cache source; new `--registry-url` flag on `telo install`.

### Patch Changes

- Updated dependencies [65647e0]
  - @telorun/analyzer@0.10.0

## 0.10.0

### Minor Changes

- f1c35bc: Split `Kernel.start()` into `boot()` / `runTargets()` / `teardown()`, add public `Kernel.invoke()`, rename `Kernel.shutdown()` → `Kernel.forceIdle()`.

  Embedders that want "boot once, invoke many" (e.g. an AWS Lambda managed-runtime adapter, IDE previews, programmatic tests) can now drive each lifecycle phase explicitly without owning the wait loop. `start()` stays as a convenience method with no observable behaviour change — its `try` widens to cover `boot()` and `runTargets()` so init-time failures still drive teardown and still emit `Kernel.Stopping` / `Kernel.Stopped`, matching the pre-split contract that the CLI and test runner rely on.

  **New methods**:

  - `boot(): Promise<void>` — initialize resources, emit `Kernel.Initialized`. Does not run targets, does not wait.
  - `runTargets(): Promise<void>` — emit `Kernel.Starting`, run `targets:` from the manifest, emit `Kernel.Started`. Throws `ERR_KERNEL_STATE_INVALID` if called before `boot()` or after `teardown()`, or a second time.
  - `teardown(): Promise<void>` — emit `Kernel.Stopping`, tear down every initialized resource, emit `Kernel.Stopped`. Idempotent on the second call (no-op, no re-emit). Tolerates partial state — a `boot()` that threw mid-init still cleans up.
  - `invoke<TInputs, TOutput>(ref, inputs): Promise<TOutput>` — invoke a `Telo.Invocable` resource by `<Kind>.<Name>` (dot-form string) or `{ kind, name }`. Throws `ERR_KERNEL_STATE_INVALID` before `boot()` or after `teardown()`.

  **Breaking**:

  - `Kernel.shutdown(): void` is renamed to `Kernel.forceIdle(): void`. Same semantics (force-resolve a pending `waitForIdle()` regardless of active holds; used by SIGINT/SIGTERM handlers). The name disambiguates from the new `teardown()`. The only known external caller is the CLI's signal handler, updated in this changeset.
  - New `ERR_KERNEL_STATE_INVALID` runtime error code on `RuntimeErrorCode`.

  No migration needed for callers that only use `start()` — its semantics are unchanged.

- 47f7d83: Single-realm controller install: every controller in a kernel process now resolves through one `<entry-manifest-dir>/.telo/npm/` tree, with the kernel's own `@telorun/sdk` wired in as a `file:` dep. The realpath collapse this produces fixes class-identity bugs across the kernel/controller boundary — most visibly cel-js's `registerType("Stream", Stream)` matching `Stream` instances created on either side of the realm split.

  - `@telorun/kernel`: `Kernel.load(url)` records the entry URL; `getEntryUrl()` is exposed via `ResourceContext`. `NpmControllerLoader` rewrites every load — registry tag or `local_path` — as an `npm install <spec>` into the per-manifest install root. A filesystem lock at `<root>/.lock` (atomic `fs.open(path, 'wx')`, PID + start-time inside) makes the install cross-process safe; a hash of the materialized `package.json` short-circuits repeat installs. The legacy `~/.cache/telo/npm/` global cache is no longer consulted (existing trees are safe to delete by hand). `TELO_PKG_MANAGER` overrides the default `npm` invocation.
  - `@telorun/cli`: `telo install` passes the manifest's entry URL through to the kernel-side loader so the install root lands next to the manifest. `TELO_CACHE_DIR` is no longer consumed.
  - `@telorun/sdk`: `ResourceContext` gains a `getEntryUrl()` method.
  - `@telorun/assert`: `package.json` `exports` map now declares the Bun/Node conditional split (`bun → src/*.ts`, `import → dist/*.js`). The previous bare-`./src/*.ts` entries only worked because the old controller loader silently rewrote `src→dist`; that rewriter is gone.

### Patch Changes

- 5c49834: Loader returns the canonical load result; editor stops re-parsing.

  The analyzer's `Loader` now produces a single `LoadedFile` / `LoadedModule` / `LoadedGraph` that carries text, parsed `yaml.Document` ASTs, manifests, position metadata, and canonical identity together. Hosts consume the same parse — the editor no longer runs a parallel YAML pipeline, the VS Code extension and CLI no longer read positions from non-enumerable manifest metadata, and the kernel uses the same primitive for static analysis and runtime entry loads.

  **Breaking changes** in `@telorun/analyzer`. The deprecated methods are removed in this release rather than kept as shims:

  - `Loader.loadModule(url, opts)` now returns `LoadedModule` (was `ResourceManifest[]`).
  - `Loader.loadModuleGraph` removed — use `loadGraph` + `flattenForAnalyzer`.
  - `Loader.loadManifests` removed — use `loadGraph` + `flattenForAnalyzer`.
  - `Loader.loadModuleForFile` legacy shape removed; the replacement is `loadGraphForFile(url) → { graph, ownerUrl } | null`.
  - `attachPositionIndex` (the non-enumerable-metadata helper) removed; positions live on `LoadedFile.positions` and consumers look them up via `findPositions(graph, …)` from `@telorun/ide-support`.
  - `LoadedGraph.importEdges` is now `Map<string, Map<string, ImportEdge>>` carrying `{targetSource, targetModuleName, targetNamespace}` rather than a bare target URL — `flattenForAnalyzer` reads library identity off the edge directly instead of re-deriving from manifest metadata.

  **New surface**:

  - `parseLoadedFile(source, requestedUrl, text, opts?)` — pure, I/O-free parse primitive shared between the editor's source-view debounce and the loader's `read()` post-processing.
  - `Loader.loadFile(url, opts?)`, `Loader.loadGraph(entry, opts?)`, `Loader.loadGraphForFile(fileUrl)` — new methods returning the canonical types.
  - `flattenForAnalyzer(graph)` and `flattenLoadedModule(mod)` — produce the flat `ResourceManifest[]` `analyze()` consumes (graph-wide vs. single-module).
  - `@telorun/ide-support`: `findPositions(graph, diagnosticData)` returns `{file, positionIndex?, sourceLine?}` and replaces every host's hand-rolled "look up the file owning this diagnostic + its positions" loops.

  **Internal effects**:

  - `@telorun/cli`: migrated `check`, `install`, and `publish` to the new API; `formatAnalysisDiagnostics` takes a `LoadedGraph`.
  - `@telorun/kernel`: the kernel's facade methods (`loadModule`, `loadManifests`) preserve their `ResourceManifest[]` API so module controllers don't need to migrate; internally they project from the new types via `flattenForAnalyzer` / `flattenLoadedModule`.
  - The editor's `ModuleDocument` collapses to `{filePath, loaded: LoadedFile, dirty: boolean}`; the previous parallel `parseModuleDocument` pipeline (`text` / `docs` / `loadedJson` / `parseError` snapshots, in-memory adapter, chained adapter, populate/collect-partial passes, `mergeSubGraph`) is gone. Source-view edits and form edits both flow through `parseLoadedFile`; saves re-parse the just-written text to refresh the load-time snapshot.

- Updated dependencies [07c881a]
- Updated dependencies [5c49834]
- Updated dependencies [50ae578]
- Updated dependencies [f1c35bc]
- Updated dependencies [47f7d83]
  - @telorun/analyzer@0.9.0
  - @telorun/sdk@0.10.0

## 0.9.2

### Patch Changes

- Updated dependencies [30bcfef]
  - @telorun/analyzer@0.8.1

## 0.9.1

### Patch Changes

- 543b91f: Surface duplicate inline resource registrations as `ERR_DUPLICATE_RESOURCE` instead of silently skipping the second registration. `resolveChildren` previously suppressed the throw from `registerManifest` when the target name was already taken, which hid real bugs — most notably inline resources inside sibling `Run.Sequence` steps colliding on auto-generated names, where only the first sequence's invocations actually ran while the rest were silently aliased onto it.

  Three changes ship together:

  - `@telorun/kernel`: removed the `!hasManifest(name)` guard in `resolveChildren`. Duplicate registrations now throw at boot.
  - `@telorun/run`: inline-step auto-names now include the parent sequence's name and follow the project's PascalCase resource-naming convention — e.g. `SequenceHealthLivenessSteps1Assert` rather than `__sequence_steps_1__assert`. Sibling sequences with identical step names no longer collide.
  - `@telorun/kernel`: the unnamed-resource fallback was renamed from `__unnamed_<hex>` to `Unnamed<hex>` for the same convention.

## 0.9.0

### Minor Changes

- 88e5cb4: Introduce per-property templating engines via YAML tags. New `@telorun/templating` package owns the shared CEL core (compile, chain validator, walker, environment) and a pluggable engine registry. Two built-in engines ship: `!cel` (single CEL expression — no `${{ }}` wrapping) and `!literal` (opaque text — no interpolation, no analysis). Untagged `${{ }}` strings continue to compile as CEL exactly as before. The kernel, analyzer, telo editor, and VS Code extension now share one source of truth for engine registration and YAML tag parsing.

### Patch Changes

- Updated dependencies [88e5cb4]
- Updated dependencies [88e5cb4]
  - @telorun/analyzer@0.8.0

## 0.8.0

### Minor Changes

- 019c62a: Two additions to the shared CEL `Environment` used by the kernel runtime,
  the loader, and the static analyzer:

  **`json(value)` stdlib function.** Companion to the existing `sha256(string)`
  handler. Accepts any `dyn` value (primitives, lists, maps, nested structures
  sourced from step results) and returns a single-line JSON string. cel-js
  parses `int` / `uint` literals as BigInt; the handler coerces them with
  `Number(v)` unconditionally — values inside JS's safe range (±2^53)
  round-trip cleanly, larger values lose precision. Telo manifests never carry

  > 2^53 integer values in practice, so the simpler always-coerce contract
  > beats a value-dependent string fallback. Top-level `undefined` / function /
  > symbol values (which `JSON.stringify` would otherwise return as `undefined`,
  > violating the `json(dyn): string` signature) are coerced to `"null"`.

  The first consumer is the registry MCP server, whose tool result blocks
  need to package structured handler output into a single MCP `text` content
  slot — e.g. `text: "${{ json(steps.search.result) }}"`. The function is
  generally useful anywhere CEL needs to emit structured payloads as strings
  (logging, hashing, transmission, debug output).

  **`enableOptionalTypes: true` on the cel-js Environment.** Activates CEL's
  optional-types syntax in every site that goes through the shared environment
  (precompiled `${{ }}` template blocks). Available in any manifest from now
  on:

  - `value.?field` — optional field access; returns an `optional<T>` if the
    intermediate is missing instead of throwing.
  - `list[?index]` — optional indexing; same semantics for arrays.
  - `optional.orValue(default)` — unwrap with a fallback.
  - `optional.hasValue()` / `optional.value()` — explicit checks.

  This is a parser-level addition; the only existing-manifest hazard is using
  `optional` as a variable name (now reserved). The first consumer is the
  registry's `PublishHandler`, which uses
  `steps.parseManifest.result.docs[?0].?metadata.?description.orValue(null)`
  to safely extract the manifest's description across array indexing — a
  chain `has()` cannot express because cel-js's `has()` macro rejects array
  indexing in the path.

### Patch Changes

- c792025: Remove `@telorun/yaml-cel-templating` package and the `$let`/`$if`/`$for`/`$eval`/`$include` YAML directives. The package was unused — no manifest in the repo referenced any directive and no kernel code imported it. Static analyzability of manifests is a core architectural goal, and structural directives that produce resources at runtime are at odds with it. Plain `${{ }}` CEL interpolation continues to work as before.
- Updated dependencies [019c62a]
  - @telorun/analyzer@0.7.0

## 0.7.2

### Patch Changes

- Updated dependencies [40ae3ea]
- Updated dependencies [0335074]
  - @telorun/analyzer@0.6.1

## 0.7.1

### Patch Changes

- 024debe: Declare `engines.node: ">=24"` on `@telorun/cli` and `@telorun/kernel`. Makes the supported Node version explicit (and fixes the npm Node-version badge in the README, which previously rendered "not specified").

## 0.7.0

### Minor Changes

- b62e535: Streaming-Invocable convention, format-codec packages, and `Http.Api` `content:` map rewrite.

  **Breaking** (`@telorun/http-server`, `@telorun/ai`):

  - `Http.Api.routes[].returns[]` and `routes[].catches[]` (and the equivalent `Http.Server.notFoundHandler` lists) drop top-level `body` / `schema` in favour of a per-MIME `content:` map. Buffer-mode entries use `content[<mime>].body` / `content[<mime>].schema`; stream-mode entries use `content[<mime>].encoder` (ref to any `Codec.Encoder`). The map key is the canonical `Content-Type` — declaring `Content-Type` in `headers:` is rejected at load time. Multi-key `content:` maps are negotiated against the request's `Accept` header (RFC 9110 §12.5.1). Mismatch → `406 Not Acceptable`.
  - `mode: stream` is forbidden in `catches:` (catches fire pre-stream; no upstream iterable to feed an encoder).
  - Migration: every existing `returns: [..., body: ..., schema: ..., headers: { Content-Type: ... }]` rewrites mechanically to `returns: [..., content: { <mime>: { body, schema } }]`. In-tree manifests (`apps/registry`, `examples/*`, `tests/*`, `benchmarks/*`) migrated.
  - `Ai.TextStream`: `format` field removed; controller no longer encodes the wire — it returns `{ output: Stream<StreamPart> }`. Pair with a format-codec encoder (`Ndjson.Encoder`, `Sse.Encoder`, `PlainText.Encoder`) for HTTP responses or other byte transports. `text-stream-drain-controller.ts` removed (replaced by inline source → encoder → decoder steps).
  - `StreamPart.error` shape changed from native `Error` to `{ message, code?, data? }` so generic encoders can JSON-serialize error frames without bespoke translation.

  **New** (`@telorun/codec`, `@telorun/plain-text-codec`, `@telorun/ndjson-codec`, `@telorun/sse-codec`, `@telorun/octet-codec`):

  - `@telorun/codec` ships the `Encoder` and `Decoder` abstracts (no controllers — pure contracts).
  - Format-codec packages each carry one or both directions: `PlainText.Encoder/.Decoder` (UTF-8 collect + emit), `Ndjson.Encoder` (one JSON record per line), `Sse.Encoder` (Server-Sent Events frames), `Octet.Encoder/.Decoder` (raw bytes pass-through and collect).
  - All encoders implement `invoke({input}): Promise<{output: Stream<Uint8Array>}>` per the streaming-Invocable convention.

  **New** (`@telorun/sdk`):

  - `Stream<T>` class wrapping `AsyncIterable<T>`. Producers wrap their iterables in `new Stream(...)` so the value's constructor is recognized by CEL's runtime type-checker (which rejects unrecognized constructors like `AsyncGenerator` and Node `Readable`). The analyzer registers `Stream` as a CEL object type.

  **Annotation** (`@telorun/kernel`, `@telorun/analyzer`):

  - `x-telo-stream: true` schema annotation on input/output properties marks them as carrying a `Stream<T>`. CEL passes the value through by reference; analyzer's chain validator rejects `.field` / `[index]` access past a stream-marked property. Convention: streaming Invocables put the stream on `input` (inputs) and `output` (result).
  - `Self.<Abstract>` magic alias auto-registered for every Telo.Library/Application — lets concrete kinds in the same library use `extends: Self.<Abstract>` without a self-import that would loop the loader.
  - Analyzer's `buildReferenceFieldMap`, `resolveFieldValues`, `extractInlinesAtPath`, and `injectAtPath` (Phase 5) now recurse into `additionalProperties` via a `{}` path-segment marker. Required for refs nested inside open-keyed maps like `content[<mime>].encoder`.
  - `isInlineResource` widened: bare-kind refs (`{kind: X}` with no `name` and no extra config) are now treated as inline-singleton definitions and Phase 2 extracts them as fresh stateless resources. Previously `{kind: X}` raised `INVALID_REFERENCE` (treated as a malformed named ref). This matches the runtime-side `resolveChildren` semantics already documented for `Run.Throw`-style stateless inlines, and lets `encoder: {kind: Ndjson.Encoder}` work without boilerplate. Manifests that had `{kind: X}` with the (broken) intent of resolving to an existing named resource will now silently extract a fresh resource — extremely unlikely in practice (those refs were already failing analysis), but worth flagging for downstream consumers.

  **Behaviour changes worth flagging** (`@telorun/http-server`):

  - **Single-key `content:` maps now do `Accept` negotiation.** A route declaring only `content: { application/json: ... }` returns `406 Not Acceptable` for `Accept: image/png` — RFC 9110 §15.5.7 compliant. Pre-PR, the legacy top-level `body:` shape ignored `Accept` entirely. To preserve "always send" behaviour, declare `*/*` as an explicit key.
  - **Accept matching ignores media-type parameters** beyond the first `;`. `Accept: text/plain; charset=ascii` matches `content: { 'text/plain; charset=utf-8': ... }`. Q-values are still parsed for ranking; only the matching predicate ignores params. Authors needing parameter-level preference must declare distinct keys per parameter combo.
  - **Load-time validators reject misconfigured `content:` shapes.** `validateContentEntryShape` rejects `body+encoder` together (mutually exclusive), missing `encoder` under `mode: stream`, `body` under `mode: stream`, and `encoder` under `mode: buffer`. Previously some of these slipped through to runtime where they manifested as 500-on-negotiation.
  - **Mid-stream `pipeline()` failures emit `Http.Api.streamFailed` events.** Once `reply.hijack()` runs, mid-stream errors (encoder throws, broken pipe) bypass `catches:` by design (response is committed). They now emit a structured event with `path`, `method`, `status`, `mime`, and the error so operators can observe failures that would otherwise be silent.

  **Other** (`@telorun/http-client`, `@telorun/javascript`):

  - `HttpClient.Request` `mode: stream` returns `{ output: Stream<Uint8Array> }` instead of a bare `Readable` — fits the streaming-Invocable convention, pairs with `Octet.Encoder` for HTTP pass-through.
  - `JS.Script` injects `Stream` into every script's scope (via the second function argument, destructured at the top of the wrapper). User code can `new Stream(asyncGen)` directly.

  **Tests**:

  - New Layer 1 hermetic streaming-contract test (`modules/ai/tests/text-stream-streaming-contract.yaml`) — three sub-targets, byte-exact NDJSON / SSE / PlainText.
  - New Layer 2 live OpenAI streaming smoke (`modules/ai-openai/tests/openai-live-text-stream.yaml`) — env-gated; exercises `Ai.TextStream → Ndjson.Encoder → PlainText.Decoder` against the real provider.
  - New http-server integration test (`modules/http-server/tests/text-stream-via-http.yaml`) — exercises three single-format routes plus a four-format negotiated route with five Accept variants.

### Patch Changes

- 6d4280e: Fix segfault when multiple kernels concurrently load the same `pkg:cargo` controller crate. The napi controller loader's process-wide module cache only protected sequential callers — two parallel `kernel.start()` calls (e.g. tests running in parallel) could both miss the cache, both run `cargo build`, and both `fs.copyFile` over the same `<libname>.node` while one had already mmapped it, racing napi finalize callbacks and crashing Node with SIGSEGV. Concurrent loads for the same crate now share a single in-flight build promise; late arrivals await it and read the populated module cache when it resolves.
- Updated dependencies [b62e535]
  - @telorun/sdk@0.7.0
  - @telorun/analyzer@0.6.0

## 0.6.1

### Patch Changes

- 0c4d023: Surface controller-download progress as kernel events and render them in the CLI.

  `ControllerLoading` / `ControllerLoaded` / `ControllerLoadFailed` /
  `ControllerLoadSkipped` are now emitted from `ControllerLoader` itself, one
  cycle per attempted PURL candidate so env-missing fallback chains are visible.
  Payloads carry the single attempted `purl` instead of the full candidate
  array, plus `source` (`local` | `node_modules` | `cache` | `npm-install` |
  `cargo-build`) and `durationMs` on `Loaded` so consumers can distinguish real
  work from cache hits. `pkg:cargo` resolutions through `local_path` (the only
  cargo mode currently wired up) report `source: "local"` — cargo's incremental
  cache makes every run after the first effectively a no-op build, the same
  mental model as the npm `local_path` branch. `cargo-build` is reserved for a
  future distribution mode (fetch from a registry + compile). `Skipped` is
  emitted for recoverable env-missing fallbacks (e.g. `pkg:cargo` with no
  `rustc` on PATH) so consumers can close out per-attempt UI state without
  conflating it with a hard failure.

  The CLI renders a `⬇ <purl>` line at `Loading` and rewrites it in place to
  `✓ <purl> (<source>, <ms>)` (or `✗ …`) at `Loaded` / `Failed`. By default the
  renderer activates only when stdout is a TTY, so CI logs and the dockerised
  `telorun/telo` service stay silent. `--verbose` forces rendering on regardless
  of TTY (so captured/piped logs get the lines too).

  By default, resolutions reporting `source: cache` or `local` have their line
  erased once `Loaded` arrives — they're sub-millisecond and don't represent
  work worth surfacing. `--verbose` bypasses this filter and prints every
  resolution, including cache/local, which is useful for debugging which branch
  the loader took. Other sources (`node_modules`, `npm-install`, `cargo-build`)
  always render their `✓` line.

  The cargo / napi loader now also accepts an optional PURL fragment. When
  present, `pkg:cargo/foo?local_path=...#bar` projects to `module.bar` after
  loading the dylib (each sub-export must itself have `create` or `register`);
  without a fragment the whole module is the controller, as before. This
  mirrors the npm `#entry` semantics for crates that want one source file per
  controller. The raw module is cached per crate, so two PURLs differing only
  by fragment share one cargo build.

## 0.6.0

### Minor Changes

- dccd3a6: Kernel quick-wins cleanup plus per-module import isolation.

  **Per-module import isolation.** `Telo.Import` aliases now register on the declaring module's own `ModuleContext` instead of all collapsing into the root context's alias table. Sibling modules that declare the same alias name no longer overwrite each other; runtime kind dispatch resolves through the resource's owning module and walks up the parent chain so children still inherit root-level built-ins like `Telo`. This was a latent isolation bug — visible as wrong-target alias resolution whenever two modules used the same alias name.

  **SDK breaking changes.**

  - `ModuleContext.importAliases: Map<string, string>` is removed from the public interface; replaced with `hasImport(alias: string): boolean`. Callers that need to test alias presence should use `hasImport`; the underlying map is now `private` on the kernel implementation.
  - `ResourceContext.getResources(kind)` and `ResourceContext.teardownResource(kind, name)` are removed. They were always stubs that threw `"not implemented"`.
  - `ControllerContext.once(event, handler)` and `ControllerContext.off(event, handler)` are removed. Same reason — stubs that threw on call.
  - `ResourceContext.registerModuleImport(alias, target, kinds)` is unchanged in shape but now writes to the caller's own `ctx.moduleContext` rather than going through the kernel's discarded `_declaringModule` indirection.

  **Kernel internals.**

  - `kernel.getModuleContext`, `kernel.resolveModuleAlias`, `kernel.registerModuleImport` and `kernel.registerImportAlias(alias, target, kinds)` deleted. Runtime alias storage lives on `ModuleContext` itself.
  - `kernel._createInstance` resolves kinds via the resource's enclosing `ModuleContext` (walking parents) instead of always going through the root.
  - `EvaluationContext` no longer swallows `instance.snapshot()` errors with `.catch(() => ({}))` — failures now propagate into the existing init-loop diagnostics. Previously a provider whose snapshot threw silently produced an empty `${{ resources.X.* }}` namespace downstream.
  - Spurious `console.log("Registering resource:", kind, name)` in `ManifestRegistry.register()` removed.

  **Removed packages.** `@telorun/tracing` is deleted. The module's controllers depended exclusively on the now-removed `getResources`/`off` stubs, was wired into no tests, and had no external consumers in the workspace.

  **Assert.ModuleContext controller** was the only user of the removed `(ctx as any).resolveModuleAlias(...)` shim; it now calls `ctx.moduleContext.hasImport(alias)`.

- 2e0ad31: In-memory kernel bootstrap and `Adapter` → `Source` rename.

  **Breaking changes:**

  - `Kernel.loadFromConfig(path)` → `Kernel.load(url)`. The new method dispatches the URL through the registered `ManifestSource` chain unchanged — no implicit `file://` cwd-wrapping. The `loadDirectory` deprecation shim is removed.
  - `KernelOptions.sources: ManifestSource[]` is now required. Callers must pass an explicit list, e.g. `new Kernel({ sources: [new LocalFileSource()] })`. The previous hardcoded `LocalFileAdapter` registration in the `Kernel` constructor is gone.
  - `ManifestAdapter` interface renamed to `ManifestSource`. Per-scheme classes renamed: `LocalFileAdapter` → `LocalFileSource`, `HttpAdapter` → `HttpSource`, `RegistryAdapter` → `RegistrySource`. Files and directories renamed in turn (`manifest-adapters/` → `manifest-sources/`, `analyzer/.../adapters/` → `.../sources/`).
  - `LoaderInitOptions` field renames: `extraAdapters` → `extraSources`, `includeHttpAdapter` → `includeHttpSource`, `includeRegistryAdapter` → `includeRegistrySource`.
  - The dead-stub `kernel/nodejs/src/manifest-adapters/manifest-adapter.ts` (an unused parallel interface that drifted from the live one in `@telorun/analyzer`) is deleted.

  **New:**

  - `MemorySource`: an in-memory `ManifestSource` for embedders and tests. Available as a top-level export from `@telorun/kernel` and as a subpath export at `@telorun/kernel/memory-source`. Bare module names register under `<name>/telo.yaml` (mirroring disk's "module is a directory containing telo.yaml" convention) so relative imports (`./sub`, `../sibling`) work transparently with POSIX path resolution. `set(name, content)` accepts either YAML text or an array of parsed manifest objects (serialized via `yaml.stringify`).

  **Internal:**

  - `Loader.moduleCache` is now per-instance rather than `private static readonly`. Multiple in-process kernels (the headline use case for `MemorySource` — test runners, IDE previews) no longer share a process-wide cache.

### Patch Changes

- Updated dependencies [dccd3a6]
- Updated dependencies [2e0ad31]
  - @telorun/sdk@0.6.0
  - @telorun/analyzer@0.5.0

## 0.5.0

### Minor Changes

- f76dd0f: kernel/analyzer: library-declared Telo.Abstract + first-class `extends` + in-place invoke wrap.

  - Kernel: new runtime meta-controller for `kind: Telo.Abstract` so libraries can declare abstract contracts that importers resolve at runtime (not just in static analysis). Fixes the latent "No controller registered for kind 'Telo.Abstract'" failure when importing modules like `std/workflow` that declare an abstract.
  - Kernel: `_createInstance` now overrides `invoke` in-place on the controller's returned instance instead of wrapping it in a new object. The previous `{ ...instance, invoke }` shape (and a later prototype-preserving variant) split object identity: `init()` ran on the wrapper while the wrapper's `invoke` delegated back to the original instance, so any state `init` set on `this` was invisible at invocation time. Mutating in place keeps all lifecycle methods on the same object and incidentally preserves the prototype chain for class-based controllers.
  - Analyzer: `Telo.Definition` gains an `extends: "<Alias>.<Abstract>"` field (alias-form, resolved against the declaring file's `Telo.Import` declarations — same pattern as kind prefixes). This pins the target's module version through the import source. `DefinitionRegistry.extendedBy` is populated from both `extends` and `capability` (union-merged), so third-party modules using the legacy `capability: <UserAbstract>` overload keep working. A `CAPABILITY_SHADOWS_EXTENDS` warning prompts migration.
  - Analyzer: new `validateExtends` pass emits `EXTENDS_MALFORMED` / `EXTENDS_UNKNOWN_TARGET` / `EXTENDS_NON_ABSTRACT` / `CAPABILITY_SHADOWS_EXTENDS` diagnostics. The pass skips defs forwarded from imported libraries — those are validated in their own analysis context, where the source library's aliases are in scope.
  - Analyzer: Phase 1 registration loop now also registers `kind: Telo.Abstract` docs (previously only `Telo.Definition`), so cross-package `x-telo-ref` references to library-declared abstracts actually resolve.
  - Analyzer + kernel: the `Telo.Abstract` schema is now open (`additionalProperties: true`) — abstracts carry `schema` plus any forward-compatible fields (e.g. `inputType` / `outputType` from the typed-abstracts plan). `controllers` and `throws` remain forbidden on abstracts.
  - Loader: imported libraries' `Telo.Import` docs are now forwarded alongside their `Telo.Definition` / `Telo.Abstract` docs. Alias resolution remains the analyzer's responsibility — the loader just exposes the imports.
  - Analyzer: alias resolution is now per-scope. The consumer's aliases live in the main resolver; each imported library gets its own `AliasResolver` built from the `Telo.Import` docs forwarded under its `metadata.module`. Forwarded defs' `extends` and `capability` are normalized in their declaring library's scope, so `extendedBy` stays keyed by canonical kind even when a consumer imports the same dependency under a different alias name (or omits a transitive dependency it doesn't directly use).
  - SDK: `ResourceDefinition` type gains `extends?: string`.
  - Assert: `Assert.Manifest` supports `expect.warnings` alongside `expect.errors`.
  - Migration: `modules/workflow-temporal/telo.yaml` moves from `capability: Workflow.Backend` to canonical `capability: Telo.Provider, extends: Workflow.Backend`, and gains a self-referential `Telo.Import` (`name: Workflow, source: ../workflow`) so the alias on `extends` resolves against the library's own imports. No behavioural change for existing consumers.

- fc4a562: Polyglot controller support — Rust controllers via N-API. See `modules/starlark/plans/polyglot-rust-poc.md` for the full design.

  **SDK additions (additive, non-breaking):**

  - `ControllerPolicy` type — resolved selection policy: an ordered list of PURL-type prefixes optionally containing a single wildcard sentinel `"*"`.
  - `ResourceContext.getControllerPolicy()` and `ModuleContext.getControllerPolicy()` / `setControllerPolicy()` — produced by `Telo.Import`, consumed by `Telo.Definition.init`.

  **Kernel:**

  - `controller-loader.ts` is now a scheme dispatcher that picks a per-PURL sub-loader: `controller-loaders/npm-loader.ts` (existing logic, extracted) and `controller-loaders/napi-loader.ts` (new). The dispatcher applies the resolved policy: candidates are filtered/ordered by PURL-type prefix and the wildcard tail, and env-missing failures (`ControllerEnvMissingError`) advance to the next candidate while user-code failures (`ERR_CONTROLLER_BUILD_FAILED`, `ERR_CONTROLLER_INVALID`) fail hard.
  - `NapiControllerLoader` (dev mode only): probes `rustc --version`, runs `cargo build --release --features napi` in `local_path`, locates the dylib via `cargo metadata`, copies to `<libname>.node`, loads via `createRequire`. Distribution mode (per-platform npm packages) is out of scope and reports env-missing.
  - `runtime-registry.ts` — new module: label-to-PURL mapping (`nodejs ↔ pkg:npm`, `rust ↔ pkg:cargo`), kernel-native label, and `normalizeRuntime(value)` that resolves the user-facing `runtime:` field (string or array) into a `ControllerPolicy`. Reserved tokens: `auto` (kernel-native + wildcard), `native` (kernel-native only), `any` (wildcard).
  - `Telo.Import` schema gains a `runtime` field (string or array of strings); `Telo.Import` controller normalizes and stamps the resolved policy on the spawned child `ModuleContext` only when `runtime:` is explicit.
  - `Telo.Definition.init` reads the policy via `ctx.getControllerPolicy()` and forwards it to `ControllerLoader.load`.
  - `ControllerRegistry` is now keyed by `(kind, runtimeFingerprint)`. Lookup falls through three tiers: exact fingerprint, then `"default"` (built-ins), then any registered entry for the kind (root-context resources that reference an imported kind). Two `Telo.Import`s of the same library with divergent runtime selections each get their own cached controller instance.

  **Analyzer:**

  - `Telo.Definition` for `Import` in `analyzer/nodejs/src/builtins.ts` accepts the `runtime` property so static analysis doesn't reject manifests using the new field.

  **Tests:**

  - `kernel/nodejs/tests/napi-echo/` — Rust crate fixture exercising the napi-rs build + `.node` load path.
  - `kernel/nodejs/tests/__fixtures__/napi-test/telo.yaml` — Telo.Library wrapper around napi-echo.
  - `kernel/nodejs/tests/napi-echo-loads.yaml` — proves the loader dispatches `pkg:cargo` correctly with default `auto` resolution.
  - `kernel/nodejs/tests/napi-echo-runtime-rust.yaml` — proves explicit `runtime: rust` selects the cargo PURL.

  Repo gains a workspace-level `Cargo.toml` listing all telorun Rust crates as members; the existing Tauri crate is unaffected.

  No user-facing change for manifests that don't use `runtime:` or `pkg:cargo` — the existing npm load path is preserved exactly.

### Patch Changes

- fc4a562: Internal cleanup ahead of polyglot controller support (see `modules/starlark/plans/polyglot-rust-poc.md`):

  - `ControllerRegistry`: deleted the never-fired `registerControllerLoader` cache (gated on `baseDir = null`) and its only consumer (`registerControllerLoader`/`isModuleClass`). The live load path runs through `Telo.Definition.init` calling `ControllerLoader.load(...)`; the parallel registry-internal cache was dead.
  - `getController(kind)` now throws `ERR_CONTROLLER_NOT_LOADED` on miss instead of returning a `{ schema: { additionalProperties: false } }` stub. With the `Telo.Definition.init` path live, the stub was unreachable for any kind that has `controllers:` declared, but it silently masked bugs whenever a definition's init had not completed. Callers that want soft semantics use `getControllerOrUndefined(kind)`.
  - `kernel.start()`'s register-hook loop now iterates `getControllerKinds()` (kinds with controllers actually loaded) instead of `getKinds()` (all definitions), aligning with the throw-on-miss contract.
  - `ControllerLoader.load()` gains an optional `policy?: ControllerPolicy` third parameter as a typed seam. No producers or consumers wired yet — every call site continues to omit it. PR 1 (NapiControllerLoader) wires both ends.

  No user-facing behavior change for manifests that load successfully today.

- 80c3c03: Two follow-up fixes uncovered while building `@telorun/ai-openai` against the alias-form `extends` pattern from PR #37:

  - **Kernel:** `Telo.Import` controller now resolves relative `source` paths against the manifest's own stamped `metadata.source` instead of the parent module context's source. When a Telo.Library imports another library via a relative path, that path is written relative to the declaring library's file — not relative to whatever root manifest happens to load the chain. Without this fix, nested transitive imports would resolve against the wrong base directory at runtime (the analyzer was already correct).
  - **Analyzer:** `loadManifests` now forwards `Telo.Import` docs from imported libraries into the analysis manifest set, and re-stamps `resolvedModuleName` / `resolvedNamespace` on Telo.Import docs that re-encounter an already-loaded import URL through a different chain. Required so alias-form `extends` declarations inside imported libraries (e.g. `ai-openai/telo.yaml`'s `extends: Ai.Model`) resolve through the library's own `Telo.Import name: Ai`, even when the consumer doesn't import `Ai` directly.

  No behavioural change for existing modules — both fixes only affect cases that were already broken at runtime or that previously emitted spurious `EXTENDS_MALFORMED` diagnostics.

- Updated dependencies [80c3c03]
- Updated dependencies [f76dd0f]
- Updated dependencies [fc4a562]
  - @telorun/analyzer@0.4.0
  - @telorun/sdk@0.5.0

## 0.4.1

### Patch Changes

- Updated dependencies [e35e2ee]
- Updated dependencies [c97da42]
  - @telorun/analyzer@0.3.0

## 0.4.0

### Patch Changes

- 6a61dbf: Add `telo install <path>` — pre-downloads every controller declared by a manifest and its transitive `Telo.Import`s into the on-disk cache. At runtime the kernel finds each controller already cached and skips the boot-time `npm install`, removing the startup delay and the network dependency from production containers.

  Reuses the existing `ControllerLoader`, so resolution semantics (local_path, node_modules, npm fallback, entry resolution) are identical to runtime loading. Jobs run in parallel via `Promise.allSettled`; failures are reported per controller and the command exits non-zero if any failed.

  `ControllerLoader` is now exported from `@telorun/kernel`.

  **Cache location**: defaults to `~/.cache/telo/` (XDG-style, shared across projects for a user). Override via `TELO_CACHE_DIR` — set it per-project to bundle the cache alongside the manifest. The registry image now uses `TELO_CACHE_DIR=/srv/.telo-cache` so `telo install` at build time and `telo run` at boot both read/write the same project-local cache, and a single `COPY --from=build /srv /srv` carries the full bundle into the production stage.

## 0.3.3

### Patch Changes

- f75a730: Telo editor now renders schema string fields as a Monaco code editor when the field carries `x-telo-widget: "code"`, with syntax highlighting resolved from the field's `contentMediaType` via Monaco's own language registry. No built-in language table lives in the editor — modules declare their own format entirely through schema annotations, so new languages land without editor changes.

  - New recognized schema annotation `x-telo-widget` — registered in the kernel's AJV vocabulary. Accepts `"code"` today; orthogonal to `contentMediaType`, which carries the MIME.
  - `Javascript.Script.code` now declares `x-telo-widget: "code"` + `contentMediaType: "application/javascript"` and renders in Monaco with JS highlighting.
  - Composes unchanged with `x-telo-eval`: the CEL toggle wraps whichever inner widget the schema selects — typed-value mode shows the code editor, CEL mode shows the existing expression input.

- f75a730: Fix `createTypeValidator` crashing with `schema is invalid: data/properties/kind must be object,boolean` when a controller receives an inline type. The analyzer normalizes inline `{kind, schema: {...}}` values into `{kind, name}` refs before Phase 5 injection; the type validator now resolves those refs via the schema registry instead of compiling the ref object as a JSON Schema literal.

## 0.3.2

### Patch Changes

- 3c4ac58: Resource initialization errors now carry the resource `kind`, an underlying error `code`, and a structured `details` block extracted from the original error — AWS SDK service exceptions expose HTTP status / request ID / fault, pg database errors expose severity / detail / hint / SQLSTATE / routine, Node system errors expose syscall / address / port, and the full `cause` chain is walked. The CLI renders runtime diagnostics distinctly from static-analysis diagnostics: no redundant file path, `kind` and `name` shown as the heading, details indented below.
- Updated dependencies [3c4ac58]
  - @telorun/sdk@0.3.2
  - @telorun/analyzer@0.2.1

## 0.3.0

### Minor Changes

- 353d7e5: feat: invocable errors — structured error channel end-to-end

  Invocables and runnables now have a first-class structured-error channel for domain failures (`InvokeError`), distinct from operational failures (plain `Error` / `RuntimeError`). Route handlers branch on named codes via `catches:`; sequences catch with `error.code` / `error.message` / `error.data` / `error.step` context.

  **SDK** (`@telorun/sdk`)

  - New `InvokeError` class + `isInvokeError` guard. Symbol-based discrimination (`Symbol.for("telo.InvokeError")`) is dual-realm-safe across pnpm hoist splits, registry modules, and future sandbox isolation.
  - `ResourceDefinition.throws`: declared-throw contract (`codes` map, `inherit: true`, `passthrough: true`).
  - `ResourceContext` / `EvaluationContext` gain `invokeResolved(kind, name, instance, inputs)` for callers that already hold a resolved instance.

  **Kernel** (`@telorun/kernel`)

  - Single emission point for invoke-level events: `Invoked` / `InvokeRejected` / `InvokeFailed` / `InvokeRejected.Undeclared`. All call paths (direct invoke, sequence scope path, HTTP route handler) route through the same wrapper.
  - `Telo.Definition.throws:` schema with per-capability restrictions (rule 8: only on Invocable / Runnable).
  - `resolveChildren` now auto-registers bare-kind inline refs when a resource name is supplied without an explicit name on the ref — lets stateless invocables like `Run.Throw` be used inline via `invoke: {kind: Run.Throw}`.

  **Analyzer** (`@telorun/analyzer`)

  - New dataflow resolver (`resolve-throws-union.ts`) for `inherit: true` / `passthrough: true` declarations. Walks `x-telo-step-context` arrays generically, applies `try`/`catch` subtraction, detects cycles, memoises per manifest.
  - New coverage validator (`validate-throws-coverage.ts`) — rules 1/2/4/7 for `catches:` lists. Coverage-proving CEL parser recognises `error.code == 'X'`, disjunctions, and `error.code in [...]`. Typed `error.data.<field>` access against per-code `data:` schemas, with intersection narrowing for disjunctive `when:` clauses.
  - New error codes: `UNDECLARED_THROW_CODE`, `UNCOVERED_THROW_CODE`, `UNBOUNDED_UNION_NEEDS_CATCHALL`, `CATCHALL_NOT_LAST`, `INHERIT_WITHOUT_STEP_CONTEXT`.

  **Run module** (`@telorun/run`)

  - `Run.Sequence` declares `throws: { inherit: true }`. Its effective union is resolved from step invocables at analysis time.
  - New `Run.Throw` invocable: takes `{code, message, data?}` and throws `InvokeError`. Declared with `throws: { passthrough: true }`; the analyzer resolves constant / `error.code`-inside-catch forms at each call site.
  - Sequence `try`/`catch` `error` context gains `data?: unknown` and now branches on `isInvokeError`.

  **HTTP server module** (`@telorun/http-server`) — **breaking**

  - Route-level `response:` is replaced by two channel lists: `returns:` (how to render handler results) and `catches:` (how to render `InvokeError` throws). Applies to both `Http.Api` routes and `Http.Server.notFoundHandler`.
  - Plain `Error` / `RuntimeError` throws skip `catches:` and fall through to Fastify's default 5xx renderer — operational vs. domain failures are now distinct on the wire.
  - `catches:` entries reject `mode: stream` at schema validation (structured errors always render as JSON).
  - Unmatched `returns:` dispatch now throws (surfaces via Fastify's error handler) instead of rendering a silent 500.
  - Every `response:` occurrence across the repo (apps, benchmarks, examples, tests) migrated to `returns:` — no manifest carries the old shape.

  See `sdk/nodejs/plans/invocable-errors.md` for the full design and rollout phasing.

- 31d721e: feat: bearer-token auth for the Telo module registry publish endpoint

  The registry's `PUT /{namespace}/{name}/{version}` now requires an `Authorization: Bearer <token>` header. Reads stay anonymous. Tokens are provisioned declaratively at boot via `TELO_PUBLISH_TOKEN` and stored as SHA-256 hashes in a `tokens` table joined to `users` and `namespaces`.

  **Analyzer** (`@telorun/analyzer`) — **breaking for direct API consumers**

  - `StaticAnalyzer` and `Loader` now accept an optional `{ celHandlers }` in their constructors. Analyzer-only callers (VS Code extension, Docusaurus preview, CLI `check`/`publish`) can omit it and get throwing stubs. Runtime callers (kernel) must supply real handlers.
  - The module-level `celEnvironment` singleton is removed — `precompile.ts` now takes the `Environment` as a parameter.
  - New CEL stdlib function: `sha256(string): string`. Always registered with the correct signature so `env.check()` type-checks; behaviour depends on the supplied handler.
  - The throws-union resolver recognises the new `throw:` step shape (see Run module) and resolves its code at the call site using the same rules as passthrough invocables (literal / `${{ 'LIT' }}` / `${{ error.code }}` in catch).
  - CEL type-check failures now surface as diagnostics. Previously the analyzer only reported schema/type mismatches on valid expressions; `env.check(...)` returning `{ valid: false }` (wrong method, wrong operand types, wrong overload — e.g. `s.slice(7)` on a dyn) was silently dropped. Now surfaces as `SCHEMA_VIOLATION` with a `CEL type error:` message.

  **Kernel** (`@telorun/kernel`)

  - Constructs `StaticAnalyzer` and `Loader` with a `node:crypto`-backed `sha256` handler, so CEL templates invoking `sha256()` evaluate at runtime.

  **Run module** (`@telorun/run`) — **breaking**

  - `Run.Sequence` gains a first-class `throw:` step variant: `- name: X; throw: { code, message?, data? }` — throws `InvokeError` directly from inside the sequence. Works inside `catch:` blocks via `code: "${{ error.code }}"` for re-raise. A malformed `throw.code` (non-string or empty after expansion) is itself reported as `InvokeError("INVALID_THROW_STEP", …)` rather than a plain Error, so the failure stays in the structured-error channel and a surrounding `catches:` can map it.
  - The `Run.Throw` invocable is removed. Existing `invoke: { kind: Run.Throw }` call sites must migrate to `throw:` steps. The separate kind was redundant with the new step form, and the `throw:` step expresses the intent more directly inside sequences.
  - **Event-stream change:** `throw:` steps do **not** emit a scoped `<Kind>.<name>.InvokeRejected` event the way `Run.Throw` did. The error is thrown from inside the sequence's own `invoke()`, so the enclosing kind's event is what fires (e.g. `Run.Sequence.<handlerName>.InvokeRejected` — or nothing, when an enclosing `try` absorbs the throw). Downstream observers that filtered on `Run.Throw.*.InvokeRejected` must switch filters.

  **CLI** (`@telorun/cli`)

  - `telo publish` reads `TELO_REGISTRY_TOKEN` and sends it as `Authorization: Bearer <token>`. Without the env var, publishes to auth-gated registries fail with 401.

  See `apps/registry/plans/registry-auth.md` for the full plan.

### Patch Changes

- Updated dependencies [353d7e5]
- Updated dependencies [31d721e]
  - @telorun/sdk@0.3.0
  - @telorun/analyzer@0.2.0

## 0.2.9

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/analyzer@0.1.4

## 0.2.8

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/analyzer@0.1.3
  - @telorun/sdk@0.2.8
  - @telorun/yaml-cel-templating@1.0.4

## 0.2.7

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/analyzer@0.1.2
  - @telorun/sdk@0.2.7

## 0.2.6

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/analyzer@0.1.1
  - @telorun/sdk@0.2.6
  - @telorun/yaml-cel-templating@1.0.3

## 0.2.5

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/sdk@0.2.5

## 0.2.4

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/sdk@0.2.4
  - @telorun/yaml-cel-templating@1.0.2

## 0.2.3

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/sdk@0.2.3

## 0.2.2

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/sdk@0.2.2
  - @telorun/yaml-cel-templating@1.0.1
