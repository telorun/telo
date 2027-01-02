# Changelog

## 0.153.0 - 2027-01-02
### Added
* Breaking: a module reads its own needs as `needs.<name>`, not `resources.<name>`; rewrite those reads and run `telo upgrade` for imported modules that declare needs.
  - An import's `variables:` and `secrets:` can now read `needs.<name>`.
  - A need's dimension key is `needs.<need path>` in the needs report, `telo describe`, module manifest JSON and `telo check` labels.
  - A binding or a `Telo.CelEnvironment` context entry named `needs` is now refused.

## 0.152.0 - 2026-12-31
### Added
* Breaking: `documentTagFindings` answers every unknown or misplaced tag of a document and replaces `expansionTagMisuse`.
### Fixed
* The Rust reader reads a file with `%YAML 1.1` as YAML 1.2 and refuses what it cannot hold as a diagnostic.

  - A file with a `%YAML 1.1` directive is read, where it was refused as an unsupported construct.
  - An alias inside the value its own anchor names, and more than 400 lists and mappings open at once, are errors at their place, as in Node.

## 0.151.0 - 2026-12-29
### Fixed
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.150.0 - 2026-12-26
### Added
* `!native-path <name>[/<path>]` is a tag yielding the `Telo.HostPath` of what a `native:` entry ships.
### Fixed
* A resource handle placed in a manifest value is no longer walked as plain data when expressions are compiled, so one held in a slot stays a reference.

## 0.149.0 - 2026-12-23
### Fixed
* The published README describes all of Telo as MIT; the hosted platform's programs now live in telorun/platform.

## 0.148.0 - 2026-12-21
### Added
* CEL in manifests accepts the two-variable comprehension macros and mergePatch(map, map), type-checked like the rest of the catalog.

## 0.147.0 - 2026-12-20
### Fixed
* A CEL site under a key holding a dot is named by its quoted path.
  - A CEL site under a key holding a dot is named by its quoted concrete path (tokens["font.body"]), no longer as two keys.
  - The Rust templating walk names a CEL site under a key holding a dot by its quoted concrete path (tokens["font.body"]), no longer as two keys.

## 0.145.0 - 2026-12-13
### Added
* Added conformance vectors for the core catalog function normalize(text, form), run by both the Node and Rust engines.

## 0.144.0 - 2026-12-07
### Added
* A dispatched module function (a `ModuleCallDispatch` entry) is handed the calling evaluation's cost budget as its third argument, so a CEL body it evaluates is charged to the same budget.
* A member read (`.f`, `[k]`) off any value that may be null is now `CEL_NULLABLE_ACCESS`, not only one off a plain chain: a function's result declaring a nullable return (`url.resolve(href).host`, a module function with a nullable `returns`), an indexed element whose type admits null (`rows[0].v`), a conditional or a `cel.bind` result. This is a break: such reads checked clean before. A guard still proves only a plain chain, so repair one with a presence read (`url.resolve(href).?host.orValue('')`) or a binding (`cel.bind(u, url.resolve(href), u != null ? u.host : '')`); the message names both. A presence read (`.?f`, `[?k]`, `has(x.f)`) is never reported, a chain's included, and an operand typed exactly `null` is `CEL_TYPE_ERROR` "null holds no members" in every form.
* `AnalyzeEnv.schemaDependencies` asks the CEL engines to list every schema node a check read, on `AnalyzeResult.schemaDependencies` (each hole's for `!interpolate` and `!sql`).
* Both environment builders supply the catalog's `plainSchema` handler by default (the SDK's plain form of a schema), so `plainSchema(...)` evaluates under every host; a host's own handler still wins.
* `DIALECT_SUPPLIED_LIBRARIES` (Rust `dialect_supplied_libraries()`): the catalog libraries Telo's dialect answers itself under every host, `{ plainSchema: 1 }`, declared once as data in the `{ name: version }` form of `Telo.CelEnvironment.libraries`.
* `Telo.Url` holds any URL: its text follows the WHATWG URL Standard and is kept exactly as read — `string(url)` returns it — while its members are derived from it, now including `fragment` (unescaped) and a `query` that maps each key to the list of its values in the order read. A value type may declare `functions`, CEL methods every runtime registers from the entry alone, and `Telo.Url` declares `resolve(string)`, which resolves a link against the URL as a browser does and answers null when the reference names no URL. Breaking: an object-form query writes each value as a list (`query: { sslmode: [require] }`), `url.query.k` reads a list, a port may be `0`, a scheme's default port is no member, and a URL value's text is what was written rather than a canonical form. The SDK exports `readUrlText`, `writeUrlText`, `composeUrl`, `resolveUrl` and `isUrlValue`; `CelEnvironment.typeExpression` reads a type expression against an environment's registered types.
* Value type `Telo.ListenAddress`, the local endpoint a server binds: `{ address, port, tls? }` with `address` defaulting to `0.0.0.0`, and type arguments `transport` (`tcp` | `udp`, picking `Telo.TcpPort` or `Telo.UdpPort` for `port`), `protocol` and `tlsProtocol` (the protocol `port` must carry without and with `tls`). It is a structural shape — a `json` entry over `object` declaring `members`, composed into the slot's own properties by `structuralShapeSchema` — with new parameter roles `memberType` and `memberArgument` and the entry key `bind`. A `token` argument may now be a list, read as a set: a source fits a slot when its tokens are within the slot's (`protocol: [http, https]`).

## 0.143.0 - 2026-12-05
### Security
* Upgraded re2js to 2.8.7, fixing GHSA-gg6h-894w-4m9c (quadratic-time matching in its lookbehind mode, which Telo never enables). Its RE2 parser now refuses a pattern that compiles to more than 1,398,101 instructions (previously 3,355,443) as `expression too large`; the Rust CEL engine holds the same limit.

## 0.142.0 - 2026-11-29
### Added
* A CEL warning (`DEPRECATED_FUNCTION`) is reported beside the checked type, with `severity: "warning"` on the engine diagnostic, and a hole that only warns still gets its own per-hole verdict.
* A compiled value hands every evaluation the instant bound on its activation under `EVALUATION_NOW_KEY` (`CompiledValue::call`'s third argument in Rust), and a dispatched module function receives the calling evaluation's instant beside its arguments, so a CEL body evaluates under its caller's time.
* Telo dialect supplies the catalog placeholder `_now` as `clock.now`, so the deprecated clock functions warn with a replacement reading `clock.now`.
* The CEL conformance vectors pin the catalog's zone vocabulary: a zone argument is an IANA Area/Location name or UTC in exact case, so CET, a fixed offset and another letter case are refused.
* The `!path` tag, a plain member chain in CEL member syntax naming a place (`!path row.id`), registered in both the Node and Rust tag tables, with `pathChainOfSource` reading its grammar. The Rust kernel refuses it as it refuses `!cel`.

## 0.141.0 - 2026-11-27
### Added
* A module call's arguments in a CEL site's call list now carry each argument's checked type itself as `type` (`ty` in `telo-templating`) and its printed text as `typeName` (`type_name`), cut as every printed type is: a consumer that read `type` as text reads `typeName` instead. A map-literal argument's entries carry the kind of literal each holds as `literalKind` (`literal_kind`), where they carried `type` (`type_name`). An analysis now carries the checked type itself beside its text, as `checkedType` (`checked_type`), and the types its plain chains read as `readCheckedTypes` (`read_checked_types`). An `!interpolate` hole converts to text exactly when `string(<hole>)` resolves in the site's environment, so a host type that registers `string(Self)` with a type argument, and a union every member of which converts, are now accepted.
* An import may hand its library a file that ships with the importing module: `!module-path`, `!include-text` and `!include-bytes` in an import's `variables:`, `secrets:` and a need supplied field by field — at an `imports:` entry, a `Telo.Import` document and a scoped import — are values, resolved against the importing module when the import starts, so a library receives the importer's path or text, never its own. `telo check` and the load refuse one naming nothing (`MODULE_PATH_NOT_FOUND` / `INCLUDE_FILE_NOT_FOUND`) and hold a `!module-path` to the library input's `entry` / `mediaType` (`HOST_PATH_ENTRY_MISMATCH` / `HOST_PATH_CONTENT_MISMATCH`) at the import; `telo publish` carries the file with the importer. `MODULE_PATH_OUTSIDE_RESOURCE` / `INCLUDE_OUTSIDE_RESOURCE` are no longer reported there (still on every other field of an import), a module document's `imports:` map is judged only at the import it desugars to, so nothing is reported twice, and `HOST_PATH_UNTYPED_SOURCE` judges a tag by the type it produces, so it is never reported for `!module-path` and still is for `!interpolate`.
* `AnalyzeEnv` takes `assumptions`: conditions the host knows held or failed on the way to the site, outermost first, handed to the checker so what each proves narrows the expression's reads, and the type checks of its chains, as a guard written inside it would.
* In the `telo-templating` crate, `analyze_cel_with_tree` also answers the type the expression checked, and a `HoleVerdict` receives it, so `!interpolate` judges a nullable hole from the checked type rather than its printed name. `cel::analyze::validate_chain_against_schema` and `schema_conjuncts` are removed from the crate: nothing in Rust asks for the chain check, and every member read is the engine verdict. `@telorun/templating` keeps `validateChainAgainstSchema` and `schemaConjuncts`.
* telo check types every CEL read from the declared JSON Schema of what it reads, to full depth: inputs, steps.<n>.result, request, self (in a template body and in a base: mapping, a declared integer an int and a declared number a double), variables and secrets (an Application entry written with $ref is typed from the shape it names) and a module call's result. inputs.order.total * 2 over a string total, self.a.x + 1 over a string and Self.price(1).m.amount + 1 are refused before the app runs. A member only some shapes of a union declare is refused naming '.?member' and, where a field tells the shapes apart, the test on it (r.?principal, has(r.principal), u.k == 'a' ? u.p : 0); a step's if / elseif / while / switch / try when narrows the steps it guards. A finding names the chain it read, its declared type and what the slot expects ('reads variables.flag, declared string, but the field expects boolean'). In an import's variables: and secrets:, resources and ports are not in scope (CEL_UNKNOWN_IDENTIFIER). A reference to a schema it cannot read yields one CEL_SCHEMA_UNJUDGED warning where the node is written. A !ref at a contract's inputType / outputType or a callable's params[].schema / returns.schema naming a kind other than a shape is REFERENCE_KIND_MISMATCH.

## 0.139.0 - 2026-11-22
### Added
* CEL message construction (Name{field: value}) is read by the tag engines, the analyzer and the editor: a construction in a manifest is type-checked like any expression, and its field values are walked for reads. CEL_UNKNOWN_TYPE, CEL_TYPE_NOT_CONSTRUCTIBLE and CEL_MISSING_FIELD are reported through the templating layer.
* `extractReadChains` records a presence test `has(a.b)` as a read of `a.b` (`["a", "b", PRESENCE_SEGMENT]`, where it was `["a", PRESENCE_SEGMENT]`) and follows a `cel.bind` name to the value it binds.

## 0.137.0 - 2026-11-15
### Added
* The Rust tag reader reads `!cel`, `!interpolate`, `!sql` and `!literal` as the same sentinels the Node reader builds, pinned by rows in `templating/tag-conformance/sentinels.json`, instead of refusing every file that holds one.
* A YAML parse error is now reported in Telo's words rather than the `yaml` package's: one closed set of kinds — a key written twice, an alias naming no anchor before it in its document, aliases expanding past the bound of 100, a quote never closed, a flow collection never closed, a tab as indentation, a plain value holding `: `, a line indented to match nothing beside it, an escape YAML does not define, a plain value starting with `@` or `` ` `` — each with one sentence, and every other error as `This is not valid YAML; check the indentation, quoting and brackets at this position.`, still under `MANIFEST_PARSE_FAILED` with the parser's range. The `Hint:` the colon case carried is now that kind's sentence. The Rust loader reads YAML through a twin of the `yaml` package's lexer, parser and composer, so it reports every one of these errors — several in one document, and those in later documents — in the same words at the same ranges, pinned by `templating/tag-conformance/loader-positions.json`.

An alias naming no anchor, and aliases expanding past the bound, are now `MANIFEST_PARSE_FAILED` diagnostics on their document — the unresolved alias located at the alias — where the load used to throw the `yaml` package's `ReferenceError` out of the whole parse.

A span of a file with no `---` marker, no value and no error — what a leading `...` opens, comments before it included — is no longer read as an empty first document: the document after it is document 0, in its diagnostics, its positions and the loaded file's manifests.

`@telorun/analyzer`, `@telorun/templating` and `@telorun/kernel` depend on `yaml` at exactly 2.8.3, the version the Rust reader twins, so the two loaders cannot drift apart through a `yaml` update.
### Fixed
* An unknown member of a closed object that declares no members reads `(available: none)` in its `CEL_UNKNOWN_FIELD` message, never `(available: )`, in both the Node and the Rust tag engines.

## 0.136.0

### Patch Changes

- @telorun/cel@0.136.0

## 0.135.0

### Patch Changes

- 8e04ab6: A resource or referrer rule that iterates a map or tests membership with `in` reads only the map's keys, so it is judged on a resource whose map values are `!cel` instead of being reported as `RESOURCE_RULE_SKIPPED`; over a list the elements are still read.
- Updated dependencies [d036bfa]
- Updated dependencies [d036bfa]
  - @telorun/cel@0.135.0

## 0.134.0

### Patch Changes

- @telorun/cel@0.134.0

## 0.133.0

### Minor Changes

- 228d94f: A `${{ … }}` hole ends a quoted literal exactly where the language ends it: the hole reader no longer has a literal rule of its own and asks the engine, which exports `quotedLiteralEnd(source, quoteAt)` beside its lexer, held to the lexer by an agreement test over every short string. So `${{ r'\'' }}`, `${{ br'\'' }}` and a member name between backticks holding braces (``${{ m.`it's}}` }}``) now read, `${{ r'\' }}` (a raw backslash takes its closing quote) never closes, `rb` and any other word before a quote mean a plain literal (a comment is still not read: a quote after `//` opens a literal). The untagged-interpolation migration reads holes the same way, so one scalar of each kind changes between rewritten and left. A raw carriage return now ends a single-line string, bytes literal or quoted member name, unterminated, as a line feed does (a triple-quoted literal still holds it), and the CEL writer refuses a member name holding one. `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE` names the value in CEL's terms — `null`, `a list`, `a map`, `a value of type <type()'s name>` (`optional_type` for an optional, `type` for a type value) or `a value outside the CEL value domain` — where an optional and a type were both `a value of type Object`.

### Patch Changes

- Updated dependencies [228d94f]
  - @telorun/cel@0.133.0

## 0.133.0-rc.0

### Minor Changes

- 228d94f: A `${{ … }}` hole ends a quoted literal exactly where the language ends it: the hole reader no longer has a literal rule of its own and asks the engine, which exports `quotedLiteralEnd(source, quoteAt)` beside its lexer, held to the lexer by an agreement test over every short string. So `${{ r'\'' }}`, `${{ br'\'' }}` and a member name between backticks holding braces (``${{ m.`it's}}` }}``) now read, `${{ r'\' }}` (a raw backslash takes its closing quote) never closes, `rb` and any other word before a quote mean a plain literal (a comment is still not read: a quote after `//` opens a literal). The untagged-interpolation migration reads holes the same way, so one scalar of each kind changes between rewritten and left. A raw carriage return now ends a single-line string, bytes literal or quoted member name, unterminated, as a line feed does (a triple-quoted literal still holds it), and the CEL writer refuses a member name holding one. `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE` names the value in CEL's terms — `null`, `a list`, `a map`, `a value of type <type()'s name>` (`optional_type` for an optional, `type` for a type value) or `a value outside the CEL value domain` — where an optional and a type were both `a value of type Object`.

### Patch Changes

- Updated dependencies [228d94f]
  - @telorun/cel@0.133.0-rc.0

## 0.132.0

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- Updated dependencies [e457b1a]
  - @telorun/cel@0.132.0

## 0.132.0-rc.0

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- Updated dependencies [e457b1a]
  - @telorun/cel@0.132.0-rc.0

## 0.131.0

### Patch Changes

- Updated dependencies [c578599]
  - @telorun/cel@0.131.0

## 0.130.0

### Patch Changes

- @telorun/cel@0.130.0

## 0.129.0

### Minor Changes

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

- @telorun/cel@0.129.0

## 0.128.0

### Patch Changes

- @telorun/cel@0.128.0

## 0.127.0

### Patch Changes

- @telorun/cel@0.127.0

## 0.126.0

### Minor Changes

- 769b40d: The expansion tags `!if`, `!switch` and `!for-each` and the `...` splice key are read by every loader, and a misplaced or misshapen one is refused before the app runs. Each tag sits on a mapping and loads as that mapping with the marker `__expand` first; `...` is a plain key; studio's save, `telo migrate` and `telo publish` write all of them back where they were written. A tag where nothing is chosen (`BRANCH_POSITION_INVALID`: a module document outside `targets:`, a kind document outside its template body, a file's first document), a repeat outside a template body (`REPEAT_OUTSIDE_TEMPLATE`), a repeat at a field's value or a `...` key holding no repeat (`REPEAT_POSITION_INVALID`), and a tag mapping that does not fit its position (`BRANCH_SHAPE_INVALID` / `REPEAT_SHAPE_INVALID`, held to the eight new built-in fragments `IfValue` … `ForEachStepRepeat`) are each reported once, at the tag, with nothing else reported beneath it; a library's are refused when an import loads it, as `ERR_MANIFEST_VALIDATION_FAILED` carrying each under its own code, which an import's refusal of a library it analyzes now carries too. `!ref` gains its indexed form, `!ref <family>[<binding>.key]`: the `!ref` engine owns the grammar, the loader attaches its verdict to the sentinel (`parsed` or `refusal`), a text outside it is `REF_MEMBER_INVALID`, and every resolved reference carries `indexes` (`KindRef.indexes` in `@telorun/sdk`, whose `refSentinelTarget` reads the verdict and refuses an indexed or refused sentinel as `ERR_REF_UNRESOLVED`). The Rust loader reads the same sentinels in the same key order and the Rust kernel refuses every expansion construct as `ERR_UNSUPPORTED_MANIFEST_FEATURE`. The parsed-YAML cache format moves to 2. A `Telo.Definition` whose `schema:` holds a refused expansion construct reports that refusal alone: the body's reads of `self` are no longer reported as consequences.

### Patch Changes

- @telorun/cel@0.126.0

## 0.125.1

### Patch Changes

- @telorun/cel@0.125.1

## 0.125.0

### Patch Changes

- @telorun/cel@0.125.0

## 0.124.0

### Patch Changes

- @telorun/cel@0.124.0

## 0.123.1

### Patch Changes

- @telorun/cel@0.123.1

## 0.123.0

### Patch Changes

- f55cc35: `telo check` now refuses two manifests it used to pass and the runtime refused at boot. A resource whose kind is spelled with the name of a module only a dependency imports (`kind: SQLite.Connection` in an application that imports a library which imports `SQLite`) is `UNDEFINED_KIND`, naming the alias to add or, when the module is imported under another alias, the spelling to write; and an alias that resolves is the only module its kind is looked up in. A read of an undeclared resource in a field with no CEL context of its own (`file: !cel "resources.dbFile"` on a connection) is `CEL_UNKNOWN_FIELD`, as it already was inside step bodies; a template's forward views, which nothing publishes, are no longer offered in that message's list of available names. A member read the type checker refuses is reported once, where a step body reported it twice. `telo module manifest oci://host/repo` with no version reads the newest published version instead of asking for a `latest` tag no module publishes.
  - @telorun/cel@0.123.0

## 0.122.0

### Patch Changes

- Updated dependencies [327907c]
  - @telorun/cel@0.122.0

## 0.121.0

### Minor Changes

- a6d17ff: The built-in text vocabulary. A field or a function parameter holding text shown to a person is typed by the new fragment `telo://manifest#/$defs/Text` — a MessageFormat 2 pattern with `{$name}` placeholders, a plural selection `{ plural, cases }`, or either with a `context` — beside `Message` and `TextCatalog` (`{ lang, texts: [{ text, context?, translation }] }`). A module declares the language its texts are written in with the new top-level key `lang:` on `Telo.Application` / `Telo.Library`, and two Telo formats join `css-selector`: `language-tag` (RFC 5646) and `message-pattern`. Two annotations: `x-telo-text-context` gives a data schema node's title, description and enum values a context, and `x-telo-text-values-for: /<pointer>` names the `Text` an object holds the values of. `telo check` refuses, each where it is written and judged in the language of the module that wrote it (a template body's text by its library, a value a template or `base:` forwards by its consumer): `MESSAGE_SYNTAX_INVALID`, `MESSAGE_PLURAL_CATEGORY_INVALID`, `MESSAGE_SOURCE_LANGUAGE_MISSING`, `MESSAGE_PLACEHOLDER_UNKNOWN`, `MESSAGE_PLACEHOLDER_UNBOUND`, `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`, `MESSAGE_ENTRY_COMPUTED`, `MESSAGE_ENTRY_DUPLICATE`, `TEXT_ARGUMENT_COMPUTED` (a `Text` parameter takes only a literal argument) and `TEXT_VALUES_FOR_INVALID`, and warns `MESSAGE_TEXT_UNUSED` (a catalog entry no text of its module's imports shows) and `TEXT_CONTEXT_MISPLACED`. The kernel raises each as `ERR_<code>` at creation and when it binds a call — for a computed text, computed values and a dependency's own texts — and hands a controller each `Text` as the record `{ text, context, lang, computed }`: `TextRecord` / `MessageSource` / `isTextRecord` in `@telorun/sdk`. `CompiledValue.callArguments` records how each module call's arguments are written. A recursive fragment is now hoisted into the root of the schema holding the reference — including a callable's parameter and result schemas and a need type's `parameters` and `fields` — so a parameter typed `Text` checks and binds; `argumentRecordSchema` and `liftFragmentDefs` are the analyzer's readers for a schema composed over such roots (`parameterContextProperties` is removed in favour of the first). A text a controller evaluates per call — in an `x-telo-eval: runtime` field or a CEL region — is settled when it is evaluated: `ctx.expandValue` judges it in the language of the module that wrote it, hands each `Text` back as its record (`computed: true`) and judges the values the same evaluation produces; `Value.Expand` lists the five `ERR_MESSAGE_*` codes and its result's `Text` is its record. A kind typing a text at or beneath an `x-telo-eval: accessor` field is refused — `TEXT_SLOT_ACCESSOR` at the kind (at the `imports:` entry for a dependency's), `ERR_TEXT_SLOT_ACCESSOR` when the kernel registers it — and a values map whose entries are accessor fields is read as its bindings, a chain typed by `telo check`. The Rust kernel refuses a resource whose kind holds a `Text` (`ERR_UNSUPPORTED_MANIFEST_FEATURE`).

### Patch Changes

- @telorun/cel@0.121.0

## 0.120.1

### Patch Changes

- Updated dependencies [f59cacb]
  - @telorun/cel@0.120.1

## 0.120.0

### Patch Changes

- @telorun/cel@0.120.0

## 0.119.0

### Patch Changes

- @telorun/cel@0.119.0

## 0.118.0

### Minor Changes

- 8d2a6a7: Load-time CEL now runs as emitted JavaScript. The kernel emits one module per manifest file and CEL environment, caches it as `<cache-root>/cel/<key>.mjs`, and evaluates every expression compiled at load through it; a later run imports the stored module after verifying its header and body, and re-emits one that does not match. With no cache root, or a read-only cache that does not hold the module, expressions keep running on the closure backend; a cache that cannot be written is reported once and the run continues on closures. The engine's emitted-module store may now supply `digest`, a host SHA-256 used for the module body in place of the built-in pure-JS one.
- ae999ff: An application declares the addresses it is reached at as needs of two kernel-declared types: `Telo.PublicUrl` (field `url`, an http/https origin; parameters `port`, `primary`, `customDomains`) and `Telo.PublicHostPattern` (field `pattern`, `https://*.tenants.example` or `https://*-tenants.example`; parameter `port`). `Telo.NeedType` gains `supply: root`: a need of such a type is fulfilled only through a root need forwarded whole, and a self-supplied fulfilment, a field-by-field supply or a library need reaching the root unforwarded is `NEED_ROOT_SUPPLY_REQUIRED` / `ERR_NEED_ROOT_SUPPLY_REQUIRED`. A root address need names a `tcp` port, and at most one is `primary` and one per port takes `customDomains` (`NEED_PARAMETERS_INVALID`). The kernel answers an unset `Telo.PublicUrl` from the host values `TELO_HOST_PUBLIC_URL_TEMPLATE` and `TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE` (`ERR_NEED_HOST_VALUE_INVALID` for a bad template or derived label), refuses two addresses no host could route apart with `ERR_NEED_PUBLIC_URL_COLLISION`, announces each port's hosts as `publicUrls` on `Kernel.PortsResolved`, hides both host values from controllers and strips them from a started child's environment. `ctx.resolveNeed` answers an address need with the number of its port. `Telo.Url` gains the `user`, `password`, `path` and `query` member parameters. A presence test `has(a.b)` in a resource or referrer rule condition reads only `a`'s keys, so a dynamic value at `a.b` no longer skips the rule. A port an address need names counts as used (no `UNUSED_DECLARATION`). `telo needs report` lists a kernel-declared type under `type.module: Telo`, and a field whose value type's sensitive member the slot forbids (a `Telo.PublicUrl`'s password) is not reported sensitive. A main template holding `{label}` is refused, and the templates are read only when the application declares a `Telo.PublicUrl`. The controller protocol's `Need.Resolve` response gains an optional `port`.

### Patch Changes

- Updated dependencies [8d2a6a7]
  - @telorun/cel@0.118.0

## 0.117.0

### Minor Changes

- f3071ab: `Telo.Url` — a URL that may carry credentials, held as its members `scheme`, `host`, `port`, `user`, `password`, `path` and `query`. In CEL it is a type of its own whose members are fields, read by `.`, `.?` and `has()` (any other name is `CEL_UNKNOWN_FIELD`), and `string(url)` is its text. It is written as its text or as an object of its members, each a literal or an expression, which the type escapes by RFC 3986 component rules; a CEL `string` is accepted where one is wanted and read as its text when the resource is created, or — for a call's argument or result, and a transport's inbound value — when the call is dispatched. The `scheme` type argument restricts the scheme with a schema: `x-telo-type: { name: Telo.Url, scheme: { enum: [postgres, postgresql] } }`. A literal that does not read, or whose scheme the slot refuses, is `URL_INVALID` at `telo check` wherever it is written — a resource's own field, an import's field-by-field need supply, a call's `inputs:`, a slot typed by another field or kind, a `variables:` / `secrets:` `default:` — while every other finding there keeps its site's code. A computed one is `ERR_URL_INVALID` at creation; at a call's dispatch it is `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` whose `data.issues` carries the entry (`pointer`, `code: ERR_URL_INVALID`, `reason`), so what a dispatch can throw stays the closed contract union, catchable and never retried; an environment value or a `default:` that is not one is an entry of the application's `ERR_MANIFEST_VALIDATION_FAILED` carrying `ERR_URL_INVALID`. Each names the field or variable and the schemes, never the value. A value holding a password is written as `[redacted]` by every log record (attributes and errors), trace payload, span attribute and refusal message quoting a value, wherever it was built and whichever module writes it, and one holding none as its text; a value read at load — a resource's configuration, an environment value, a fulfilment, an import's supply, at any depth inside it — also adds its whole text and its password to the redaction set of every module context it reaches, so text derived from it is redacted too, while a value built at dispatch adds to no set. Its host is never redacted. A need-type field of the type is sensitive in `telo needs report`, and `ctx.resolveNeed` marks it sensitive when it holds a password.

  An import's `variables:` and `secrets:`, and the library's own `default:` standing in for one it does not supply, are now read against the entries the library declares, for every value type: decoded through each instance type's plain encoding (a timestamp's RFC 3339 text is a timestamp inside the library, a URL's text a URL), then validated. A literal the declaration refuses is `SCHEMA_VIOLATION` at the import (`URL_INVALID` for a URL, `HOST_PATH_RELATIVE` for a relative host path, which is now reported once), an expression of the wrong type `CEL_TYPE_ERROR`; when the import initializes the kernel refuses the same supply as `ERR_URL_INVALID`, `ERR_HOST_PATH_RELATIVE` or `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`, naming the import and the variable, never the value. This newly refuses a manifest passing a library variable of the wrong type, which used to fail later or not at all. Two imports of a `lifecycle: shared` library agree when their values are equal as built (`SHARED_LIBRARY_CONFLICT` / `ERR_SHARED_LIBRARY_CONFLICT`), so two spellings of one URL are one value. A URL crosses the typed frame, a journal and the controller protocol tagged with its type and carrying its text (`{"$telo":"Telo.Url","value":"<url-text>"}`), so a replayed or delivered one is still a URL.

  The value-type vocabulary gains `members` (an instance's member schemas: its CEL fields, its object authoring form, and through `x-telo-sensitive` what of it is redacted), `acceptsText: { code }` (a CEL string stands at the slot, refused under `code`) and a parameter's `member` (its argument is a schema that member must satisfy); the `url-text` plain encoding is pinned by `sdk/value-types/encodings/url-text.json`, which the Node and Rust codecs both run. `@telorun/cel`: a registered named type may declare `fields`, read at check and by the member-read seam at evaluation, and carried in the environment digest and the definition listing. `@telorun/templating` registers every value type's CEL face where it builds the dialect environment, so the runtime and every analyzer clone carry the same types; `registerValueBrands` is removed. `@telorun/sdk` adds `holdsSensitiveMember` (the value rule's one predicate, read from the type's entry; the Rust SDK's `holds_sensitive_member` reads the same entry), `redactedTextsOf`, `membersEntryOfValue`, `sensitiveMembersOf` and `membersOf`, writes a URL as its text in plain JSON, and derives the typed frame's tag set from the entries. `@telorun/analyzer` exports the reader of such a slot (`membersSlotOf`, `readMembersValue`, `membersValueRefusal`, `membersAuthoringSchema`, …), `explainValueTypeErrors` and `valueTypeRefusalCode` (the one reader of which code a value type's refusal reports under), accepts a value type written as text where a need-type field is marked sensitive, and bumps `VALUE_TYPE_KEYWORD_VERSION`, so cached validators are recompiled.

### Patch Changes

- Updated dependencies [f3071ab]
  - @telorun/cel@0.117.0

## 0.116.0

### Patch Changes

- @telorun/cel@0.116.0

## 0.115.2

### Patch Changes

- @telorun/cel@0.115.2

## 0.115.1

### Patch Changes

- Updated dependencies [9fe8a24]
  - @telorun/cel@0.115.1

## 0.115.0

### Patch Changes

- Updated dependencies [e4e9203]
  - @telorun/cel@0.115.0

## 0.114.0

### Patch Changes

- @telorun/cel@0.114.0

## 0.113.0

### Patch Changes

- @telorun/cel@0.113.0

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

- @telorun/cel@0.112.0

## 0.111.0

### Minor Changes

- 587220a: `@telorun/cel`, `@telorun/sdk` and `@telorun/templating` are released under the MIT License from this version, and a published module carries its own license text.

  The three packages declare `"license": "MIT"` and ship the MIT text; their Rust twins (`telorun-sdk`, `telorun-sdk-core`, `telorun-sdk-macros`, `telorun-abi`, `telo-templating`) declare `license = "MIT"`. The analyzer, kernel, CLI and editor packages stay under the Sustainable Use License, and versions already published keep the license they shipped with.

  `telo publish` and `telo package` now carry a `LICENSE` file at a module's root with no `files:` entry: it ships in the artifact's `common` layer, beside the notices a `sources:` entry names. A module that keeps a `LICENSE` beside its `telo.yaml` therefore publishes one more file than before, which moves the pin of its published `telo.yaml` — republishing such a module at a version that is already published is refused, and needs a new `metadata.version`.

### Patch Changes

- Updated dependencies [587220a]
  - @telorun/cel@0.111.0

## 0.110.0

### Patch Changes

- @telorun/cel@0.110.0

## 0.109.0

### Minor Changes

- 3fe9d3d: **One adapter turns a host's dispatch table into the engine's namespace seam.** A module function's arguments are a host boundary, so they cross `hostValueOf` — the rule this package already documented and pinned on the compile path. The analyzer kept a second adapter for the table it binds while evaluating a rule condition or a pure function body at `telo check`, and that one called the bound function with the raw values: a map literal written at a call site arrived as the value domain's map container under `telo check` and as a plain object at run. The two halves disagreed about what one manifest means, by construction, in the direction nothing reports — a callable's parameters are AJV-checked against its declared `params`, so the container was refused for a property its author had written. `namespaceDispatchOf` is now exported from here and is the only adapter either host reaches the seam through; it is pinned directly, in both the shape the analyzer holds a table in and the shape a compiled value does, rather than only through one caller.

  `celNamespaceNames` was duplicated the same way — identical logic in both packages, where this one owns the name set it filters. The analyzer re-exports it instead.

  **An evaluation-time rule failure is anchored only at an import this workspace owns.** The anchor fell back to a dependency's own `imports:` entry whenever no entry-owned import named the declaring module — a line the reader neither owns nor can change, and not where the defect is either, which is the failure this anchoring was introduced to remove. With no entry-owned import naming the module the diagnostic now stays on the rule's own declaration, which at least names the kind at fault.

### Patch Changes

- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
  - @telorun/cel@0.109.0

## 0.108.0

### Minor Changes

- 8c94cc0: **One adapter turns a host's dispatch table into the engine's namespace seam.** A module function's arguments are a host boundary, so they cross `hostValueOf` — the rule this package already documented and pinned on the compile path. The analyzer kept a second adapter for the table it binds while evaluating a rule condition or a pure function body at `telo check`, and that one called the bound function with the raw values: a map literal written at a call site arrived as the value domain's map container under `telo check` and as a plain object at run. The two halves disagreed about what one manifest means, by construction, in the direction nothing reports — a callable's parameters are AJV-checked against its declared `params`, so the container was refused for a property its author had written. `namespaceDispatchOf` is now exported from here and is the only adapter either host reaches the seam through; it is pinned directly, in both the shape the analyzer holds a table in and the shape a compiled value does, rather than only through one caller.

  `celNamespaceNames` was duplicated the same way — identical logic in both packages, where this one owns the name set it filters. The analyzer re-exports it instead.

  **An evaluation-time rule failure is anchored only at an import this workspace owns.** The anchor fell back to a dependency's own `imports:` entry whenever no entry-owned import named the declaring module — a line the reader neither owns nor can change, and not where the defect is either, which is the failure this anchoring was introduced to remove. With no entry-owned import naming the module the diagnostic now stays on the rule's own declaration, which at least names the kind at fault.

### Patch Changes

- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
  - @telorun/cel@0.108.0

## 0.107.0

### Minor Changes

- c5528e2: `parseJson` and the regex functions (`regexReplace`, `regexExtract`, `regexExtractAll`, `regexGroups`) now refuse in Telo's own words instead of the JS engine's and the regex library's: invalid JSON is `parseJson: invalid JSON at offset <n>` (ending ` (unexpected end of input)` for a truncated text), and an invalid pattern is `<fn>: invalid RE2 pattern "<pattern>": <kind>` with `<kind>` one of RE2's parse-error kinds and no quoted fragment after it. Breaking: a regex pattern or flags argument written as a literal is now checked statically, so an invalid literal pattern or an unknown literal flag is refused at `telo check` (`CEL_INVALID_ARGUMENT`) where it used to fail only when evaluated. `re2js` (2.8.3) and `uuid` (14.0.1) are now exact dependencies rather than ranges, so the package's regex and UUID answers are pinned to the versions the conformance vectors ran against.
- ced88ae: A file an `!include-text` / `!include-bytes` names is now checked at load, like a `!module-path`: a missing one is `INCLUDE_FILE_NOT_FOUND` in `telo check` and every editor. Both checks now cover every module the entry reaches through a filesystem-path import (`source: ./lib`), not only the entry module, since such a module is never published and so never verified on its own. Registry imports are still left to their publish.

  `telo run` and `telo install` refuse the load on either finding (`ERR_MANIFEST_VALIDATION_FAILED`), before any resource is created, rather than failing when the resource holding the tag is created.

  Both findings name the absolute path checked and, when one entry of that directory is a plausible typo of the missing name, offer it as a fix (`Did you mean './primr.md'?`); when the directory itself is missing they say so instead.

  `telo install` now exits 1 when its analysis pass fails, printing the kernel's diagnostics and an error count; it used to warn and succeed, so an image whose manifest could not boot built green.

  API: `LoadedGraph.modulePathDiagnostics` is renamed `moduleFileDiagnostics`, `EngineFileClaim` gains a required `notFoundCode` — the code an engine's missing claim is reported under — and `ManifestSource` gains optional `locate` and `listDirectory`, implemented by `LocalFileSource`.

### Patch Changes

- c5528e2: `buildCelLanguageEnvironment()` returns the bare CEL language environment under Telo's options — cel-js's built-ins with no Telo catalog — on which `buildCelEnvironment()` now builds the dialect.
- c5528e2: `registerValueBrands` — the nominal value brands' static CEL registration — now lives in and is exported by `@telorun/templating`, and the analyzer registers the brands through it.
- e620eef: A value written through a tag is no longer judged against value constraints it cannot satisfy before it exists. `telo check` and the kernel's create-time validation judge a `!cel` value not at all, and an `!interpolate`, `!include-*` or `!module-path` value only for the type the tag produces: a correct `!interpolate` at a slot declaring `minLength`, `pattern` or `format` (an argument at a call site, a resource's own field such as `OTLP.Sink.timeout`, `Timer.Delay`'s `duration`) and a `!cel` object passed into a contract whose members declare `format` or `pattern` now check and run, where they were refused with `CONTRACT_INPUTS_MISMATCH` / `SCHEMA_VIOLATION` or `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`. A string tag at an `integer` slot is still refused, and a `!literal` is judged by its text. When the kernel refuses a resource holding an expression, it names the remaining finding rather than the first error its validator met.

  A stand-in excuses only what it decides. A union is decided by validating its value against each alternative on its own: one whose alternatives are all references (`anyOf: [{ $ref: … }, { $ref: … }]`, document-local or named shapes) now accepts a correct `!interpolate`, and a constraint stated beside the union — a `$ref` on the same field, or an earlier `allOf` member — is still reported (`/cfg is missing required property 'b'`) when a stand-in satisfies one of the union's alternatives. A `default:` inside a union alternative is never applied when the union is decided: a resource whose alternatives each default a discriminator is created, and an alternative requiring a member it merely defaults is not satisfied. `uniqueItems`, `const` and `enum` at a value that contains expressions are judged on the written parts: two different expressions in a `uniqueItems` list are no longer compared with each other; the same deterministic expression written twice is still refused, naming the pair (`must NOT have duplicate items (items ## 0 and 1 are identical)`), as are two equal literals beside expressions; an object with an expression member is held to an `enum` / `const` only by its written members. The values are judged again once they exist: a call's arguments at dispatch (`ERR_INPUT_INVALID`), and a resource's own field after its expressions are evaluated at creation, where equal computed items in a `uniqueItems` list, or an object matching no `enum` value, are refused with `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` naming the field.

## 0.106.0

## 0.105.0

## 0.104.0

## 0.103.2

## 0.103.1

## 0.103.0

## 0.102.0

### Minor Changes

- eadb75a: Changed: the telo runtime packages share one version line. `@telorun/sdk`, `@telorun/templating`, `@telorun/analyzer`, `@telorun/kernel`, `@telorun/cli`, `@telorun/ide-support` and `@telorun/language-server` form one changesets `fixed` group (the `linked` group is gone): a changeset naming any of them releases all of them at one version, so this release puts every member on the same number, and that number is the manifest surface generation a module's `requires: telo:` range is written against. `TELO_SURFACE_VERSION` is the line's version with any pending bump applied, and the Rust twins (`telo-kernel`, `telo-cli`, `telo-analyzer`, `telo-templating`, `telorun-sdk`) carry their Node twin's version in `Cargo.toml` and `Cargo.lock`.

## 0.25.0

### Minor Changes

- e42957e: Fixed: a CEL expression at a field that unions a constant with a `Telo.HostPath` (`SQLite.Connection.file`: `":memory:"` or a host path) is type-checked. A `const` / `enum` branch with no `type` accepted any expression, so a plain string, a port or `module.version` passed `telo check` there and failed at creation; a constant branch is now filled only by that literal written as the whole expression (`!cel "':memory:'"`), a string source is `HOST_PATH_UNTYPED_SOURCE`, and a value that is not text is `CEL_TYPE_ERROR` naming the union's branches (`'":memory:" | Telo.HostPath'`). A branded source is matched against a union's branches before it degrades to its base, so a `Telo.HostPath` variable still fills the path branch. Every host-path finding at such a field adds the constants it also accepts, so `":memry:"` points at `:memory:`, and `HOST_PATH_RELATIVE` reads the same for a literal and for an expression.

  Added: a module's `variables:` / `secrets:` entries are checked like any other schema. An unknown `x-telo-type` there is `X_TELO_TYPE_UNKNOWN` (it silently left the input a plain string), a `type:` its value type's base contradicts is the new `X_TELO_TYPE_BASE_MISMATCH` (reported wherever a schema is written), and a `default:` that does not satisfy the entry is the new `DEFAULT_INVALID` — the static twin of the kernel's `ERR_MANIFEST_VALIDATION_FAILED` at boot, reading an Application binding's default as the kernel does (through each value type's plain encoding, a relative host path anchored). An empty `env:` name is a `SCHEMA_VIOLATION`.

  Changed: a CEL read of a name the site does not declare (`variables.dbFil`, `module.verison`) is `CEL_UNKNOWN_FIELD` naming what is declared (`'variables.dbFil' is not defined (available: dbFile)`) rather than the checker's `No such key: dbFil` under `CEL_TYPE_ERROR`. The engine gains `AnalyzeEnv.explainSchema`, consulted only to explain a rejection the checker already made. A `CEL_TYPE_ERROR` naming a value brand says how to use it (`string(…)`, and `.joinPath('sub/dir')` for a host path). A value of the wrong JSON type is reported once rather than again as each keyword it then fails, `!module-path` on a doc that is never instantiated is reported as `MODULE_PATH_OUTSIDE_RESOURCE` alone (no `MODULE_PATH_NOT_FOUND` beside it), and a tagged `metadata` value no longer draws `METADATA_INVALID_TYPE` beside its tag's own finding.

  Fixed: the structural schema comparator no longer treats `Telo.HostPath` as gradual. A source declaring a plain type (`{type: string}`) no longer satisfies a host-path target, a union target only through a branch that takes it, while a source declaring nothing stays compatible — so template forwards, contract substitutability and step inputs refuse a plain string where a host path is declared, and tag completion no longer offers `!include-text` at a host-path field.

  Fixed: `CEL_UNKNOWN_FIELD` replaces the checker's `CEL_TYPE_ERROR` only for a chain the checker itself rejects, so an overload error in an expression that also reads a name the site's context does not describe is no longer hidden. At a union beside a host path, the constant branch is decided on the parsed expression (`(':memory:')` fills it) and a source declared `const` / `enum` over the union's constants fills it too. A module input's `default:` holding a tag at any depth is left to the tag's own finding. The engine's `AnalyzeResult` gains `stringLiteral` (the string the whole expression is a literal of) and `readTypes` (the checked types of the chains a rejected expression reads), which the brand hint on `CEL_TYPE_ERROR` now reads instead of the checker's wording.

## 0.24.0

### Minor Changes

- 5c3ec2f: Added: the `!interpolate` tag — literal text with `${{ expr }}` holes, always a string. Its meaning is exactly the CEL expression joining the text with `string(<hole>)` for each hole, so a hole converts through CEL's own overloads (RFC 3339 for a timestamp, UTF-8 for bytes) rather than the host's. `telo check` type-checks each hole, reports one whose type CEL cannot convert to text as `INTERPOLATION_HOLE_NOT_CONVERTIBLE` and a nullable one as `CEL_NULLABLE_ACCESS`, and checks the result against the field like any other string — an integer field is a type mismatch, a `Telo.HostPath` field `HOST_PATH_UNTYPED_SOURCE`. A `dyn` hole that is null, a list or a map at runtime fails with `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE`, naming the hole. `!sql` and `!interpolate` read holes with one grammar that understands CEL string literals, so a hole may hold a map literal or a string containing `}`, and `${{ '${{' }}` yields a literal `${{`. The CEL catalog gains `string(duration)`, rendering the `Telo.Duration` plain encoding (`5400s`, `1.5s`), and a value brand whose base is not a string renders as text statically too, so `string(ports.http)` and a port in a hole type-check.

  Added: `TemplatingEngine.expressionRegions(source)` says where a tag's CEL sits — the whole `!cel` scalar, each hole of a tag with holes — and `celExpressionsOf(engine, source)` reads it; editors colour, complete, hover and rename inside the holes of any tag through it. The migration vocabulary gains `match.scalar` (`lone-hole` | `interpolated`, an untagged string scalar by its text; a core entry may pair it with `inKind` / `under` `*`) and `set-tag`'s `source: text | hole`.

  Changed: a plain string holding `${{` is no longer an expression. The core migration `untagged-interpolation` rewrites it at load — a lone hole to `!cel "<expr>"`, text with holes to `!interpolate` with the text unchanged — and reports `DEPRECATED_UNTAGGED_INTERPOLATION` in the entry module's own files; `telo migrate` writes the same rewrite to disk. One read without migrations, or a `${{` no hole can be read out of, is refused: `UNTAGGED_INTERPOLATION` at `telo check` — in an imported library, at the consumer's import of it — and `ERR_UNTAGGED_INTERPOLATION` at load. Under `!interpolate` a hole that is null at runtime is an error where the untagged form printed an empty string. `compileString`, `toParameterized`, `TEMPLATE_REGEX`, `EXACT_TEMPLATE_REGEX` and `CompiledValue.parts` are removed; `readInterpolationHoles` / `interpolationShape` replace them.

  Changed: a deferred runtime expression in a `Created` event's `properties` — and in an expression failure's message — is rendered as the tag it was written with (`!cel "request.body"`, `!interpolate "hi ${{ name }}"`) rather than as `${{ source }}`.

## 0.23.0

### Minor Changes

- 71fb621: The manifest loader parses a file's YAML once and derives every load variant from that parse — the load phase reads a module raw and each import reads it again compiled, which parsed the same text twice. Each variant takes its own copy of the parsed documents, so no variant can see another's migration, precompile or desugaring. An analysis registry no longer meta-validates the analyzer's own built-in schemas on construction (a test asserts their validity once), cutting a registry from ~33 ms to ~4 ms; one is built per imported library. The kernel reads each module's owner document (layers, `native:`, `sources:`, `exports.code:`) off the documents the loader already parsed instead of parsing every `telo.yaml` a second time (~0.6 s on a 30-module graph), and flattening no longer parses an expression to look for a library's own function calls when it does not spell the library's name.

  A template kind — or a kind inheriting a controller through `extends` and `base:` — from a library imported more than once now runs in the context of the import its instance was declared through. It ran in the context of whichever import registered the kind last, so with two isolated imports supplying different `variables:`, `A.Greet` read `B`'s values; re-exported kinds were affected the same way. A kind is also registered once per kernel instead of once per import site: an import skips a definition an earlier import of the same library already registered under the same controller policy (on a 450-resource application, definition creations ~1,490 → 254 and resource creations 2,144 → 905).

  Resources are created in dependency order and initialized as soon as each is created, so a manifest whose dependencies are all declared boots in one pass with no retries. The analyzer's creation order now places each `Telo.Import` before the resources whose kind is spelled through its alias, and each `Telo.Definition` before the resources of its kind and the definitions extending it — imports and definitions were missing from the order and sorted last, so every such resource failed its first creation. These declaration edges only order and never report a cycle. On a 450-resource application: 2,511 create attempts (269 failed) and 166 deferred initializations → 2,144 creates and none failed or deferred. A resource whose `!include-*` or `!module-path` failed to resolve no longer loses that error on its next creation attempt to a schema mismatch against the unresolved tag.

  Creating a resource costs less CPU. The `resources.<name>` reads recorded for each created resource are derived once per expression text instead of re-parsing every expression at every import site, and the expression walk skips the template regex for strings without `${{` and no longer allocates an entry array per object (together ~660 ms → ~170 ms on a 450-resource application). A realm shim's source is built once per process rather than once per controller bundle directory (~230 ms → ~2 ms), and an artifact selector's key is computed once per selector rather than on every layer lookup.

  A warm `telo run` parses no YAML. Parsed manifests are cached under `<cache-root>/yaml-parses/`, one entry per source file and runtime family that an edit or a version upgrade overwrites; an entry is served only for the exact text, runtime and analyzer, templating and `yaml` versions it was written for, so a warm load restores each document's value and position table instead of parsing (~1.3 s of a ~2 s load on a 30-module graph; `load` now ~0.8 s). The `yaml` documents are parsed only if something reads them, which the run path never does. `--no-cache-write` reads the cache without writing it, an entry that cannot be read is reported once and parsed instead, and `telo package` leaves `cache/yaml-parses/` out of the payload's analysis key. `Loader.setParseCache` and the `YamlParseCache` interface are new analyzer exports.

  A template child holding a forwarded `self.<ref>` no longer costs a stack overflow per creation attempt. The child's declaration holds the LIVE instance, and two walks run over it on every attempt: `walkCelExpressions` recursed into the instance's cyclic graph until the stack overflowed (caught and retried, ~130 ms each), and the dependency-edge walk traversed most of the kernel's object graph behind it. Both now descend into plain containers only — the rule the include walk already followed.

  An imported library is no longer analyzed a second time at boot. The load already registers every module's definitions and imports into the kernel's analysis registry; an import now normalizes and orders its library in that registry, seen from inside the library through the new `AnalysisRegistry.forModule(module)`, instead of building a registry of its own — a new AJV instance compiling the JSON Schema meta-schema plus a full analysis pass, which isolated imports used to pay per import site and later per library. A library the load did not reach is analyzed once, into the same registry; a library named like the application that imports it gets a registry of its own, since alias tables are keyed by module name. On a 450-resource application with 233 imports of 29 libraries, the imports' own time went from ~2.1 s to ~0.8–1.1 s. Each import site still gets its own manifest copies and its own child scope.

  `telo run --startup-profile` writes profile `version: 2`: timing events carry `startedAtMs` and `heapDeltaBytes`, every row reports `selfMs` (its time minus the windows of resources nested inside it — a template's children, an import's library), `Telo.Import` timings are listed under a new `imports` section instead of being dropped, and `attribution` states how much of `resourceInitialization` the timed work accounts for. A timing event without `startedAtMs` is ignored, and resource rows are sorted by `selfMs`. A new `memory` section reports each phase's heap and resident-set change (`phases`), the process's memory when the report was written (`atReport`) and its peak resident set (`peakRssBytes`); each row reports `createHeapDeltaBytes`, `initializationHeapDeltaBytes`, `heapDeltaBytes` and `selfHeapDeltaBytes`. Heap readings include off-heap memory, and a collection inside a window makes its delta small or negative.

## 0.22.0

### Minor Changes

- 95762d6: Host paths and module paths: a path is anchored by what declares it

  `x-telo-type: Telo.HostPath` is a new value type for an absolute path on the machine running the application. In CEL it is a type of its own: extend one with the new `.joinPath('sub/dir')`, which joins with the host's separator (`\` on Windows) and keeps it a host path, and read it as text with `string(path)`; a plain string where a host path is required is a static error. Every value-type brand now converts to its base the same way (`int(ports.http)`). A relative one is refused wherever it is held — `HOST_PATH_RELATIVE` at `telo check`, with a repair to `!module-path`, and `ERR_HOST_PATH_RELATIVE` at creation for a relative path an expression computes — except in an Application `variables:` / `secrets:` entry typed `Telo.HostPath`, whose env value or `default:` is resolved against the working directory at load. That is the directory `.env` is read from, and for a packaged executable started by double-click, the one it sits in.

  Nothing else anchors a relative host path, and `telo check` says so where it is written: a relative `default:` at a host-path field of a kind's schema or a library variable is `HOST_PATH_RELATIVE` at the declaring document, and a plain CEL reference feeding a host-path field from a source declared as something else (a `type: string` variable) is `HOST_PATH_UNTYPED_SOURCE` — at the resource field, and where an import supplies a library's host-path variable. A relative literal an import passes to a library's host-path variable, and an expression starting with a relative literal (`'data/' + variables.name`), are `HOST_PATH_RELATIVE` as well. A union field with a constant branch (`":memory:"`) beside a path now reads each value as the branch it names, statically and at runtime.

  `!module-path <path>` is a new tag naming a file or directory that ships with the module by its location. The kernel resolves it at resource creation to the absolute path on disk (`ERR_MODULE_PATH_NOT_FOUND` when nothing is there). `telo publish` and `telo package` carry everything beneath a named directory with no `files:` entry and refuse one that is missing or empty (`MODULE_PATH_NOT_FOUND` / `MODULE_PATH_EMPTY`). A missing one in the entry module is also reported by `telo check`, VS Code and Studio: the loader asks the new optional `ManifestSource.exists(base, relative)`, implemented by the Node, VS Code, Tauri and File System Access sources, and records it as `LoadedGraph.modulePathDiagnostics`. A tag on a document that is never instantiated is `MODULE_PATH_OUTSIDE_RESOURCE`, and `DiagnosticFix.tag` gains `module-path`. The Rust templating crate reads the tag and the Rust kernel resolves it.

  Studio offers `!module-path` as a path tag wherever its produced `Telo.HostPath` fits the field.

## 0.21.1

### Patch Changes

- 2cbf883: Templated kinds can start several entries with `targets:`

  A templated `Telo.Service` / `Telo.Runnable` definition may list `targets:` — `!ref`s to its `resources:` entries, started in order when an instance runs — instead of a single `run:`, so a kind can start a server beside the poller that feeds it. `telo check` reports `TEMPLATE_TARGETS_INVALID`, `TEMPLATE_TARGET_UNKNOWN`, `TEMPLATE_TARGETS_CAPABILITY` and `TEMPLATE_TARGETS_WITH_RUN`; the kernel refuses the same definitions at registration as `ERR_<code>`.

  Two template fixes ship with it: `self` now reads the schema's `default:` values, at every depth, wherever the instance leaves a field out; and an expression calling a non-deterministic function (`uuidv4()`, `nowMillis()`) or any module function (`Self.fn()`) is no longer evaluated once for the whole instance — the compiled value carries a new `volatile` flag for the former.

## 0.21.0

### Minor Changes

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

- 8f12158: CEL resolves a call whose receiver is one of the declaring module's names — its `imports:` keys, `Self`, its `metadata.name` and `Telo` — into a late-bound module call, carrying the qualified name as written. A bare name is still always the core catalog, so `format(…)` and `Billing.format(…)` never collide, and `a.b.c(x)` is an ordinary method call. Resolution happens on the parsed tree at compile, so diagnostic ranges and the expression a trace shows stay the author's; a partial compiles with the names of the module including it, and the loader's parse cache is keyed on them.

  Every CEL analysis reads the resolved tree rather than re-parsing: access chains, a compiled value's `refs`, binding dependency order, module-graph data edges, scope-reach and the unused-declaration walk never take a module name for a root identifier; `CEL_UNKNOWN_FUNCTION` / `CEL_WRONG_CALL_FORM` skip a module call, and no catalog determinism or host-backed flag is attached to one. `CompiledValue` gains `calls`, the expression's qualified calls, beside `refs`. The analyzer registers a module's own `metadata.name` as an alias beside `Self`, which the kernel already did.

  Evaluating a module call that nothing bound fails with `unbound function '<qualified>'`. A rule condition calling one is refused at the declaring kind, since a rule is evaluated where no module's functions are bound.

  `BINDING_NAME_RESERVED` extends to a comprehension variable or `cel.bind` name equal to one of the module's names, and to an `x-telo-bindings-from` key equal to one. An import alias a kind already puts in CEL scope is `IMPORT_ALIAS_SHADOWS_CONTEXT`, reported at that `imports:` key. `CEL_UNKNOWN_IDENTIFIER` on a call receiver says a module call needs an `imports:` alias, where the name could denote a module at all.

- 8f12158: Functions run. The kernel creates `Telo.Function` resources and any other callable resource, and binds every module call a resource's manifest makes — `Self.fn(…)`, `<ModuleName>.fn(…)`, `<Alias>.fn(…)` — when it creates that resource, before its compile-time fields evaluate, once per module scope per name. A call then evaluates wherever an expression does: a compile-time field, a step guard, a step, a template body (which calls through the library that defined the template). Two isolated imports of a library bind to two instances, a shared library to one. A `Telo.Function` body sees its parameters and the functions its module can call, nothing else; an omitted optional parameter takes its declared `default` or `null`. A function publishes no reading, so `resources.<name>` does not contain it.

  A call is refused when its resource is created: `ERR_FUNCTION_UNRESOLVED` (nothing by that name), `ERR_FUNCTION_NOT_EXPORTED` (the imported library keeps it private), `ERR_FUNCTION_NOT_CALLABLE` (a resource that is not a function); a callee not yet initialized defers the caller like a pending reference, and a wrong argument count is `ERR_FUNCTION_ARITY_MISMATCH`. A function resource with a signature holding a required parameter after an optional one or a shape named as a bare string, a function named after a CEL macro, or an instance of a native function kind declaring `deterministic`, is refused at creation with `ERR_CALLABLE_DEFINITION_INVALID`, as `telo check` reports it. A `Telo.Function` declaring `deterministic` fails its kind's schema (`ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`): a body's determinism is derived, never claimed.

  Whatever a function throws fails the expression as `ERR_FUNCTION_FAILED`, carrying the function's qualified name and the thrown code and message. It is a new ambient code (`@telorun/sdk` exports `ERR_FUNCTION_FAILED` in `AMBIENT_CONTRACT_ERROR_CODES`): a `try:` or `catches:` can catch it, and a retry policy does not re-attempt it. A failed expression now keeps a coded error's code and data instead of rewrapping it as an uncoded error.

  A call is a dependency of the resource making it, so editing a function in the entry module rebuilds its callers on reconcile; a kind definition in the impact set now reports `restartRequired`, since a kind registers once per kernel. `@telorun/templating` exports `MODULE_CALL_DISPATCH_KEY` and `ModuleCallDispatch`; `@telorun/analyzer` exports `callableInstanceIssues`.

## 0.20.1

### Patch Changes

- 40a5d50: Adds per-package `CLAUDE.md` guides. No published file changes.

## 0.20.0

### Minor Changes

- f4ac842: **CEL gains `merge(map, map)`, right-hand precedence.** The map case had no
  spelling at all — `+` joins lists and strings and refuses maps — so a child kind
  inheriting a map-valued field could only REPLACE it. That turns a default the
  parent set for a reason into something every consumer must restate, and a
  consumer who restates it incompletely gets a system that works until the omitted
  entry matters: an OAuth client whose `access_type: offline` was dropped issues a
  refresh token until the first hour is up, and then does not. `merge(defaults,
overrides)` makes adding to a map the short spelling and replacing it the
  deliberate one. Maps only, since `+` already concatenates lists; a list argument
  is named rather than coerced. The generated CEL reference picks it up from the
  catalog, so the docs need no separate edit.

  **`telo module digest --help` says which digest it prints.** It is a
  transport-specific change-detection token — for an `oci://` ref, the registry's
  own digest over the OCI manifest (`sha256:<hex>`) — and NOT the
  `#sha256-<base64url>` an `imports:` entry pins with, which hashes `telo.yaml`.
  The two are not inter-convertible, and only the local-path branch happens to emit
  the pin form, so the command looked like a pin source from one direction and not
  the other. The help line now says so and points at `telo upgrade`, which is what
  writes a pin. A value that looks like the one you want is worse than no value.

## 0.19.0

### Minor Changes

- 8cfb01c: CEL gains a formatting layer, and `cel.bind` becomes usable.

  **Formatting.** `format(x, spec)` takes a d3-format specifier in full
  (`[[fill]align][sign][symbol][0][width][,][.precision][~][type]`), with `fixed(x, digits)`
  as the two-decimal-places case and a second arity on `round(x, digits)` sharing the same
  rounding rule, so a rounded value and the cell rendered beside it cannot disagree at the
  boundary. `formatDuration(minutes, minutesPerDay)` renders `1d 30m` against a declared day
  length. `dateIn`, `isoIn`, `startOfMonth` and `addMonths` take an instant and an IANA zone
  (UTC by default); `addMonths` clamps the day of month. `compact` drops null and empty-string
  entries from a map or list.

  The locale is pinned to ASCII rather than defaulted: d3-format renders a negative with
  U+2212 MINUS SIGN, so `format(-1.5, '.2f')` would otherwise be a string no downstream
  parser reads as a number. A CEL `int` is an int64 and d3-format throws on one, so `format`,
  `fixed` and `round` convert — and raise above 2^53, where a double stops representing
  every integer, rather than emitting a number the author did not compute.

  **Behaviour change:** `round(x)` now raises on an integer past 2^53 instead of returning a
  neighbouring one. It previously answered `round(9007199254740993)` with
  `9007199254740992`, silently. Guarding only the new two-argument form would have left that
  reachable by writing one fewer argument.

  **Guards fire at `telo check`, not only at run time.** A catalog entry can carry a
  `checkArgs`, called from the analyze path with the value of every argument written as a
  literal, so an unparseable specifier, a digit count out of range, a day length of zero, an
  unknown IANA zone and an integer past 2^53 are each a `CEL_INVALID_ARGUMENT` error on the
  offending line. Each checker calls the same guard the runtime calls, so the static and
  dynamic answers cannot disagree. `format`, `fixed`, `round`, `formatDuration` and `compact`
  also register per-type overloads instead of `dyn`: `format('abc', '.2f')` used to evaluate
  to the string `"NaN"`, and `compact` turned an instant into `{}` and a byte buffer into
  `{"0":137,…}`.

  **Zoned calendar arithmetic no longer changes the day across a DST gap.** `addMonths` and
  `startOfMonth` resolved a wall clock by a fixpoint, which settles _backwards_ when the
  requested time does not exist — so adding a month to midnight in Santiago or Havana landed
  on the previous day, silently, which is the one thing those functions exist to control.
  Resolution now follows Java's `ZonedDateTime` and Temporal's `compatible`: an ambiguous
  wall clock takes the earlier instant, and one that does not exist shifts forward out of the
  gap. An unknown time zone is refused in this family's voice rather than as a raw
  `RangeError`, and the decimal-places bound applies to a specifier's precision too, so
  `format(x, '.11f')` no longer routes around the limit `fixed(x, 11)` enforces.

  Conformance is a manifest (`tests/cel-formatting.yaml`) rather than assertions inside this
  package's tests: the specifier grammar crosses runtimes while the library implementing it
  does not, and a manifest is the artifact every Telo runtime already executes — so a second
  CEL engine conforms by running it, with an int64 and an instant written in CEL rather than
  encoded into a harness format.

  **`cel.bind`.** The parser expands `cel.bind(name, init, body)` into a receiver call on a
  bare `cel` identifier, and nothing in the analyzer knew that — so a manifest using CEL's
  only binding form got an unknown identifier for the bound name, unknown-field errors for
  each of its uses, one for the `cel` pseudo-receiver, and a fabricated "there is no method
  `bind`" whenever the type-checker rejected the expression for any unrelated reason. Both
  CEL walks now scope the bound name to the body, leave `init` in the enclosing scope, and
  ignore the receiver; `bind` joins the recognised macro set. Six analyzer passes consume
  that walk and are repaired by the one change, including CEL binding-order derivation, which
  could read a bound name as a dependency on a sibling binding and raise a spurious
  `BINDING_CYCLE`.

## 0.18.0

### Minor Changes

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

## 0.17.0

### Minor Changes

- cbc2a4d: "Where is CEL evaluated" is one reader, and `!literal` declares that it produces
  a string.

  The rule had two halves in two places: `x-telo-eval` paths in `eval-paths.ts`,
  and the regions that cover their contents (`x-telo-context` /
  `x-telo-step-context` / `x-telo-error-context`, and a step body) in
  `validate-cel-context.ts`. Every consumer needed both and combined them itself —
  including the editor, whose answer is a claim that `telo check` will accept what
  it writes. It read the annotation half alone, so a predicate sitting inside a
  region (`Run.Choice`'s rows, an `Http.Api` route's `returns:` entries) offered no
  way to write the expression the field exists to hold. The region half moves
  beside the annotation half, re-exported from its old home, and both are read
  through `celEvalSites` / `mergeCelEvalSites` / `celEvalModeAt` — which the
  analyzer's own `CEL_IN_NON_EVAL_FIELD` and `OBSERVED_STATE_IN_STARTUP_FIELD`
  checks now ask instead of combining the pieces themselves.

  Three CEL mistakes that reached the runtime unreported now fail `telo check`.

  An **undeclared root identifier** (`!cel "fff"`): cel-js types an unknown name
  as `dyn` and accepts it, so the one CEL mistake with no static report at all was
  the simplest one. Member access on a KNOWN root was already covered, which is
  why a typo one level in was an error and a typo at the root was not. Reported as
  `CEL_UNKNOWN_IDENTIFIER`, and only where the environment is complete: a kind
  document's `examples:` and rule conditions are written for the scope of whoever
  instantiates the kind, and CEL below a nested inline `{ kind }` belongs to that
  kind — the two boundaries the non-eval-field check already draws.

  **`variables` / `secrets` typed per declaring module**, as `ports` and `module`
  already were. A resource document does not carry those blocks, so typing them
  from the analyzed manifest alone left every ordinary resource with an open map
  and no check, while `ports.<typo>` one line away was an error. They are read
  from the resource's own block, then its `metadata.moduleGlobals` stamp (a
  library's own, which must win over the consuming application's), then the entry
  module's doc.

  **The expression's type against the field's** — this check already existed and
  could not fire, because an untyped `variables` made every expression over it
  `dyn`. `when: !cel "variables.env"` now reports that it returns a string where
  the field expects a boolean.

  Also modelled: `inputs` is in scope beside `steps` wherever a step body runs.
  The step engine always provided it and nothing declared it, which went unnoticed
  while the step context stayed open. Left OPEN rather than typed from the kind's
  `inputType`: closing it would newly reject reads of arguments a contract does
  not spell out, which is a separate decision.

  `celCompletions` joins `buildCompletions` on `@telorun/ide-support`'s surface.
  The document-plus-cursor entry point is the wrong shape for a host that edits a
  CEL body directly in a field and therefore knows the site's address already;
  without it that host would model the scope itself, which is the thing the
  completion list is supposed to be a claim about.

  `!literal` declared no `producedType`, which put it in `!cel`'s category —
  produces whatever the slot says. It does not: it returns its source verbatim, so
  its type is a constant of the tag, exactly like an embed's. Declaring it keeps
  the tag off slots text cannot satisfy and makes a `!literal` at one a static
  failure through the ordinary schema check, where it previously passed
  `telo check` and failed at runtime.

## 0.16.0

### Minor Changes

- 831c0c4: A step's `retry:` is implemented in the step leaf, where all four dispatch
  branches pass through. It was previously handed to `ctx.invoke` on one branch and
  read by nothing, so a `!ref` step — the dominant shape — silently got a single
  attempt however many it asked for. It takes `Http.Request`'s field names
  (`attempts`, `initialDelay`, `factor`, `maxDelay`, `jitter`), because two
  spellings of backoff in one standard library make the word change meaning with
  where it is written; `delay` survives as the older duration-string spelling, and
  a malformed one throws instead of falling back to a silently different backoff.
  A domain failure is retried; a cancellation and a contract violation
  (`ERR_INPUT_INVALID` and its siblings) are not — the latter is a property of the
  manifest, so every re-attempt fails identically and the budget is spent between
  a typo and the message naming it. `InvokeByNameOptions.retry` is removed: the
  leaf owns the policy now, and a key nothing reads is a second inert way to ask
  for it.

  A resolution failure — `ERR_RESOURCE_NOT_FOUND`, `ERR_RESOURCE_NOT_INVOKABLE` —
  joins the contract errors as unretryable: a misspelled target does not become
  spelled correctly after eight seconds of backoff.

  `InvokeStepState` gains `invokeCtx`, so the wait between attempts is cancellable.
  Every other point in a sequence already was — the kernel refuses a dispatch
  reached after the tree was cancelled — but a backoff is time inside the leaf,
  where that gate cannot see it and the ambient context store is deliberately not
  on the SDK surface, being one runtime's mechanism. The failure that caused the
  wait rides on the cancellation as `data.pendingFailure` rather than being lost
  to it.

  A dispatch site is now one shape the analyzer owns —
  `telo://manifest#/$defs/InvokeStep`, `{ invoke, inputs, when, retry, name? }` —
  referenced by every `Run` step array and by an Application's `targets:` instead
  of being hand-restated by each composer. The runtime always had exactly one
  (`InvokeStep` / `executeInvokeStep`); only the schema half was duplicated, and it
  had drifted, which is why `retry:` worked in a sequence step and was a schema
  error one line away at boot. Boot targets now accept it, and the boot runner
  forwards the whole entry rather than rebuilding it field by field, which is what
  had been dropping the field it did not know about.

  The fragments live in `@telorun/analyzer` because the editor validates in a
  browser through it and the analyzer cannot depend on the kernel; they moved off
  `@telorun/templating`, which no longer exports `ResourceRefSchema`,
  `ManifestRootSchema` or `MANIFEST_SCHEMA_URI` — import them from
  `@telorun/analyzer` (or the kernel's re-export). They are expanded in place at
  load — for every consumer, ungated: they are the analyzer's own closed set
  rather than authoring sugar, and the editor's schema resolver handles
  document-local refs only and throws on anything else. They are merged with their
  siblings so a `$ref` composes on draft-07, stamped with the fragment they came
  from, and the set is deep-frozen so an embedder cannot rewrite it in place.
  `builtins.ts` embeds an expanded copy, since it is not a manifest and never meets
  the loader.

  That stamp replaced `x-telo-retry`, which is removed: the analyzer reports
  `LIVE_VALUE_RETRIED` where a `live` value is passed to a
  dispatch that may repeat — a stream is consumed by reading, so a re-attempt would
  pass nothing. Neither half names a kind: the value's liveness comes from its
  value type, and the re-attempt from the shape the field was declared with, which
  also says where the budget is — a policy object's `attempts` or a bare count —
  so the deprecated scalar spelling is covered with no special case. Read on the
  step and on the invoked target alike, and only when the budget is a statically
  known non-zero. The chain root resolves against the enclosing kind's own
  `inputType` as well as the step map: the shape a live value takes when it was
  produced outside the resource forwarding it.

  CEL's `slice` is overloaded by parameter type, so a wrong receiver is rejected.
  It returns `dyn`: cel-js refuses a `dyn` parameter variant alongside concrete
  ones, and concrete returns would resolve an untyped receiver to whichever
  overload registered first and mistype it — slicing an untyped byte buffer came
  back `string`.

## 0.15.0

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

## 0.14.0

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

## 0.13.0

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

## 0.12.0

### Minor Changes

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

## 0.11.1

### Patch Changes

- 89ffea7: Upgrade `uuid` to v14, clearing the deprecation warning on `npm i -g @telorun/cli`.

  `uuid@10` is deprecated upstream ("uuid@10 and below is no longer supported"), and since `@telorun/cli` depends on `@telorun/templating`, npm printed that warning on every global CLI install. The CEL stdlib calls `v1`/`v3`/`v4`/`v5`/`v6`/`v7`/`validate`/`version` with no options or caller-supplied buffers, so none of the breaking changes between v10 and v14 — CommonJS removal, the `v1`/`v7` internal-state refactor, the `offset` bounds check on `v3`/`v5`/`v6` — reach any call site. v14 requires Node 20+ and TypeScript 5.4+, both below what this repo already demands.

  The `@types/uuid` devDependency is dropped: uuid has shipped its own types since v11.

## 0.11.0

### Minor Changes

- ab4a911: Add `sum(list): double` and `avg(list): dyn` CEL reducers (siblings of `min` / `max`), so a list of numbers can be folded in any CEL expression. `sum` returns 0 for an empty list; `avg` returns null for one (hence the `dyn` return, like `min` / `max`, so null-safety applies). These back the new `std/collection` module's aggregation kinds, and are usable in any manifest CEL.

## 0.10.1

### Patch Changes

- 9a92bf1: Align CEL aggregate-literal type-checking with cel-go: disable
  `homogeneousAggregateLiterals` so heterogeneous list/map literals unify to `dyn`
  instead of erroring. Previously a map literal whose value type was inferred as
  `dyn` (the common manifest case — `result.rows`, `request`, …) still rejected a
  differently-typed entry (e.g. `{'id': r.id, 'done': r.done == 1}` →
  `Map value uses wrong type, expected 'dyn' but found 'bool'`) even though the
  runtime evaluates it fine. This was a static-vs-runtime false positive; cel-go
  defaults this check off for exactly this reason.

## 0.10.0

### Minor Changes

- 0c16f41: Move the CEL regex functions onto the RE2 contract. `regexReplace`,
  `regexExtract`, `regexExtractAll`, and `regexGroups` are now backed by
  [`re2js`](https://github.com/le0pard/re2js) — a pure-JS port of Google's RE2 —
  instead of JS `RegExp`. Because it's pure JS (no native addon), regex behaves
  identically under Node, Bun, and the browser, with RE2 semantics: linear-time,
  no backtracking (ReDoS-safe), inline `(?s)` and `$1` replacement backrefs, and
  the `i` / `m` / `s` flags. The three extract functions gain an optional trailing
  `flags` argument.

## 0.9.0

### Minor Changes

- aaa760d: Add eight pure (browser-safe, non-host) CEL standard-library functions to the single-source catalog, so both the runtime and the analyzer pick them up automatically:

  - **Indexing** — `range(int): list<int>` (the one previously-missing primitive: materializes indices for an unknown-length list, e.g. `range(size(xs)).map(i, …xs[i]…)`) and `enumerate(list): list` (pairs each element with its zero-based position as `{index, value}`).
  - **Regex** — `regexReplace(s, pattern, replacement, flags?)` (replaces every match by default, `$1` backrefs), `regexExtract`, `regexExtractAll`, and `regexGroups`.
  - **Affixes** — `trimPrefix` / `trimSuffix` strip a fixed affix when present.

## 0.8.0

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

## 0.7.0

### Minor Changes

- 2292a84: Upgraded cel-js package to 7.6.1

## 0.6.0

### Minor Changes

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

- 06cfcbf: Add `telo cel functions` (list the CEL standard library — `--json` for tooling) and `telo cel eval "<expr>" [--context <json>]` (evaluate a CEL expression with the real Node handlers). Backed by a single-source CEL catalog: `@telorun/templating` now exports `celFunctionCatalog()` / `CEL_FUNCTIONS`, and `buildCelEnvironment` registers from it so the documented surface can't drift from what's registered. `@telorun/kernel` exports `nodeCelHandlers` (the Node `crypto`/`Buffer` implementations) so the CLI's eval matches a real run.

## 0.5.0

### Minor Changes

- 64debb5: Add the `!sql` templating engine for safe, dialect-neutral SQL interpolation. A `!sql "… ${{ expr }} …"` scalar evaluates to a parameterized value — literal fragments plus the separately-evaluated value of each interpolation — instead of a joined string, so consumers can emit driver-native placeholders and bind the values rather than splicing them into the SQL text.

  Supporting additions: `@telorun/sdk` gains an optional `parts` field on `CompiledValue` (an interpolated template's segments before they are joined) plus the shared `ParameterizedSql` type and `isParameterizedSql` guard (the marker contract producers and consumers single-source). `@telorun/templating` adds `toParameterized(value, ctx)`, which splits a value into `{ fragments, values }` and backs the new engine.

## 0.4.1

### Patch Changes

- adc248b: Loosen the `@telorun/sdk` peer dependency range from an exact pin to `*`.

  The sdk is a host-provided peer (the kernel supplies the single shared instance, so `Stream` and other sdk class identities stay intact for CEL's runtime type-checker). Pinning it via `workspace:*` published as an exact version, which made every sdk release fall out of range and forced a spurious major bump of all peer-dependents. Declaring the peer range as `*` (with a `workspace:*` devDependency to preserve local linking) keeps the single-instance guarantee while preventing the false major-bump cascade.

## 0.4.0

### Minor Changes

- 222b3d6: `Run.Sequence` now guarantees a non-empty `error.code` and `error.message` inside
  every `catch` block. A caught failure that is not a structured `InvokeError`
  (e.g. a plain `Error` thrown by an invoked resource) is surfaced as
  `error.code === "INTERNAL_ERROR"` instead of `null`. A `throw: { code: "${{
error.code }}" }` rethrow can therefore never resolve to `null` — previously such
  a rethrow failed at runtime with `INVALID_THROW_STEP`, masking the underlying
  error.

  The analyzer's throws resolver mirrors this: a `try` block containing an
  `invoke:` step folds `INTERNAL_ERROR` into the union a `catch` re-raises via
  `error.code`, so an HTTP route's `catches:` list must cover it (or include a
  catch-all). The resolver also now recognises the `!cel`-tagged code form in
  `throw:` steps and passthrough call sites, matching the existing `${{ … }}`
  string handling.

  The analyzer now type-checks the `error` object inside `catch:` / `finally:`
  blocks via a new `x-telo-error-context` schema annotation. CEL expressions like
  `${{ error.cdoe }}` (a typo) are flagged with `CEL_UNKNOWN_FIELD` at any nesting
  depth; valid fields (`code` / `message` / `step` / `data`) pass. Inside `finally`
  `error` is typed as nullable (it is `null` on the success path), faithful to the
  runtime contract. The annotation is generic — any composer that declares
  error-bearing branch fields opts in the same way, with no resource kind hardcoded
  in the analyzer.

  CEL chain validation now also enforces null-safety: dereferencing a value whose
  schema admits `null` (e.g. `error` inside `finally`) without a null-guard is a
  static error (`CEL_NULLABLE_ACCESS`). Guards are recognised through `?:`
  ternaries and `&&` / `||` short-circuits (`error != null && error.code`,
  `error == null ? … : error.code`). This is general — it applies to any nullable
  value in any CEL context, not just `Run.Sequence`.

### Patch Changes

- Updated dependencies [ae0bf77]
  - @telorun/sdk@0.13.0

## 0.3.1

### Patch Changes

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

## 0.3.0

### Minor Changes

- 7889023: Add `!ref <name>` YAML tag for resource references (additive foundation).

  - **templating**: Register a new `ref` engine alongside `cel` and `literal` so `!ref <name>` parses to a `TaggedSentinel` with `engine: "ref"` and the bare resource name as `source`. Adds `isRefSentinel(v)` to detect ref-tag sentinels. Adds a shared `ResourceRefSchema` fragment plus `MANIFEST_SCHEMA_URI` (`telo://manifest`) and `ManifestRootSchema` — the canonical JSON-Schema home for ref-shape definitions that module YAMLs can `$ref` into. The symbols intentionally omit a host-specific prefix since they live in the templating package (the only layer both analyzer and kernel depend on); the URI is the contract.
  - **analyzer**: Recognises `!ref` sentinels at every `x-telo-ref` slot. A new `resolveRefSentinels` pass runs after inline normalization and substitutes each sentinel in-place with `{kind, name}` so downstream phases (reference validation, dependency graph, kernel controllers) see a uniform shape regardless of which surface the user picked. The substitution descends the manifest tree directly and mutates the parent container — no concrete-path string round-trip — so a future change to the field-path encoding can't silently break the writer. `validate-references` emits `UNRESOLVED_REFERENCE` when a sentinel doesn't resolve locally; `dependency-graph` adds boot-order edges for sentinel-named targets. `precompile` leaves ref sentinels intact (they are identity markers, not templating values, and must reach the resolution pass before being collapsed). A new `system-kinds.ts` consolidates the kind-skip sets the three passes (`REF_VALIDATION_SKIP_KINDS`, `DEPENDENCY_GRAPH_SKIP_KINDS`, `REF_RESOLUTION_SKIP_KINDS`) draw from so the asymmetries are named, not implicit. The analyzer's AJV instance now registers `ManifestRootSchema` under `telo://manifest` so module schemas can `$ref` shared fragments without bundling their own copy. The `Telo.Application.targets[]` schema admits both the legacy string form and the post-resolution `{kind, name}` object form, so `!ref <name>` works at that slot too.
  - **kernel**: `SchemaValidator` registers the same `telo://manifest` root so resource-config validators resolve the shared `$ref`. `ResourceContext.resolveChildren` handles `!ref` sentinels that reach a controller directly — currently a stopgap for slots hidden behind a local `$ref: "#/$defs/..."` that the analyzer's field-map walker doesn't descend; see follow-up below. `Kernel.load()` normalises `Telo.Application.targets[]` entries down to bare resource names whether the source surface was a string or a sentinel-resolved `{kind, name}` object — and now throws `ERR_INVALID_VALUE` on an entry it can't normalize rather than silently dropping it.

  **Follow-up (separate PR):** enable the analyzer's reference-field-map walker to follow local `#/$defs/<name>` refs. The walker already descends `oneOf`/`anyOf`/`allOf` variant properties in this PR; the remaining gap is the early-return on `$ref` (the recursion + cycle-detection plumbing is in place but the descent branch is disabled). Turning it on without first updating `Run.Sequence`'s controller (and any other dispatcher with the same pattern) to route through `EvaluationContext.invokeResolved` regardless of Phase-5 instance injection regresses the kernel's `<Kind>.<Name>.Invoked` event emission — sequence steps call `instance.invoke()` directly when handed a live instance, bypassing the kernel's emit path. The walker fix and the dispatcher fix have to land together; once they do, the `!ref` fallback in `ResourceContext.resolveChildren` becomes dead code and can be removed (preserving the polyglot contract where every controller — Node or otherwise — sees only `{kind, name}` at ref slots).

  The legacy ref shapes (bare-name strings and `{kind, name}` objects) are unchanged and continue to work. This change is non-breaking — no existing manifests, schemas, or controllers need to migrate yet. A subsequent migration sweep will convert every module schema to `$ref: "telo://manifest#/$defs/ResourceRef"` and rewrite example/test manifests to `!ref`, after which the legacy paths can be removed.

### Patch Changes

- be79957: Move `@telorun/sdk` to `peerDependencies` across the kernel, analyzer, templating, and every module.

  The SDK carries the `Stream` class registered with `@marcbachmann/cel-js` for stream-typed CEL values. cel-js identifies object types by constructor identity, so a second copy of `@telorun/sdk` in the install tree silently breaks streaming-typed evaluations with `Unsupported type: Stream`. The contract was previously enforced with three layered mechanisms (a generated `dist/generated/runtime-deps.json` driving install-root `dependencies`, `overrides` + `pnpm.overrides` blocks, and a `globalThis`-keyed singleton in `stream.ts`); the build artifact silently degraded when the kernel was run without a build step, defeating the layering.

  The new shape:

  - Every package that imports `@telorun/sdk` declares it as a `peerDependency`. Consumers (the kernel's install root, the CLI, apps) provide a single copy and `peerDependencies` cause npm/pnpm to resolve every transitive import to it.
  - The kernel's `NpmControllerLoader` no longer reads `runtime-deps.json`; the realm-collapse name list is a hardcoded constant (`REALM_COLLAPSE_NAMES = ["@telorun/sdk"]`) in `npm-loader.ts`. The install-root `package.json` it writes drops the `overrides` and `pnpm.overrides` blocks — peer-dep resolution makes them redundant.
  - `scripts/generate-runtime-deps.mjs` and the generated artifact are removed; `scripts/prepack-bake-overrides.mjs` no longer chains the runtime-deps regeneration.
  - The `globalThis` singleton in `sdk/nodejs/src/stream.ts` is **kept** as a safety net for environments that still end up with mismatched SDK copies (e.g. a controller install from a tarball that predates this change).

  Consumers installing `@telorun/kernel` or any module directly must now ensure `@telorun/sdk` is present in their dependency tree. The kernel already lists it via the install root for any manifest it boots, so kernel-driven usage is unaffected.

- Updated dependencies [849f57a]
- Updated dependencies [be79957]
  - @telorun/sdk@0.12.0

## 0.2.3

### Patch Changes

- Updated dependencies [58362c4]
  - @telorun/sdk@0.11.1

## 0.2.2

### Patch Changes

- Updated dependencies [f1c35bc]
- Updated dependencies [47f7d83]
  - @telorun/sdk@0.10.0

## 0.2.1

### Patch Changes

- 30bcfef: Catch references to nonexistent step results in Run.Sequence-shaped manifests at static-analysis time.

  Two analyzer gaps let a broken CEL chain like `steps.parseManifest.result.docs[?0].?kind` slip past `telo check` and only fail at runtime with `No such key: parseManifest`:

  - `@telorun/analyzer`: `buildStepContextSchema` registered every named step in the steps map, including control-flow wrappers (`try`, `if`, `while`, `switch`, `throw`) that never produce a result. With a permissive `result: { additionalProperties: true }` placeholder under each wrapper, the chain validator treated every typo or stale reference as valid. Now only steps that carry an `invoke` field register a result-producer entry; wrappers are still descended into via `x-telo-topology-role: branch`, so their inner invokes are unaffected.
  - `@telorun/templating`: `extractAccessChains` only descended into `node.args` when it was an array. cel-js represents unary operators (`!_`, `-_`) with a single `ASTNode` directly in `args`, so any chain inside `!(...)` or `-(...)` was dropped from validation. The walker now also descends when `args` is a single `ASTNode`.

  Both fixes are needed for the typical "negated optional-access chain in a try-wrapped step" pattern (e.g. an `if: "${{ !(steps.<wrapper>.result.docs[?0].?kind ...) }}"` predicate).

## 0.2.0

### Minor Changes

- 88e5cb4: Introduce per-property templating engines via YAML tags. New `@telorun/templating` package owns the shared CEL core (compile, chain validator, walker, environment) and a pluggable engine registry. Two built-in engines ship: `!cel` (single CEL expression — no `${{ }}` wrapping) and `!literal` (opaque text — no interpolation, no analysis). Untagged `${{ }}` strings continue to compile as CEL exactly as before. The kernel, analyzer, telo editor, and VS Code extension now share one source of truth for engine registration and YAML tag parsing.
