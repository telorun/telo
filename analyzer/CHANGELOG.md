# Changelog

## 0.153.0 - 2027-01-02
### Added
* A `*` in an `x-telo-value-schema-from`, `x-telo-context-from` or `x-telo-context-ref-from` location now also ranges over the values of a map, not only the items of a list.
  - A location of `x-telo-value-schema-from` may carry `when`, conditions under which it applies.
  - A call refused for a missing member names the place that asks for it.
* A manifest that cannot be read is refused as `ERR_MANIFEST_READ_FAILED`, and a contract whose validation nests past the engine as `ERR_SCHEMA_NESTING_EXCEEDED`.
  - `telo run`, a child's `failure.code` and the test report show `ERR_MANIFEST_READ_FAILED` for a missing or unreadable entry; the Rust kernel's `ERR_MANIFEST_LOAD_FAILED` is gone.
  - **Breaking:** such a contract was `ERR_INPUT_INVALID` or `ERR_OUTPUT_INVALID`; a `catches:` entry relying on that names `ERR_SCHEMA_NESTING_EXCEEDED` instead.
* Breaking: a module reads its own needs as `needs.<name>`, not `resources.<name>`; rewrite those reads and run `telo upgrade` for imported modules that declare needs.
  - An import's `variables:` and `secrets:` can now read `needs.<name>`.
  - A need's dimension key is `needs.<need path>` in the needs report, `telo describe`, module manifest JSON and `telo check` labels.
  - A binding or a `Telo.CelEnvironment` context entry named `needs` is now refused.
* `telo-workspace.yaml` takes `hubs` and `registerOnPublish`, and control plane addresses are held to the same rule as hub addresses.

  - Both `telo` ecosystem keys are checked (`WORKSPACE_INVALID_VALUE`) and offered by completion.
  - Breaking: `deploy.controlPlane` and a stage's refuse a host ending in a dot, `%2f` or `%5c` in the path and an empty path segment.
  - Breaking: the `normalizeControlPlane` export is gone; use `normalizeAddress` of `@telorun/service-address`.
### Fixed
* A library's `!if` / `!switch`, in an exported declaration or a template body, is now decided by what each import binds for its variables, secrets and needs.

  - A need supplied by a literal (`needs: { db: { url: "sqlite://…" } }`) or a fulfilment of literals decides the choices reading it, which gave `BRANCH_UNDECIDABLE` where the kind was used.
  - A computed variable, secret or need is `BRANCH_UNDECIDABLE` once, at the import, where a choice that is reached needs it; a choice another operand settles, or in a branch not taken, accepts it.
  - Breaking: such a choice in a kind another kind's body creates was accepted silently and is now refused; bind a literal or `!cel "secrets.databaseUrl"` at the import.
  - Testing whether an input is set (`secrets.token != null`) no longer gives `BRANCH_UNDECIDABLE` where the kind is used.
  - Two imports of one library binding different literals, or expressions such as `!cel "!variables.banner"`, decide apart, a scoped import's included.
  - A body choosing by `secrets.url.scheme` only where the secret is set no longer makes `telo check` fail without a diagnostic.
  - A library finding in a branch no import's supplied need takes is no longer reported.
* A long chain of named shapes, or of resources depending on each other, no longer ends `telo check` with `Maximum call stack size exceeded`.

  - The Rust analyzer reports `DEPENDENCY_CYCLE`, `CEL_IN_NON_EVAL_FIELD` and `EVAL_MODE_BRANCH_CONFLICT` as Node does; it stays silent where a template body or a choice decides the finding.

  - A kind whose shapes refer to each other through many steps is read in time proportional to its size.
* A schema `if` or `x-telo-context-nullable-when` condition over a run-time value stays undecided unless the written part settles it, so no branch's defaults are filled by mistake.
* An application run from `oci://` that embeds a file starts every time, no longer refused from its second start with `INCLUDE_FILE_NOT_FOUND` or `MODULE_PATH_NOT_FOUND`.
* Secrets and span attributes count both beside a `$ref` and in the shape it names, and shapes whose `extends` form a cycle get one merged schema.

  - `x-telo-sensitive` and `x-telo-span-attribute` count both beside a `$ref` and in the shape it names, also in a shape extending another, so such a secret is redacted.

  - Shapes whose `extends` form a cycle get one merged schema, whichever is read first; two modules' shapes sharing a name are kept apart.

  - A finding on a recursive schema whose shape differs by configuration is reported in the configurations where it holds.

  - A missing `!include-text` file or `!module-path` is reported as missing even when its directory cannot be listed, and the message says why it could not.

  - The Rust `telo check` accepts an `!include-text` in a declaration written inline in a `targets:` step.

## 0.152.0 - 2026-12-31
### Added
* A kind's `x-telo-raises` may sit on an input, and an import supplying a resource input is held to what the library expects of it.

  - A call owes an input's codes in `catches:` only where it writes the input or its `inputs:` is one expression; a catch may name them either way.
  - `RAISES_INVALID` refuses a code on an input that `throws.codes` does not declare, and a mark in an `inputType` that is on no input.
  - `PATH_PARAMETER_UNBOUND` and `PATH_PARAMETER_UNUSED` hold for an address inside a value typed by `x-telo-value-schema-from`.
  - A value a library types from a resource input is judged at the import supplying it, its shape and its addresses, at `imports.<Alias>.resources.<input>`.
  - `RESOURCE_INPUT_NOT_SUBSTITUTABLE` refuses a supplied resource raising a code at every call, or on another input, where the input's kind ties it to one.
* A module declares `metadata.purpose` (`solution`, `example`, `starter` or your own) and `telo check` warns `METADATA_UNKNOWN_VALUE` on a near-miss such as `starters`.
* A rule of a kind can compare a list's elements by key, read a value's tag type, a tree of any depth and what stands around an element, and a rule not checked to its end refuses a stored document.

  - With `in:`, `groupBy:` answers the keys an element is grouped by and binds `group`, every element sharing one with `this`, so a rule about repeated names holds for a list of thousands.
  - With `in:`, a resource or referrer rule reads `ancestors`: every object around `this`, the resource first and the nearest last, lists left out.
  - `type(…)` in a rule answers for `!sql`, `!interpolate`, `!include-text` and `!include-bytes`, where the rule used to be skipped (`RESOURCE_RULE_SKIPPED`).
  - `AnalysisRegistry.preparedDocumentKinds(kind)` lists the kinds a stored document may declare inline, each with what it extends and its self-contained schema.
  - A referrer rule's `resolve:` and `resolveSelf:` take repeated groups such as `/expr(/expr)*/metric`, as a resource rule's `resolve:` does.
  - `StaticAnalyzer.judgeDeclaration` answers an error for a rule that threw or spent its budget, and `judgeEvaluatedRules` judges the rules skipped over an expression once it has a value.
  - Breaking: a file with `%YAML 1.1` is read as YAML 1.2. Write `true` for `yes`, `0o12` for `012`, and a merged map's keys in place of `<<`, which is an ordinary key.
* A slot can say its output has a second reader, and kind rules read a schema through the shapes it names.

  - `outputTo` takes `alsoReadBy`: where that sibling field holds a value, a target not declaring the member is no `CONTRACT_SLOT_INPUTS_UNDECLARED`.
  - An `alsoReadBy` naming no field that reads the output is `X_TELO_REF_INVALID_OUTPUT_TO`.
  - A schema bound by `resolve:`, `resolveSelf:` or `resolveInputs:` carries a named shape's keywords beside its `$ref`.
* Breaking: a manifest holding a tag Telo does not read, or bytes that are not UTF-8 text, is refused with the reason and the place.

  - An unknown tag such as `!celll`, once read as plain text, is `TAG_UNKNOWN`, with the tags Telo reads or the closest one; it replaces `UNKNOWN_ENGINE`. Correct or remove the tag.
  - YAML tags such as `!!set`, `!!binary` and `!!timestamp` are `TAG_UNKNOWN` too; write the plain value.
  - A tag written where it cannot stand, such as `!cel` on a mapping or `!!int abc`, is `TAG_SHAPE_INVALID`.
  - A manifest in UTF-16 or Latin-1, or holding a raw character below U+0020 other than tab and line breaks, cannot be read; save it as UTF-8.
### Fixed
* A binding typed by `x-telo-context-ref-from`, a rule reading entries under a map, and an input typed as a union of shapes are now checked as declared; a misspelling that used to pass may be reported.

  - `x-telo-context-ref-from` naming `outputType` / `inputType` reads the contract the target's kind inherits along `extends`, schema projections included: a misspelled member is `CEL_UNKNOWN_FIELD`.
  - `x-telo-resource-rules` and `x-telo-referrer-rules` judge references held in a list under a map key, where they were skipped with `RESOURCE_RULE_SKIPPED` or not run.
  - An expression passed to an input whose type comes from `x-telo-value-schema-from` and is a union of shapes is no longer refused as `CONTRACT_INPUTS_MISMATCH` when it fits.
* A zone requirement is checked through `extends` beside an `!if`, and a loaded manifest can say where in an artifact it came from:

  - `ZONE_REQUIREMENT_UNSATISFIED` is no longer lost for a kind that `extends` without `base:` once the application holds an `!if`.
  - A manifest source's `read` can answer `artifact: { digest, path }`, and `LoadedFile.artifact` keeps it.
* One YAML mistake gives one `MANIFEST_PARSE_FAILED` at the mistake, where a stray space or bracket gave dozens.

  - An over-indented first entry and a stray closing bracket are named as such; separate mistakes, such as two repeated keys, are still all reported.
  - An import of a library that does not parse says so, with the file, line and column of the cause.
* Parts a kind writes inline in its body or `base:` are read as ones it names with `!ref` are, and judging a saved document costs what the document holds.

  - A part written inline in a kind's body or `base:`, by `!if` or `!for-each` too, follows its own kind's rules, where an expression over `row` used to pass `telo check` and fail at start.
  - `row`, `data` and other bindings are typed throughout a kind's body, so a misspelt member there is `CEL_UNKNOWN_FIELD` and a nullable one is `CEL_NULLABLE_ACCESS`.
  - A resource a kind names in its body or `base:` is typed from where the kind places it, where it used to be refused with `CEL_UNKNOWN_IDENTIFIER`.
  - A library's check refuses a part a kind's body writes of a kind nothing declares, of an abstract, or of one its slot does not take, where only an application using the kind was refused.
  - `telo check` no longer stops with an internal error on a `base:` over a kind with rules in an application holding an `!if`.
  - A document a controller prepares is judged in work linear in its size, and after the first one a small one takes milliseconds, where each took up to twenty seconds.
  - A rule whose `resolve:` lists several pointers through one reference reads what each of them names, where the last pointer used to hide what the earlier ones had reached.
  - A rule's plain `resolve:` pointer follows a recursive shape another module declares to any depth, where it was refused.
  - `key` is null over the items of a list in a referrer rule, where the rule failed to evaluate.
  - What is wrong with a document a controller prepares is told as the sentence true at its `pointer`, without the kind, name or tag before it.
  - An alias inside the value its own anchor names is `MANIFEST_PARSE_FAILED` at the alias, where `telo check` ended with a stack overflow.
  - A document with more than 400 lists and mappings open at once is `SCHEMA_NESTING_EXCEEDED`, told before it is composed.
  - A part a stored document writes as an alias, `parts: [&p { kind: … }, *p]`, is accepted, where it was refused.
  - A key repeated inside `!!omap` or `!!pairs` is refused, as in any mapping.
  - A mapping of 25,000 keys is read in under half a second instead of six.

## 0.151.0 - 2026-12-29
### Added
* A code in `throws:` may say `retryable: false`, `self.name` in a kind's own CEL is its declared `name` field, and `HttpSource` takes the `fetch` it sends with.

  - `retryable: false` is inherited per code; one code marked both ways along `extends` is `THROWS_RETRYABLE_INVALID`.
  - The Rust analyzer reports `THROWS_RETRYABLE_INVALID` too.
  - Breaking: `retryableMarkProblems` replaces `misplacedRetryableCodes` and `throwsRetryableInvalidMessage`.
  - `new HttpSource(fetch)` and the fourth argument of `verifiedFetch` take the `fetch` that sends every request; without one the global `fetch` does.
  - Breaking: `self.name` in a kind's template, `base:`, `inputs:` or `result:` is now the kind's own `name` field; write `self.metadata.name` for the resource's name.
  - A condition or splice `key:` reading a field the kind does not declare is `CEL_UNKNOWN_FIELD`.
  - A kind whose `schema:` is a `$ref` to a named shape beside its own `properties:` accepts the shape's fields too, as does a kind extending it.
* `Loader.releaseParses()` frees every parsed YAML tree, and `createAjv` has an eighth configuration, `standalone`; no other configuration keeps generated source.
  - `LoadedFile` has a `documentCount`, and `copyLoadedFile` copies one without parsing it.
  - `createAjv('standalone')` is `primary` plus source, for writing the validator cache; `primary`, `filling` and `locating` keep none.
* The Rust `telo check` reports broken references as the Node one does: `UNRESOLVED_REFERENCE`, `REFERENCE_KIND_MISMATCH`, `INVALID_REFERENCE`, `SCOPED_NAME_OUT_OF_REACH` and those of shape references.
* `x-telo-context-from-referrer: "*"` reads every root bound where a resource is placed, and a library migration can replace a node by one of its members.

  - `x-telo-context-from-referrer: "*"` is written on the `additionalProperties` of an `x-telo-context`, beside a mandatory `x-telo-context-withheld`; anything else is `CONTEXT_FROM_REFERRER_INVALID`.
  - `x-telo-context-withheld` alone there refuses every root the region does not declare, those a region enclosing it binds included.
  - A kind with `base:` inherits either from its parent's root `x-telo-context`, unless it writes an `additionalProperties` of its own there.
  - A field evaluated at creation that reads a root bound by placement is refused naming the field and the `x-telo-eval` its kind has to declare.
  - Breaking: a root named like an input is refused in a kind called without it — by its closed `inputType`, or by `inputs:` leaving it out — and in what it holds; take the input and hand it on.
  - Breaking: the entry a template's `invoke:` names is refused what its kind withholds, a guarded read included; drop the read.
  - A library whose own documents these rules refuse is refused by its own check, and named at its import as a warning once published; an application importing it still starts.
  - Breaking: `accessorBindingNamesAt` / `delegatedBindingNamesAt` are now `accessorRootsAt` / `delegatedRootsAt`; read `.names` for the list.
  - Breaking: a template handing on, with no `result:` or `inputs:`, an answer or inputs the other side's contract does not take is now `TEMPLATE_TARGET_MISMATCH`; write `result:` or `inputs:`.
  - A library migration rule `move: { /ref: "" }` with `remove:` replaces the node by that member, and a member neither removed nor moved is `MIGRATION_FAILED`.
  - `telo migrate` keeps the comments, quote styles and layout of everything a library migration leaves unchanged, at any nesting depth, and a renamed key stays where the old one stood with its comments.
### Fixed
* A schema nested past 100 levels is refused where it is written, and a chain of references no longer fails with a false `SCHEMA_COMPILE_ERROR`.
  - `SCHEMA_NESTING_EXCEEDED` is reported when the file is read, once for each schema that nests too deep, at that schema.
  - A chain or ring of references no longer makes a schema fail to compile with `SCHEMA_COMPILE_ERROR` because of its length.
  - Findings of an application importing a module that did not load as written are held back until that module is fixed.
  - Named shapes extending each other in a cycle read alike whichever is read first.
  - The Rust `telo check` no longer aborts on a long chain of references.
  - The Rust `telo check` refuses a document whose `kind` or `metadata.name` is not text.
* `telo check` is faster on a manifest with many CEL expressions and on a long chain of imported libraries.
* `telo check` no longer stops with an `internal:` error on six shapes of manifest, judges what a `base:` writes inline, and shows no generated name.

  - Two imported libraries exporting a resource of one name, each holding an inline declaration with CEL, are each judged as their own.
  - A resource that refers to itself, or to another whose value an `!if` or `!switch` inside it chooses, is judged in every configuration.
  - An inline declaration written into a templated kind is judged where a loaded library writes an `!if` in any template body.
  - A kind declared beside an `!if` or `!switch`, whose `resources:` nest inline declarations reading `self`, is judged.
  - A kind or resource with no `metadata.name` beside an `!if` or `!switch` is reported as `MISSING_KIND_OR_NAME`.
  - An `!if` nested in a branch its own condition shuts out is judged, in a template body too.
  - A declaration written inline in a kind's `base:` is judged there: its fields, its CEL, its references and whether the slot takes its kind.
  - What a `base:` hands to a slot of its parent is judged against what that slot binds, so a member it lacks is `CEL_UNKNOWN_FIELD`.
  - A finding inside an inline declaration, or inside another library's exported instance, names the resource and place its author wrote.
  - A library migration reaches every node of a library that re-exports the migrated kinds with `reexport: true`, and every node in a `base:`.
  - In an application holding an `!if` or `!switch`, a reference one template body hands to another kind's body is no longer `UNRESOLVED_REFERENCE`.
  - In an application holding an `!if` or `!switch`, an expression one template body hands to another is typed where that body reads it.
  - In an application holding an `!if` or `!switch`, a templated kind written inline at a slot of a shared shape is judged as elsewhere.
  - A templated or `base:` kind written inline without a name in a template body is judged as a named one: what is written into it is read where its own body places it.
  - An expression a template body moves on inside an inline declaration is typed where its consumer wrote it, no longer refused as one that may be null.
  - A node a library migration gives a kind is read by that kind's own migrations too, so a second `telo migrate` finds nothing more.
  - An `!if` or `!switch` decided by a variable, in a list or slot of a template body, is judged per branch: no `internal:` error, no valid page refused, no error left to the run.
  - With an `!if` or `!switch` anywhere, `telo check` of a screen of up to about 2,000 nodes takes time in proportion to them, and of templated kinds nested 20 deep seconds, not minutes.
* The published JavaScript holds no comment and is ASCII, so Node keeps it in memory at one byte per character; type declarations keep their documentation.

## 0.150.0 - 2026-12-26
### Added
* A manifest names what a `native:` entry ships with `!native-path`, a `native:` entry may be a whole directory, and a port protocol may name what it runs over.

  - `!native-path <name>[/<path>]` is checked against the module that writes it: `NATIVE_NAME_UNDECLARED`, `NATIVE_PATH_INVALID`.
  - `native:` takes `entry: directory`; its `sources:` entry is pinned by `sha256` alone, and `executable` on one is `SOURCE_ENTRY_INVALID`.
  - `protocol: acme.example/sync+http` fits an endpoint serving `http`, and `acme.example/sync+https` one serving `https`.
  - `PORT_LISTENER_UNDECLARED` warns only at the port a `Telo.DesktopHost` need names that no listen endpoint reads.
* A `metadata.name` on an inline declaration is kept, so `!ref`, `resources.<name>` and `exports.resources` can name it; break: one that collides is `DUPLICATE_RESOURCE_NAME`, so rename or delete it.
  - A `reachable:` rule reads `walked`: true where the walk itself enters the declaration found, false where it is only named
  - A rule's `satisfies` no longer skips the rule when the named declaration holds an expression, and judges a declaration a longer `resolve:` pointer passes through
  - In a rule declaring `kinds:`, a field past a slot in `resolve:` that holds no reference in the kind reached binds as written, instead of skipping the rule
* Breaking: a call that may have taken effect, repeated by a retry, a queue redelivery or a durable re-run, is refused unless keyed, guarded or the retried call itself marking `retryable`.

  - `repeated` zone attribute; `replayed` requires it (`ZONE_ATTRIBUTE_INCOMPLETE`); `ZONE_ATTRIBUTE_VIOLATED` reports a repeated unsafe call

  - `x-telo-idempotent-input` marks the input that clears a `repeated` violation; `defaultAt` lists the fields a call leaving it out falls back to

  - `throws.codes.<CODE>.retryable: true` marks a failure after which nothing took effect; a kind with no `repeated` hazard on its `extends` chain is refused (`THROWS_RETRYABLE_INVALID`)

  - `x-telo-retry-for` takes `honorsRetryable` and may omit `slot`; `codes` without `slot`, or neither `slot` nor `honorsRetryable`, is `RETRY_FOR_INVALID`

  - A retry around an unguarded send inside a sequence is refused; one around a send in a guard with a stable key, such as `Idempotency.Once`, is accepted

  - `LIVE_VALUE_RETRIED` also reports a stream passed through a client that declares a retry

  - `x-telo-violates-zone` is read as the union along `extends`

  - `ZONE_*` checks follow the entries a template body's `targets:` start, and read a kind through its own import when the alias is spelled like another loaded module's name
* Every built-in role document carries `acquiresAtInit`, printed by `telo builtins <Role>`.
* Rust `telo check` holds resources to their kind's schema, as the Node analyzer does.

  - `SCHEMA_VIOLATION`, `SCHEMA_NESTING_EXCEEDED` or a value type's own code such as `URL_INVALID` for a resource, an inline declaration and an `x-telo-scope` member.
  - `BASE_MISSING_REQUIRED`, `BASE_UNKNOWN_FIELD` and `BASE_SCHEMA_MISMATCH` for a `base:` mapping its parent kind's schema refuses.
  - `X_TELO_REF_UNRESOLVED`, `ZONE_PROVIDER_UNRESOLVED`, `RESOURCE_RULE_INVALID`, `REFERRER_RULE_INVALID`, `KIND_NOT_EXPORTED` or `UNDEFINED_KIND` for a kind an `x-telo-*` annotation cannot name.
  - What is wrong with a kind document declared as an `x-telo-scope` member, such as `EXTENDS_UNKNOWN_TARGET`, and with a named shape's `x-telo-ref`.
  - `UNDEFINED_KIND` for an inline declaration beside a `!cel` value.
### Fixed
* An application reaching two versions of a library is checked as if every reference named the version it loads, and a scoped `Telo.Import` takes part in version choice.

  - A false `KIND_NOT_EXPORTED`, `SCHEMA_TYPE_REF_AMBIGUOUS` or `MODULE_VERSION_CONFLICT` caused by a replaced version is gone; a version only a replaced version asks for no longer selects or conflicts.
  - A scoped `Telo.Import` can win, lose and be repointed, and `MODULE_VERSION_CONFLICT` is reported at the member: two majors with one scoped are now refused.
  - A replaced version's unparsable file or unfetchable import no longer refuses the application.
  - `LoadedGraph.modules`, `importEdges` and `scopedImportEdges` hold only what the application loads; the rest is in `unloaded`, read through `modulesRead`.
  - The Rust analyzer reports `IMPORT_UNRESOLVED`, `INVALID_IMPORT_SOURCE`, `INVALID_IMPORT_TARGET` and `KIND_PREFIX_RESERVED` of a scoped `Telo.Import` at the member.
* CEL in a kind's `examples:` is checked for syntax only, in its own module: an importer no longer gets `CEL_UNKNOWN_FIELD` there, and such a read no longer hides `UNUSED_DECLARATION`.
* Checking an application with many nested UI pages no longer runs out of memory on arm64 (Apple silicon): the analyzer holds a fifth of the compiled expressions it did.
* `LIVE_VALUE_RETRIED` is no longer reported for a target whose `retry: { attempts: 0 }` turns its deprecated `retries` off.
* `telo check` no longer crashes or hangs on a schema that refers back to itself, reports each such schema once, and judges input defaults, durations and lists as a run does.

  - The one finding is `SCHEMA_IN_PLACE_CYCLE` where the schema is declared, with no `SCHEMA_COMPILE_ERROR` beside it.
  - A literal, an expression or a `default:` held to such a schema no longer ends the check; the rest of the manifest is still reported.
  - A `default:` whose own member takes it again is `SCHEMA_NESTING_EXCEEDED` at the resource it would fill, or at the `variables:` / `secrets:` entry declaring it.
  - A `variables:` / `secrets:` `default:` completed by the defaults beneath it is no longer `DEFAULT_INVALID` for the members they fill.
  - A relative host path anywhere in a `default:` of a kind, a named shape or a library input is one `HOST_PATH_RELATIVE` where it is written, in Rust `telo check` too.
  - `UNDEFINED_KIND` quotes why a kind was removed from the version of the library the application loads, not from an older one it replaced.
  - A duration, instant, URL or bytes value has no members for a schema keyword to read, so `additionalProperties: false` no longer refuses one and a `oneOf` counts it as an object.
  - `contains` refuses an empty list that follows a list holding a match.
  - A list shorter than a list-form `items` is still held to the keywords beside it, such as `contains`, inside a `not` or an `if`.
* `telo check` no longer refuses a `!ref` to a `with:` member in the `targets:` of an inline sequence when the application holds an `!if` or `!switch`.

## 0.149.0 - 2026-12-23
### Added
* Breaking: `ManifestCacheSource` (an ordered list), `manifestCacheUrl` and `moduleManifestCacheUrl` require the cache base as an argument; pass it in place of the removed `MANIFEST_CACHE_BASE_URL`.
* Rust `telo check` reports more of what the Node analyzer reports.
  - `UNDEFINED_KIND`, `SCHEMA_IN_PLACE_CYCLE`, `SCHEMA_COMPILE_ERROR` and `DUPLICATE_SCHEMA_ID` where an imported library's named shape folds a parent through `extends`.
  - Findings about the `x-telo-scope` members of a declaration whose inline value at a reference slot holds `!cel` or another tag.
### Fixed
* Rust `telo check` no longer reports `REFERENCE_KIND_MISMATCH` at a template body key of a definition whose `schema:` is refused, as the Node analyzer does not.
* The published README describes all of Telo as MIT; the hosted platform's programs now live in telorun/platform.

## 0.148.0 - 2026-12-21
### Added
* A kind's role is the root of its `extends:` chain, replacing `capability:`, and the module graph describes inline declarations, write sites, branches and boot rows more fully.

  - Breaking: write `extends: Telo.Operation` / `Telo.Task` for `capability:`, `Telo.Invocable` and `Telo.Runnable`; old spellings load with warnings, except as the next line says.

  - Breaking: a module whose kind reaches a role only by `capability:` (KIND_ROLE_MISSING), or writes a body key its role does not dispatch, is refused; a migrated artifact names `telo upgrade`.

  - Breaking: every definition and abstract reaches one role through `extends:`, else KIND_ROLE_MISSING; extending `Telo.Executable` or `Telo.Template` is EXTENDS_NOT_DECLARABLE.

  - Breaking: a template body key must match the kind's role (TEMPLATE_DISPATCH_ROLE_MISMATCH), and a concrete kind needs a controller or a body (KIND_IMPLEMENTATION_MISSING).

  - Breaking: `mount:` is written only on a kind extending `Telo.Mount`, and its target must be a mount (REFERENCE_KIND_MISMATCH); a `Telo.Type` kind writes no body key.

  - Breaking: a task takes no arguments and answers nothing: non-empty `inputs:` to it is REFERENCE_KIND_MISMATCH and its step result is null. Extend `Telo.Operation` instead.

  - A slot admitting a task refuses `passes`, `restInputs`, `inputType`, `outputType` and `outputTo` under its X_TELO_REF_INVALID_* code; name `Telo.Operation` there.

  - A slot's `kind: Telo.Executable` beside one of those keys still loads, read as `Telo.Operation`, with the warning X_TELO_REF_ADMITS_TASK.

  - `Telo.Sequence` is a `Telo.Operation`; a bare `targets:` entry takes an executable or a service, and an operation there is invoked once with `{}`.

  - A role slot's `REFERENCE_KIND_MISMATCH` names the candidate's role and the roles the slot takes.

  - Breaking: the capability exports of @telorun/analyzer are now role ones (`kindRole`, `declarableRoles`), and `AnalysisRegistry.kindsExtending` is now `assignableKinds`.

  - Breaking: the manifest path functions are no longer exported from @telorun/analyzer; import them from @telorun/sdk. A data.path under a dotted key is now quoted: tokens["font.body"].

  - `!cel` or `!interpolate` in an unevaluated field (`metadata.description`, a step's or boot entry's `name`, `invoke`/`ref`, a `cases` key) is CEL_IN_NON_EVAL_FIELD; write a literal.

  - An inline declaration at any site is a module graph node with a stable, name-anchored id docked on its row or slot, and every port and dispatch site says whether it accepts one (acceptsInline).

  - A module graph port states what a new value is written with: addMembers beside addPath, members on a synthesized slot, and addAlternatives; a site no value makes valid is withheld.

  - A module graph row array and each step row's branch list state addEntries: one judged new entry per branch of the item's union, with its variant, title and the paths written null (unfilled).

  - The module graph reports a step's branch arrays (then, else, do, try, catch, finally), empty or unwritten ones included, as the row's branches.

  - The module graph labels each boot target row start or invoke, draws a row per exports.browser entry, and says what names fill exports.kinds and exports.resources.

  - A templated kind's module graph root carries display (the definition's kind and name), and an operation or provider kind's root is its invoke: / provide: slot as one row.

  - SchemaLinker.kindSchema returns a kind's author-facing schema with inherited properties folded in, self-contained.

  - The analyzer exports METADATA_STAMPS, the keys the loader stamps onto a module's metadata.

  - The built-in vocabulary marks layers, filesIntegrity and requires readOnly, and an Application's lifecycle deprecated.

  - Rust telo check refuses retry: and timeout: on a boot entry with ERR_UNSUPPORTED_MANIFEST_FEATURE instead of running the entry once, unbounded.

  - AnalysisRegistry.newDeclaration states the required constants, lists and objects a new declaration of a kind starts with, judged to add no error beyond the unwritten members.

  - The module graph lists each declarable built-in kind (Telo.Sequence, …) in its kinds, marked builtin, with its instances.
* `Telo.Component` is a new role for a drawn piece of interface: whatever holds it calls it, and it is refused as a step, boot target or route (REFERENCE_KIND_MISMATCH).

  - Breaking: a template body accepts targets by kind, so an operation or provider body naming a component is refused: name it only from a component's `invoke:` or the slot of its holder.
  - Breaking: a template's `targets:` refuses a `!ref` to a mount or a provider (REFERENCE_KIND_MISMATCH): list tasks, services or operations there.
* The analyzer judges more of what a manifest says without running it.
  - x-telo-known-values accepts a value assignable to the declared kind, not only the exact kind.
  - x-telo-ref outputTo refines a list item and a fed member of the target.
  - Schema projection follows named shapes, and x-telo-synthesized-schema takes a mergePatch operator.
  - x-telo-eval: runtime marks cover exactly their subtree: a sibling reading a runtime region binding at a compile site is now CEL_UNKNOWN_IDENTIFIER, so mark it runtime; ERR_RUNTIME_EVAL_WITHOUT_INVOKE is removed.
  - An inline invoke step is accepted in the root Application's targets:.
  - CEL macros are known to the checker with two-variable forms.
### Fixed
* A forwarded shape no longer loses its scope and an imported shape in a template keeps its $ref, so telo check agrees with the run on both.
* Malformed documents and reads of steps that cannot have run are refused by telo check, and the module graph offers write sites and edges it withheld or dropped.

  - A document whose kind: is a number, boolean, list or mapping, or whose metadata.name is not text, is refused as SCHEMA_VIOLATION at that key instead of crashing telo check and the editor.

  - A step invoke: neither !ref <name> nor an inline { kind: <Kind> } is INVALID_REFERENCE; a scope member or template entry whose kind is not text is SCHEMA_VIOLATION.

  - telo check refuses an inline declaration in a Telo.Application targets: entry's invoke: (INVALID_REFERENCE), as the run does; declare the resource and reference it with !ref.

  - A key holding ., [, ] or " is one quoted key in concrete paths (tokens["font.body"]), so a reference slot under it is a module-graph port with a write site; Rust telo check agrees.

  - Every step list, branches included, states where a new step goes, named step<N>, so its header handle appends a step again; adding to a list under a nested key appends after its last item.

  - An unnamed declaration in a list slot keeps its module-graph id while edited (<owner>#inline:<slot>/<index>), and references inside an inline declaration at a plain slot are edges again.

  - A Telo.Target's bare !ref entries are rows of its targets list in the module graph, labelled start.

  - The module graph offers no dispatch at invoke on an if, throw or other step whose branch has no invoke key, and only the union branch a field's written value takes.

  - An application with an unset array of content items no longer draws a rail line per nested reference slot on its canvas node.

  - The module graph docks a declaration the loader extracted on the slot or step row it was written at, so an editor draws it in that slot, not as a box of its own.

  - `X_TELO_REF_INVALID_PASSES` under a property or `passes` key with a dot names its place with the key quoted (`schema.properties["a.b"]`); `INVALID_REFERENCE_FORM` under such a key is reported once.

  - A read of `steps.<name>` that no run can hold (a later step, the reading step, an excluded branch) is `STEP_RESULT_UNAVAILABLE`; move the step earlier or guard with `has()`.

## 0.147.0 - 2026-12-20
### Added
* A `capability:` is no longer an `extends:` parent; role slots accept a kind by its capability.

  - A role slot's `REFERENCE_KIND_MISMATCH` names the capabilities it takes, not every implementation.
  - A role slot no longer accepts a kind with `extends: Telo.Executable` and no `capability:`; declare one.
  - `AnalysisRegistry.kindsExtending` is now `assignableKinds`.
* The module graph describes inline declarations, write sites, branches and boot rows more fully, unevaluated fields refuse CEL, and the manifest path functions moved to the SDK.

  - Breaking: the manifest path functions are no longer exported from @telorun/analyzer; import them from @telorun/sdk. A data.path under a dotted key is now quoted: tokens["font.body"].
  - `!cel` or `!interpolate` in an unevaluated field (`metadata.description`, a step's or boot entry's `name`, `invoke`/`ref`, a `cases` key) is CEL_IN_NON_EVAL_FIELD; write a literal.
  - An inline declaration at any site is a module graph node with a stable, name-anchored id docked on its row or slot, and every port and dispatch site says whether it accepts one (acceptsInline).
  - A module graph port states what a new value is written with: addMembers beside addPath, members on a synthesized slot, and addAlternatives; a site no value makes valid is withheld.
  - A module graph row array and each step row's branch list state addEntries: one judged new entry per branch of the item's union, with its variant, title and the paths written null (unfilled).
  - The module graph reports a step's branch arrays (then, else, do, try, catch, finally), empty or unwritten ones included, as the row's branches.
  - The module graph labels each boot target row start or invoke, draws a row per exports.browser entry, and says what names fill exports.kinds and exports.resources.
  - A templated kind's module graph root carries display (the definition's kind and name), and an Invocable or Provider kind's root is its invoke: / provide: slot as one row.
  - SchemaLinker.kindSchema returns a kind's author-facing schema with inherited properties folded in, self-contained.
  - The analyzer exports METADATA_STAMPS, the keys the loader stamps onto a module's metadata.
  - The built-in vocabulary marks layers, filesIntegrity and requires readOnly, and an Application's lifecycle deprecated.
  - Rust telo check refuses retry: and timeout: on a boot entry with ERR_UNSUPPORTED_MANIFEST_FEATURE instead of running the entry once, unbounded.
  - AnalysisRegistry.newDeclaration states the required constants, lists and objects a new declaration of a kind starts with, judged to add no error beyond the unwritten members.
  - The module graph lists each declarable built-in kind (Telo.Sequence, …) in its kinds, marked builtin, with its instances.
* Two new refusals cover modules sharing a metadata.name.
  - NEED_PATH_COLLISION refuses two lifecycle: shared libraries sharing a name that spell one need path (supply it whole at an import) or one application path (import only one).
  - SCHEMA_TYPE_REF_AMBIGUOUS refuses a written $ref telo:<Name>/<Type> that two modules sharing that name could mean; write telo://<Alias>/<Type> instead.
### Fixed
* Editors and telo check are stricter and clearer: the kind picker honours exports, an undeclared variable read is reported, and a structural shape's members are described.

  - A reference slot's create picker and completions no longer offer a kind the import's exports.kinds withholds.
  - telo check reports CEL_UNKNOWN_FIELD for variables.<name> or secrets.<name> read in a module that declares no such block.
  - A kind's served schema describes a slot typed by a structural shape, such as a Telo.ListenAddress, with its members, so a form types its port as an integer.
* Malformed documents and reads of steps that cannot have run are refused by telo check, and the module graph offers write sites and edges it withheld or dropped.
  - A document whose kind: is a number, boolean, list or mapping, or whose metadata.name is not text, is refused as SCHEMA_VIOLATION at that key instead of crashing telo check and the editor.
  - A step invoke: neither !ref <name> nor an inline { kind: <Kind> } is INVALID_REFERENCE; a scope member or template entry whose kind is not text is SCHEMA_VIOLATION.
  - telo check refuses an inline declaration in a Telo.Application targets: entry's invoke: (INVALID_REFERENCE), as the run does; declare the resource and reference it with !ref.
  - A key holding ., [, ] or " is one quoted key in concrete paths (tokens["font.body"]), so a reference slot under it is a module-graph port with a write site; Rust telo check agrees.
  - Every step list, branches included, states where a new step goes, named step<N>, so its header handle appends a step again; adding to a list under a nested key appends after its last item.
  - An unnamed declaration in a list slot keeps its module-graph id while edited (<owner>#inline:<slot>/<index>), and references inside an inline declaration at a plain slot are edges again.
  - A Telo.Target's bare !ref entries are rows of its targets list in the module graph, labelled start.
  - A module graph kind that writes only extends carries its inherited capability in kinds[].capability.
  - The module graph offers no dispatch at invoke on an if, throw or other step whose branch has no invoke key, and only the union branch a field's written value takes.
  - An application with an unset array of content items no longer draws a rail line per nested reference slot on its canvas node.
  - The module graph docks a declaration the loader extracted on the slot or step row it was written at, so an editor draws it in that slot, not as a box of its own.
  - `X_TELO_REF_INVALID_PASSES` under a property or `passes` key with a dot names its place with the key quoted (`schema.properties["a.b"]`); `INVALID_REFERENCE_FORM` under such a key is reported once.

  - A read of `steps.<name>` that no run can hold (a later step, the reading step, an excluded branch) is `STEP_RESULT_UNAVAILABLE`; move the step earlier or guard with `has()`.
* Two imported libraries sharing a metadata.name are now judged apart, and a schema $ref reads the shape its writer means.
  - Each kind, instance and contract resolves in its own library, and messages still print the name.
  - A written $ref telo:<Name>/<Type> naming its own library, or one it imports, reads that module's shape when another loaded module shares the name.
  - A $ref in a template body entry is read where the body is written, so telo://Self/<Type> no longer names the consuming module.

## 0.146.0 - 2026-12-16
### Added
* @telorun/analyzer drops describeConfigurations and requiredWhenOf; restrictConfigurations now takes (dimensions, within, space) and returns the kept configurations as a condition.
### Fixed
* A REPEAT_NUMERIC_KEY re-reported at an import no longer names a written place inside the importing module's own file.
* telo check no longer judges an expression once per value of each input it reads, only per value of an input it compares or hands on as its result or to a slot.
* telo check no longer refuses with BRANCH_UNDECIDABLE a template body's choice decided by a resource that only some configurations declare; it judges each value the resource's input takes.
* telo check no longer repeats its checks per configuration or per way of deciding a template definition's own choices, so a manifest with many independent choices costs about what one with a few does.
* telo check no longer slows with the square of an application's resource count: its time grows in proportion to the resources it checks.
* The module graph drawn in a configuration shows the reference slots a named shape declares in some configurations only as that configuration holds them, and draws the callsCoReferrers fan-out there.

## 0.145.0 - 2026-12-13
### Added
* A library's `imports:` entry may be marked `reexport: true`: the library then re-exports the kinds of that contract its own kinds work with — operations taking them, the contract's only variants of an abstract they take, kinds requiring a zone they provide — and the shapes those kinds name, so an application importing the backend alone writes them under its alias. A name two marked imports both bring is `EXPORT_KIND_DUPLICATE` / `EXPORT_RESOURCE_DUPLICATE` at the later import, naming both owners, and `reexport` on an Application's import is `SCHEMA_VIOLATION`.
* A library's `reexport: true` re-exports are read by every reader of its export lists: kind resolution over a loaded graph (library migrations written through a backend's alias fire), boot targets, declaration crossing, and the module documents, which carry them as `reexportedResources`.
* A `reexport: true` import also brings what its contract's kinds reach through the named shapes they take: a reference slot inside a shape a kind's schema names counts as the kind's own (single-valued only when its whole path is), a kind brought for a slot brings the kinds its own slots declare, every `$ref` or `!ref` in a brought kind's schema, status, contract and template bodies brings that shape or instance, and an instance the contract exports comes with its kind, whether or not that kind is exported.
* A rule's `message` in `x-telo-resource-rules` and `x-telo-referrer-rules` may be written as `!interpolate`, its `${{ }}` holes reading the rule's own bindings (`self`, `this`, `key`, `referrer`, …), so a violation names the offending value and its repair. The holes are checked at the kind like the condition (`RESOURCE_RULE_INVALID` / `REFERRER_RULE_INVALID` at the rule's `message`) and evaluated only on a violation; a hole that fails is shown as written and reported once as a defect in the rule, never costing the violation. A plain-string `message` keeps its meaning.
* A schema node may declare `x-telo-known-values: { keysOf: <JSON Pointer>, description?: <JSON Pointer> }`: a literal string written there must be one of the member names of the map the pointer names, read from the root of the declaration holding the annotation (the resource itself, or the callee for a node of its input contract) and crossing references on the way. A literal naming none fails `telo check` with `VALUE_UNKNOWN`, at a resource's own field and at a call's argument alike, and the load refuses it; a computed value is never refused. A malformed annotation is `SCHEMA_VIOLATION` at the kind. `ManifestAnalysis.knownValuesAt(resource, path)` answers the known values at a field, each with its description, for editors.
* A `use: call` slot's `x-telo-ref` takes `passes`: a map from input member to where the call takes it — a Relative JSON Pointer from the slot's value (`2/model`, `1/source/collection`, continuing past reference slots) or `{ inputs: <JSON Pointer> }`, a member of the inputs the holder is called with. A member it names counts as passed by the holder at every call site. A location that is malformed, climbs above the kind, reaches nothing the kind's schema or `inputType` declares, or a member key a slot kind's closed `inputType` lacks is `X_TELO_REF_INVALID_PASSES` at the kind. A referrer rule takes `resolveInputs:`, binding `inputs` to what the slot reaching the resource passes (a named shape read as its effective schema), typed by the kind's `inputType`, with `referrer:` optional beside it; and `in:`, one verdict per element of the declaring resource's collection, anchored at the element.
* Diagnostics and runtime refusals name a kind as the manifest spells it, followed once by its owner's canonical name in parentheses where the two differ (`Eng.Query (AcmeStore.Query)`, `Self.Thing (Acme.Thing)`); a kind the file did not write — the kind a slot expects, an implementation, a zone — is spelled through the first import in `imports:` order that exports it, and canonically when none does. This replaces the `(resolved: …)` and `(resolved to …)` wordings, so a test pinning such a message text changes with it; `data.resource` keeps the kind as written.
* `OBSERVED_STATE_NEVER_RUN` matches a status read against what starts its producer by the declaration the read resolves to, never by name, and follows the rule a run does: a service or runnable — a `Telo.Target` among them — starts, calls or triggers what it holds only while it is itself running. This is a break: a read of a resource reached only from a service or runnable nothing starts — a runner whose slot holds a target, a sequence nothing runs that invokes a job, a listener nothing boots, a target nothing starts, the application's own or a library's — is now refused at check, where it used to fail at run, the message naming the first such ("'X.stack' starts it, but nothing starts 'X.stack'. Add '!ref X.stack' to a targets: list"). A manifest that relied on another resource of the same name being started — a `with:` scope member, another library's resource, another import's instance — is refused as well, and where such a resource is started the message adds "another resource named '<name>' is started, but not the one this expression reads". What a resource that is neither a service nor a runnable (a router mounted on a server, a provider) invokes, calls or triggers still counts as started, as does a root `targets:` inline invoke step's target and a body entry a booted templated kind dispatches. No longer refused: a read of an instance a library re-exports when the application boots a resource that starts it, and, in a library's own check, a read of an instance the library exports or one an exported resource starts. The package export `collectRunReachableNames` (a set of names) is replaced by `startedDeclarations` and `graphDeclarationOf`, which answer by declaration.
* The shared fragment telo://manifest#/$defs/RuntimeIsolation (none | process) types a field choosing whether a child application or check runs in an OS process of its own.
* The whole-corpus oracle tests run with `pnpm run test:corpus` and are left out of `pnpm test`.
* `x-telo-referrer-rules` joins the annotation vocabulary, and the keyword schemas of `x-telo-ref` and of a referrer rule entry describe each key they accept, which editors offer as completion and hover.
### Fixed
* A library kind's rule calling a function through one of the library's own imports (`Dep.fn(key)`) is evaluated for a consumer's resource in the instance of the library that resource reaches. It used to fail with "unbound function" and report a `RESOURCE_RULE_INVALID` warning whenever the imported module was loaded more than once in the consumer's graph, leaving the violation unreported.
* A referrer rule reading what a call passes (`resolveInputs:` over an `{ inputs: }` location) is judged wherever a templated kind forwards the holder into a body entry: a declaration's referrers — whose callers the binding reads — are the declarations whose written reference names it (for one written inline, the declaration it is written in) and every forward view carrying that reference, in plain and keyed analysis alike, so a column of a layout written inline at a composite, or of a named layout it references, is reported by `telo check` rather than only at run. A referrer-rule message names each declaration by what its author wrote: a finding about an inline declaration is reported at its top-level holder at the place written in full (`Ui.Listing/x at 'layout.columns[0]'`), an inline caller is "the inline <Kind> at '<place>'" and a forward view "the <Kind> entry '<entry>'", never a generated name; a test pinning the old wording updates it.
* An instance a library re-exports from a lifecycle: shared contract resolves under the re-exporting library's alias again.
* `CALLABLE_REFERENCE_NOT_DATA` is now reported for a native function in a template body that holds a choice or a repeat, labelled by the choice over the template's own fields that takes it, as the kernel refuses that function when the template creates it.
* `CO_REFERRER_SCOPED` for a co-referrer of a library a scoped `Telo.Import` written under a choice reaches is now reported at that import, worded by the holder whose scope declares it, wherever that import is present — as each configuration's own analysis reports it — rather than at the library's own file.
* `EXPORT_RESOURCE_UNKNOWN`'s "Declared: …" list no longer names a generated name or a scope member, and its "Did you mean" no longer suggests a scope member, which no export can name. Where resources of several kinds carry one referrer rule whose condition does not compile, `REFERRER_RULE_INVALID` names the kind of the first such declaration in written order.
* `OBSERVED_STATE_NEVER_RUN` is now also reported for a status read inside a template body that writes a choice (`!if` / `!switch`), where nothing starts the resource it reads, labelled by the configurations taking the branch holding the read; such a read was not checked at all.
* `telo check` no longer stops with an unlocated `items value must be ["object","array","boolean"]` when an application imports a library and also a module whose shapes that library re-exports; a re-exported shape keeps only its owner's identity, so a kind of the re-exporting library sharing its name no longer reports `DUPLICATE_SCHEMA_ID`.
* `telo check` now expands a library's own instance of another library's templated kind once per import of that library, with the values that import supplies, and reports what it refuses (`TEMPLATE_TARGET_UNKNOWN`, `REPEAT_NUMERIC_KEY`, …) at that import — so a library imported twice with a bad value on the second import is refused there. A `lifecycle: shared` library is one instance, reported at the first of its imports a configuration holds. A value written behind an `!if` / `!switch` of literals is read per option, labelled by the configurations taking each. Before, only the first import was read and a chosen value was dropped, so the manifest passed the check while the run failed at boot.
* `telo check` now refuses a value a template body repeats over, or a choice of the body decides on, when the consumer writes it behind an `!if` / `!switch` and it is computed or undecided (`REPEAT_COMPUTED`, `BRANCH_UNDECIDABLE`), at the branch holding it and labelled by the configurations taking that branch — including a branch no configuration takes. Before, such a refusal was dropped, and the manifest passed the check while the instance failed at boot.
* `telo check` now reports `PORT_LOOPBACK_BIND` / `PORT_LOCAL_BIND_EXPOSED` at a bind endpoint inside a branch no configuration takes — an `!if` whose condition is the same in every configuration — labelled "(in a branch no configuration takes)", where before such a bind went unchecked.
* `telo check` on a chain of named shapes that vary by configuration now takes time proportional to the chain's length; it grew with the square of it.
* `telo check` over a manifest with a choice (`!if` / `!switch`) no longer reads an inline declaration that a templated kind forwards into a body entry with a bare `self.<path>` (from its consumer, or from a resource the consumer references) as a second resource of the entry: the entry calls the one the writing declaration extracts, as at boot, so the boot order and every finding drawn from it match each configuration's own check.
* The module-file claim walk reaches a pinned http(s) module's cached copy through its pin.
* The refusal of a function a rule condition calls, a reference slot's wiring to a target whose contract cannot be supplied, a context fill cycle and a whole reference supplied to a child application's need are each checked once, labelled with the configurations they hold in, instead of once in every configuration. A reference slot started with `run()` whose target names its input contract by `$ref` is now held to `{}` as well, `CONTRACT_INPUTS_AT_RUN_SITE`, as the kernel refuses it at run.
* Where several kinds put one alias in scope, `IMPORT_ALIAS_SHADOWS_CONTEXT` names the kind of the first such declaration in written order, in each configuration it holds in.

## 0.144.0 - 2026-12-07
### Added
* A controller can have a document its own users stored — an alert rule, a saved query — judged and evaluated as a declaration of its module without creating a resource: `ctx.prepareDeclaration(text, { references })` reads one YAML document, fills each reference slot from a pointer into the controller's own declaration, checks it as `telo check` checks a declaration written there (its CEL reading only its kind's bindings and `clock`, any tag but `!cel`, `!interpolate` and `!literal` refused as `PREPARED_TAG_UNSUPPORTED`, a written loader stamp, `metadata.xTeloJudged` included, as `METADATA_RESERVED_FIELD`), and answers its diagnostics and, when none is an error, a handle the controller expands per call and releases (protocol messages `Declaration.Prepare` / `Declaration.Release`). A declaration judged in a library now joins the co-referrer and co-declared groups of that library's own declarations.
* A declaration of a Telo.Type kind whose schema root carries x-telo-synthesized-schema is a named shape: telo check registers the shape the root computes under telo:<module>/<name>, and every shape reader reads it as it reads a Telo.JsonSchema — contract typing (inputType: !ref <name>), a $ref to it, a rule's resolve:, x-telo-context-from-root and a projection crossing it — whether the declaration is named or written inline at a slot.
* A desktop app can say what it shows while it starts: the Telo.DesktopHost need takes a splashScreen parameter — false, a drawn screen ({ image, text, background, size }, image a PNG !module-path or { light, dark } of two, background #rrggbb or { light, dark }) or a page of the module ({ page, size }, page a directory holding index.html) — checked by telo check and at load: a page beside a drawn screen's key is NEED_PARAMETERS_INVALID at that key, and a missing file MODULE_PATH_NOT_FOUND. A Telo.HostPath may say what its directory holds, x-telo-type: { name: Telo.HostPath, contains: [index.html] }: a !module-path directory missing an entry, at a resource field, a need parameter at any depth or an import's input, is HOST_PATH_CHILD_MISSING, and an existing path that is a file or lacks an entry is refused when the resource is created (ERR_HOST_PATH_CHILD_MISSING). A manifest writing either needs a telo of this release.
* A kind schema's `x-telo-context-nullable-when` takes `matches`, a JSON Schema the value at `at` is judged against — a pass, or a value not known before the run, makes the node nullable; a definite failure leaves it as typed — in place of `equals`. `equals` is no longer read as written: `equals: [a, b]` is rewritten at load to `matches: { enum: [a, b] }` by the core migration `DEPRECATED_NULLABLE_WHEN_EQUALS`, and `telo migrate` writes it back. `CONTEXT_NULLABLE_WHEN_INVALID` also refuses a `matches` no value the target's schema admits can pass, and a `matches` that does not compile on its own is `SCHEMA_VIOLATION`. Migration entries gain the `nest-key` operation.
* A name exported twice by one `exports.kinds` or `exports.resources` list is refused: `telo check` reports `EXPORT_KIND_DUPLICATE` / `EXPORT_RESOURCE_DUPLICATE` at the later entry, naming both, and both kernels refuse the import with `ERR_EXPORT_KIND_DUPLICATE` / `ERR_EXPORT_RESOURCE_DUPLICATE`, even when the two entries lead to one owner. A kind and a shape may still share a name. A library that exported one name twice no longer loads; remove one of the two entries.
* A port supplied `0` — its `default:`, its environment variable or argument, or an `App.Instance` `ports:` value — asks for any free port: the kernel resolving it binds a socket on `127.0.0.1` with a number the OS assigns, holds it while the application runs and serves it to the server configured with that number, so two copies of one application never collide and `ports.<name>` is never `0`. The port is announced on `Kernel.PortsResolved` with `address: 127.0.0.1` and `suppliedBy: kernel`. A child application handed a number its parent holds serves the parent's socket; one handed `0` is assigned its own. A connection no server claimed by the end of startup is closed. The OS refusing is `ERR_PORT_ASSIGNMENT_FAILED`, naming the port's key, its environment variable and the reason. `telo check` and the kernel now accept 0–65535 where a port is supplied (was 1–65535). `ctx.claimListener`'s claim and the protocol's `Listener.Claim` answer say who holds the socket (`suppliedBy`: `host` or `kernel`). Breaking for log consumers: the unclaimed-socket warning's event is renamed from `telo.host_listener.unclaimed` to `telo.listener.unclaimed`, carrying `server.socket.supplied_by`.
* A `ports:` entry names the application protocol it speaks in `protocol` — now required: an IANA service name (`http`, `dns`) or a domain-prefixed name (`acme.example/sync`) — its transport in `transport` (`tcp` default, `udp`) and whether a runner may expose it beyond the machine in `exposure` (`network` default, `local`). Breaking: `tcp` and `udp` are no longer values of `protocol`. A legacy entry loads through the migration `DEPRECATED_PORT_TRANSPORT_PROTOCOL` — `protocol: tcp`, or neither key, reads as `protocol: http`; `protocol: udp` reads as `transport: udp`, after which the missing `protocol` is reported — and `telo migrate` writes it back. `ports.<name>` carries its entry's protocol as the `protocol` argument of `Telo.TcpPort` / `Telo.UdpPort`, so a port wired into a slot declaring another protocol is `CEL_TYPE_ARGUMENT_MISMATCH`; a `Telo.PublicUrl` or `Telo.PublicHostPattern` naming a `local` port is `NEED_PARAMETERS_INVALID`. The application contract's port entry gains `transport` and `exposure`, its `protocol` now the application protocol. A migration rule may select each entry of a top-level map with `match.entryOf`, and `match.withoutKey` takes a list.
* A reference slot may declare `restInputs: data` on `x-telo-ref`: the target inputs its holder does not pass and its `inputs:` map does not fill arrive per call as data the holder judges itself, so a required one is no `CONTRACT_SLOT_INPUTS_UNSATISFIABLE`. Each such input must be serializable — one holding a live value is `SCHEMA_NOT_SERIALIZABLE` at the slot and `ERR_SCHEMA_NOT_SERIALIZABLE` when the holder is created — and any other value is `X_TELO_REF_INVALID_REST_INPUTS` at the kind, `ERR_X_TELO_REF_INVALID_REST_INPUTS` at registration.
* A reference slot's holder may hand its target only the members that target declares: every member a slot's `x-telo-ref` `inputType` names, and the member a sibling's `outputTo` fills, must be declared by the target's resolved input contract, whether it is closed, open or absent — `CONTRACT_SLOT_INPUTS_UNDECLARED` at the slot, refused at load too. So a slot may accept any kind (`Telo.Executable`) and still have every flow checked at the declaration. Breaking: `X_TELO_REF_INVALID_OUTPUT_TO` no longer reads a target kind's input contract — it refuses only a value that is not `{ slot, member }` and a pointer naming no sibling reference slot, now also in an imported library (at the `imports:` entry) and when the kernel registers the kind (`ERR_X_TELO_REF_INVALID_OUTPUT_TO`); an `inputType` member a closed contract lacks moves from `CONTRACT_INPUTS_MISMATCH` to the new code, and one sent to an open contract that does not declare it is now refused.
* A reference slot's `x-telo-ref` can declare `inputType`, the arguments its holder passes the target itself: `telo check` judges a call site's `inputs:` map together with them against the target's contract, refusing a member written in both, a required input neither supplies (`CONTRACT_SLOT_INPUTS_UNSATISFIABLE`) and a malformed `inputType` (`X_TELO_REF_INVALID_INPUT_TYPE`). A path that lands on a type field reads the rest through that type — a name a member, `*` the element of a list or the item of a stream — in `x-telo-context-ref-from`, `x-telo-value-schema-from` and `x-telo-context-from`, and `outputType` / `outputTo` compare a stream by its item. `x-telo-text-values-from` takes a list of sources, each a relative pointer or a binding in scope (`sample/labels`), merged in order.
* A resource rule may declare `coDeclared: true`, binding `coDeclared` to the other resources of the same module the rule judges — its documents, `include:` partials and `with:` members, each declaration once however often the module is imported — so a kind can refuse two of one module sharing a name while two modules stay free to. Any other value is `RESOURCE_RULE_INVALID`; a computed member the condition reads skips the rule.
* A root `ports:` entry no listen endpoint reaches — no `Telo.ListenAddress` port reads it directly, through a library input fed from `ports.*`, or as a child application's port — is the warning `PORT_LISTENER_UNDECLARED`. The kernel refuses each such entry whose socket is held (supplied `0`, or held by the host or an ancestor application) at load, before any controller runs, as `ERR_PORT_LISTENER_UNDECLARED`, naming the entry, its env var and the fix; a port supplied as a concrete number boots as before. An application with `!if` / `!switch` choices gets no mark yet.
* A schema expression's `from` that crosses a reference and ends at `inputType` or `outputType` (`from: 0/source/inputType`) reads the contract the referenced resource resolves to — its own, else its kind's, nearest along `extends`. A reference to a declaration whose kind's schema root carries `x-telo-synthesized-schema` stands for what that root computes, and a property naming a named shape stays a `$ref` in a synthesized schema instead of being copied inline.
* A schema expression's `stringify` operator types every property of its operand as text, keeping a property whose schema admits only strings, requiredness and closedness; an open object now carries the type of its undeclared properties through `pick`, `omit`, `merge` and `either`.
* A schema projection (`x-telo-schema-projection-from`) written inside a value type's schema-valued type argument — such as a stream's element, `x-telo-type: { name: Telo.Stream, of: { x-telo-schema-projection-from: "" } }` — is now resolved, so every item the stream yields is typed from the declaration's entries: `telo check` reports a consumer expecting a member the items lack, or a member of another type, as `CEL_TYPE_ARGUMENT_MISMATCH`, and the kernel binds the same projected contract (refusing an unresolvable one with `ERR_SCHEMA_PROJECTION_UNRESOLVED` where it was silently left open before).
* A schema-valued slot may be marked `x-telo-serializable: multipart/form-data`: its values are sent as a multipart body, one part per top-level property, so a top-level byte stream (`x-telo-type: { name: Telo.Stream, of: Telo.Bytes }`), or a top-level `array` whose `items` is one, is allowed as a part of its own, and every other live value — below the top, or a top-level stream of anything but bytes — is `SCHEMA_NOT_SERIALIZABLE`, the message saying to move it to the top or declare it as the data it carries. `SERIALIZABLE_ANNOTATION_INVALID` now refuses any value but `true` or `multipart/form-data`. `isMultipartFileMember` is the exported predicate for a top-level file member.
* A stored document handed to `ctx.prepareDeclaration` may declare inline what its kind only reads — a rule group its rules, at a reference slot whose every `use` is `dependency` or `schema`, at any depth — and is then judged with them as one unit, its own rules over them included, each finding at the pointer where it is written; the handle's `manifest` holds each one in place, prepared by its own kind and never created, and `expandValue` evaluates a field inside one. An inline declaration at a slot that dispatches is refused as `INVALID_REFERENCE`.
* A template body's bare forward may index a map by an enclosing loop's key or a list by its index — `self.labels[src.key]`, `self.titles[n.index]` — handing the entry that member, references included, checked as the entry's own field, and nothing where the consumer's map has no such key; a repeat's `in:` takes the same path and may continue past references (`self.api.ruler.sources`).
* A templated kind derives its observed state from its body with `observed:` beside `status:`: a `!cel`, or a map of leaves, over `self` and `resources.<entry>` (the body's own entries alone), re-evaluated each time an entry it reads reports, publishing nothing until every entry it reads has (every member of a family; a family whose loop yields nothing reads as an empty map at once), held until the instance starts (a provider template's until `init()` returns, an invocable template's until its first invocation), and checked against `status:` statically (`CEL_TYPE_ERROR`) and at run (`ERR_OBSERVED_STATE_INVALID`, failing the publication of the entry that set it off). A computed integer is published as the integer `status:` declares. An invocable template dispatches its `invoke:` entry, and the invocable branch of `provide:`, through the kernel's invoke path, so the entry is traced and may report from the call. A status read there of an entry the kind's dispatch never starts is `OBSERVED_STATE_NEVER_RUN`. Breaking: a templated kind declaring `status:`, its own or through `extends`, with no `observed:` is now refused (`OBSERVED_STATE_UNREPORTED`, `ERR_OBSERVED_STATE_UNREPORTED` when the definition registers), as is `observed:` with no `status:` along `extends` (`OBSERVED_STATE_UNDECLARED` / `ERR_OBSERVED_STATE_UNDECLARED`); `observed:` on a kind with a controller or no body is a schema violation.
* An `x-telo-ref` `outputTo` may name the part of the source's output it hands over with `from`, a JSON Pointer into that output (`from: /items`); `telo check` holds the value there to the target's member, refuses a pointer the output does not declare or may lack where the member is required, and refuses a `from` that is no JSON Pointer at the kind, as the kernel does at registration. A text's placeholder now takes a value typed as a union, `enum` or `const` of strings and numbers — in `x-telo-text-values`, `x-telo-text-values-from` and a throws code's `displayMessage` over its `data` — so `anyOf: [{ type: number }, { enum: [NaN, +Inf, -Inf] }]` fills one; a plural selection still selects over numbers only.
* Bind checks on a `Telo.ListenAddress` endpoint whose port reads a root `ports:` entry, directly or through a library input an import feeds from `ports.*`: `PORT_LOOPBACK_BIND` for a loopback address written on a `network` port, `PORT_LOCAL_BIND_EXPOSED` for a non-loopback address (written, a variable's `default:`, or the unset default `0.0.0.0`) on a `local` port; a value from the environment is never judged. The kernel refuses the same at load as `ERR_PORT_LOOPBACK_BIND` / `ERR_PORT_LOCAL_BIND_EXPOSED`. A port on a TLS endpoint carrying the clear protocol, or the reverse, is `CEL_TYPE_ARGUMENT_MISMATCH` at the port. An Application's imports may now read `ports` in their `variables:` / `secrets:`.
* Every capability role of the built-in vocabulary states when a resource of it reports observed state, as `observedState` (printed by `telo builtins`): `dispatch` for `Telo.Service`, `Telo.Runnable` and `Telo.Invocable`, `init` for `Telo.Provider`, `none` for `Telo.Mount`, `Telo.Sink`, `Telo.Type`, `Telo.Callable` and `Telo.Template`. An Invocable now reports observed state from `invoke()`: every resource starts before the kernel first dispatches it through the invoke path and completes when such a dispatch returns, so its status is readable after the call. `ERR_OBSERVED_STATE_BEFORE_START` and the three `ERR_OBSERVED_STATE_UNAVAILABLE` messages are reworded to say a resource is started or invoked (nothing has dispatched it yet / dispatched but not reported yet / returned from a run or an invocation without reporting), and a kind declaring no `status:` is refused with `ERR_OBSERVED_STATE_UNDECLARED` whenever it reports. Breaking: `status:` on a kind whose role is never dispatched — a `Telo.Mount`, `Telo.Sink`, `Telo.Type` or `Telo.Callable` kind, its own or inherited — is now refused as `OBSERVED_STATE_UNREPORTED` (`ERR_OBSERVED_STATE_UNREPORTED` when the definition registers, a dependency's included), and `CALLABLE_DEFINITION_INVALID` no longer reports a callable's `status:`, which this refusal reports in its place.
* outputTo fits a stream output into a member that takes a list or a stream by the stream branch's item, refuses a member the source always carries that the target's closed object does not name, and counts the member it fills as passed by the holder: a required member the inputs map leaves out is no CONTRACT_SLOT_INPUTS_UNSATISFIABLE, and writing it in the map is CONTRACT_INPUTS_MISMATCH. Schema comparison reads a node holding one inline allOf part beside its type as that part, and a synthesizing node at a reference slot read whole stands for the schema it computes.
* Resource and referrer rules are stopped by a deterministic evaluation cost budget (`RULE_COST_BUDGET`, 1,000,000 units per rule per subject loop) instead of 50 ms of wall-clock time, so one manifest gets the same `RESOURCE_RULE_INVALID` / `REFERRER_RULE_INVALID` verdict on every machine and under any load, and a single pathological expression is stopped as well as a long loop. Breaking: the exports `RULE_BUDGET_MS` and `RESOURCE_RULE_BUDGET_MS` are removed (read `RULE_COST_BUDGET`), and an over-budget rule finding no longer carries `elapsedMs`.
* Rule conditions, choices, template splice keys and the CEL functions they reach may call `plainSchema`: a catalog call is refused before boot only when no library Telo's dialect supplies everywhere holds it, and the refusal now names the function's library (`'sha256()' belongs to the 'hashing' library, which only the running host supplies`).
* `telo check` follows a call into a templated resource to the body entry its `invoke:` / `run:` / `provide:` names, so an execution-zone requirement inside a template body — a handler a library template's announcement reaches, an outbox enqueue on the wrong connection — is refused before the app runs instead of only at run, in an application holding a choice (`!if` / `!switch`) as in one holding none.
* telo check now judges a value a library's template body hands one of its own internal resources at the consumer that writes it: a forwarded outputTo misfit, a slot's kind and a rule reading through such a resource are refused before the app runs, never confused with a consumer resource of the same name. A dispatch reaching a re-exported instance and a handler naming the same instance through its owner are now seen as one call target.
* telo check reads the root Application's metrics: block (sinks constrained to Telo.MetricSink, so SINK_UNATTACHED covers an unlisted metric sink; views shaped by the new MetricAggregation fragment) and reports METRIC_VIEW_INVALID for a view naming no or several aggregations, explicit bucket boundaries that do not strictly increase, a rename beside a wildcard instrument selector, or an aggregation a runtime instrument it selects cannot take. metrics: on a Library is a schema violation. The built-in vocabulary gains Telo.MetricSink, Telo.LogMetricSink and the MetricAggregation fragment.
* telo check types a reference slot's x-telo-context binding that reads a field holding a named shape ($ref: "telo://<Alias>/<Shape>") from that shape, read in the scope of the module that wrote the field, and reports a reference naming no shape or no alias there (SCHEMA_TYPE_REF_UNRESOLVED, SCHEMA_TYPE_REF_UNKNOWN_ALIAS).
* telo check warns at a handler (a declaration a dispatch reaches as a co-referrer) whose target no dispatch in the application names, since it is never called; when a dispatch names another instance of it, the warning says the declaring library is imported more than once as isolated and should be declared lifecycle: shared. Reported for an application's own modules only, as CO_REFERRER_UNREACHED.
* `Telo.Target`, a built-in service naming what to start, in order, in the application's `targets:` grammar, so a library exports one target an application boots its whole stack with. An instance now starts at most once per run: a boot entry reaching one an earlier entry started continues without starting it again, and `telo check` warns `TARGET_DUPLICATE` at the second entry, naming the first (not where both pass through a target of a `lifecycle: shared` library). What a target on a boot path starts counts as started for `OBSERVED_STATE_NEVER_RUN`, across imports. The Rust kernel refuses the kind.
* `Telo.Url` holds any URL: its text follows the WHATWG URL Standard and is kept exactly as read — `string(url)` returns it — while its members are derived from it, now including `fragment` (unescaped) and a `query` that maps each key to the list of its values in the order read. A value type may declare `functions`, CEL methods every runtime registers from the entry alone, and `Telo.Url` declares `resolve(string)`, which resolves a link against the URL as a browser does and answers null when the reference names no URL. Breaking: an object-form query writes each value as a list (`query: { sslmode: [require] }`), `url.query.k` reads a list, a port may be `0`, a scheme's default port is no member, and a URL value's text is what was written rather than a canonical form. The SDK exports `readUrlText`, `writeUrlText`, `composeUrl`, `resolveUrl` and `isUrlValue`; `CelEnvironment.typeExpression` reads a type expression against an environment's registered types.
* The plain form a delegated site's bindings are typed by is the SDK's one definition: a uint brand now carries `format: uint64` and a bytes value the base64url pattern with `contentEncoding: base64url`.
* Two string formats for XML selectors, and an annotation that holds a selector to its namespace prefixes. `format: xpath` accepts an XPath 1.0 expression evaluated with the core function library and no variables, refusing a variable reference, an unknown or extension function and a call with the wrong number of arguments. `format: xslt-pattern` accepts an XSLT 1.0 pattern in its streamable profile — name-test paths joined by `/` and `//`, predicates reading only the element's attributes — and refuses another axis, a position, a child element, a function, a variable and arithmetic, each by name. `x-telo-namespaces-from: /<pointer>` on such a field names the map, from the resource root, whose keys are the prefixes the selector may write, so `telo check` reports a prefixed name whose prefix the map does not declare as `XPATH_PREFIX_UNDECLARED` at the selector, at any depth of a recursive field shape; `xml` needs no entry. A malformed or misplaced annotation is `SCHEMA_VIOLATION` at the kind.
* `x-telo-application-source` takes `status: { ports: <pointer> }`, naming the status field that reports the child application's resolved ports. `telo check` types that field from the child's own `ports:`: a closed object of exactly the child's port names, each a `Telo.TcpPort` / `Telo.UdpPort` carrying its `protocol`. A port is non-null where the child is certain to resolve it (supplied, given a `default:`, or required in every configuration). So a misspelled port is `CEL_UNKNOWN_FIELD`, and an unguarded read of a port that may be unresolved is `CEL_NULLABLE_ACCESS`. A member of `status` other than `ports`, or a pointer naming no status field, is `APPLICATION_SOURCE_ANNOTATION_INVALID`. An expression under the fed `ports:` map is now held to the brand and protocol of the child's port it feeds.
* x-telo-synthesized-schema lets a kind state, per node shape of a tree-shaped value, the JSON Schema its result has (from, schema, pick, omit, add, merge, either, cases); x-telo-value-schema-from, x-telo-context-ref-from and x-telo-context-from read what it computes, so a consumer of a query result is typed from the query tree. x-telo-property-name-of holds a string to the properties such a schema declares (PROPERTY_NAME_UNDECLARED); a malformed annotation is SYNTHESIZED_SCHEMA_INVALID / PROPERTY_NAME_OF_INVALID, a dependency's at the import reaching it. Resource and referrer rules take kinds: { <name>: [<Alias>.<Kind>] } and a condition asks satisfies(<bound declaration>, kinds.<name>), true when the declaration is of a listed kind or one extending it.
* Zone enlistment: a kind declaring `x-telo-zone-enlists` at its schema root — one self-relative pointer or an ordered list, starting at one of its reference properties, followed transitively — makes a zone keyed on its instance also keyed on every resource the pointers reach, so a module generic over a store keys its zone on the store and a statement on the store's connection still joins it. `x-telo-requires-zone` may name only `attributes` in place of a `zone`, met by any zone keyed on its target that declares them. Breaking for controllers: a zone entry carries `keys`, the ordered handles it is keyed on, in place of `key` (controller protocol generation `telo-11`). A malformed enlistment, or a requirement naming neither `zone` nor `attributes`, is `ZONE_ANNOTATION_INVALID` at check and refused at registration as `ERR_ZONE_ANNOTATION_INVALID`, a dependency's kind included.
### Fixed
* A CEL expression reading through a named shape that varies between configurations — a template body's `self`, a contract's `inputs`, a module input, a function's declared result — is judged once per class only where what it reads differs: a template body reading `self` through such a shape no longer fails `telo check` with an internal error, a finding read through a contract's shape carries the label of the class that refuses it, and a function whose signature names such a shape is checked without being withheld.
* A consumer may import a library under the library's own module name even when a templated kind's body declares an internal kind the library does not export; the body's kinds are read in the library that wrote them, not gated by the importer's alias.
* A duplicate name among the scope members, or a rule nothing exercises, inside a declaration written inline at a reference slot that only some classes of a varying named shape declare is now reported, held where that slot is. A duplicate scope-member name inside an inline declaration is now reported at the place it is written whenever the manifest has choices.
* A finding on a call to a module function that reaches nothing now records the place it quotes, so a host moving the finding moves the quoted place with it, and a duplicate name inside a scope of an inline declaration names the declaration as "the inline <Kind>" rather than the name an extraction generated.
* A kind whose schema references a named shape of a library its own library imports (`telo://<Alias>/<Type>`), varying under that library's inputs, is checked as that import binds them: `telo check` no longer stops with an internal error at the kind or a schema compile error at the consumer, a value misfitting the bound shape is reported at the consumer's value — labelled by the application's variable when the binding passes one of the importer's inputs through — an open binding is `BRANCH_UNDECIDABLE`, and the application importing that library a second time under another binding checks each kind against its own import's shape.
* A legacy `x-telo-context-nullable-when` with `equals: []` (nullable only where nothing is at `at`) is now migrated to `{ at, absent: true }` with no `matches`, instead of an empty `matches: { enum: [] }` the validator refused. Migration entries gain the `remove-key` patch verb and the `withEntry` match key, in both analyzers; `remove-entry` now also removes an entry of a flow mapping.
* A library imported under the name of the contract it implements (an engine aliased as the contract module) no longer overflows the stack: a kind a definition extends is read in the module that wrote it, never through the importer's aliases, and an extends cycle ends instead of recursing.
* A library kind whose schema references the library's own named shape, varying under the library's inputs, is checked as each import binds those inputs: `telo check` no longer reports a schema compile error for it, a value misfitting one binding's shape is reported under that binding's label, and two imports binding the library differently are each checked against their own shape.
* A library migration's `resolve:` binding reads a `!ref` the consuming module wrote even after another library's migration moved it into the node being rewritten, resolving it where the module wrote it. Such a reference to a declaration of the same module no longer fails with `MIGRATION_FAILED` as a declaration of another module instance; a reference to another module's declaration still does.
* A plain chain at a CEL slot is held to the slot by the declared node it reads, as a literal or a computed value is: `pathParams: { id: !cel "input.flag" }` over a `type: [string, integer, "null"]` slot, which passed `telo check`, is now `CEL_TYPE_ERROR`. Schema comparison reads a `type` list as the types it names, a value type with no plain JSON form (a byte stream) fits a slot of its own type and no slot whose plain form is JSON data, and a map member is held to every `patternProperties` entry its name matches. A binding that was always wrong now fails `telo check`.
* A `$ref` to a named shape nested inside a function's `returns.schema` or `params[].schema` is read as one reference site, not two, so a function whose nested shape varies between configurations is labelled instead of failing with an internal lost-anchor error.
* A reference is resolved where it was written, across modules: an execution zone's key pointer crossing `!ref <Alias>.<name>` now correlates on what that module names (a mismatched transaction is refused before the app runs, and two isolated imports of one library are two targets), and a template body forwarding a reference read off another module's declaration hands its entry the instance that module meant.
* A reference to a resource whose kind does not fit the slot names that kind's capability again — inherited along `extends` included — beside the slot's known implementations, so an invocable listed in `targets:` reads as `'Acme.Script' (capability 'Telo.Invocable') does not implement 'Telo.Runnable' (known implementations: …)`.
* A resource or referrer rule reading a member through a value written as an expression (`self.storage.engine` where `storage: !cel "self.storage"`) is now skipped as not known until creation, where before it read the expression's own fields and could report a violation no configuration makes — at a template body entry forwarding `self`, a rule failing at the definition for every consumer.
* A resource written inside a templated kind's body now reads the bindings its referring entry binds: a node typed from its referrers (x-telo-context-from-referrer), placed inline, nested or by !ref in another body entry, is typed from that entry's scope rather than refused as withheld, so a composite's body can hold a chart in a query node or a destination reading the row of the list that holds it. Where nothing in the body binds the root, the read is still refused, naming the entry that lacks it.
* A shape a library re-exports through `exports.resources` now resolves to the module that declares it: `!ref <Alias>.<Shape>` and `telo://<Alias>/<Shape>`, with or without a JSON Pointer and through any number of re-exporting hops, check and run as they do against the owner, where they failed because no shape of the re-exporter's name existed.
* A step's result for an alias-qualified invoke (invoke: !ref Alias.name) is now typed by the resource the import exports, never by a local resource of the same name.
* A template body entry's reference slot that a named shape varying between configurations declares is now checked: a `!ref` to a sibling or a module resource of the wrong kind is reported, labelled with the configurations it holds in, where before it went unreported; and a rule among a body's entries reading a field such a shape types no longer stops `telo check` with an internal error.
* A templated instance declared inside an imported library whose body reads past a reference — a repeat's `in:` (`self.api.ruler.sources`) or a choice — now reads the declaration the reference names in that library, and for one of its `resources:` inputs the declaration its importer supplied, so it is no longer refused as `REPEAT_COMPUTED` / `BRANCH_UNDECIDABLE` at the import by `telo check` and at boot. An input supplied from another library is left to the run.
* A workspace's `deploy:` control plane may be plain http on any `*.localhost` host, as `telo auth login` already accepts.
* In a templated kind's body, an inline declaration held by another inline declaration inside an emitted item — an option source inside a choice field a `!for-each` emits — is now extracted per element like the one holding it. Before, it reached its controller as a raw declaration and the resource failed at boot ("must be a `!ref` …"), though `telo check` passed.
* In a templated kind's body, an expression an emitted item holds at a delegated field (`x-telo-eval: { mode: delegated }`) now reads the bindings of the loops around it, as the documentation promised: `telo check` types `src.key`, `src.index` and `src.value.<member>` there, and at creation each read is written into the expression handed to the evaluator as that element's literal. Reading a binding whole, or a resource or reference its value holds, is `CEL_UNKNOWN_IDENTIFIER` / `ERR_CEL_UNKNOWN_IDENTIFIER`; before, every read of the binding was refused as an unknown identifier.
* `telo check` judges a resource's configuration with the defaults its creation fills, and a call's inputs with the defaults a named shape chosen per configuration fills, so a filled default that the schema beside it refuses is reported in the configurations whose run refuses it.
* `telo check` no longer grows exponentially in the depth of named shapes that vary between configurations and reference each other: a resource's own check, a call's contract and a template body entry each read only the shapes they name directly, and what lies beneath a reference is judged once per class of that shape, a finding there carrying the conditions under which it is reached.
* `telo check` no longer stops with an internal error ("the templateEntries reader reports an anchor … its region does not hold") on a template whose body entry holds an inline declaration, wherever the analysis has configurations. A choice in a template body testing `has(self.<field>)` reads a field the instance leaves out as absent, so an `!if` at a body entry's reference slot takes its `else` for such an instance at `telo check` and at boot.
* telo check no longer stops with an internal error on a template whose body splices entries into a map, or forwards a value into a field, whose named shape varies between configurations: it reports each misfit with its own text, labelled with the configurations it holds in.
* telo check reports a finding inside a declaration drawn out of another at a slot a varying named shape declares, under the inner shape's class as well as the outer slot's: a nested inline declaration whose own slot only one class declares was read on one side only.

## 0.143.0 - 2026-12-05
### Added
* A module source's failure can carry the addresses that were asked when they are not the location's own host, and its sentence names them in order.
* `telo check` judges a template body entry with the value the kernel's `self` hands it: a value forwarded whole (`storage: !cel "self.storage"`) or a list whose items declare defaults reaches the entry with the defaults beneath it, at every position resource validation fills one (`then` / `else` as the schema's `if` decides included), through a `$ref`, an `allOf` member, a `base:` child, a nested templated kind and a `!for-each` element — one reached through a `base:` child where the mapping forwards it verbatim. Where the `if` reads a value the run evaluates when the resource is created, the entry is judged without deciding anything on what either branch fills. A resource rule reading such a member is judged on the default instead of being reported as `RESOURCE_RULE_INVALID`, so a manifest that checked clean may now report the `RESOURCE_RULE_VIOLATED` its run refuses. The one rule is exported as `schemaDefaults`, its `if` judgement as `schemaIfJudgement`.
* telo-workspace.yaml can state the telo version its applications deploy on (telo:, an exact version with per-application overrides) and where they deploy (deploy:, a control plane, a project and per-stage differences). Both are validated with positioned messages, offered by editor completion, and resolved by helpers for deploy commands.
* The need table also reports applicationSites, the declaration running each child application with the field holding its source, so a report can read each child by its own needs.
### Fixed
* A load refused for an imported library's need problem now keeps the place the library writes it (file, path and resource) on the failure's diagnostic, so the run points where `telo check` does.

## 0.142.0 - 2026-11-29
### Added
* A delegated field reads `variables` by name only, and each read is written into the expression as exactly the value its literal path reaches (`variables.config.limit` ships that member alone, `has(variables.x)` ships none); `variables` as a whole or with a computed first key is refused (`CEL_UNKNOWN_IDENTIFIER`), and an unspellable value (a `Telo.Url`) is refused only where a path reaches, ends above or goes beneath it, so the variables beside it stay readable. `telo check` and the kernel judge the same reads.
* A load-time choice (`!if` / `!switch`) and a resource or referrer rule condition now report a name nothing declares there as `CEL_UNKNOWN_IDENTIFIER`, and every engine verdict on them under its own code; a rule condition is judged at the kind even with no resource of it. A clock read inside an idempotent durable region is refused over every configuration of a manifest with choices too.
* A restrictions: entry can bound telo at `<unreleased`, the release the change ships in, to say its earlier versions stop reading there; it is legal only as an entry's whole telo range and `telo release apply` writes it as the planned surface. An entry with an explicit versions upper bound now covers the versions it admits and never the declaring document.
* A `time-zone` string format, and an Application-only `timeZone:` key, the application's default time zone. `format: time-zone` accepts an IANA tzdata 2026c zone name — `UTC`, or a name in Area/Location form such as `Europe/Warsaw` — matched in exact case, and refuses a fixed offset (`+02:00`), an abbreviation (`CET`, `GMT`) and another letter case, naming the right spelling for the last. `timeZone:` is a literal or a `!cel` expression over `variables`, checked like any other field; a literal that is no zone is refused by `telo check`, and `timeZone:` on a Library is refused.
* `clock` is a CEL root wherever a value is evaluated per call — route handlers, step bodies (an Application's inline boot targets included), guards, `retryAfter`, per-call fields — and in the fields a `with:` member is created with, typed `telo://manifest#/$defs/Clock` (`{ now }`, a timestamp). Where a value is decided at load (a startup field of a resource created at load, a choice, a rule, a function body) it is an unknown identifier, `clock.today` is an unknown field, and a clock read inside an idempotent durable region is `DURABLE_NONDETERMINISM`. Calls of the deprecated clock functions warn `DEPRECATED_FUNCTION` with a fix to `clock.now`.
* `CLOCK_ROOT`, the name of the clock root, is exported for a host binding it.
* Delegated fields: `x-telo-eval: { mode: delegated, environment: <Alias>.<Name> }` holds full CEL that whoever consumes the output evaluates, type-checked against the field's bindings, `variables` and what the `Telo.CelEnvironment` it names supplies (a new built-in document declaring versioned function `libraries` and `context` bindings, exported through `exports.resources`; `EVAL_ENVIRONMENT_INVALID`). Kernel state there is `CEL_UNKNOWN_IDENTIFIER`, and a module call or a function of a library the environment does not supply is `FUNCTION_CALL_UNBOUND`. New `x-telo-context-eval: delegated`, the `telo://manifest#/$defs/Locale` fragment, `PATH_OUTSIDE_ACCESSOR`, and exports reading and writing a delegated value. **Breaking:** an accessor field takes `!path`, and a `!cel` or `!interpolate` there is `ACCESSOR_NOT_PLAIN_CHAIN` (with a fix rewriting it); `x-telo-eval: accessor-template` is `SCHEMA_VIOLATION` (declare the field delegated), and `x-telo-match-for`, `MATCH_UNSATISFIABLE` and `MATCH_FOR_INVALID` are removed (write the condition as a delegated boolean).
* Exports for editors and other hosts that draw schemas without a registry: `declarableBuiltinKinds` (the built-in kinds a manifest may declare as resources), `isNeverInstantiated`, `resolvedPositions` and `isAtOrBeneathPath`; `SchemaLinker`, which links every named shape, pointer and kind-anchored `x-telo-schema-from` a schema reaches into one self-contained document and derives the sibling form of `x-telo-schema-from` from the values written; and `readSchemaFrom`, the one parse of that expression.
* `telo check` holds a literal string an expression produces to the `format` of the slot it lands in — the whole result, a list element, a map literal's member, a call's argument — with the reason schema validation gives for a written literal, so `!cel "['Europe/Warsw']"` at a `format: time-zone` list is refused as `[Europe/Warsw]` is.
* The Telo.Builtins archive has a browserEntries section listing the browser entries a release ships (specifier, abi, exports), starting with @telorun/cel at abi cel-1. It is derived from sdk/builtins/browser-entries, read by both analyzers, selectable through telo builtins, and read by the new builtinBrowserEntries export.
### Fixed
* A resource or referrer rule that fails to evaluate on data the declaration's own schema already refuses (a required field left out, on a condition the rule's own reads decide included, or a refused value the failing operation was handed) no longer reports RESOURCE_RULE_INVALID or REFERRER_RULE_INVALID: the schema finding is the report. A rule failing on data the schema admits is reported as before.

## 0.141.0 - 2026-11-27
### Added
* A kind's `x-telo-context-ref-from` takes a path that starts with data segments before its first reference slot (`onSubmit/write/answer`) or a list of paths read as ordered alternatives, the first that names something typing the binding. Where the path holds nothing, the binding keeps the JSON Schema keywords it declares instead of going open. Beside `x-telo-context-withheld`, now allowed with the keywords of the binding's own reading, the binding is typed where a path names something and refused, with its reason, wherever none does. A path the schema of the object holding the region cannot follow to its first slot, or one crossing no slot, is `CONTEXT_REF_FROM_INVALID` at the kind, and a malformed value is `SCHEMA_VIOLATION`.
* A library `variables:` or `secrets:` entry typed `Text` or `Message` (or a union of either with `TextRecord`) is a text parameter: the value an import supplies is the importer's text, judged in the importer's `lang:` and counted among the texts its application must translate; the entry's `default:` is judged in the library's `lang:`; any expression there but a forwarded text record is `TEXT_ARGUMENT_COMPUTED`; inside the library `variables.<name>` is typed `TextRecord`; and two imports of a shared library supplying one text from modules of different languages are `SHARED_LIBRARY_CONFLICT`. This breaks a library that read such an input as a plain text: `variables.<name>` is now a record, read as `variables.<name>.text`.
* A new Telo format, `path-template`, checks a path template where a field declares it: an app-relative path, or an `http`, `https` or `mailto` address, whose `{name}` variables are whole path segments, each named once, none in an absolute URL's authority, query or fragment. `telo check` and the kernel at creation refuse a value with the path-template reader's own reason and offset, as in `/path must be a path-template: '{id}' appears twice — each variable names one segment at offset 8 of "/x/{id}/{id}"`.
* A schema whose references come back to the node they left without descending into the value — a named shape with `anyOf: [{ $ref: <itself> }, …]`, two shapes naming each other through `oneOf`, a kind's `schema: { anyOf: [{ $ref: "#" }] }`, an Application's or library's `variables:` / `secrets:` entry with `anyOf: [{ $ref: "#" }]` — is refused where it is declared, as `SCHEMA_IN_PLACE_CYCLE` by `telo check` and `ERR_SCHEMA_IN_PLACE_CYCLE` by the kernel, and nothing is validated against it. `telo check` and `telo run` used to crash on such a schema with "Maximum call stack size exceeded".
* A '...' splice at an import's own top level — an imports: entry, a top-level Telo.Import or a scope member — is refused at load as REPEAT_OUTSIDE_TEMPLATE in the import's wording, since it may write the alias or source the loader reads first; nothing beneath it is judged.
* A Telo.Import declared as a scope member is followed by the loader wherever a choice writes it: beneath a holder a whole-document !if or !switch declares, in a scope array written as !if (with: !if …), and as a member a tag chooses at a scope-member position (a Telo.Import branch named by the tag's metadata, no longer BRANCH_CASE_INVALID there; at a document position it still is). A source that does not resolve, load or identify is refused at the member in every configuration, and the import's other findings — its host-path inputs, the need table's refusals at it, the import-anchored refusals of what it reaches — are reported only where it is present, labelled by the choice. A library need such an import leaves to the environment is required only where the import is (telo needs report: required when …).
* A value nesting deeper than 100 levels — every object and array one level, counted from the root of each value validated on its own — is reported as `SCHEMA_NESTING_EXCEEDED` where its mismatch would go, and nothing else for that value: a `variables:` / `secrets:` default, a value an import supplies, a resource, a reference slot value (in place of `INVALID_REFERENCE_FORM` / `INVALID_REFERENCE`), a step or call `inputs:` map, a template body entry, an inline declaration, a need parameters and the other validated positions. A document, or an import supplied block, counts each such value it holds as one leaf, so a deep value is reported once. The limit is `maxValueDepth` in `analyzer/validation-limits.json`, shared with the Rust half; where the engine itself runs out of stack first, the same code says validating the value nests past what the engine can follow. Before, `telo check` and the load stopped with an uncoded "Maximum call stack size exceeded", or a value branch that could not finish read as refusing the value. The validation results, the judge and `satisfiesValueBranch` now answer valid, invalid or could-not-finish (`SchemaValidationOutcome` with its `cause`, `ValueBranchOutcome`) — a break for a caller reading them as lists or booleans.
* A `variables:` or `secrets:` entry of a library or an application may be typed by a `$ref` to a recursive built-in fragment such as `Text`: each entry is a JSON Schema position of its own, so such a module checks and loads. A library entry that is not a JSON Schema (`type: strng`) is now refused as `SCHEMA_VIOLATION` at the entry.
* An import may hand its library a file that ships with the importing module: `!module-path`, `!include-text` and `!include-bytes` in an import's `variables:`, `secrets:` and a need supplied field by field — at an `imports:` entry, a `Telo.Import` document and a scoped import — are values, resolved against the importing module when the import starts, so a library receives the importer's path or text, never its own. `telo check` and the load refuse one naming nothing (`MODULE_PATH_NOT_FOUND` / `INCLUDE_FILE_NOT_FOUND`) and hold a `!module-path` to the library input's `entry` / `mediaType` (`HOST_PATH_ENTRY_MISMATCH` / `HOST_PATH_CONTENT_MISMATCH`) at the import; `telo publish` carries the file with the importer. `MODULE_PATH_OUTSIDE_RESOURCE` / `INCLUDE_OUTSIDE_RESOURCE` are no longer reported there (still on every other field of an import), a module document's `imports:` map is judged only at the import it desugars to, so nothing is reported twice, and `HOST_PATH_UNTYPED_SOURCE` judges a tag by the type it produces, so it is never reported for `!module-path` and still is for `!interpolate`.
* An import's inputs — `variables:`, `secrets:`, `resources:`, `needs:`, `runtime:` — may now be chosen with `!if` / `!switch` at an `imports:` entry, a top-level `Telo.Import` and a scoped import, and every check of them holds each finding where its option is taken: host-path inputs, literals against the library's entries, the library's own choices read through the binding, which needs are left to the environment, the need table's supplies, resource inputs and shared-library agreement. An import's alias, `kind`, `source` and `integrity` written behind `!if` / `!switch` / `!for-each` or a `...` splice is now refused by the loader before anything is expanded — at an `imports:` entry, a top-level `Telo.Import`, a `kind:` choosing `Telo.Import`, and a scope member — as `BRANCH_POSITION_INVALID` / `REPEAT_OUTSIDE_TEMPLATE` worded `Telo.Import/<alias>: '!<tag>' at '<field>' of the Telo.Import: …`, refused at load (a scope member's as `ERR_BRANCH_POSITION_INVALID` / `ERR_REPEAT_OUTSIDE_TEMPLATE`); before, a choice at an import's inputs was refused as `BRANCH_POSITION_INVALID`, and one at its source or integrity crashed the check or loaded the import unpinned. The `imports.<alias>.source` refusal changes its wording.
* An `x-telo-schema-from` slot reads its schema out of the source kind together with the fragments that kind hoisted, so a source field typed `$ref: telo://manifest#/$defs/JsonSchema7` is validated where it is transplanted, a pattern RE2 cannot read there is reported at the pattern as `DEPENDENT_SCHEMA_MISMATCH`, and a derived schema that does not compile is `SCHEMA_COMPILE_ERROR` at the slot, naming its source. Breaking: a slot whose derived schema does not compile was validated by nothing and passed; it is now refused by `telo check` and at load.
* Every reader of an import's inputs reads them option by option: a reference to an optional resource input an option leaves out, the data check of a resources: supply, a cycle through one option's input and a library's own import whose needs: holds a choice — decided through what the importer binds the library's input to — are each reported labelled with the options that hold them. telo needs report lists a need an option leaves unsupplied, required when that option is taken.
* Schema validation has one configuration factory: `createAjv(<configuration>)` builds one of seven named validator configurations (`analysis`, `analysis-verbose`, `analysis-defaults`, `primary`, `filling`, `locating`, `schema-validate`), each `strict: false` with the formats, every Telo keyword and RE2 as the pattern language; the validator half of `schema-compat.ts` moved to `schema-validation.ts`, and `analyzer/schema-validation-conformance/` records what each configuration answers. Breaking: a schema `pattern`, a `patternProperties` key and `format: regex` are RE2, and every pattern a schema holds is judged wherever it sits — an unreferenced `definitions` entry, `not`, `if` / `then` / `else` included; `.` matches a carriage return and `\s` is `[\t\n\f\r ]`; an instance value (bytes, an instant, a duration, a URL) is validated as an object holding no members, and `ajv` / `ajv-formats` are pinned exactly.
* `telo check` holds each import's literal `variables:` / `secrets:` to the named shape its library's entry names as that import's own choices decide it: two isolated imports of one library taking different options are each judged against their own variant, a shape declared behind a whole-document `!if` is judged too, and an entry the import supplies, or one declaring a `default:`, whose shape the taken option leaves undeclared is `SCHEMA_TYPE_REF_UNRESOLVED` at the import. A choice reading an input whose entry reaches a named shape another of the module's choices varies is `BRANCH_UNDECIDABLE`, naming the input and the shape. Both refuse manifests `telo check` used to pass.
* `telo check` reads a step's guard as known at the CEL sites it guards: `if:` holds over `then:` and fails over every `elseif:` and `else:`, an `elseif:`'s `if:` holds over its `then:`, `while:` over `do:`, a `switch:` over a string subject proves its case over each case and none of them over `default:`, a `try` step's `when:` holds over its `try:`, `catch:` and `finally:`, and an invoke step's `when:` over its own `inputs:`. So after `if: inputs.item != null`, a read of `inputs.item` in `then:` checks as not null. A proof survives only over `inputs` and `steps`; one over `variables`, `secrets`, `ports`, `module`, `self`, `error`, `request` or a kind's own binding does not carry across a step guard, so keep the guard in the same expression. A proof is also dropped where the value may differ at the site: a resource's reading, a step the guarded steps write again, a caught `error`, a loop binding. A computed value is now fitted to its slot by its type rather than its printed name: a union fits only where every member does, and a union slot's alternatives are read with the keys they share, so a union-typed value one of whose members the slot refuses is newly a type error.
* telo check types every CEL read from the declared JSON Schema of what it reads, to full depth: inputs, steps.<n>.result, request, self (in a template body and in a base: mapping, a declared integer an int and a declared number a double), variables and secrets (an Application entry written with $ref is typed from the shape it names) and a module call's result. inputs.order.total * 2 over a string total, self.a.x + 1 over a string and Self.price(1).m.amount + 1 are refused before the app runs. A member only some shapes of a union declare is refused naming '.?member' and, where a field tells the shapes apart, the test on it (r.?principal, has(r.principal), u.k == 'a' ? u.p : 0); a step's if / elseif / while / switch / try when narrows the steps it guards. A finding names the chain it read, its declared type and what the slot expects ('reads variables.flag, declared string, but the field expects boolean'). In an import's variables: and secrets:, resources and ports are not in scope (CEL_UNKNOWN_IDENTIFIER). A reference to a schema it cannot read yields one CEL_SCHEMA_UNJUDGED warning where the node is written. A !ref at a contract's inputType / outputType or a callable's params[].schema / returns.schema naming a kind other than a shape is REFERENCE_KIND_MISMATCH.
* The Rust analyzer gains a JSON Schema validator that answers as the Node analyzer and kernel validators do: draft-07 under each of Telo's seven validator configurations, with JSON Schema's formats and every Telo format (css-selector, language-tag, message-pattern, path-template and re2-pattern are now checked in Rust too), x-telo-type, RE2 schema patterns judged wherever the draft-07 meta-schema reads one, defaults filled and undeclared members removed as each configuration says, and each error recorded with the same keyword, paths, parameters and message, in the same order. It answers every row of the schema-validation conformance vectors.
* The Rust analyzer judges and words a schema finding as the Node analyzer does — the union judge deciding what a failed anyOf / oneOf reports and what a stand-in excuses, and the one phraser of a finding, which explains a refused format: regex value or patternProperties key as 'invalid RE2 pattern "<pattern>": <kind>' — and reports an Application or Library input's default: that its own declaration refuses as DEFAULT_INVALID, or under the value type's own code (URL_INVALID), and a port's default: null, word for word, so the Rust kernel refuses such a load as the Node kernel does.
* The Rust `telo check` reports `SCHEMA_IN_PLACE_CYCLE` for a `variables:` / `secrets:` entry, or a `Telo.Definition` / `Telo.Abstract` schema, whose own references come back to the node they left without descending into the value — the entry's own where written, an imported library's at the `imports:` entry reaching it — and validates nothing against it, so the Rust kernel refuses the load as the Node kernel does. Before, it reported `SCHEMA_NESTING_EXCEEDED` at each value validated against such a schema.
* The schema fragments `JsonSchema7` and `KindSchema` are Telo's meta-schema: they read `pattern` and every `patternProperties` key as `format: regex` wherever the draft-07 meta-schema places a schema, and every position the built-in documents read as a schema is typed by them — a kind's `schema:`, `status:`, `inputType:` and `outputType:` (on `Telo.Definition` and `Telo.Abstract`), a `throws.codes` entry's `data:`, a `Telo.JsonSchema`, and an Application's or Library's `variables:` / `secrets:` entries. A pattern RE2 refuses is `SCHEMA_VIOLATION` at the pattern (at the `patternProperties` object for a key), worded `invalid RE2 pattern "<pattern>": <kind>`, and the load is refused with it; a `format: regex` value is explained with the same sentence. A `catches:` entry naming `ERR_INPUT_INVALID` or `ERR_OUTPUT_INVALID` types `error.data` as their built-in entries declare it. Breaking: a refused pattern is no longer `SCHEMA_COMPILE_ERROR`; a value at those positions that is not JSON Schema is now `SCHEMA_VIOLATION`; and reading `error.data.issues` of those two codes in a `catches:` entry needs a null guard.
### Fixed
* A node read out of a larger schema — a `base:` field's parent property, a reference slot's value branch, an `x-telo-schema-from` source, a template body's `...` splice — now resolves `#` and `#/$defs/…` in the document it was read from, in the Node and the Rust analyzer. Before, such a reference was misread as naming the node itself, skipped, or reported at the consumer as `SCHEMA_COMPILE_ERROR`.
* A `#` reference in a need type's field, its `parameters`, or a `variables:` / `secrets:` entry of a module that names no node of that field or entry is refused by `telo check` as `SCHEMA_COMPILE_ERROR` at the reference — a library's at the importing `imports:` entry — where it used to check clean and fail at run with a bare validator message. A need type's field is the root its own `#/…` references are read from wherever it is validated, a fulfilment written in a manifest included.
* A schema comparison (a template body's forwarded field, `TEMPLATE_FORWARD_INCOMPATIBLE`; a contract replacing its abstract's, `CONTRACT_NOT_SUBSTITUTABLE`; a value forwarded to a slot) reads a node that declares no `type` by the types of its `const` / `enum` values, so `{ type: integer }` against `{ enum: [a, b] }` is a definite mismatch where it passed.
* A schema `$ref` naming a type its module does not declare, or an unknown alias, is reported at the `$ref`'s own line — one inside an inline contract shape where it is written — instead of at the top of the document; and a `!ref` in a named shape's `schema` naming a resource that is no named shape is refused as `REFERENCE_KIND_MISMATCH` by `telo check`, where it used to check clean and fail at run with a validator error.
* `telo check` and `telo run` no longer slow down quadratically with the number of resources a templated kind's `!for-each` emits, nor with the number of `!if` / `!switch` documents reading the same inputs: at a thousand of either they take less than half the time they did.
* `telo check` holds a value an import supplies to a library input whose entry types a member through a reference into its own `$defs` (`$ref: "#/$defs/A"`) to that entry, reporting a mistyped one at the import as `SCHEMA_VIOLATION`, where it used to pass it unjudged.
* telo check judges a Telo.Import declared in a scope (with:) as it judges an imports: entry: the expressions in its variables: and secrets: are type-checked against the importing module's configuration, its literals are held to the library's inputs, and a library host-path input fed a plain string or a relative path is refused at the member. A scoped import whose scope is written under !if no longer stops the check with an internal error, and a $ref naming no shape in an Application variable or a named shape of a module that writes a choice is reported as an unresolved reference instead of an internal error.
* telo check reports `REFERENCE_KIND_MISMATCH` at a reference slot inside a template body's `resources:` entry whose `!ref` names a sibling entry or a resource of the defining module of a kind the slot does not take, where the body is written; it used to be reported only at a consumer of the kind, and not at all with none.
* telo check reports `TEMPLATE_TARGET_MISMATCH` for a template's `inputs:` where the dispatched entry's kind derives its input contract from the entry (`x-telo-value-schema-from`, `x-telo-schema-projection-from`): the entry's references are read as the template creates it — a sibling entry first, then a declaration of the defining module, `<Alias>.<name>` through its imports. A refused value there used to pass the check and fail at the call.
* telo check types `self.<field>` in a pure step's `value:` inside a template body from the definition's schema, as the instance binds it: an `integer` field is an `int` and a `number` field a `double`, so `self.n * 10` over a `number` field is now a `CEL_TYPE_ERROR` instead of a failure when the step runs.
* The analyzer now decides nothing from a CEL type's printed name: a module call's argument and a value fitted to a slot are judged by the CEL type itself, so a union-typed argument is refused where any of its members does not fit, a member past the point where a long type's name is cut included, and a slot reached by a type deeper than its printed name is judged to the bottom; a choice's selector, a step result's recorded type, a value given to a text and the value-type hint read the type too, and a record handed to a text is described as a record rather than a map.

## 0.140.0 - 2026-11-24
### Added
* A kind can mark a binding of an `x-telo-context`, or a member beneath one, `x-telo-context-partial: true`: the node is then some members of the object type its typing annotation (`x-telo-context-from`, `x-telo-context-from-root`, `x-telo-context-from-referrer`, …) or its own `properties` give it, every member optional and nullable, so `telo check` still refuses an unknown member (`CEL_UNKNOWN_FIELD`) and an unguarded read beneath a member (`CEL_NULLABLE_ACCESS`). A type a referrer gives already partial is left as it is, and the mark may stand beside `x-telo-context-withheld`. Off a binding, on a node nothing types as an object, on one declaring another `type` or beside `x-telo-context-collection-from` it is `CONTEXT_PARTIAL_INVALID` at the kind; a value other than `true` is `SCHEMA_VIOLATION`.
* The `member` of `x-telo-value-schema-from` also takes an absolute JSON Pointer (`member: /key`), read from the declaration holding each type `from` reaches — the field as written, else the `default:` its kind declares there — so a value is held to the property of a record type that a field of that same declaration names. Each type reached through `*` is paired with its own declaration's member. `telo check` holds a literal there to the property (`SCHEMA_VIOLATION`), an accessor chain by its type (`CEL_TYPE_ERROR`), types a contract node by it, and refuses a pointer that names no string in the schema of the declaration's kind (`VALUE_SCHEMA_FROM_INVALID`). Every relative `member` reads as before.
* The Rust analyzer reads a module's requires: and restrictions: as the Node analyzer does — MODULE_REQUIRES_NEWER_RUNTIME, MODULE_REQUIRES_OLDER_RUNTIME, REQUIRES_INVALID and RESTRICTIONS_INVALID, word for word, an error on the entry's own modules and a warning on a dependency's — judged against the surface of the built-in vocabulary archive it now embeds (TELO_SURFACE_VERSION, TELO_RUNNING_SURFACE), and holds back every other analysis finding in the files of a module this telo is outside the range of. A module whose telo bound is met but which states a host.node bound, which it has no Node.js version to judge, gets no gate finding and has its other findings held back the same way.
* The Rust analyzer reports a module file claim naming nothing as the Node analyzer does — INCLUDE_FILE_NOT_FOUND and MODULE_PATH_NOT_FOUND, with the near-miss fix its directory offers, and MODULE_FILE_UNREADABLE for one its source could not answer for — for the entry and every library its path imports reach, a path a sources: entry stages counting as present. Its manifest source seam gains entry_at, read_head, locate and list_directory, and each claim that names something is stamped with foundEntry and foundHead as Node stamps it.
* The Rust analyzer reports the module documents' own blocks as the Node analyzer does, for the entry's own modules: a library's `env:` / `arg:` keys and non-string exported names, every `native:` entry rule (`NATIVE_*`), every `sources:` entry rule (`SOURCE_*`), and a file embed or module path written on a document nothing instantiates. They are read through whole twins of the native-entry, source-entry, library-candidate, browser-entry and module-file-claim readers, and the Rust kernel refuses a load carrying them.
### Fixed
* Regular expressions that could take polynomial or exponential time on crafted input now run in linear time with the same results.
### Security
* A manifest key written `__proto__` is kept as an ordinary data property when the analyzer fills accessor bindings, applies a library migration record, assigns a concrete manifest path, lifts shared fragment definitions and resolves contract value schemas, instead of being assigned through the prototype setter.
* Updated the url crate to 2.5.9, which fixes a stack overflow in Url::origin() on deeply nested blob: URLs (RUSTSEC-2026-0592).

## 0.139.0 - 2026-11-22
### Added
* A contract or signature that cannot stand in for an abstract ancestor's (`CONTRACT_NOT_SUBSTITUTABLE`) is judged per pair where it compares through a named shape: each failing pair of a named shape and what it is compared with is its own finding, naming the two sides (`comparing 'A' with 'B'`, and `compared as an alternative at '<pointer>'` where it is one alternative of a union), where its reasons used to be folded into the finding of the comparison reaching it; a union whose alternatives compare through named shapes reports `no alternative matches` naming those alternatives (`the alternative comparing 'A' with 'B' does not stand in`). A named shape that differs under an `!if` / `!switch` is judged per branch, each finding labelled by where it holds, and a recursive shape compared with itself is compatible.
* A diagnostic re-reported at the import reaching the library that writes its defect carries `data.writtenAt` — the resource, file and path where that library's own check reports it — in the Node and the Rust analyzer alike.
* A kind field may declare `x-telo-eval: accessor-template`: an accessor whose value may also be a map or a list of accessor values at any depth, each leaf a plain chain or a literal. The controller receives a structure holding a chain as `{ map: { <key>: <binding> } }` / `{ list: [<binding>…] }` of its entries' bindings and one holding none as `{ value }`; each leaf is checked as an accessor at its own path, and a value that is not a plain chain is refused by `telo check` and at creation. Beside `x-telo-value-schema-from` the structure is judged against the type it names, a chain that may hold nothing admitted at a required member.
* A kind whose `inputType` / `outputType` names a shape holding an `!if` / `!switch` has the shape's `x-telo-value-schema-from` locations judged per branch (`VALUE_SCHEMA_FROM_INVALID`), each finding labelled by where it holds, where the shape was read as written; an `outputTo` whose sibling slot or member is reached through such a shape is judged the same way (`X_TELO_REF_INVALID_OUTPUT_TO`), and one through a shape no configuration declares is left to `CONTRACT_TYPE_NOT_FOUND`.
* A loader stamp written by hand in a document's `metadata` (`metadata.module`, `metadata.source`, an import's resolved identity, `xTeloOrigin` and the rest) is refused as `METADATA_RESERVED_FIELD`: in the application's own files where it is written — on a top-level document, or on a nested declaration (inline at a reference slot or a step's `invoke:`, a `with:` member, a template body entry) in every branch of every choice — and for an imported library at its own line when it is reached by path, at the `imports:` entry first reaching it when it is published. A hand-written `metadata.module` used to file a definition under another module with nothing reported.
* A marker diagnostic for an unknown block that is a near-miss of a known one carries the block it is a near-miss of as `data.nearMiss`, so a reader need not match the message.
* A misplaced `x-telo-text-keys` inside a template definition's body is reported once, at the definition and labelled by the choice that reaches it; before, only an instance's expansion reported it, at the instance, and a definition no instance used reported nothing.
* A schema that cannot compile because of a named shape it references is reported once per failing reference — the document writing the reference and the shape it names — including a shape reached only under an `!if` / `!switch`, labelled by where it fails; a kind reaching two broken shapes now reports two findings, and a named shape whose own schema is invalid now fails the compile of every kind referencing it. A reference to a named shape (`telo://` `$ref`, `!ref`, a contract naming a type) is judged per choice too, so a kind naming a shape declared only under a choice reports `SCHEMA_TYPE_REF_UNRESOLVED` / `CONTRACT_TYPE_NOT_FOUND` where it is absent, whichever configuration is read first, and `SCHEMA_TYPE_REF_UNRESOLVED` quotes the `$ref` as written (`telo://Self/<Type>`); a shape that is declared but whose schema is invalid is no longer reported as unresolved.
* A template body's `!if` / `!switch` over a module input (`variables.<name>`, `secrets.<name>`) is a configuration of the application: `within` names it, an input read only in a branch it takes is required only there (`requiredWhen`, `telo needs report`, `telo describe`, `--help` and the refusal at start), and a consumer no longer reports it as `BRANCH_UNDECIDABLE`. `within` refuses a key naming a template definition's own choice.
* A template definition's own check judges the resource and referrer rules among its body's entries and reports what the body alone decides once, at the definition; an application no longer repeats it at each resource of the kind, and reads a dependency's template definition only when a kind it writes reaches it. A `!ref` to a body entry declared under a choice that leaves it out where the reference is says so, and `Siblings:` / `Available:` list the entries the body declares as written.
* A union whose branches give a property two eval meanings beneath a named shape (`EVAL_MODE_BRANCH_CONFLICT`) names the two references its branches compare there, quoted as written (`'schema.properties.content' compares 'telo://Self/B' with 'telo://Self/C', whose eval sites differ`), where it used to copy the place and the two modes out of the shapes; a conflict in the union's own content keeps its wording.
* A value fitting none of an `anyOf` / `oneOf`'s alternatives is judged alternative by alternative, by `telo check` and by every refusal a kernel phrases (a resource refused at creation, an invalid input or output, refused observed state, `ctx.validateSchema`): each alternative accepting the value's shape reports its own findings, a union of named shapes pinning a tag is read by its tag, and a `oneOf` several alternatives match reads `must match exactly one schema in oneOf`.
* An accessor field's binding names are read at the concrete path of each chain, so a chain inside a region that a recursive shape declares on a list is accepted at every depth by telo check and at start alike. A union whose branches give one property different x-telo-context regions is refused as two eval modes are (EVAL_MODE_BRANCH_CONFLICT, and ERR_EVAL_MODE_BRANCH_CONFLICT when the kind registers). A kind the imported module does not declare is now UNDEFINED_KIND (ERR_UNDEFINED_KIND at start) instead of KIND_NOT_EXPORTED, and names the reason of the library migration that removed it; KIND_NOT_EXPORTED stays for a kind the module declares and does not export.
* Both layer-index readers know the `sbom` role, a singleton holding a module artifact's bill of materials, and the analyzer writes and reads that record: the CycloneDX 1.6 shape, the `telo:layer` / `telo:incomplete` property grammar and its canonical bytes (RFC 8785 with ordered arrays), pinned by a shared conformance set.
* CEL message construction (Name{field: value}) is read by the tag engines, the analyzer and the editor: a construction in a manifest is type-checked like any expression, and its field values are walked for reads. CEL_UNKNOWN_TYPE, CEL_TYPE_NOT_CONSTRUCTIBLE and CEL_MISSING_FIELD are reported through the templating layer.
* Checking a manifest with `!if` / `!switch` choices reports each finding once, with the configurations it holds in (`(when variables.flag is true and self.mode is a)`), and a finding found only in a branch no configuration takes ends with `(in a branch no configuration takes)`.
* Findings are reported in source order — by file, then where each is written, then path, code and message — by `telo check`, `telo run`'s refusals, the editor and `ctx.runtime.check`, never by which check found them; the first failure of a referrer rule on a resource and the earlier of two declarations of one name are read in that order.
* Findings that were lost are reported: a `then:` requiring a field a choice decides, `DURABLE_CONTRACT_REQUIRED` in a manifest with choices or a template body, a referrer rule over a value a consumer forwards into a body entry, a wrong expression in a choice-free template body of a module that makes a choice elsewhere, the later of two whole-document choices declaring one name, and a scoped `Telo.Import` named like an import of its module where a choice writes it. A library need whose version only a body branch verifies is no longer reported as `NEED_CONSTRAINT_UNVERIFIED`.
* For module authors: `AnalysisOptions` gains `positions` (`collectFilePositions(graph)`), `ReferrerVerdict` carries `at` and `LoadedGraph.metadataDiagnostics` the stamp refusals; `ChoiceReading.configurations` is replaced by `firstConfiguration`, a `ConfigurationDiagnostic`'s `configurations` is a list of product blocks and `mergeConfigurationDiagnostics` no longer takes the configurations; `InputRequirements` no longer carries `configurations`; `withoutRefusedExpansionConsequences` is no longer exported, and `validateModuleArtifact` / `validateCallableDeclarations` are replaced by their halves (`validateControllerSelectorDocuments` / `validateModuleDocumentArtifact`, `validateCallableKindDocuments` / `validateCallableInstances`). `withoutCoveredDependencyFindings` is no longer exported (`analyzeLoadedGraph`'s `diagnostics` is the covered list), `Witness` is replaced by `World`, `StandInJudgment` by `SchemaJudgment`, and `judgeSchemaFindings` replaces `reduceSchemaErrors` and `withoutStandInFindings`.
* Inside a branch no configuration takes, every option of a nested `!if` / `!switch` is checked too. A `Telo.Definition`, `Telo.Abstract`, `Telo.NeedType` or `Telo.Import` written as a whole document's branch is refused at the branch as `BRANCH_CASE_INVALID` by `telo check` and `telo run`, and two whole-document choices sharing a name are each checked, where both used to stop with an internal error.
* Library migrations report one finding per outermost rewritten node and migration code, the unit telo migrate writes and counts, so a placement whose inline declaration is rewritten too is reported once. The consumer stage follows a JSON-Pointer reference into a named shape, so a node under such a reference whose items name the shape through a local # is migrated.
* One load refusal rule decides what a kernel refuses a load with: `loadRefusal` reads the loaded graph and the analysis and returns the first group that refuses — the import failures, the parse and coded loader findings, the version conflicts, the module-file claims, an entry that is a `Telo.Library`, a failed library migration, the metadata stamps, the need table's refusals, then the analysis's errors — as data a kernel raises, with `importFailureRefusal`, `migrationFailureRefusal` and `needRefusal` for the refusals raised outside a load. The Rust analyzer carries its twin, `load_refusal`, and the entry assembly its `telo check` and its kernel share.
* StaticAnalyzer.analyze() no longer rewrites the definition documents it is given: the kinds a definition's annotations name (x-telo-ref and its callsCoReferrers, x-telo-requires-zone, a referrer rule's referrer:, a resource rule's reachable.kind, x-telo-text-keys) are canonical on the copy AnalysisRegistry.registerDefinition registers. registerDefinition now takes the canonical extends and returns that copy, and registeredFormOf derives the same copy without registering it; a caller that read canonical kinds off a manifest it analysed reads them from the registry instead. rewriteCoReferrerKinds, rewriteRequiresZoneKind and rewriteReferrerRuleKinds are no longer exported. `rewriteRefSlotKinds` is replaced by `withRefSlotKinds`, which returns a copy instead of writing the node.
* telo check checks a sources: entry's vcs.url and vcs.revision against the vcs-url and vcs-revision formats, reporting a tag, a short commit id, a url without git+ or with a user name as SCHEMA_VIOLATION at that line. A module's bill of materials writes a component declared with vcs into its purl as the vcs_url qualifier, valued <url>@<revision>, every qualifier in canonical form, so two revisions of one version are two components; splitVcsQualifier reads it back.
* `telo check` judges `Telo.GeneratedSecretKey` and `Telo.GeneratedPassword` needs: a password whose character sets hold a character twice or whose minimums exceed its length is `NEED_PARAMETERS_INVALID`, and a literal key or password its need's parameters refuse — a field-by-field supply, or a fulfilment handed over whole — is `NEED_VALUE_INVALID`. A need forwarded whole, at an import or to a child application, must now state every parameter of the need it supplies with an equal value for every type but `Telo.DurableDirectory` (`NEED_FORWARD_INCOMPATIBLE`, naming both parameter sets) — a forward with differing parameters that passed before is now refused.
* Telo formats `package-url` (a Package URL naming no version and carrying no `vcs_url` qualifier — one carrying it is refused naming the purl without it, since the repository and commit are declared beside it as `vcs: { url, revision }`) and `cpe` (a CPE 2.3 formatted string), and `sources.<name>.purl` and `sources.<name>.contains` on a staged source: `purl` is required on a fetched source and optional beside `build`, and a malformed value or a missing `purl` is a schema violation.
* The loader reports what it refuses about a file as a coded diagnostic on that file, holding back the rest of the file as for a parse failure: a module's telo.yaml declaring no Telo.Application or Telo.Library is MODULE_DECLARATION_MISSING (an empty entry included, which telo check used to pass), one declaring several is MODULE_DECLARATION_DUPLICATE, and an include: entry is PARTIAL_KIND_FORBIDDEN, PARTIAL_GLOB_UNSUPPORTED or PARTIAL_NOT_FOUND where it used to stop the load with an uncoded error — a missing path listed beside a glob included, which used to be dropped silently. An import of a library declaring several module documents is INVALID_IMPORT_TARGET. An import whose source failed is IMPORT_UNRESOLVED in Telo's words for one of five kinds — nothing exists at the target's URL, it is not a module, it cannot be read, the host refused the request, or the host cannot be reached — carried as data.sourceFailure, never the operating system's or the transport's error text. Sources throw the new ManifestSourceFailure.
* The Rust analyzer judges every library an application imports by that library's own check, as the Node analyzer does: a library imported by path is reported at its own lines with every severity, a published one's errors as warnings at the `imports:` entry reaching it, and a refusal at an import that the library's own check reports as the same defect is reported once, at the library.
* The Rust analyzer walks the module graph as the Node analyzer does — inline imports desugared, authored module-level Telo.Import documents, include: partials with globs, version reconciliation — and reports each import's failure under Node's code (INVALID_IMPORT_SOURCE, IMPORT_UNRESOLVED with data.sourceFailure, INVALID_IMPORT_TARGET), MODULE_VERSION_CONFLICT and MODULE_VERSION_HOISTED, the MODULE_DECLARATION_* and PARTIAL_* refusals, and a library's UNTAGGED_INTERPOLATION at the import reaching it.
* The telo-workspace.yaml marker's known blocks gain audit: (ignore: entries of id, reason and expires, read by telo audit); audti: is a near-miss error, and workspaceSchema, readWorkspaceConfig and the editor's completion know the block.
* x-telo-context-from reads its path from the object holding the region and may cross reference sites, each segment after one continuing in the declaration it names, resolved in the module that wrote the reference. Where the path lands decides the reading: a value at a reference site is the type it names (its properties, required kept), any other value a property map, so a map with an entry named type or properties is read as names rather than as a JSON Schema. A crossing that cannot be resolved here, such as a library's resource input, leaves the binding open; a declaration with no such field leaves it closed and empty. Go-to-declaration on such a binding lands on the crossed declaration's field. An x-telo-value-schema-from finding names a pointer location as a path of the resource (input.model), in full from an inline declaration's place.
### Fixed
* A failed union is reported at the variant its tag selects. A branch whose own schema refuses the value's JSON type is no candidate, and a tag is a place every candidate constrains by const or enum in its own schema, so a constant under items or a nested union no longer hides the real defect behind `matches no alternative`. A required member a branch pins to a constant or an enum is a selector: a branch it refuses is the wrong shape and is listed among the alternatives (`one with 'address' equal to true`), not reported as a failure. The kernel's failure path now decides a union nested in a named shape it reaches, as `telo check` does.
* A malformed http(s) or oci import source — a URL the URL parser cannot read, an oci:// reference with no repository — is now refused as not a module reference (INVALID_IMPORT_SOURCE, ERR_INVALID_IMPORT_SOURCE at load) before anything is fetched, instead of being reported as unreachable or unresolved.
* A need named like another declaration of its module — a resource, a declaration a choice makes, an import alias, a kind, a resource input or the module's own name — is reported once, as `DUPLICATE_RESOURCE_NAME` at the need's `needs:` key, by `telo check` of the library and of every consumer, instead of at the colliding resource's `metadata.name` or twice.
* A need refusal that holds only in some configurations is now raised at load under the same code as an unconditional one (`ERR_DUPLICATE_RESOURCE`, `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`, `ERR_REF_UNRESOLVED`), where it was raised as `ERR_` plus its static code (`ERR_DUPLICATE_RESOURCE_NAME`, …). Every code the load refusal rule raises from a static code now goes through one mapping, exported as `runtimeCodeOf`.
* An application importing a library whose kind's `schema:` `$ref`s a named shape the library declares but does not export no longer gets `SCHEMA_COMPILE_ERROR: can't resolve reference` at its check and at start.
* `telo check` no longer reports `CONTRACT_INPUTS_AT_RUN_SITE` for a run whose input contract a `default:` completes at a field whose value type is held as an instance (`Telo.Url`, `Telo.Duration`, `Telo.Timestamp`): the default is read as the same literal written there, as the kernel binds it.
* `telo check` of a consumer reports an imported library's own findings exactly as `telo check` of that library does, its load findings included: a hand-written `metadata.module` stamp in a library reached by path is reported once, at the library's line, rather than at the import. A refusal at an import is now covered only by the library's finding of the same defect — its code where it is written — so an unrelated finding of the same code no longer hides it.
* telo check of an application importing a library that references an optional resource input inside one branch of its own choice reported that one defect twice, once at the import and once in the library, and now reports it once, in the library.
### Security
* Updated ajv to 8.20, which brings fast-uri releases that fix host confusion and SSRF (GHSA-v2hh-gcrm-f6hx, GHSA-f65p-4m7j-42xc).

## 0.138.0 - 2026-11-19
### Added
* A consumer's `telo check` applies the migrations of every library it imports: each node in a library's legacy spelling is rewritten in memory under any import alias and reported at its own line with the migration's severity and reason, chained migrations are applied in turn, and a node a migration cannot rewrite is left as written and reported as `MIGRATION_FAILED`, at the `imports:` entry when it sits in an imported library's file.
* A library migration rule reads other declarations through `resolve:` — inline at `at` or named by the `!ref` there, as migrated or, with `before: Self.<Type>`, as it was before the migration's hand-over rule of that type — so a node placing a declaration takes over the content the declaration's own rewrite drops. The hand-over commits only when every reference to the referent in its module instance is read by such a rule; otherwise the referent takes the type's later fallback rule and every placing node is left as written, and with no fallback the referent reports `MIGRATION_FAILED` naming the reference that kept it from firing. A library's kind-only `resources:` / `needs:` entry naming a removed kind is retyped to the kind its rules replace it with. `telo check` of a library refuses a `rewrite:` naming a type it does not declare and no rule gives a `kind:` (`MIGRATION_TYPE_UNKNOWN`), and the stage runs only over a migrated load.
* A manifest's definitions are registered once per analysed root, before its graph is flattened, and every configuration's analysis reads that one registration instead of registering again.
* A `Telo.Library` declares `migrations:`: rewrites of the legacy spellings of its own kinds and named shapes, keyed by the diagnostic code each reports with, each rule a `rewrite: Self.<Name>` recognized by a closed `match` (`type`, `required`, `const`, `enum`, `properties`, `items`, `<key>: false`) and changed by `remove`, `move`, `copy`, `set` and `resolve`. `telo check` of the library proves each `match` disjoint from the type's current schema (`MIGRATION_MATCH_OVERLAPS_SCHEMA`), refuses a `kind:` the library does not own or re-export (`MIGRATION_KIND_FOREIGN`), a `rewrite:` target it neither declares nor gives a `kind:` (`MIGRATION_TYPE_UNKNOWN`) and a binding that does not hold (`MIGRATION_BINDING_INVALID`), and refuses any tag in a migration and `migrations:` on an Application as `SCHEMA_VIOLATION`.
* planLibraryWriteBack renders a module's library migration record into byte splices of its own files — a node's span replaced in its own style, an unchanged entry or item kept byte for byte, dropped comments, anchors and aliases and hand-over groups with an unwritable member reported — and the stage's outcome exposes every hand-over that held as a group (handOvers).
* Released under the MIT license instead of the Sustainable Use License: the published artifact declares MIT and carries the MIT license text. Earlier releases keep the license they were published under.
* `StaticAnalyzer.analyzeRegistered` analyses a set whose declaration plane `registerDefinitions` already registered, and `registerLoadedGraph` registers a loaded graph's plane and flattens the graph over it; `analyze()` and `analyzeLoadedGraph` are built on the two.
* The Rust build reads a library's `migrations:` and, since it does not apply them, its `telo check` and kernel refuse the `imports:` entry first reaching such a library with `ERR_UNSUPPORTED_MANIFEST_FEATURE` wherever a node of a file reaching it could be a candidate of one of its rules, naming the library, the migration and the node; `telo check` reports it on stderr with `ok: false` and no diagnostic, and the kernel refuses before any resource is created. A consumer holding only current spelling checks and runs.
* `x-telo-context-withheld` is legal beside `x-telo-context-from-referrer` on a context binding or member: the node is typed where a referrer's scope holds the path, and every read of it is refused where a referrer's scope lacks the path — naming that referrer and the reason — or where nothing references the resource. `CONTEXT_WITHHELD_INVALID` no longer refuses the pair. An `x-telo-context` written at a kind's schema root is now in force at every CEL site of the resource: it names what each site may read, including at accessor fields, and marks no field as evaluated. A child extending the kind without `base:` inherits it, a root context of its own laid over the parent's by binding name; a `base:` child does not.
### Fixed
* Starting a resource whose contract reaches a large recursive shape, such as a page's UI node tree, no longer stalls the process for seconds on its first dispatch: finding the contract's span attributes and sensitive fields now skips every part of the schema that holds neither, where it used to walk each shared shape once per path to it.
* The text checks on the data schemas a resource holds now also reach a schema under a `patternProperties` map of its kind's schema, as the text sites already did: both are read from one walk of a value against its schema.

## 0.137.0 - 2026-11-15
### Added
* A binding of an `x-telo-context`, or a member beneath one, may be marked `x-telo-context-withheld: "<reason>"`: it is named at the site and holds no value there, so every expression reading it — a null test, `has()` and an accessor chain included — is refused, a binding as `CEL_UNKNOWN_IDENTIFIER` and a member as `CEL_UNKNOWN_FIELD`, with the reason. The mark travels through `x-telo-context-from-referrer` like any typing, and then the message names the referrer that withholds it (`'request' is not available here — the inline Ui.SplitView withholds it: …`); one kind stays fully typed where another referrer places it. A binding naming a `$defs` entry by `$ref` is read as that entry, so a reason shared by several regions is written once. The mark off a binding, or beside anything but `x-telo-context-eval`, `title` and `description`, is `CONTEXT_WITHHELD_INVALID`; a value that is no sentence is `SCHEMA_VIOLATION`.
* A dependency verdict: every imported library is judged as its own entry (the result of checking it alone), memoized by a digest of its closure. A library reached by file paths is reported at its own file, every severity; one reached through an oci or http(s) import or nested in an artifact, its errors as warnings at the importing entry, never changing the exit status. `analyzeLoadedGraph`, `analyzeDependencies`, `diagnosticIdentity` and `unionDiagnostics` are exported. Check-only: the kernel's load refuses what it always did. Stricter than before: a manifest that passed a check may now report its libraries' defects.
* A migration entry's `valuePattern` / `valueNotPattern` is now evaluated as RE2, by the same engine CEL's `matches` uses, instead of JavaScript's regular expressions — so the Node and Rust readers of `analyzer/migrations/` match a value alike. A pattern RE2 cannot parse is refused when the entry is read, in RE2's words. Where the two dialects differed, RE2's reading now holds: `.` matches a carriage return, so a value such as `Telo.X\ry` now fully matches `Telo\..*`.
* Every build of the telo line now reports its recorded version with `+unreleased` — the engine handshake, the kernel's `Kernel.Starting`, the CEL engine's module key, the built-in vocabulary archive and the running surface — and only the published package, built by its own `prepack`, reports exactly its version. The surface generation is the recorded version's `major.minor.patch`; no build reads a release plan any more.
* Resource rules gain `reachable: { kind, use, through }`, exclusive with `in:`: the rule iterates, as `this`, the declaration every reference of `kind` at a slot of use `use` names, reachable from the resource through slots and step `invoke:` targets whose use is in `through`. A reference a dependency wrote is reported at the slot of the entry's own modules where the walk entered it; a hop the walk cannot cross skips the rule, and a malformed `reachable:` is refused at the kind. In both rule families a bound declaration is now equal only to itself: `==`, `!=` and `in` compare which declaration it is, not what it holds, so a declaration holding an expression no longer skips a rule that only compares it.
* The Rust analyzer applies every entry under `analyzer/migrations/` at load, reporting the entry module's rewrites with the Node analyzer's deprecation diagnostics, and reports a `${{` left untagged in the entry module as `UNTAGGED_INTERPOLATION`.
* `@telorun/release` gains a Node-only `./node` entry and a `telo-release` bin: the whole `release` command tree (`add --unit`, `status`, `order`, `check`, `apply [--candidate[=<id>]]`, `verify [--write]`, `tag`, `adopt changesets`) over the `npm`, `cargo`, `docker` and `helm` ecosystems, each layer digested as a file set — the package manager's `pack` output (npm, pnpm, yarn classic and berry, bun; a packed `workspace:` / `catalog:` range is refused), `cargo package --list`, a Docker build context less its ignore file with the Dockerfile and ignore file always in it, and the chart `helm package` builds — plus a declared `payload:` (patterns or a `{ command }`), `metafile:` inline edges, and read-back from the npm registry, crates.io and an OCI chart registry. An ecosystem's settings are written at an anchor (`ecosystem: { docker: { ".": { context: ., name: web } } }`) or for every anchor under the new `release.ecosystems` block (`telo` and `helm` take `registry`, `docker` takes `registry`, `name` and `context`); a setting written flat on an entry, `release.registry` and `release.modules` are refused naming where each went, and an anchor that publishes with no registry is `NO_DESTINATION_KNOWN`. `order` emits one row per unit and package (`{ key, ecosystem, path, version, destination, group, imports }`), `status` / `check` / `apply` report their plan under `units`, `tag` tags `<unit>@<version>` for what the last committed apply moved, and `apply` writes each unit's `CHANGELOG.md` at its directory. `telo release` is that tree with the `telo` ecosystem registered, its `floor`, `stage` and `imports` subcommands and `requires:` checks kept, and `apply` rewriting `requires: telo: ">=unreleased"` to the surface the telo line is planned at; `telo release add --module` is now `--unit`.
* The release planner is its own MIT package, `@telorun/release`, with a browser-safe entry holding the whole release model: release units listed in `telo-workspace.yaml` under `release.units` (string-or-object entries, `!` excludes, last match wins), each shipping through the ecosystems it lists — a name, an order-free set, or a map of ecosystem to the anchor directories inside the unit holding that ecosystem's package — with `version`, `payload`, `metafile`, `versionFiles`, `ignore` and `maxBump` per entry, and `groups` and `maxBump` beside them. It ships the `npm`, `cargo`, `docker` and `helm` ecosystems' recognition and version files, resolves each unit's version from a declared `version:` or the one anchor that keeps one (`WORKSPACE_UNIT_VERSION_UNRESOLVED` otherwise), refuses an ecosystem no adapter serves (`WORKSPACE_ECOSYSTEM_UNAVAILABLE`), an anchor that is no literal directory in the unit or holds no package (`WORKSPACE_ANCHOR_INVALID`), one package claimed by two units (`WORKSPACE_ANCHOR_CLAIMED`), a unit left with no layer (`WORKSPACE_UNIT_PAYLOAD_EMPTY`) and a key none of an entry's ecosystems reads (`WORKSPACE_UNKNOWN_KEY`). The planner bumps a unit when its layers' digests move from the ledger, at the level its fragments, import edges, inline edges and the version locations of other units inside its payload give it; a group releases every member at one version, a level above `maxBump` is refused (`MAX_BUMP_EXCEEDED`, replacing the fixed rejection of `Changed` / `Removed`), locations that disagree are `UNIT_VERSION_MISMATCH`, and a candidate plan versions units `<final>-<id>.<k>` beside an untouched final entry. The ledger nests layers by ecosystem and anchor (`telo: { ".": … }`, `npm: { nodejs: … }`, `payload:`) and still reads the module ledger shape; fragments name `units:` and still read `modules:`; a changelog started under another heading becomes `# Changelog`. `release.modules` and `release.registry` are refused naming `release.units`: a module is now an entry listing `ecosystem: telo` with its `registry:`, an image module one listing `[telo, docker]`, and a module's npm and Cargo packages are found from its controller locators and `sources:` crates rather than fixed `nodejs/` and `rust/` subpaths.
* A YAML parse error is now reported in Telo's words rather than the `yaml` package's: one closed set of kinds — a key written twice, an alias naming no anchor before it in its document, aliases expanding past the bound of 100, a quote never closed, a flow collection never closed, a tab as indentation, a plain value holding `: `, a line indented to match nothing beside it, an escape YAML does not define, a plain value starting with `@` or `` ` `` — each with one sentence, and every other error as `This is not valid YAML; check the indentation, quoting and brackets at this position.`, still under `MANIFEST_PARSE_FAILED` with the parser's range. The `Hint:` the colon case carried is now that kind's sentence. The Rust loader reads YAML through a twin of the `yaml` package's lexer, parser and composer, so it reports every one of these errors — several in one document, and those in later documents — in the same words at the same ranges, pinned by `templating/tag-conformance/loader-positions.json`.

An alias naming no anchor, and aliases expanding past the bound, are now `MANIFEST_PARSE_FAILED` diagnostics on their document — the unresolved alias located at the alias — where the load used to throw the `yaml` package's `ReferenceError` out of the whole parse.

A span of a file with no `---` marker, no value and no error — what a leading `...` opens, comments before it included — is no longer read as an empty first document: the document after it is document 0, in its diagnostics, its positions and the loaded file's manifests.

`@telorun/analyzer`, `@telorun/templating` and `@telorun/kernel` depend on `yaml` at exactly 2.8.3, the version the Rust reader twins, so the two loaders cannot drift apart through a `yaml` update.
### Fixed
* A kind that extends another is now read through one answer for everything derived along `extends` — its merged schema, observed-state block, throws, declared display messages, published fields, capability and rules — instead of values written over the declaration at registration, so a declaration always means what its author wrote and the kernel, the analyzer and the editor features cannot disagree about a derived value. A schema projection (`x-telo-schema-projection` or `-from`) is now inherited along merge-form `extends`: the nearest declarer wins, either form replaces what would be inherited, and a `base:` child, whose schema is its own, keeps declaring its own.
* A `$ref: "telo://Self/<Type>"` (or `telo://<Alias>/<Type>`) in a kind's schema names the shape of the module that wrote it when a kind of another module inherits it in merge form: it was read in the inheriting kind's module, so the reference slots behind it were unknown, rules over them were skipped and inherited `x-telo-ref` sites were missed.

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

- @telorun/templating@0.136.0
- @telorun/cel@0.136.0

## 0.135.0

### Minor Changes

- 07c52fa: `Telo.Value` is a built-in kind: an invocable that returns a value shaped from its inputs and optional named bindings, checked against its `inputType` and `outputType`, with no import. It answers exactly as `Run.Value` does, listed by `telo builtins`. The Rust kernel refuses it as it does the other CEL-evaluating built-ins.
- 2189641: A module read from a plain `http(s)://` URL now has its files: a file claimed with `!module-path`, `!include-text` or `!include-bytes` (and `ctx.resolveModuleFile`) is fetched from beside the module's `telo.yaml` on first use and kept beside its cached manifest, or in a scratch directory private to the user when it has none (a pinned import reuses it, an unpinned one fetches it again each run), so `telo https://…/examples/chat/telo.yaml` runs an app that embeds a file instead of failing with `ERR_MODULE_FILES_UNAVAILABLE`. A claim names a file, never a directory, and the fetched file is not verified beyond the manifest's own pin. `telo check` now reports a claimed file the origin does not serve (`INCLUDE_FILE_NOT_FOUND` / `MODULE_PATH_NOT_FOUND`), in the entry and in any module imported by URL, as it does for a local module, and `MODULE_FILE_UNREADABLE` — located at the claim — for one the origin could not answer for.

### Patch Changes

- 8e04ab6: A resource or referrer rule that iterates a map or tests membership with `in` reads only the map's keys, so it is judged on a resource whose map values are `!cel` instead of being reported as `RESOURCE_RULE_SKIPPED`; over a list the elements are still read.
- Updated dependencies [d036bfa]
- Updated dependencies [8e04ab6]
- Updated dependencies [d036bfa]
  - @telorun/cel@0.135.0
  - @telorun/templating@0.135.0

## 0.134.0

### Minor Changes

- 292c41f: Inside a release workspace, `telo publish` and `telo release` write a relative import of another workspace module as that module's assigned destination (`oci://ghcr.io/telorun/sql@<version>#<pin>` from a blueprint's `../../modules/sql`), so modules at different depths and registry bases import each other relatively; `telo publish` refuses a destination the workspace does not assign (`destination_mismatch`) and a sibling the registry serves with other bytes than its pin (`import_pin_mismatch`), and `telo release` refuses a relative import of a manifest the workspace does not release (`IMPORT_TARGET_NOT_RELEASED`), replacing `IMPORT_DESTINATION_CONFLICT` and the analyzer's `checkImportDestinations` export.
- 04094d3: `telo check` warns when a step inside a `replayed` region targets a kind with no declared `outputType` (`DURABLE_CONTRACT_REQUIRED`; a step in an `idempotent` region and a target whose result is typed from its own `outputs:` are exempt). The SDK's step engine can resume a durable body from a baseline: `DurableRunHandle` gains an optional `baseline(capture, completed)` and `executeSteps` an optional `durableBody` argument, so a run's journal can be compacted at a step boundary of the workflow's own steps.
- e74098b: `telo release status`, `check` and `apply` take `--carried-by <ref>`: a pending fragment of the same path and content at that ref's merge base with `HEAD`, or written on it since, is dropped from the plan, so a fragment a release branch already carries plans nothing a second time. Without the option nothing is dropped. The changed-files reading of `telo release check` is now the plain `base...HEAD` diff: files of commits contained in a `v*`, `modules-*` or `packages-*` tag are no longer left out.

### Patch Changes

- @telorun/templating@0.134.0
- @telorun/cel@0.134.0

## 0.133.0

### Minor Changes

- 0c63ff5: An application can open its own page. The built-in `Telo.OpenUrl` takes an `http` or `https` URL, logs `telo.url.open_requested` with `url.full` on every call and hands the URL to the host, returning `null` at once; no outcome of opening a page is an error. `telo run` at a terminal opens it in the browser (`BROWSER` first, else the system opener, the URL passed as one argument), at most once per address in a session, so a `--watch` reload opens no new tab; `--no-input`, runner sessions and every other host only log it. The terminal opener now reports a failed launch on stderr, for the inspector's `--open` too. A literal URL of another scheme, or one holding a user or password, is refused by `telo check` and a computed one when the call runs, so credentials never reach the log; `telo check` no longer refuses every computed value at a URL slot that forbids a member; the Rust kernel refuses the kind with `ERR_UNSUPPORTED_MANIFEST_FEATURE`. A read of observed state before its resource has started is again reported as `ERR_OBSERVED_STATE_UNAVAILABLE` naming the expression, rather than as a bare missing-key failure. A templated kind's `run:` entry is now started through the kernel's run path, as its `targets:` are, so it may report observed state.
- 0d833e3: A child application — one started by a resource whose kind declares `x-telo-application-source`, such as `App.Instance` — is now packaged with its parent: `telo package` carries its manifest, files, import closure and built local modules, runs the portability check over them, lists them in `telo package inspect`, and the packaged app starts the child offline from the payload's sealed cache. Under a parent with `TELO_HOST_STATE_DIR` the child receives its own state directory, `<state dir>/apps/<module path and name>` (`apps/web`, `apps/Admin.web`), as its `TELO_HOST_STATE_DIR` instead of losing it, and the orphan rule covers `apps/` as it covers `needs/`: a renamed instance leaves its directory behind, which is `ERR_NEED_ORPHANED` when the load would create a fresh one and `NEED_ORPHANED` otherwise. A child never asks for a missing input; the refusal at its start now names the instance and the two repairs, supplying it under the instance or declaring it on the root, which asks.
- 0d833e3: New kernel-declared need type `Telo.DesktopHost`, the desktop shell an application runs inside. Its fields are the shell's control channel, `endpoint` (a `unix:` or `npipe:` URL) and a sensitive `token`; its parameters are `identifier`, `productName`, an `icon` PNG written `!module-path`, `port` (a `tcp` key of `ports:`), `showInDock` and `callbackPaths`. It is `supply: root` and `unique: true`, read from `TELO_NEED_<NEED>__ENDPOINT` / `__TOKEN` like any root need, and listed by `telo needs report`. A `port` that is not a `tcp` key, a `callbackPaths` entry that is not a literal path starting with `/`, and parameters on a library's need are `NEED_PARAMETERS_INVALID`. `telo run` does not yet act as the host.
- 228d94f: A `${{ … }}` hole ends a quoted literal exactly where the language ends it: the hole reader no longer has a literal rule of its own and asks the engine, which exports `quotedLiteralEnd(source, quoteAt)` beside its lexer, held to the lexer by an agreement test over every short string. So `${{ r'\'' }}`, `${{ br'\'' }}` and a member name between backticks holding braces (``${{ m.`it's}}` }}``) now read, `${{ r'\' }}` (a raw backslash takes its closing quote) never closes, `rb` and any other word before a quote mean a plain literal (a comment is still not read: a quote after `//` opens a literal). The untagged-interpolation migration reads holes the same way, so one scalar of each kind changes between rewritten and left. A raw carriage return now ends a single-line string, bytes literal or quoted member name, unterminated, as a line feed does (a triple-quoted literal still holds it), and the CEL writer refuses a member name holding one. `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE` names the value in CEL's terms — `null`, `a list`, `a map`, `a value of type <type()'s name>` (`optional_type` for an optional, `type` for a type value) or `a value outside the CEL value domain` — where an optional and a type were both `a value of type Object`.
- 0d833e3: A `Telo.HostPath` slot may say what media type its file holds: `x-telo-type: { name: Telo.HostPath, entry: file, mediaType: image/png }`. The vocabulary is data in the value-type entry — `image/png`, `image/jpeg`, `image/gif`, `image/webp` and `application/pdf`, each with the signatures of the file's leading bytes — and a media type with none is `X_TELO_TYPE_ARGUMENT_INVALID`. `telo check` reads the head of a `!module-path` file through its manifest source (the optional `ManifestSource.readHead`, which the Node kernel's file source implements) and refuses one of another type, or a directory, as `HOST_PATH_CONTENT_MISMATCH` at a resource field and at a need parameter, naming the path, the type found (or that none known matched) and the one declared; a variable declared with another `mediaType` read into the field or passed to a library input declaring another is refused the same way, and at a call's `inputs:` as `CEL_TYPE_ARGUMENT_MISMATCH`. Both kernels refuse the same at creation, after the entry check, as `ERR_HOST_PATH_CONTENT_MISMATCH`, and the Node kernel an Application variable at load. An absent path is never refused, and the file's size is not judged.
- 93ef2a4: A module's `requires.telo` is now a measured floor and a published version can be restricted after the fact. `requires.telo` is floor-only (`>=<version>` or `>=unreleased`); an upper bound in a module's own source is refused. A new `restrictions:` list on a library or application states what measurement cannot see (a ceiling found after publish, a runtime feature, a Node bound), each entry with a reason, and a later version's entries hold earlier versions back: running above a ceiling is the new `MODULE_REQUIRES_OLDER_RUNTIME`, a malformed entry is `RESTRICTIONS_INVALID` in `telo check` and at load. The load gate now applies to imported libraries too. `telo release floor` measures each workspace module's floor by running published CLIs, `telo release check` verifies it (`REQUIRES_FLOOR_TOO_LOW` / `REQUIRES_FLOOR_TOO_HIGH`), `telo publish` refuses `>=unreleased` and a `requires.telo` upper bound, and `telo upgrade`, the editor's upgrade lenses and Studio's version picker name the restriction that holds a version back.
- 0d833e3: A `Telo.NeedType` may declare `unique: true`: a module declares at most one need of the type, and a second is `NEED_DUPLICATE` at `telo check` and `ERR_NEED_DUPLICATE` at load, naming both needs. A need's `parameters:` accept `!module-path` at a parameter the type declares a `Telo.HostPath`: it is a module file claim like one on a resource — `telo publish` / `telo package` carry the file, a path naming nothing is `MODULE_PATH_NOT_FOUND` and one naming the other kind of entry than the parameter's `entry` is `HOST_PATH_ENTRY_MISMATCH` (`ERR_HOST_PATH_ENTRY_MISMATCH` at load) — resolved at load against the module declaring the need, so `ctx.resolveNeed` hands over the absolute path, and printed module-root-relative (`"./logo.png"`) by `telo needs report`. Every other tag in `parameters:` (`!cel`, `!interpolate`, `!include-text`, `!ref`), and a `!module-path` at a parameter that is not a host path, is `NEED_PARAMETERS_INVALID`, where an expression used to be judged as the placeholder object it loads as; a `!module-path` there is no longer `MODULE_PATH_OUTSIDE_RESOURCE`.

### Patch Changes

- 0df6d94: A read of an imported instance's observed state (`resources.<Alias>.<name>.status.<field>`) is no longer refused as `OBSERVED_STATE_NEVER_RUN` when `targets:` starts that instance with `!ref <Alias>.<name>`; the diagnostic's suggested repair now names the instance alias-qualified.
- Updated dependencies [228d94f]
  - @telorun/cel@0.133.0
  - @telorun/templating@0.133.0

## 0.133.0-rc.0

### Minor Changes

- 0c63ff5: An application can open its own page. The built-in `Telo.OpenUrl` takes an `http` or `https` URL, logs `telo.url.open_requested` with `url.full` on every call and hands the URL to the host, returning `null` at once; no outcome of opening a page is an error. `telo run` at a terminal opens it in the browser (`BROWSER` first, else the system opener, the URL passed as one argument), at most once per address in a session, so a `--watch` reload opens no new tab; `--no-input`, runner sessions and every other host only log it. The terminal opener now reports a failed launch on stderr, for the inspector's `--open` too. A literal URL of another scheme, or one holding a user or password, is refused by `telo check` and a computed one when the call runs, so credentials never reach the log; `telo check` no longer refuses every computed value at a URL slot that forbids a member; the Rust kernel refuses the kind with `ERR_UNSUPPORTED_MANIFEST_FEATURE`. A read of observed state before its resource has started is again reported as `ERR_OBSERVED_STATE_UNAVAILABLE` naming the expression, rather than as a bare missing-key failure. A templated kind's `run:` entry is now started through the kernel's run path, as its `targets:` are, so it may report observed state.
- 0d833e3: A child application — one started by a resource whose kind declares `x-telo-application-source`, such as `App.Instance` — is now packaged with its parent: `telo package` carries its manifest, files, import closure and built local modules, runs the portability check over them, lists them in `telo package inspect`, and the packaged app starts the child offline from the payload's sealed cache. Under a parent with `TELO_HOST_STATE_DIR` the child receives its own state directory, `<state dir>/apps/<module path and name>` (`apps/web`, `apps/Admin.web`), as its `TELO_HOST_STATE_DIR` instead of losing it, and the orphan rule covers `apps/` as it covers `needs/`: a renamed instance leaves its directory behind, which is `ERR_NEED_ORPHANED` when the load would create a fresh one and `NEED_ORPHANED` otherwise. A child never asks for a missing input; the refusal at its start now names the instance and the two repairs, supplying it under the instance or declaring it on the root, which asks.
- 0d833e3: New kernel-declared need type `Telo.DesktopHost`, the desktop shell an application runs inside. Its fields are the shell's control channel, `endpoint` (a `unix:` or `npipe:` URL) and a sensitive `token`; its parameters are `identifier`, `productName`, an `icon` PNG written `!module-path`, `port` (a `tcp` key of `ports:`), `showInDock` and `callbackPaths`. It is `supply: root` and `unique: true`, read from `TELO_NEED_<NEED>__ENDPOINT` / `__TOKEN` like any root need, and listed by `telo needs report`. A `port` that is not a `tcp` key, a `callbackPaths` entry that is not a literal path starting with `/`, and parameters on a library's need are `NEED_PARAMETERS_INVALID`. `telo run` does not yet act as the host.
- 228d94f: A `${{ … }}` hole ends a quoted literal exactly where the language ends it: the hole reader no longer has a literal rule of its own and asks the engine, which exports `quotedLiteralEnd(source, quoteAt)` beside its lexer, held to the lexer by an agreement test over every short string. So `${{ r'\'' }}`, `${{ br'\'' }}` and a member name between backticks holding braces (``${{ m.`it's}}` }}``) now read, `${{ r'\' }}` (a raw backslash takes its closing quote) never closes, `rb` and any other word before a quote mean a plain literal (a comment is still not read: a quote after `//` opens a literal). The untagged-interpolation migration reads holes the same way, so one scalar of each kind changes between rewritten and left. A raw carriage return now ends a single-line string, bytes literal or quoted member name, unterminated, as a line feed does (a triple-quoted literal still holds it), and the CEL writer refuses a member name holding one. `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE` names the value in CEL's terms — `null`, `a list`, `a map`, `a value of type <type()'s name>` (`optional_type` for an optional, `type` for a type value) or `a value outside the CEL value domain` — where an optional and a type were both `a value of type Object`.
- 0d833e3: A `Telo.HostPath` slot may say what media type its file holds: `x-telo-type: { name: Telo.HostPath, entry: file, mediaType: image/png }`. The vocabulary is data in the value-type entry — `image/png`, `image/jpeg`, `image/gif`, `image/webp` and `application/pdf`, each with the signatures of the file's leading bytes — and a media type with none is `X_TELO_TYPE_ARGUMENT_INVALID`. `telo check` reads the head of a `!module-path` file through its manifest source (the optional `ManifestSource.readHead`, which the Node kernel's file source implements) and refuses one of another type, or a directory, as `HOST_PATH_CONTENT_MISMATCH` at a resource field and at a need parameter, naming the path, the type found (or that none known matched) and the one declared; a variable declared with another `mediaType` read into the field or passed to a library input declaring another is refused the same way, and at a call's `inputs:` as `CEL_TYPE_ARGUMENT_MISMATCH`. Both kernels refuse the same at creation, after the entry check, as `ERR_HOST_PATH_CONTENT_MISMATCH`, and the Node kernel an Application variable at load. An absent path is never refused, and the file's size is not judged.
- 93ef2a4: A module's `requires.telo` is now a measured floor and a published version can be restricted after the fact. `requires.telo` is floor-only (`>=<version>` or `>=unreleased`); an upper bound in a module's own source is refused. A new `restrictions:` list on a library or application states what measurement cannot see (a ceiling found after publish, a runtime feature, a Node bound), each entry with a reason, and a later version's entries hold earlier versions back: running above a ceiling is the new `MODULE_REQUIRES_OLDER_RUNTIME`, a malformed entry is `RESTRICTIONS_INVALID` in `telo check` and at load. The load gate now applies to imported libraries too. `telo release floor` measures each workspace module's floor by running published CLIs, `telo release check` verifies it (`REQUIRES_FLOOR_TOO_LOW` / `REQUIRES_FLOOR_TOO_HIGH`), `telo publish` refuses `>=unreleased` and a `requires.telo` upper bound, and `telo upgrade`, the editor's upgrade lenses and Studio's version picker name the restriction that holds a version back.
- 0d833e3: A `Telo.NeedType` may declare `unique: true`: a module declares at most one need of the type, and a second is `NEED_DUPLICATE` at `telo check` and `ERR_NEED_DUPLICATE` at load, naming both needs. A need's `parameters:` accept `!module-path` at a parameter the type declares a `Telo.HostPath`: it is a module file claim like one on a resource — `telo publish` / `telo package` carry the file, a path naming nothing is `MODULE_PATH_NOT_FOUND` and one naming the other kind of entry than the parameter's `entry` is `HOST_PATH_ENTRY_MISMATCH` (`ERR_HOST_PATH_ENTRY_MISMATCH` at load) — resolved at load against the module declaring the need, so `ctx.resolveNeed` hands over the absolute path, and printed module-root-relative (`"./logo.png"`) by `telo needs report`. Every other tag in `parameters:` (`!cel`, `!interpolate`, `!include-text`, `!ref`), and a `!module-path` at a parameter that is not a host path, is `NEED_PARAMETERS_INVALID`, where an expression used to be judged as the placeholder object it loads as; a `!module-path` there is no longer `MODULE_PATH_OUTSIDE_RESOURCE`.

### Patch Changes

- 0df6d94: A read of an imported instance's observed state (`resources.<Alias>.<name>.status.<field>`) is no longer refused as `OBSERVED_STATE_NEVER_RUN` when `targets:` starts that instance with `!ref <Alias>.<name>`; the diagnostic's suggested repair now names the instance alias-qualified.
- Updated dependencies [228d94f]
  - @telorun/cel@0.133.0-rc.0
  - @telorun/templating@0.133.0-rc.0

## 0.132.0

### Minor Changes

- 1bcbfd7: A controller asks for the co-referrers of one of its `callsCoReferrers` slots with `ctx.resolveCoReferrers(slot)` — the controller protocol's new `Ref.CoReferrers` message, which makes the protocol generation `telo-10` (`9` is withdrawn, as `4`–`8` were). The answer is every module-scope declaration of the slot's co-referrer kind whose own slot names the same target in the same module instance, live and in application load order: the root, then its imports depth-first in `imports:` order (a `shared` library at its first reach), each module instance's documents in the order they are read, a template instance's body entries — a `!for-each` family in family order — after them. It is read at the call from an index the kernel builds once the application has initialized and rebuilds after each reconcile, so a caller is ordered after none of its co-referrers and a reconcile adding one reaches the next call; asked before the application has initialized, it is `ERR_LOCAL_REF_PENDING`, and while a reconcile rebuilds it, `ERR_INVOKE_CANCELLED`, as a dispatch to a resource the reconcile unwound is. `telo check` sees the same set: an importer's check holds every imported library's co-referrers, holders and the paths reaching them, so a library's handler is checked against every emit of the application — a requirement of its target is reported at the importer's emit, or at the `imports:` entry reaching the library when only the importer's composition of two libraries makes it — while a library's own check covers its own handlers and its imports'. The caller dispatches each one itself through `ctx.invokeResolved`, so each gets its own span under the caller's and runs inside the caller's zones and cancellation. The kernel refuses a malformed `callsCoReferrers` when the kind registers (`ERR_X_TELO_REF_INVALID_CALLS_CO_REFERRERS`) and a co-referrer declared in a `with:` / `x-telo-scope` scope when the scope's holder is wired (`ERR_CO_REFERRER_SCOPED`), each worded as `telo check` words its twin. A `Telo.Import` declared in a `with:` scope is now loaded and checked as an `imports:` entry is — its import refusals reported at the member and refused at load, its library a module instance beneath its holders (its needs named `TELO_NEED_<HOLDER>__<MEMBER>__…`), giving the scope its exported instances (`!ref <Member>.<name>`, `resources.<Member>.<name>`) and no kinds or functions — and its library's co-referrers are indexed per scope run, a co-referrer there whose target outlives the run being refused (`CO_REFERRER_SCOPED` / `ERR_CO_REFERRER_SCOPED`).
- 1bcbfd7: A kind that inherits the `Telo.Type` capability only through `extends: Telo.JsonSchema`, declaring no `capability:` of its own, is now a named shape everywhere a `Telo.JsonSchema` is: a `!ref` to its resources types an `inputType` / `outputType`, an `x-telo-value-schema-from` location and an `x-telo-context-ref-from` path, and canonical type ids are stamped beside references to it. A slot requiring the subtype still refuses a plain `Telo.JsonSchema`.

### Patch Changes

- eac0220: A read of an imported instance's observed state (`resources.<Alias>.<name>.status.<field>`) is no longer refused as `OBSERVED_STATE_NEVER_RUN` when `targets:` starts that instance with `!ref <Alias>.<name>`; the diagnostic's suggested repair now names the instance alias-qualified.
- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- ba2e682: A resource named like an instance it references through an import alias (`publisherKeys` holding `!ref Schema.publisherKeys`) is no longer reported as depending on itself: a reference written through an alias resolves through that alias's module, never by bare name to a same-named resource of the referring module, so `telo check` and the boot no longer refuse it as a circular dependency, and a step's `invoke:` through an alias reaches the library's resource whatever the referring module declares. A value a parent supplies by name — `App.Instance`'s `variables`, `secrets` and field-by-field `needs` — is decoded from its plain encoding as the same text read from the environment is, so a `Telo.Url` (or any other value type) supplied as text is built instead of refused as "not a Telo.Url".
- 1bcbfd7: A zone a library opens on a resource input now correlates, in `telo check` and in the load-time analysis, on the declaration the importer supplied for that input — per import of an `isolated` library, followed through a library that forwards an input of its own — as the kernel's instance comparison already did. A requirement on the importer's connection reached inside the library's transaction (a handler's `QueueSql.Enqueue` behind the library's `Domain.Emit`) is no longer `ZONE_REQUIREMENT_UNSATISFIED`, an importer's transaction on the connection it lent discharges a library export's requirement on that input, and such an export is no longer `ZONE_EXPORT_UNSATISFIABLE` at the library. A requirement on any other declaration, or on an optional input left unsupplied, is still refused.
- Updated dependencies [e457b1a]
  - @telorun/cel@0.132.0
  - @telorun/glob@0.3.2
  - @telorun/templating@0.132.0

## 0.132.0-rc.0

### Minor Changes

- 1bcbfd7: A controller asks for the co-referrers of one of its `callsCoReferrers` slots with `ctx.resolveCoReferrers(slot)` — the controller protocol's new `Ref.CoReferrers` message, which makes the protocol generation `telo-10` (`9` is withdrawn, as `4`–`8` were). The answer is every module-scope declaration of the slot's co-referrer kind whose own slot names the same target in the same module instance, live and in application load order: the root, then its imports depth-first in `imports:` order (a `shared` library at its first reach), each module instance's documents in the order they are read, a template instance's body entries — a `!for-each` family in family order — after them. It is read at the call from an index the kernel builds once the application has initialized and rebuilds after each reconcile, so a caller is ordered after none of its co-referrers and a reconcile adding one reaches the next call; asked before the application has initialized, it is `ERR_LOCAL_REF_PENDING`, and while a reconcile rebuilds it, `ERR_INVOKE_CANCELLED`, as a dispatch to a resource the reconcile unwound is. `telo check` sees the same set: an importer's check holds every imported library's co-referrers, holders and the paths reaching them, so a library's handler is checked against every emit of the application — a requirement of its target is reported at the importer's emit, or at the `imports:` entry reaching the library when only the importer's composition of two libraries makes it — while a library's own check covers its own handlers and its imports'. The caller dispatches each one itself through `ctx.invokeResolved`, so each gets its own span under the caller's and runs inside the caller's zones and cancellation. The kernel refuses a malformed `callsCoReferrers` when the kind registers (`ERR_X_TELO_REF_INVALID_CALLS_CO_REFERRERS`) and a co-referrer declared in a `with:` / `x-telo-scope` scope when the scope's holder is wired (`ERR_CO_REFERRER_SCOPED`), each worded as `telo check` words its twin. A `Telo.Import` declared in a `with:` scope is now loaded and checked as an `imports:` entry is — its import refusals reported at the member and refused at load, its library a module instance beneath its holders (its needs named `TELO_NEED_<HOLDER>__<MEMBER>__…`), giving the scope its exported instances (`!ref <Member>.<name>`, `resources.<Member>.<name>`) and no kinds or functions — and its library's co-referrers are indexed per scope run, a co-referrer there whose target outlives the run being refused (`CO_REFERRER_SCOPED` / `ERR_CO_REFERRER_SCOPED`).
- 1bcbfd7: A kind that inherits the `Telo.Type` capability only through `extends: Telo.JsonSchema`, declaring no `capability:` of its own, is now a named shape everywhere a `Telo.JsonSchema` is: a `!ref` to its resources types an `inputType` / `outputType`, an `x-telo-value-schema-from` location and an `x-telo-context-ref-from` path, and canonical type ids are stamped beside references to it. A slot requiring the subtype still refuses a plain `Telo.JsonSchema`.

### Patch Changes

- eac0220: A read of an imported instance's observed state (`resources.<Alias>.<name>.status.<field>`) is no longer refused as `OBSERVED_STATE_NEVER_RUN` when `targets:` starts that instance with `!ref <Alias>.<name>`; the diagnostic's suggested repair now names the instance alias-qualified.
- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- ba2e682: A resource named like an instance it references through an import alias (`publisherKeys` holding `!ref Schema.publisherKeys`) is no longer reported as depending on itself: a reference written through an alias resolves through that alias's module, never by bare name to a same-named resource of the referring module, so `telo check` and the boot no longer refuse it as a circular dependency, and a step's `invoke:` through an alias reaches the library's resource whatever the referring module declares. A value a parent supplies by name — `App.Instance`'s `variables`, `secrets` and field-by-field `needs` — is decoded from its plain encoding as the same text read from the environment is, so a `Telo.Url` (or any other value type) supplied as text is built instead of refused as "not a Telo.Url".
- 1bcbfd7: A zone a library opens on a resource input now correlates, in `telo check` and in the load-time analysis, on the declaration the importer supplied for that input — per import of an `isolated` library, followed through a library that forwards an input of its own — as the kernel's instance comparison already did. A requirement on the importer's connection reached inside the library's transaction (a handler's `QueueSql.Enqueue` behind the library's `Domain.Emit`) is no longer `ZONE_REQUIREMENT_UNSATISFIED`, an importer's transaction on the connection it lent discharges a library export's requirement on that input, and such an export is no longer `ZONE_EXPORT_UNSATISFIABLE` at the library. A requirement on any other declaration, or on an optional input left unsupplied, is still refused.
- Updated dependencies [e457b1a]
  - @telorun/cel@0.132.0-rc.0
  - @telorun/glob@0.3.2-rc.0
  - @telorun/templating@0.132.0-rc.0

## 0.131.0

### Patch Changes

- Updated dependencies [c578599]
  - @telorun/cel@0.131.0
  - @telorun/templating@0.131.0

## 0.130.0

### Minor Changes

- 6aa9a85: An omitted argument map is now checked. Where a call through a reference slot paired by `x-telo-ref` `inputs:`, or a step, writes no `inputs:`, `telo check` judges it as the `default:` its property declares against the target's input contract and reports `CONTRACT_INPUTS_MISMATCH` at the reference, naming the default and asking for `inputs:`. A kind whose paired argument-map property may be omitted without a literal object `default:` (or whose pointer names no declared property) is refused at the declaring module as `ARGUMENT_MAP_DEFAULT_INVALID`, so `telo publish` refuses it. The built-in invoke step (a `Telo.Sequence` step and an Application's inline boot target) declares `inputs` with `default: {}`.
- 1b0ddbe: Catch lists learn the codes a kind raises into them and where they arise, rule bindings judge only what a condition reads, and contract comparisons see through named shapes from other modules.

  - **`x-telo-catches-for` gains an object form, `{ slot, raises: [<CODE>…] }`.** The string form stays as shorthand for `{ slot }`. `raises` names codes the kind raises into the list itself and renders by default, each declared in the kind's own `throws.codes`.
    - A raised code may be named in a proving `when:`, and its `data` types `error.data` / `problem.data` in an entry naming it, on that list and on every list above it on the scope ladder. A third-party mount's raised codes therefore reach the server's list. A catch-all keeps the typing of what the handler throws.
    - No site owes a raised code's coverage.
    - The object form beside anything but `x-telo-outcome-list: catches`, or a raised code the kind does not declare, is `CATCHES_FOR_INVALID` at the kind.
  - **`x-telo-raises: [<CODE>…]` on a field says where those codes arise.** Wherever a resource holds a value at the field, the codes reach the catch lists of the object holding it, every list of what that object reaches through a `throwsThrough` slot, and every scope list above those, each list receiving the codes its own `raises` names. A catch-all there is typed by them as well as by the handler's throws. A declaration listed in `exports.resources`, or one it reaches, receives every code its lists declare. A malformed or undeclared code is `RAISES_INVALID` at the kind.
  - **A rule binding member the condition does not read no longer fails the binding.** An expression in a `peers:` entry, an unresolved peer or co-referrer reference and a library's kind-only input are judged only where the condition reads them; a peer read whole is scanned with everything it holds. A server whose mount entries carry a guard's `inputs` is now judged by a `peers: /mounts` rule instead of skipped.
  - **A contract comparison reads a named shape in the module that wrote the reference.** A kind of an imported library whose contract names a shape of that library's own import used to compare as compatible with anything. Now `outputTo`, a step's or a reference slot's `inputs:`, `CONTRACT_NOT_SUBSTITUTABLE` and what an import supplies to a library variable typed by a shape all compare through the shape. A shape id this analysis holds nothing of no longer resolves to a same-named shape of another module.
  - **A rule's `resolve:` pointer follows the shapes the kind's schema references.** A pointer reaching a field through a local `$defs` entry or a named shape is no longer `RESOURCE_RULE_INVALID` / `REFERRER_RULE_INVALID`; a field the shape does not declare still is, and a pointer through a shape this analysis cannot read is not refused.

- 2ee5ef4: A new schema annotation, `x-telo-path-params-for: { template, through? }`, relates a map of path variables to the path template beside it — a literal template, a `!ref` read through the named field of the declaration it names, or an expression, which is never expanded. `telo check` refuses a template whose braces are not whole segments of distinct names (`PATH_TEMPLATE_INVALID`), a variable no entry binds, an omitted map included (`PATH_PARAMETER_UNBOUND`), an entry naming no variable (`PATH_PARAMETER_UNUSED`) and a malformed or misplaced annotation (`PATH_PARAMS_FOR_INVALID`); the kernel raises each `ERR_`-prefixed from the same reader when it creates the resource or registers the kind.
- 1b0ddbe: Two generic analyzer primitives for kind authors.

  - **`x-telo-context-from-referrer`** now works on evaluated bindings as well as accessor ones, and also on a member beneath a binding. Its value becomes a path, `<binding>[/<member>…]` (for example `request/principal`).
    - The referrer's scope is read at the annotated site's own eval mode.
    - Each referrer's type replaces the node's own keywords. With no referrer, or where a referrer's scope lacks the path, the node keeps its own keywords.
    - A parent's `x-telo-context-from` merge no longer overwrites a member that carries its own typing annotation.
    - The accessor-only restriction is gone. `CONTEXT_FROM_REFERRER_INVALID` now covers the annotation outside a binding's subtree, or beside another typing annotation on the same node.
  - **`x-telo-context-nullable-when: { at, equals, absent }`** is a new annotation. It makes a binding, or a member beneath one, nullable wherever the resource's value at `at` is one of `equals`, or, with `absent: true`, where nothing is there.
    - `at` is a relative pointer from the context holder.
    - A schema `default:` fills a member only when the object holding it is present.
    - A computed or undecided value counts as a match.
    - An unguarded member read where the node is nullable is `CEL_NULLABLE_ACCESS`.
    - A misdirected rule is the warning `CONTEXT_NULLABLE_WHEN_INVALID`.
  - **`x-telo-ref` gains `outputTo: { slot, member }`.** The slot's target's output, with null removed, must fit the input member `member` of the target in the sibling slot `slot`. A source that cannot fit is `CONTRACT_INPUTS_MISMATCH` at the source. A malformed or misdirected `outputTo` is `X_TELO_REF_INVALID_OUTPUT_TO`.

- 1b0ddbe: Resource rules gain `coReferrers:`, so a kind can refuse two of its resources claiming one thing on a target they share.

  - **`coReferrers: /<slot>`** names one reference slot of the declaring kind. The condition then reads `coReferrers`: every other resource of that kind, or of a descendant inheriting its rules, whose slot there names the same declaration. Each is bound as a referrer rule binds its co-referrers, with its references resolved one level. Two session sets with one `name` on one store is the case it was built for, written `!coReferrers.exists(o, o.name == self.name)`.
    - The check is declared by the claimant, so the shared kind — usually another module's store — names none of its consumers.
    - When `self`'s slot names nothing the analysis can compare (a library's kind-only `resources:` input, a reference to nothing loaded, an expression), the rule is `RESOURCE_RULE_SKIPPED` wherever the condition reads `coReferrers`. It is never a pass.
    - A pointer naming a plain field or a collection is `RESOURCE_RULE_INVALID` at the kind.
    - The rule runs once per resource, and an empty set is a pass. Each set is built once per kind, slot and target, so the cost stays linear in the resources analysed. A `base:` child inherits no rule and joins no set.
  - **A referrers read may now stand inside a reference read** in the places a check declares it reads. A per-configuration judgement of a rule reading through a shared target is then keyed on that target's referrers.

- 2ee5ef4: A `oneOf` / `anyOf` value is now matched to its branch by the `const` / `enum` pins its literals fall under, not only by kind and `required` keys: a branch is dropped when a literal the author wrote — the value itself, or an object member written as a plain scalar — falls outside a pin the branch carries, read through `$ref`, through a union of constants, through the branch's `allOf` parts and over the union's shared base, a branch that is itself a union fitting when one of its branches does. A union tagged on a member such as `type` is therefore decided by the tag, so `telo check` types the expressions inside it against the tagged branch alone and the kernel holds a compile-eval result to that branch at creation. A tag written as an expression decides nothing, as before. The Rust analyzer (`telo-analyzer`) selects a branch by the same rule.

### Patch Changes

- @telorun/templating@0.130.0
- @telorun/cel@0.130.0

## 0.129.0

### Minor Changes

- b9f2b23: The Node kernel reads the root Application's `translations.catalogs` and layers them into one set the whole application is translated through, an imported library's texts included: per language a later catalog's translation of a text and context replaces an earlier one's. `Telo.TextTranslations` gets its built-in controller. A controller reaches the set as `ctx.translations` (also on a native function's context): `fallback` (the Application's `lang:`, `und` without one), `languages()` (the fallback and every catalog's language), `negotiate(preferences)` (RFC 4647 lookup per entry, malformed or unserved entries skipped, else the fallback) and `translate(lang, record)` / `translateAll(lang, records)` (the translation as a text record in the language reached, or the record itself). It is the controller protocol's new `Translations.Lookup`, in generation 8. The `x-telo-text-catalog-set` judgement is gone from the kernel, and with it the analyzer's `declaresTextCatalogSet`, `textCatalogSetMembers`, `textCatalogSetDuplicates` and `textCatalogSetProblems` exports and `ERR_TEXT_CATALOG_SET_INVALID`. The Rust kernel refuses `translations:` and a `Telo.TextTranslations` resource with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.
- b9f2b23: Add the built-in `Telo.Translations` (an abstract declaring only `lang`) and `Telo.TextTranslations` (translations matched by source text and context, the `TextCatalog` shape), and the Application-only `translations: { catalogs: [...] }` block listing them by `!ref` or inline. A catalog of another kind there is `REFERENCE_KIND_MISMATCH`, a text translated twice in one catalog stays `MESSAGE_ENTRY_DUPLICATE`, and a repeat across catalogs is an override. `translations:` on a Library is refused as `tracing:` is. `telo check` no longer reads `x-telo-text-catalog-set`, and `TEXT_CATALOG_SET_INVALID` is gone.
- bfc0827: A `Telo.Duration` slot reads an integer written in a manifest as that many milliseconds — `initialDelay: 250` and `initialDelay: 250ms` are one duration — at every site its text is decoded: a resource's own configuration, a call's `inputs:`, a schema-derived slot, an import's `variables:` / `secrets:`, a `default:` and a transport's inbound value. The rule is data on the value type's entry (`integerForm: { unit: ms }`), read by the Node and the Rust SDK alike. A digit-only string stays text, and a CEL `int` is not a duration.

  The shared retry policy (`telo://manifest#/$defs/RetryPolicy`) takes durations: `initialDelay` / `maxDelay` (250ms / 32s when omitted) and a step's per-attempt `timeout:` are `Telo.Duration` slots, so manifests writing integer milliseconds keep working unchanged. `nonRetryable` moves into the policy, so every holder of it — `Http.Request` included — ends the loop on a listed code. A new `retryAfter` is CEL over the failure just caught (`error`): a duration it yields replaces the computed backoff, capped by `maxDelay`, and null keeps it. `telo check` warns `NON_RETRYABLE_CODE_NOT_THROWN` for a step's `nonRetryable` code its target cannot throw, types `error.data` in `retryAfter` against the target's declared codes, and refuses a negative delay or a non-positive timeout through the bounds the policy's duration slots declare. The deprecated `delay` string is still read.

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

- Updated dependencies [bfc0827]
  - @telorun/templating@0.129.0
  - @telorun/cel@0.129.0

## 0.128.0

### Minor Changes

- 9013d2b: Add the built-in `Telo.Sequence`: an ordered list of steps with `with:`, `targets:`, `inputType`, `outputType` and `outputs`, needing no import. `telo builtins Sequence` prints it. The Rust kernel refuses a `Telo.Sequence` resource with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.

  A resource of a kind that inherits its controller is now one instance, created by the nearest ancestor's controller in the context that owns the resource. Without `base:`, everything the resource declares — step targets, CEL reads, `with:` scopes — resolves in its own module, as for a resource of the ancestor; with `base:`, the mapping runs in the module that wrote it, and a `!ref` it writes names that module's resource. A template body, an `inputs:` / `result:` mapping and the controller's own files resolve in the module of the definition holding them.

  `throws:` now resolves to the nearest declaration along `extends`: a kind declaring none throws what its ancestor declares, so a `catches:` naming such a code is no longer refused, and the dispatch exit no longer reports it as undeclared. An `inherit` union reads what the controller receives — what a `base:` mapping builds, a verbatim `self.<path>` standing for the resource's value there — and is unbounded where a mapping computes what it drives.

### Patch Changes

- @telorun/cel@0.128.0
- @telorun/templating@0.128.0

## 0.127.0

### Minor Changes

- 614124e: Add `telo format`: rewrites manifests to the canonical layout (scalar lists and small scalar maps in flow style, everything else untouched), with `--check` for CI. The language server answers document formatting with the same engine and the VS Code extension turns format-on-save on for Telo manifests.

### Patch Changes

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

- 9c17f98: The subpath of `x-telo-context-ref-from` may now cross reference slots. `x-telo-context-ref-from: "source/collection/model"` beside a `source` slot types the binding as a record of the model the source's collection names: past a field the declaration's kind declares as a reference, the path continues inside the declaration that field names, resolved in the module that wrote it, and a type reference it ends on is read with its `extends` folded. Inside a map of such entries, each entry is typed from its own `source`, whether that names a declaration of the same module or an imported one (`source: !ref Lib.authorsSource`), and in a manifest whose choices vary what a hop names, each configuration is typed from what it reaches. A misspelled member read through such a binding (`row.nmae`) is now `CEL_UNKNOWN_FIELD` where it is written. A one-segment subpath reads exactly as before, and a walk that reaches no type falls back to the referenced kind's field, then to an open binding, as before.
- 769b40d: The editor reads configurations and the new `!ref` and `!for-each` forms. A diagnostic that holds in some configurations of an application and not all carries `data.configurations` — the assignments it holds in, each `{ "<dimension path>": value }` — in the language server's `Diagnostic.data` (the published `TeloDiagnosticData` gains the optional field; the protocol generation is unchanged) and in `telo check -o json`, beside the labelled message. `telo/viewModel` takes an optional `configuration` and the view model gains `configurations` (`{ dimensions: [{ key, values, default }], selected }`, present when the module writes a choice): the module graph is drawn in the picked configuration, every dimension — a library's `resources.<input>` presence included — starting at its `default:` (a presence dimension at `absent`) and otherwise the first value of its domain. A declaration-position `!if` / `!switch` is one box identified by its name, carrying `choice` (`{ path, tag, alternatives, selected }`, an `!if` with no `else:` also offering `absent`) — picking changes the box's kind, never its id — a choice in a field is listed in the box's `choices`, a template body's `!for-each` at a declaration position is one box with a `family` marker and a `!for-each` in a list is one `repeat` row identified by its source and its ordinal, and a step a repeat emitted is a row named by its `emitted` identity. An indexed `!ref` draws as an edge to its family's box. Rename edits a family's name at its declaration and at the head of every indexed reference, and renames an `as:` together with every index and CEL read naming it; go-to-definition takes a family reference's head to the family and a binding to its `as:`; completion inside `!ref <family>[` offers the bindings of the loops around the reference that iterate the family's source, and after the dot the member that source keys its elements by (`[` now triggers completion). The editor protocol README documents the wire changes.
- 769b40d: The expansion tags `!if`, `!switch` and `!for-each` and the `...` splice key are read by every loader, and a misplaced or misshapen one is refused before the app runs. Each tag sits on a mapping and loads as that mapping with the marker `__expand` first; `...` is a plain key; studio's save, `telo migrate` and `telo publish` write all of them back where they were written. A tag where nothing is chosen (`BRANCH_POSITION_INVALID`: a module document outside `targets:`, a kind document outside its template body, a file's first document), a repeat outside a template body (`REPEAT_OUTSIDE_TEMPLATE`), a repeat at a field's value or a `...` key holding no repeat (`REPEAT_POSITION_INVALID`), and a tag mapping that does not fit its position (`BRANCH_SHAPE_INVALID` / `REPEAT_SHAPE_INVALID`, held to the eight new built-in fragments `IfValue` … `ForEachStepRepeat`) are each reported once, at the tag, with nothing else reported beneath it; a library's are refused when an import loads it, as `ERR_MANIFEST_VALIDATION_FAILED` carrying each under its own code, which an import's refusal of a library it analyzes now carries too. `!ref` gains its indexed form, `!ref <family>[<binding>.key]`: the `!ref` engine owns the grammar, the loader attaches its verdict to the sentinel (`parsed` or `refusal`), a text outside it is `REF_MEMBER_INVALID`, and every resolved reference carries `indexes` (`KindRef.indexes` in `@telorun/sdk`, whose `refSentinelTarget` reads the verdict and refuses an indexed or refused sentinel as `ERR_REF_UNRESOLVED`). The Rust loader reads the same sentinels in the same key order and the Rust kernel refuses every expansion construct as `ERR_UNSUPPORTED_MANIFEST_FEATURE`. The parsed-YAML cache format moves to 2. A `Telo.Definition` whose `schema:` holds a refused expansion construct reports that refusal alone: the body's reads of `self` are no longer reported as consequences.
- 9c17f98: A failure can now say which of its inputs it is about, and a caller can say where it wrote those inputs. An `InvokeError` takes an optional `inputPointer` — a JSON Pointer into the inputs of the dispatch that raised it (`/expected/rows`) — and carries a `location` (`{ kind, name, module?, pointer? }`, the resource whose declaration holds the offending value and a pointer into it) that is only ever attached once: the first location given is kept. An invocation context may carry `inputsAt`, a JSON Pointer to where the calling resource's declaration writes this call's inputs (`/steps/1/inputs`); it belongs to the one dispatch carrying it, so a context derived from it for another call drops it unless restated. Neither member reaches a `catch:` branch's `error`, nor an error's JSON. A step body run with the place its list is written (`/steps`) sends every invoke step's `inputsAt` — branches, loop bodies, switch cases (keys escaped), and `try:` / `catch:` / `finally:` included — and a body run without one sends none — never the `inputsAt` its own invocation arrived with. A step whose target is an instance no dispatch identifies is sent no `inputsAt`, and marks a pointer raised there as one no dispatch exit may anchor, rethrowing the failure unchanged. The controller protocol gains these as additive members within generation `telo-7`: `inputsAt` on the `Dispatch.Invoke` / `Dispatch.InvokeResolved` context, and `inputPointer` and `location` on a failure.

  `telo run` and a child run (`Test.Suite`, `Assert.Manifest`) now report a failure that left a step's dispatch at the place it was caused: `<file>:<line>:<col>  error  <message>  <code>`, the node inside the failing step's `inputs:` — the first difference of an `Assert.Equals`, the field an `inputType` refuses — in the innermost sequence that ran it, whether the target is declared inline or by `!ref`, and an inline boot target's `targets[<i>].inputs`. The kernel attaches the `location` where an unlocated failure leaves a dispatch, naming the resource whose controller issued it (an `ERR_EXECUTION_FAILED` wrap's diagnostic carries it too, as `RuntimeDiagnostic.location`), and `Kernel.failureDiagnostics(err)` answers the diagnostics a failure is reported with, each located one carrying the `origin` the analyzer's `locateDiagnostic` resolves. A position is given only where the running declaration provably is the written one — a step a template body declares, the parent an inherited kind builds, or a step list an `!if` / `!for-each` reshaped names the resource and gives no position. A refused child's stderr (controller protocol §9.2) writes that position before the located failure's line. The analyzer exports `writtenFailureSite`, the resolution behind it.

- 769b40d: A diagnostic that holds in some configurations of an application now carries `data.configurations` (and `telo check -o json` `configurations`) as partial assignments: one entry per block of the irredundant cover its message label is read off, each naming only the dimensions it narrows, so a finding in one flag's configurations no longer lists every assignment of the others. A dimension an entry leaves out holds every value; the finding holds in a configuration when some entry agrees with it on every key it names. The entries denote the same configurations as before, and the label is unchanged. The editor protocol generation is now 2 (`TELO_EDITOR_PROTOCOL`, `teloEditorProtocol`), because a host reading entries as complete assignments would misread them; a host speaks both generations, since a complete assignment reads correctly as a partial one, so every published engine is still offered. An application input's `requiredWhen` is evaluated the same way at the running configuration, and a reported dimension of a member carries its `member` (`telo module manifest --json`, `telo needs report`).
- 9c17f98: A reference read from a declaration means what it means where it was written. Every reference to a named shape now carries the shape's canonical id (`$ref: "telo:<module>/<Type>"`) beside it, set in the module that wrote it and kept by every later reading, so a controller reading a model out of another module's declaration reads that module's shape; and `ctx.lookupSchema` reads a bare type name as the asking resource's module's shape before any same-named shape another module registered. Where two modules declared a shape of the same name, a collection whose filters or relations `telo check` accepted was refused at boot, or judged against the other module's shape. `ctx.resolveDeclaredManifest(name, alias, holder)` resolves a name read off `holder` — a declaration a lookup returned — in the scope of the module that declared it, its own imports' aliases included; a holder the runtime did not hand out is refused with `ERR_REF_UNRESOLVED`. The controller protocol's `Ref.Declaration` carries the same as additive members of `telo-7`: an answer's `declaration` handle and a request's `holder`. A rule's `resolve:` pointer continuing through a collection whose entries hold a reference (`/table/foreignKeys/*/references/table`) now reads the declaration each entry names, where it used to stop at the collection.
- 9c17f98: A kind that `extends` another without `base:` is now judged by its ancestors' `x-telo-resource-rules` and `x-telo-referrer-rules` as well as its own; before, declaring any rule of its own silently dropped every inherited one. A child adds rules and never removes one: a resource rule whose `code` it inherits, or a referrer rule with an inherited `code` under the same `referrer:` filter, is refused at the child as `RESOURCE_RULE_INVALID` / `REFERRER_RULE_INVALID`. Each rule is judged as its declaring kind's — its module calls resolve there, and a rule that fails to evaluate is reported at that kind's declaration. A `base:` child still inherits no rule. A bare `!ref` a rule reads past now resolves in the module that wrote it, so a rule over a declaration from another module no longer reports `RESOURCE_RULE_SKIPPED` / `REFERRER_RULE_SKIPPED` when the application declares the same name. A rule's `resolve:` pointer crossing into a declaration another module wrote now continues through that declaration's own references in that module — its imports, and the declarations it does not export — so a rule relating a resource to an exported resource whose model the library keeps to itself (a `DataModel.Collection` relation into another module's collection) is judged by `telo check` instead of reporting `RESOURCE_RULE_SKIPPED`. A binding typed from the resource's referrers (`x-telo-context-from-referrer`) is typed by one referrer at a time, so a defect only one referrer's type makes is reported once, naming that referrer, instead of once per mixed combination.
- 9c17f98: A reference at a `use: schema` slot is now a declaration read. The kernel never puts the target's instance there and never makes the holder wait for its target, so a resource whose `use: schema` slot names itself, or two resources naming each other, boot where they used to fail with `ERR_LOCAL_REF_PENDING` while `telo check` passed. The holder receives the reference as written and reads through it from declarations: `ctx.resolveDeclaredManifest` returns the target's fields, and `ctx.lookupSchema` returns a named shape's schema with its `extends` parents folded, from the shape's declaration when it has not been created yet. A controller that read the live instance out of a `use: schema` slot must read the declaration instead. Such a reference no longer orders teardown, and editing its target still re-creates the holder. A template body's bare `self.<path>` that continues past such a reference reads the declaration it names, resolved in the module that wrote the reference; past any reference, at `telo check` and at boot alike, a named shape is read with its `extends` folded, so a forward of an inherited property is checked as it runs. A literal in a call's `inputs:` written in its plain encoding (RFC 3339 text at a `Telo.Timestamp`) is still read as the instance when the called resource is a library's export whose `inputType` is written inline: the shape the analysis extracted from it is answered from the analysis, since no document holds it.
- 769b40d: `telo check` now checks every member of an `x-telo-scope` field (a `Run.Sequence`'s `with:`, or any kind's scope) as a resource of its own: its fields against its kind, its references, its CEL, contracts, value types, rules and deprecations, each finding reported at the member's place inside the resource declaring the scope (`with[0].port`). Before, a misspelled field, an unresolved `!ref` or a CEL typo in a member passed the check and failed only when the scope opened. Names resolve as the kernel resolves them — the scope's members first, innermost scope out, then the module — so a member may reuse a module-level name, which it shadows inside its scope; two members of one scope sharing a name are `DUPLICATE_RESOURCE_NAME`; members holding each other are `DEPENDENCY_CYCLE`; `resources.<member>` is readable only inside the regions of the resource declaring the scope, outside fields evaluated at load — not in a member's own fields and not inside a nested scope, where a sibling is reached with `!ref`; such a read is one `CEL_UNKNOWN_FIELD` naming the scope that declares the member — and, in an inline declaration written beside a `with:` block (a step's `invoke: { kind: … }`), one `CEL_UNKNOWN_FIELD` saying the declaration is created outside that scope and how to reach the member, where it was also `SCOPED_NAME_OUT_OF_REACH` before; `SCOPED_NAME_OUT_OF_REACH` now reports `!ref` references alone, and `OBSERVED_STATE_IN_STARTUP_FIELD` no longer reports a provider's status read from a scoped sibling's field; a sink declared in a scope is `SINK_UNATTACHED`. In the module graph a member is one box of its holder's scope, whose region names the scope field (`with`) rather than each region it is visible in.
- 9c17f98: `telo check` judges every entry of a template body as each consumer instantiates it, not only the values the consumer forwards: the body's literals as written, its other expressions as written (typed once, by the definition's own check), and a `!ref` to a sibling entry as that sibling's instance for the same consumer; a `self.<field>` forward of a field the consumer leaves out holds the field's schema `default:`, as `self` does at boot. So a rule reaching across entries — a layout's referrer rule resolving `/presentation/source/collection` through a sibling `presentation: !ref presentation` and on into the consumer's own collection — now judges each consumer's wiring, where before it failed to evaluate (`REFERRER_RULE_INVALID`, "no such key"). A finding at a place the consumer wrote is reported there, as before. A finding at a place the body wrote is reported once at the definition when the definition's own check makes it there (a literal the entry's kind refuses; a text, message or text catalog the body writes whole; a translation the body's own catalog set holds twice, `MESSAGE_ENTRY_DUPLICATE`), and otherwise at each consumer, as `` `<Kind>` body entry `<entry>`, field `<path>`: … ``. A catch list the body writes whole is not judged at a consumer — no consumer can change it, and what a consumer forwards into a handler is bounded by the throws its slot's kind declares — unless a list on its catch ladder is one the consumer forwards, so a published template whose route has no `catches:` no longer fails every consumer's check with `UNCOVERED_THROW_CODE`. A body `!ref` to a resource of the defining module is resolved in that module — never to a consumer's resource of the same name — and a rule reading through one the consumer's analysis does not hold reports that it did not run. A rule reading past a reference into a library's exported declaration now reads that declaration's kind in the library's own scope, so `kind: Self.<Kind>` there no longer reports `REFERRER_RULE_SKIPPED` / `RESOURCE_RULE_SKIPPED` ("which paths … hold references is not known here").
- 769b40d: A template body's `!if`, `!switch` and `!for-each` are now checked. `telo check` checks a `Telo.Definition`'s body with no consumer: every `!for-each` in a list or under a `...` splice emits one representative element, its binding (`each`, or the name `as:` gives) a closed record of `value` typed from the source's element schema, `index`, and `key` for a map source only, in scope in every expression its `emit:` holds; every branch of every choice is checked, a choice over a closed domain (`enum`, `const`, boolean — at a `self.` path, a binding's element, past a reference into the referenced kind's own schema, or a module input) for exhaustiveness, reachability and case keys, and a comparison of open values as an atom — two conditions written as the same comparison, or its negation, take matching branches. The body is expanded once per assignment of the choices that decide which entries exist, their kinds or the references they hold, and each entry once per assignment of what it reads, so an entry's checks do not multiply with choices it cannot meet. A finding arising for only some values ends with them (`(when self.mode is b)`, `(when 'self.a < self.b' is false)`), and carries `data.configurations` only for the module inputs it varies over. Each consumer of a templated kind expands the body by what it wrote — choices decided by its literal values, read through bare `self.` / `<binding>.value.` forwards and across a reference into its own module's declarations, or by a dimension a value is chained to — and what it forwards is checked as the entry's own field at the consumer's path. A templated `targets:` accepts an inline declaration and an `!if` / `!switch` / `!for-each` choosing or emitting `!ref <entry>` or inline declarations. New diagnostics: `REPEAT_SOURCE_INVALID`, `REPEAT_COMPUTED`, `REPEAT_KEY_INVALID`, `REPEAT_KEY_DUPLICATE`, `REPEAT_NUMERIC_KEY`, `REPEAT_EMIT_INVALID`, `BINDING_NAME_RESERVED`, and `BRANCH_*` for a template's choices (a read no consumer can decide — `request`, `inputs`, `steps` — is `BRANCH_UNDECIDABLE` at the template). A library's template refusals are raised when an import loads it. The analyzer exports `expandTemplateBody`, the one expansion of a body, with `emittedIdentity` and `describeEmitted`. The kernel expands a templated body for each instance when it initializes: choices are decided from the instance as written (a reference crossed is read through the declaration it names, defaults filled, never through what it publishes) and the library's inputs, repeats iterate the instance's own collections, an expression an emitted item holds keeps its loop's binding, an inline declaration an emitted item holds is created once per element, and the `targets:` an instance starts are computed after the expansion — so the example runs (a mount whose routes repeat per hook, one server or two decided by the ports, entries started per element in order) start. The analyzer's consumer check and the kernel's expansion are one function with two seams, and what an instance's expansion refuses is raised together as one `ERR_MANIFEST_VALIDATION_FAILED` carrying each under its static code. A template's `targets:` is judged on each instance's expansion, and a dependency's own declaration of another library's templated kind is expanded with its choices decided through the import binding and refused, whatever the code, at the `imports:` entry that reaches it. An emitted inline declaration is named by `emittedIdentity` in the analysis and the kernel alike. A loop binding that a `x-telo-bindings-from` key of the emitted entry also names is `BINDING_NAME_RESERVED`.

  A `!for-each` at a template body's `resources:` entry (or an `x-telo-scope` member) declares a family: one member per element of the consumer's collection, named by the family's name and the element's index path as CEL index literals (`crons['nightlyReport']`, `stores[0]`, `ops['users']['list']`) — its registry name, its `telo.resource.name` on spans and in events, and keyed by the element, so adding an element leaves every other member's name unchanged. A member is referenced with `!ref <family>[<binding>.key]` / `[<binding>.index]`, one index per family depth, and the reference is proven at the definition: a family named without an index, an index on a name that is no family, the wrong depth, a binding not in scope or iterating another source than the family's, `key` over a list (or `index` over a map), and any indexed `!ref` outside a template body are `REF_MEMBER_INVALID`; a sequence, a `metadata` or an `!if` with no `else:` in a family's `emit:` is `REPEAT_EMIT_INVALID`, a family named like a sibling entry `DUPLICATE_RESOURCE_NAME`, and a declaration-position choice whose branches declare one resource in one and a family (or families of different depths) in another `BRANCH_CASE_INVALID`. A templated `targets:` may start family members through `!for-each` items of indexed references. A `!for-each` in a step list emits steps, each carrying `__emitted` — the identity the expansion gives it in place of `name:`, declared by the `Step` and `InvokeStep` fragments through the new `EmittedStep` fragment, a step holding exactly one of the two; a named repeat (`name:` on the tag) files each result under `steps.<name>` as a map by element key, typed from the emitted step, and an unnamed one publishes nothing. An emitted step carrying `name:`, and a sequence or a nested repeat in a named repeat's `emit:`, are `REPEAT_EMIT_INVALID`; a step written with `__emitted` is `REPEAT_POSITION_INVALID`. The SDK adds the one index-path renderer (`renderIndexPath`, `indexLiteral`, `memberIdentity`), the emitted-step identity (`EmittedStepIdentity`, `emittedStepIdentity`, `stepLabel`, `stepJournalPath`, `fileStepResult`), and `stepPath` accepts a `{ key }` qualifier: the step engine journals an emitted step under `<list path>/<repeat>['<key>']` (or `[<index>]`), so a resumed durable run replays each element by its key, and `ERR_STEP_NAME_REQUIRED` now means a step with neither `name` nor `__emitted`.

  Inside a template body the CEL `resources` record holds the body's own entries over the defining module's readings, under the module's rules: a step or any other site of the body reads a sibling (`resources.server.url`, `resources.tally.status.runs`) typed from its kind, a family is a map from element key to member reading (`resources.crons[each.key].status.lastRun`, `string` keys typed, `int` keys of a list source open), a body name shadows a module resource of the same name as its `!ref` does, a reading republished after a member runs is seen on the next read, and a compile-eval read of a non-Provider sibling's observed state is `OBSERVED_STATE_IN_STARTUP_FIELD`. A module resource reading a body's entry is `CEL_UNKNOWN_FIELD`. The kernel publishes each entry into an instance-own record layered over the module's at read time, one write per member whatever the family's size. A status read through a family's index (`resources.crons[k].status.x`) is judged like any other status read, and the editor's scope query, a body's loop sources and a choice's conditions see the body's entries too. The analyzer exports `bodyResourcesFor`, `templateBodyResourcesOf` and `analyzedKind`. A body entry's startup read of a `Telo.Provider` sibling's observed state, plain or through a family's index (`resources.eps['a'].status.port`), is evaluated when the entry is created, after the provider, where it failed at run with `no such key` while `telo check` was clean.

### Patch Changes

- 9c17f98: A kind that implements an abstract both directly and through its parent is now listed once in the "known implementations" of a reference-kind mismatch.
- 769b40d: An integer a consumer writes now reaches CEL as an integer inside a template body, as `telo check` already typed it: `self.factor * 10` and `each.value.factor * 10` over a declared `integer` no longer fail at run with "no overload of * takes (double, int)". `self`, a loop's binding and the values a choice or repeat is decided over are read through the schema the kind declares (a map's values and a list's items included), and a collection with no declared type follows the rule a pure step's literal `value:` does. A bare `self.<path>` forwarded into an entry still reaches its controller as written. `@telorun/sdk` exports `literalStepValue`, the literal rule the step engine already used.
- 9c17f98: A literal text a template body writes is judged in the language of the library that wrote it in each consumer's check as well, as the kernel settles it: a Polish body's `few` / `many` plural cases no longer report `MESSAGE_PLURAL_CATEGORY_INVALID` at an English application that uses the kind. A text the consumer forwards into the body is still judged in the consumer's language.
- Updated dependencies [769b40d]
  - @telorun/templating@0.126.0
  - @telorun/cel@0.126.0

## 0.125.1

### Patch Changes

- @telorun/cel@0.125.1
- @telorun/templating@0.125.1

## 0.125.0

### Minor Changes

- 8a09248: A library whose manifest lies inside the directory of the module being published now ships inside that module's OCI artifact instead of as a separate sibling artifact. `telo publish` keeps its import relative and pinned (`./chat#sha256-…`), places its manifest in the parent's manifest layer and pushes its own layers into the parent's repository; an import leaving the root still points at a separate artifact. The runtime resolves such an import to `oci://<host>/<repo>@sha256:<parent digest>/<path>`, checks it against the pin and materializes it inside the parent's directory; `telo install` and `telo package` record the parent's digest in `.origins.json` and warm the nested layers. A library inside another module's directory imported from outside it is refused at publish (`import_nested`), and `telo release` refuses a workspace module that ships inside another. Digest-addressed cache entries are now spelled `sha256-<hex>` (Windows-safe), and a tag spelled like a digest is refused. The Rust kernel refuses a relative import inside an artifact with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.

### Patch Changes

- @telorun/cel@0.125.0
- @telorun/templating@0.125.0

## 0.124.0

### Patch Changes

- @telorun/cel@0.124.0
- @telorun/templating@0.124.0

## 0.123.1

### Patch Changes

- 7b1f7d5: `DUPLICATE_IMPORT_ALIAS` no longer fires across two different instances of the same-named module reached through different sources in one graph (a local checkout alongside its own published artifact) — a diamond the kernel already tolerates as two module scopes. The check now keys on the declaring instance, not just the declaring module's name, so only an alias actually repeated within one file still errors.
  - @telorun/cel@0.123.1
  - @telorun/templating@0.123.1

## 0.123.0

### Minor Changes

- da3791b: A catch list's context marks the members that carry the caught failure with the new annotation `x-telo-caught-member: code | data`, on a member reached through `properties` from a binding of the `x-telo-context` beside `x-telo-outcome-list: catches`. Catch-list analysis no longer reads a binding named `error`: a `when:` proves coverage when it compares any chain reaching a `code`-marked member with code literals (`==`, `in [...]`, joined by `||`), so `problem.code == 'X'` covers `X` as `error.code == 'X'` does, and inside each entry every `data`-marked member is typed as the `data` of the codes the entry matches (intersected when several, the declared schema where the union is unbounded or empty), so `CEL_UNKNOWN_FIELD`, `CEL_TYPE_ERROR`, completion and hover come from the ordinary check. The side pass that checked `error.data.<field>` chains on its own is gone, so its findings now read `'error.data.<field>' is not defined`. A mark anywhere else — an `x-telo-error-context` included — or a `code` mark on a member that is not a string is the warning `CAUGHT_MEMBER_MISPLACED`, a catch list whose context marks no `code` is the warning `CAUGHT_MEMBER_MISSING`, and a value other than `code` / `data` is `SCHEMA_VIOLATION`.

  The core migration `caught-member-marks` (`DEPRECATED_IMPLICIT_CAUGHT_MEMBER`) marks the `code` and `data` members of an unmarked `error` binding in a catch list's context at load, so a published module keeps proving coverage and typing `error.data`, and gives a published `notFoundHandler.catches` that declares no context the context `http-server` 0.39.1 binds there at run time (`request`, and `error` with `code`, `message` and `data`, marks included), so a `when:` there proves coverage instead of being reported as never evaluated. The migration vocabulary gains the `add-key` operation (writes a scalar, or a mapping of plain data, under a key the matched mapping does not hold, refusing an occupied one; `telo migrate` renders a mapping fresh in the style of the mapping it joins) and the `ancestor` and `withoutKey` selectors. Editors offer `x-telo-caught-member` on a member of a context binding.

- 3a59a93: `telo check` follows a child application's source and holds what a resource hands it to the child's declarations. A new annotation, `x-telo-application-source: { variables?, secrets?, ports?, needs? }`, marks the top-level string field naming the application a resource runs, each key a JSON Pointer to the map feeding that block of the child. The loader resolves the source as it resolves an import and loads the child's graph (`LoadedGraph.applicationSources`); the analysis then reports, at the field, `IMPORT_UNRESOLVED` / `INVALID_IMPORT_SOURCE` / `INVALID_IMPORT_TARGET` for a source that cannot be obtained or is not a `Telo.Application`, `APPLICATION_INPUT_UNDECLARED` for a map key the child does not declare, `SCHEMA_VIOLATION` for a literal its declaration refuses (an expression is typed against it — for a resource declared at the top level only: an expression handed to a child declared in a `with:` scope or inline in a step is not type-checked against the child's declarations, while its literals are), and for a need `REFERENCE_KIND_MISMATCH` (a `!ref` to anything but a need or fulfilment of the child's type), `NEED_FORWARD_INCOMPATIBLE` (a need stating less than the child's) and the field-map refusals. A resource is judged wherever it is declared — at the top level, in a `with:` scope, or inline in a step. A durable directory forwarded whole to two child applications, or to a child application and a library import, is `NEED_DIRECTORY_FORWARDED_TWICE`. The child declarations reach the analysis beside the flattened set, as `AnalysisOptions.applicationSources` (`collectApplicationSources(graph)`), and the loader recognises an annotated kind by resolving each resource's kind through the declaring file's imports. A malformed annotation is `APPLICATION_SOURCE_ANNOTATION_INVALID`. The kernel's load runs the same analysis, so such a run is refused before anything starts, and its analysis cache covers every child file.
- da3791b: A failure now carries two messages: `message`, the developer's, for logs and traces, and `displayMessage`, the text a person is shown for it, as a text record in the language it was written in. `throws.codes.<CODE>.displayMessage` declares a code's display message — a `Text` in the module's `lang:` whose placeholders may name only the required string or number properties of the code's `data` schema, stated by the new annotation `x-telo-text-values-from: "0/data"` (`MESSAGE_PLACEHOLDER_UNBOUND` / `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`, refused at registration by both kernels too). Where an error leaves a dispatch of the declaring kind, the kernel attaches it as `InvokeError.displayMessage` unless one is already attached, after holding `data` to the code's `data` schema — a mismatch is `ERR_OUTPUT_INVALID` naming the original code. The runtime's own codes (`ERR_INPUT_INVALID`, `ERR_OUTPUT_INVALID`, `ERR_CONTRACT_UNRESOLVABLE`, `ERR_SCHEMA_PROJECTION_UNRESOLVED`, `ERR_FUNCTION_FAILED`, `ERR_PREDICATE_NOT_BOOLEAN`) carry built-in English display messages, kept as data under `sdk/error-codes/`, printed by `telo builtins ERR_INPUT_INVALID` and carried as the `errorCodes` section of the `Telo.Builtins` archive; a catalog translating one is never `MESSAGE_TEXT_UNUSED`. Every catch context's `error` gains `displayMessage`, a nullable text record, beside `message`.

  A `throw` step is `{ code, message?, displayMessage?, data? }`. `message` stays a string and may be computed; `displayMessage` is a literal `Text` whose placeholders name members of `data`, or a caught error's `error.displayMessage` — any other expression is `TEXT_ARGUMENT_COMPUTED` at check and `ERR_TEXT_ARGUMENT_COMPUTED` at run. Without `message` the developer message is the display message formatted with `data`, else the code. A `throw` inside a `catch:` records the caught failure as its `cause`, written in the log record's cause chain. The new step `rethrow: {}` re-raises the caught failure unchanged — code, messages, data, cause and stack — and is legal only inside a `catch:` (`RETHROW_WITHOUT_CAUGHT_ERROR` at check, `ERR_RETHROW_WITHOUT_CAUGHT_ERROR` at run, in a `finally:` or outside every `catch:`); its throw-union contribution is the enclosing `try`'s.

  A literal `throws.codes` list is now legal on a kind of every capability; only an invocable's or a runnable's feeds throw unions and ceilings, and `inherit` / `passthrough` stay limited to them.

  Controllers read a kind's display message for a refusal outside any dispatch with `ctx.declaredDisplayMessage(code, data)`. A Rust controller's `ControllerError` gains `data` and `display_message` (`with_data`, `with_display_message`), carried through the C ABI and the napi bridge; the controller protocol's error payload gains an optional `displayMessage` member within `telo-7`, and `ctx.declaredDisplayMessage` is its new message `Throws.DisplayMessage`.

- da3791b: A finding about a refused value is now written in one closed vocabulary, kept as data under `sdk/issue-keywords/` (one file per keyword, `{ keyword, params }`, copied in by the root `prepare`): each finding is `{ pointer, keyword, params }` — a JSON Pointer to the value, the JSON Schema keyword violated with only the params its entry names, and anything outside the vocabulary `invalid` with none — and carries no prose. `@telorun/sdk` exports `valueIssue(pointer, keyword, params)`, `issueKeywords()`, `jsonPointerSegment` and `formatDisplayMessage(record, data)`, the one formatter of an error's display message in its own language that a `throw` step's default developer message and a transport's problem `detail` share. The vocabulary is read by the Node runtime only; the Rust kernel embeds no copy and the `Telo.Builtins` archive does not carry it.

  Breaking: the `issues` an `ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID` carries for a value type that does not build at a contract boundary or in `ctx.readPlainEncoded` are `{ pointer, keyword: format, params: { format: <type name> }, code }`; `path`, `message` and `reason` leave the entries and stay in the error's message, and the value itself is the empty pointer. A schema refusal in `ctx.readPlainEncoded` carries its findings the same way — `format` for a value type that does not read, `required` with `missingProperty` (the pointer naming the property), anything else `invalid` — in place of `{ path, message }`. The analyzer's `SchemaIssue` gains `pointer`, the issue's place as a JSON Pointer.

### Patch Changes

- f55cc35: `telo check` now refuses two manifests it used to pass and the runtime refused at boot. A resource whose kind is spelled with the name of a module only a dependency imports (`kind: SQLite.Connection` in an application that imports a library which imports `SQLite`) is `UNDEFINED_KIND`, naming the alias to add or, when the module is imported under another alias, the spelling to write; and an alias that resolves is the only module its kind is looked up in. A read of an undeclared resource in a field with no CEL context of its own (`file: !cel "resources.dbFile"` on a connection) is `CEL_UNKNOWN_FIELD`, as it already was inside step bodies; a template's forward views, which nothing publishes, are no longer offered in that message's list of available names. A member read the type checker refuses is reported once, where a step body reported it twice. `telo module manifest oci://host/repo` with no version reads the newest published version instead of asking for a `latest` tag no module publishes.
- 3a59a93: An expression in an import's field-by-field `needs:` supply reads the importing module's `variables` / `secrets` again. When the import's own `variables:` map held a `!cel` value, the supplied values were typed as the module's declarations, so reading any other declared variable was refused with `CEL_UNKNOWN_FIELD` (`"scratch" is not declared here (declared: workspaceDir)`) by `telo check` and at the kernel's load alike. Only a `Telo.Application` / `Telo.Library` document now declares those blocks; on any other document a `variables:` / `secrets:` field is values handed to something else.
- Updated dependencies [f55cc35]
  - @telorun/templating@0.123.0
  - @telorun/cel@0.123.0

## 0.122.0

### Minor Changes

- 76a2de5: `telo check` judges what an expression's value is known to be, not only its CEL type's base: a list's element type against the slot's `items`, a map's value type against its members, and — read off the expression itself — a list literal's elements, a map literal's keys and values, a module call's declared result, the elements both sides of a list `+` contribute, and either branch of `?:`. A literal tool message without `toolCallId` concatenated onto a function's message history is now `CEL_TYPE_ERROR` at the argument rather than `ERR_INPUT_INVALID` at run, and a conflict lying wholly beneath a value type's type argument is `CEL_TYPE_ARGUMENT_MISMATCH`. Union slots are read with their shared keywords applied to every branch. The schema comparison now also refuses a value whose listed values (`const` / `enum`) a slot allows none of, and a member the value always carries where the slot declares it `false`; a required member whose own schema declares a `default` is read as filled where an expression fills a resource's field or a call's argument, as the runtime fills defaults there before validating — never in a comparison against an ancestor's contract, which nothing fills.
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

- 76a2de5: A named shape that names another shape — with `!ref`, `telo://Self/<Type>` or the canonical `telo:<Module>/<Type>` — is now read beneath that reference by `telo check`, at call sites and by every validator, as the kernel already reads it: a literal violating the nested shape (a tool call with no `id` inside a message) is reported where it is written. A nested `!ref` that names nothing is reported once, as `SCHEMA_TYPE_REF_UNRESOLVED` at the shape.
- 76a2de5: A resource or referrer rule is reported as over its evaluation budget only when a subject is left unjudged: the budget is checked before the next evaluation, so one slow evaluation of the last subject (a cold first call on a loaded machine) no longer reports a rule that checked everything as stopped.
- 76a2de5: A named shape a library exports is read by its importers exactly as when it is not exported: its own `!ref`s resolve in its declaring module and the shapes they name are carried with it. Before, exporting such a shape left its references unresolved, so an importer's call sites against a contract naming it were silently unchecked, or `telo check` aborted with an uncoded "does not compile where it stands" error when a value slot typed by it held an expression beside a failing union. The stand-in judge also resolves a reference exactly as the whole-schema validation did.
- 76a2de5: The stand-in judge's schema-node validator now requires a `resolveReference` hook, and the kernel supplies one answering from its primary validator — so a union decided through a schema only the primary instance holds is judged at resource creation instead of failing with "does not compile where it stands".
- Updated dependencies [327907c]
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

- a6d17ff: `x-telo-context-element-from-item` takes a Relative JSON Pointer from the object holding the field the region is declared on (`0/rows` a sibling field, `2/rows` a member two levels up), and the chain at the named field is typed exactly as at its own site, every region covering it merged — so a list column's `row` is typed from a `rows` chain rooted at a binding of an enclosing region. A pointer outside the grammar is `SCHEMA_VIOLATION`; one that climbs above the resource or the named shape, names an undeclared member, lands at or beneath the region's own field, or names a field that declares no `x-telo-eval` is `ELEMENT_FROM_ITEM_INVALID`. The bare field name earlier releases wrote is rewritten to `0/<field>` at load by the core migration `element-from-item-relative-pointer`, with the warning `DEPRECATED_ELEMENT_FROM_ITEM_FIELD`.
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

- 832f24b: A resource rule's `in:` pointer may name several collections: `*` is every item of a list or value of a map, and a group followed by `)*` repeats zero or more times — the eval-path grammar's repeated group spelled as pointer segments, with `|` between alternatives (`in: /navigation/items(/*/items)*`) — so one rule visits every entry of a tree of unknown depth and anchors each violation at that entry. The strict half follows local and named-shape `$ref`s and union branches through the kind's schema, and refuses a group that reaches nothing (`RESOURCE_RULE_INVALID`). A key holding `(`, `)` or `|` cannot be named.
- 84f7424: `telo describe <manifest>` prints what an application or library does, read from its manifest with nothing booted: its inputs and the fields reading each, what it starts, every entry point labelled by what selects it with what its handler can throw and which `catches:` entry renders each code, and what nothing reaches; `-o json` prints the `outlineVersion: 1` document. Every value in it is carried as written in one encoding: a JSON scalar or array is itself, an expression or a reference is `{ tag, source, type? }`, and a literal mapping is `{ map: { … } }` at every depth, so a literal never reads as an expression; the analyzer's `readWrittenValue` reads it. An expression in an entry point's or a row's `match` carries its `type` like any other value, while the module graph's own `match`, from which row ids derive, carries none, so an id never moves when a type does. The text form quotes every string inside a list or a mapping, so a literal string spelling `!cel "x"` or `{a: b}` cannot read as an expression or a mapping. A manifest `telo check` refuses has no outline: its errors go to stderr, stdout stays empty, and the command exits 1.

  The analyzer's `ManifestAnalysis.outline(deps, options)` builds that document over the module graph's own arguments, each item carrying the module graph's id; `ManifestAnalysis.moduleGraph` now keeps its graph only for the same `deps` and `options` objects. The `catches:` coverage check reads one catch ladder per code, so a code rendered by a catch-all on one enclosing server and by a named entry on another is covered, where before it was reported uncovered.

  The need table lists a root's own needs whatever the root's kind. Under a Library root, every need reaching it unsupplied — its own included — is an entry of the new supply form `importer`, each field carrying `required` and `sensitive` and no environment name, and `environment` is empty: a library reads nothing from the environment, its importer supplies it. `NeedTableEntry` is now a union discriminated by `supply` (`NeedSuppliedEntry`, `NeedEnvironmentEntry`, `NeedImporterEntry`), `environment` is typed `NeedEnvironmentEntry[]`, and `NeedField` is the per-field shape `NeedEnvField` extends. A module graph row and a call-graph step node carry `predicateField`, the field holding `predicate` (`if`, `while`, `switch`, a dispatch's `when`; a boot target's `when`).

- a6d17ff: A kind can mark a text catalog set: `x-telo-text-catalog-set: true` on a node of its `schema:` says the catalogs at and beneath it form one lookup set — every `TextCatalog` written there, and the catalogs in the configuration of each resource a reference there names, through that resource's own catalog sets, each resource once. One text and context translated twice in one language across the set is `MESSAGE_ENTRY_DUPLICATE`, keyed by the message core's identity (so a nested plural source and the plain pattern it reaches through `other`, `{ $n }` and `{$n}`, `pl` and `PL` are one), reported at the reference — or inline catalog — that brings in the later occurrence: by `telo check` for the entry's own resources — at the top level, as members of a `with:` scope and as entries of a template body — and, for a library's resource input, at each import supplying it; by the kernel before the holder's controller is created (`ERR_MESSAGE_ENTRY_DUPLICATE`). A mark whose value is not `true` is `SCHEMA_VIOLATION`, and one reaching neither a catalog nor a reference slot, or nested under another, is `TEXT_CATALOG_SET_INVALID` — at the kind, at the import reaching a dependency's, and when the kernel registers the definition (`ERR_TEXT_CATALOG_SET_INVALID`). The Rust kernel refuses a resource whose kind marks one (`ERR_UNSUPPORTED_MANIFEST_FEATURE`). The analyzer exports the reader both halves use: `textCatalogSetProblems`, `textCatalogSetMembers`, `textCatalogSetDuplicates`, `declaresTextCatalogSet`.

  A kind whose whole schema is the `TextCatalog` fragment now has its catalog judged by `telo check` as any catalog is (every `MESSAGE_*` catalog code and `MESSAGE_TEXT_UNUSED`), read from what its resource writes beside `kind` and `metadata`. An expression above a catalog slot — a list of catalogs computed whole — is `MESSAGE_ENTRY_COMPUTED` at the expression, by `telo check` and by the kernel before evaluating it (`ERR_MESSAGE_ENTRY_COMPUTED`), as is a catalog a template body or a `base:` mapping computed before handing it on; a bare `self.<path>` forward is not computed. The analyzer exports `catalogsComputedAbove`, `siteValueOf` and `catalogComputedProblem`.

  What a consumer hands a template body's entry with a bare `self.<path>` — a catalog, or a reference to one — joins the set the entry writes itself: `telo check` judges the two as one set and reports a duplicate at the consumer's own path, and the kernel reads each reference as the template forwarded it, so the same duplicate is refused at run. A bare `self.<path>` at a catalog slot of a body entry is no longer `MESSAGE_ENTRY_COMPUTED` at the library defining the body.

- a6d17ff: The text walk records a text only where its fragment admits the value: a string where the fragment takes one, an object only when it holds every required member of one of the fragment's closed object branches and nothing else. A `Text` that is one alternative of a union beside an object shape — a text, or a text with values of its own — is therefore read by the branch that holds it in both halves; before, the kernel judged the whole object as a `Text` and refused it at boot (`ERR_MESSAGE_SYNTAX_INVALID`) while `telo check` was silent. An expression at such a union is evaluated first and its result read by the same rule.

  New annotation `x-telo-text-values: { <name>: <schema> }` on a `Text` or `Message` node declares the values whoever shows the text formats it with (`{}` for none). A placeholder or plural selector the text reads that is not declared is `MESSAGE_PLACEHOLDER_UNBOUND`, and a selector over a value declared as a string `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED` — by `telo check` for a literal text, by the kernel for a text an expression computes (`ERR_`-prefixed). The annotation on a node that is no text, naming a value typed as neither a string nor a number, or on a text a values pairing (`x-telo-text-values-for`) already binds is `TEXT_VALUES_INVALID` — at the kind, at the import reaching a dependency's, and when the kernel registers the definition (`ERR_TEXT_VALUES_INVALID`). Completion offers it in a kind's schema and in a data schema. The analyzer exports `textValuesProblems`, `judgeDeclaredValues`, `declaredValueKinds`, `fragmentAdmits` and `declaredTextValuesOf`.

  New built-in fragment `telo://manifest#/$defs/TextRecord`: the closed record `{ text, context, lang, computed }` a controller receives for a `Text`, for a schema typing text that is already a record (a renderer's wire, a controller forwarding what it received). The text walk never enters one.

- 84f7424: `x-telo-topology-role` is read by one reader (`topologyRoleOf`, `entryListsOf`, `rootMatchersOf`, `TOPOLOGY_ROLES`) with a closed vocabulary; a value outside it reads as no role. A `matcher` may now also sit on a top-level property of a kind whose top level reaches a trigger slot outside its entry lists, and the module graph carries those values as `match` on each such trigger edge. A matcher's value is carried as written in both places: a list in written order, an expression as `{ tag, source }`, a reference — decided by the kind's reference sites — as `{ tag: "ref", source }` with the `!ref` text, and an object element of a matcher list as `{ map: { … } }`, the written-value encoding the outline shares (`readWrittenValue`, `WrittenValue`). An entry row's id follows every matcher, so a mount with `hostnames` gets a new id, which stays put when mounts are reordered. A matcher anywhere else is the warning `TOPOLOGY_ROLE_MISPLACED`, and a role outside the vocabulary the warning `TOPOLOGY_ROLE_UNKNOWN`, which suggests the nearest role; both are reported at the kind. Completion offers the role values.

### Patch Changes

- ad5633d: A reference slot declared under a property name that contains a dot (a `Ui.DesignTokens` token such as `font.body`) is now found. Before, the name was read as two nested keys, so an inline declaration written there passed `telo check` and was refused when the application started, and a `!ref` to a missing resource there passed `telo check` and failed at boot. Now the inline declaration is extracted and created like any other, and the missing reference is `UNRESOLVED_REFERENCE` at that key. An extracted declaration's `metadata.xTeloOrigin` gains `keysFromParent`, the keys and indices of where it was written, and its identity pointer is built from them (`brand#/font.body`). The analyzer's reach views gain the same places as segments beside their dotted spellings (`fieldKeys` on a reference, a declared reference and a position; `slotKeys` on a call-graph edge found through the reach), and inline extraction, scope enclosure and the zone passes compare places by those segments.
- 832f24b: A value outside a large enum is refused in one line: past 20 allowed values the message gives their count and the nearest ones instead of the whole list (`/name must be one of 1943 allowed values; did you mean 'house'?`), the same in `telo check` and at runtime. A union whose alternatives include such an enum describes it by count too. An enum of 20 values or fewer reads as before.
- 832f24b: A recursive fragment reached from an inline contract (`outputType: { kind: Telo.JsonSchema, schema }`, likewise `inputType:` and the other schema-valued keys) is now hoisted into the inline shape's `schema`, the object the kernel compiles. Before, it was hoisted beside `kind`, so `$ref: "telo://manifest#/$defs/TextRecord"` there passed `telo check` and every dispatch failed with `can't resolve reference #/$defs/telo:Message`. An inline declaration at a schema-valued key is now expanded as a document of its own kind.
- a6d17ff: `INVALID_REFERENCE` now says what the slot takes instead of asking for `kind` and `name` fields: an object at a reference slot that is neither a `!ref`, an inline declaration nor a value the slot accepts is reported with each value the slot's schema accepts (by title and type), a `!ref <name>` to a resource of the slot's kinds, and an inline `{ kind: … }` declaration of one, kinds spelled through the reading module's imports.
- ad5633d: A text with context written where a text or a text with values is accepted (`Ui.BoundText`, `{ text: Open, context: page }`) reaches its controller as one record. The text walk descended the text-with-values branch too, which the value cannot hold, and recorded a second text inside the first, so the controller received a record nested inside a record — a view failed with `ERR_OUTPUT_INVALID` at `/text/text` and a page node drew `ERR_UI_NODE_INVALID`, while `telo check` passed. The walk now skips a union branch that requires a member the value lacks, or is closed against one it holds.

  A named shape that `extends` another is typed with its inherited members wherever a `!ref` to it is nested inside another shape (`items: !ref Child`). `telo check` registered the shape as written and reported `CEL_UNKNOWN_FIELD` for every inherited member read through such a reference, while the kernel accepted it. Parents resolve as the kernel resolves them — `<Module>.<Name>` names that module's shape, a bare name the declaring module's own — including a parent in an imported library that no exported declaration reaches.

- Updated dependencies [a6d17ff]
  - @telorun/templating@0.121.0
  - @telorun/cel@0.121.0

## 0.120.1

### Patch Changes

- Updated dependencies [f59cacb]
  - @telorun/cel@0.120.1
  - @telorun/templating@0.120.1

## 0.120.0

### Minor Changes

- cc1a84e: `telo run <app> --help` now also lists, under `Environment:`, every `variables:` / `secrets:` / `ports:` entry read from an environment variable alone — its type, its default or `required`, and the input it fills — so an application with no command-line arguments no longer answers with a bare `Usage: <name>`. A secret shows only its type and whether it is required. An application declaring `needs:` gets a last line naming them and pointing at `telo needs report`. `renderApplicationUsage` returns the same text.
- cc1a84e: An `env.files` entry in `telo-workspace.yaml` may now be `{ name, sensitive }` beside a bare filename; with no `files:` declared, `.env.local` is sensitive and `.env` is not. An unknown key in an entry is `WORKSPACE_UNKNOWN_KEY` and a wrong type `WORKSPACE_INVALID_VALUE`, both inside `env:`, so `telo run` refuses on them; an older telo refuses the object form the same way. `telo env template` writes secrets and sensitive need fields to the last sensitive entry and everything else to the last other one, refuses naming `env.files` when the workspace declares no entry of the kind needed, and warns about every sensitive file it wrote that git does not ignore. `telo run` warns when a secret or sensitive need field takes its value from a file not marked sensitive (`[env] secret DB_PASSWORD is set in ./.env, which env.files does not mark sensitive — move it to a sensitive file`) and proceeds. The env-file walk, the marker's `env:` block and the env-file format now live in the analyzer as browser-safe exports — `resolveWorkspaceEnv` over one injected read, `parseEnvFile` (reading every file as `dotenv` 17 does), `spellEnvFileValue`, `setEnvFileValue` / `appendEnvFileValue` / `appendEnvFileLines` / `clearEnvFileValue`, `classifySensitiveEnvFiles`, `envFileDestination`, `sensitiveEnvironmentInputs`, `sensitiveValueFindings` — and the CLI no longer depends on `dotenv`. `DEFAULT_ENV_FILES` and `EnvSettings.files` are now lists of `{ name, sensitive }`. The editor completes `name` / `sensitive` inside an entry and `true` / `false` for the mark.

### Patch Changes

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

### Patch Changes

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

- Updated dependencies [f3071ab]
  - @telorun/cel@0.117.0
  - @telorun/templating@0.117.0

## 0.116.0

### Minor Changes

- f72827b: A `Telo.Provider` reports observed state from `init()`, and that status is readable in another resource's startup (compile-eval) fields. A provider has no `run()`, so its `init()` is where it becomes what it provides: it may acquire external resources there when each acquisition is an effect whose inverse releases it completely, and `ctx.setStatus(...)` there is no longer `ERR_OBSERVED_STATE_BEFORE_START`. The report is published when `init()` returns and discarded with an attempt that fails or defers. `telo check` no longer reports `OBSERVED_STATE_IN_STARTUP_FIELD` or `OBSERVED_STATE_NEVER_RUN` for a read whose target's effective capability (through `extends`) is `Telo.Provider` — except a provider declared in a `with:` scope, which is created when the scope opens and stays `OBSERVED_STATE_IN_STARTUP_FIELD` (naming the scope) in a scoped sibling's startup field; the read stays typed and closed, so a misspelled field is `CEL_UNKNOWN_FIELD`. Such a read is an init-order edge: the producer — or the import a `resources.<Alias>.<name>.status` read crosses — is initialized first, a loop of such reads is `DEPENDENCY_CYCLE`, and the kernel defers a reader whose producer has not initialized yet with `ERR_LOCAL_REF_PENDING`. Every other capability keeps the old rules, and a read whose target resolves to nothing is still refused. A kind declaring `status:` now publishes its reading even when its controller has no `snapshot()`.

### Patch Changes

- f72827b: CEL inside a folded block scalar (`>`, `>-`) or a quoted or plain scalar spanning several lines is located on the characters the author wrote. Before, every node's range in such a body was shifted, so editor colouring, hover, go-to-definition, CEL diagnostics and rename landed on the wrong text.
  - @telorun/templating@0.116.0
  - @telorun/cel@0.116.0

## 0.115.2

### Patch Changes

- 091f35d: A resource whose reference is written through an import alias is created after that import. An import that takes a resource input (`resources: { hub: !ref hub }`) is created after the resource it is handed, and a caller declared with no dependency of its own used to be created ahead of it; the plain-encoded literals of its call — an RFC 3339 instant at a `Telo.Timestamp` input, base64url text at a `Telo.Bytes` one — were then never read against the target's declaration, and the call was refused with `ERR_INPUT_INVALID`. The kernel also reads those literals again the next time such a resource is created when a call target had not resolved, instead of treating the resource as read.
  - @telorun/cel@0.115.2
  - @telorun/templating@0.115.2

## 0.115.1

### Patch Changes

- Updated dependencies [9fe8a24]
  - @telorun/cel@0.115.1
  - @telorun/templating@0.115.1

## 0.115.0

### Patch Changes

- Updated dependencies [e4e9203]
  - @telorun/cel@0.115.0
  - @telorun/templating@0.115.0

## 0.114.0

### Minor Changes

- 4761218: **A context binding can be typed from a list the resource's own accessor names.** `x-telo-context-element-from-item: "<field>"` on an `x-telo-context` property types that binding as the element of the collection the enclosing array item's `<field>` points at, where the field holds a plain chain rooted at another binding of the same context (or at `inputs`). A kind whose entries each name their rows (`rows: !cel "result.files"`) gets `row` typed per entry, so a member the element does not declare is `CEL_UNKNOWN_FIELD` in the columns beneath it. A chain that cannot be followed to a collection leaves the binding untyped and reports nothing. `x-telo-context-element-from` is unchanged.
- e314d27: A CEL binding typed from a sibling reference (`x-telo-context-ref-from`) reads that reference on the object holding the annotated field, and nowhere else. A context declared on a field of a plain nested object is therefore typed — `approver.invoke` for a context on `approver.result` — where the binding used to be left open: a misspelled member (`result.verdct`) and a leaf of the wrong type passed `telo check`. A mapping that was open can now be refused. Hover and go-to-declaration on such a binding resolve the same way. A context on a nested object that read its reference on the enclosing array item is no longer typed from it.
- 4761218: **A rule reads an accessor field as its binding.** In `x-telo-resource-rules` and `x-telo-referrer-rules` alike, every declaration a rule binds — `self`, `this`, a declaration reached through `resolve:`, `referrer`, `peers`, `entry`, and an inline declaration beneath any of them — is read with each `x-telo-eval: accessor` field as what its controller receives: `{ root, path }` for a `!cel` chain, `{ value }` for a literal. Before, such a field read as an expression not known until creation, so every rule reading one, and every `resolve:` or `peers:` over a collection whose entries hold one, reported `RESOURCE_RULE_SKIPPED` / `REFERRER_RULE_SKIPPED` and never ran. A skip remains for a value that really is computed: an expression in a compile- or runtime-evaluated field the rule reads, one in an entry's own data beside a reference, and an accessor field holding anything but a plain chain or a literal. BREAKING for a rule that read a LITERAL at an accessor field: it now reads `{ value: <literal> }` rather than the literal itself. The binding is written by one function, exported from the analyzer as `withAccessorBindings`, which the kernel now delivers a controller's accessor fields with (what a controller receives is unchanged). In a template body's entry, an accessor field holding an expression that reads only `self` is read by a rule as a literal of unknown value — `{ value }`, never `{ root: "self", … }` — so a rule reading that inner value is skipped.

### Patch Changes

- 4761218: **A `!cel` argument is typed where the target's input is derived from a type it names.** An input contract node carrying `x-telo-value-schema-from` resolves to an `allOf` of the types reached, and the walk pairing each expression with its slot read a node's own `properties` only — so every expression beneath such a node met an empty slot and a mistyped one reported nothing, an accessor chain included. A member or an item is now read from every `allOf` conjunct that declares it: an expression whose type a reached type refuses is `CEL_TYPE_ERROR` at the argument, naming the target's declared inputType, and a leaf several conjuncts declare is reported once. A manifest passing an expression of the wrong type to such a target, which failed at dispatch with `ERR_INPUT_INVALID`, is now refused by `telo check`.
- e0dc0bf: **A resource rule runs over a declaration another module exported.** A rule's `resolve:` (and a referrer rule's `peers:`) binds the declarations a resource's reference slots name, and a rule then reads members of the references those declarations hold in turn (`n.table.name`). For a local declaration such a reference is `{ kind, name, alias? }`; for one a library exported it was still the `!ref` tag its author wrote, because the pass that rewrites references does not walk a dependency's declaration. So the rule failed to evaluate — `RESOURCE_RULE_INVALID`, "no such key", a warning anchored at the import — and every violation it would have found went unreported until boot. A bound declaration that is a dependency's is now read with each reference it writes resolved in the scope of the module that declared it, in the same form; a reference that resolves to nothing there is left as written. An application listing node types, tables or any other instances a library exported in its own resources is now checked by the rules that read through them.
  - @telorun/cel@0.114.0
  - @telorun/templating@0.114.0

## 0.113.0

### Minor Changes

- 2aec2f7: A resource rule whose `in:` or `resolve:` pointer names a field the kind inherits is accepted wherever the parent is declared. Before, the pointer resolved only when the parent kind was registered ahead of the child, so a rule over a field inherited from a kind declared later in the same file, or in an imported module, was reported as `RESOURCE_RULE_INVALID` ("which this kind's schema does not declare") by `telo check` on the declaring library.
- 2aec2f7: **A template body's bare `self.<path>` may continue past a reference slot.** `model: !cel "self.model.schemas.list"`, where `model` references a resource whose own `schemas.list` is a reference, hands the entry what that resource was declared with there — the live instance for a reference, the value for plain data. The kernel continues in the referenced resource's declaration wherever its instance has no such member; before, the path yielded nothing and the entry failed creation as missing a required field. `telo check` builds the same view — the forwarded value is checked as the entry's own field and reported at the reference the consumer wrote — when the referenced resource is declared in the consumer's own module, and `TEMPLATE_FORWARD_INCOMPATIBLE` judges such a path against the schema of the kind the slot names.

  **A rule's `resolve:` reads a named shape with its parents folded in.** In `x-telo-resource-rules` and `x-telo-referrer-rules`, a referenced `Telo.JsonSchema` declaring `extends:` binds with the inherited properties and `required` in its `schema`, as every other reader of a shape sees it. A rule such as `this.property in self.model.schema.properties` reported an inherited property as undeclared; it no longer does.

### Patch Changes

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
  - @telorun/templating@0.112.0
  - @telorun/cel@0.112.0

## 0.111.0

### Patch Changes

- Updated dependencies [587220a]
- Updated dependencies [587220a]
  - @telorun/glob@0.3.1
  - @telorun/cel@0.111.0
  - @telorun/templating@0.111.0

## 0.110.0

### Patch Changes

- @telorun/cel@0.110.0
- @telorun/templating@0.110.0

## 0.109.0

### Minor Changes

- 3fe9d3d: The analyzer's CEL half now runs on `@telorun/cel`; `@marcbachmann/cel-js` is no longer a dependency of it. The editor's CEL symbols read the new engine's types with it, so completion and hover answer what `telo check` resolves, and the engine bundle declares `@telorun/cel` among the workspace packages it inlines.

  **A module's own names are NAMESPACES on the environment a site is read against.** Resolution used to be a rewrite applied to a parsed tree after the fact; a qualified call is now a node of its own, produced as the expression is READ over the name set, so every walk — access chains, the unused-declaration pass, the durable-nondeterminism pass, a callable's derived flags, a rule's condition — sees the resolved shape instead of re-deriving it. A namespace is declared **open**, with each reachable callable's declared result and no parameter list: whether a call reaches a function at all, and whether its arity and arguments fit, rest on the export gate, the dependency edge and a JSON Schema per parameter, which is `FUNCTION_UNRESOLVED` / `_NOT_EXPORTED` / `_NOT_CALLABLE` / `_ARITY_MISMATCH` / `_ARGUMENT_MISMATCH` — the analyzer's own verdicts, withheld by the engine by construction rather than suppressed after the fact.

  **A name a module declares that CEL cannot read as a namespace is filtered, not refused.** A module name, an import alias and a library's `metadata.name` are YAML scalars nothing lexes where they are written — which is what `INVALID_NAME` / `INVALID_TYPE_NAME` exist to report — so a set reaching the engine routinely holds `my-module`, and the engine refuses such a set whole. Letting that throw would turn one reportable name into a crash losing every other diagnostic in the file.

  **Reading never throws and never discards what it read**, so a `try { parse } catch` is now a check for one ranged diagnostic, and a scalar an author is mid-way through typing keeps its longest-prefix tree. Three verdict MESSAGES are the engine's own words now, with the same codes: an undeclared field reads `"dbb" is not declared here (declared: db)`, an operator with no overload `no "+" is declared over int, string`, and a repair the checker builds writes CEL's own string quoting (`a.b.startsWith("x")`).

  **A branded CEL value is a plain object, so two structural walks stopped asking the prototype.** `precompileDoc` and the plain-literal decoder rebuilt a container from its entries, which drops the symbol a duration, a uint or a timestamp carries its brand under — silently turning a decoded duration into a pair of numbers — where the class instance they were written against came back untouched. Both now ask `isCelRecord`.

  `steps` is registered as a closed record rather than a named type with an `in` operator of its own, since a record is a map with named keys and the standard library's `K in map<K, V>` already answers `'<step>' in steps`.

- 3fe9d3d: **An expression is never evaluated at or above a reference slot** — one rule, one static code, one runtime code, one shared reader for the position set.

  `TEMPLATE_REF_COMPUTED` is renamed **`REF_SLOT_COMPUTED`** and begins firing at a second position it never covered: an expression at or above a reference slot of a RESOURCE, in a field the kind evaluates at creation. A `Telo.Provider`'s whole root is implicitly compile-eval and providers in the standard library declare reference slots (`OpenAI.EmbeddingModel.request`, `OpenAI.ImageModel.request`), so a `!cel` written above one was accepted by every static check — a legal eval site, no concrete reference site left beneath it — and the kernel then expanded it at `create()` and left data at a `use: call` slot. The template-body message keeps its wording and its "forward it verbatim with a bare `self.<path>`" repair; the resource-level one drops that half, a resource having no enclosing instance to forward from.

  The runtime half is **`ERR_REF_SLOT_COMPUTED`**, raised at both expansion sites the kernel owns — a template body's `self`-expansion and the compile-eval expansion every resource's `create()` performs — **before** evaluating, and from the same reader the static verdict uses, so the refused positions are the reported positions by construction. It names the resource (and, for a template child, the owning template instance and the entry), the expression's path as written, the reference-slot pattern it holds, and the repair. Phase-5 injection still leaves a non-reference value at a reference site untouched and `ctx.resolveRef` still refuses one at dereference as `ERR_REF_UNRESOLVED`; that backstop is unchanged, and being lazy and conditional is why it could not be the refusal.

  **There was no kernel half before this.** The run failed — when it failed at all — on the CEL dependency's own internal refusal of a live instance inside a map literal, text that named nothing an author could act on and that Telo did not own. The agreement suite pinned that text, so swapping the CEL engine turned both of its runtime rows green with the defect still in place; pinning a dependency's internal error as a Telo refusal is what let the regression hide.

  Keyed on **provenance, never on shape**: a reference slot legitimately holds a `{kind, name}` reference, a live instance, an inline declaration, a value-branch scalar and — at a type slot — raw JSON Schema, all of which still create and run unchanged. The one exemption is a bare `self.<path>`, which a template body navigates rather than evaluates. Where `validate-references` would add a second, shapeless verdict about the same line (`must have string 'kind' and 'name' fields`), it now reads the same set and stays quiet — a slot the kind never evaluates still reports there.

- 3fe9d3d: A resource or referrer rule is no longer reported as defective for a subject nothing showed it, and one evaluation-time failure is one diagnostic.

  **An absent pointer stays absent in what a `resolve:` rule reads.** The resolver short-circuits a pointer that resolves to nothing by handing back the absent value, and the rewriter wrote the key regardless — so after `resolve: [/nodes, /relationships]` on a store declaring no `relationships:`, the subject carried a `relationships` key that existed and held nothing. `self.?relationships` answered _present_, `.orValue([])` yielded nothing, and the comprehension over it got a non-collection range: a rule whose optional-field guard was exactly right reported as a defect in the rule, over the consumer's manifest. The field now stays absent, which is the line `in:`'s subject walk and the peers binder already drew ("an absent collection is an empty one"), so all three subject views agree — absent means absent, never a present key holding nothing. Seven of the eight `RESOURCE_RULE_INVALID` warnings a census over 1196 manifests reported fell to this, every one a `GraphSql.Store` omitting `relationships:`; the stores writing `relationships: []` explicitly always evaluated, and both now answer the same.

  **A rule is not evaluated over a declaration its slot refuses, and reports nothing.** Where a reference names a resource of a kind the slot does not accept, the resource is already refused at that very slot (`REFERENCE_KIND_MISMATCH`) and the condition would read fields off a shape it was never shown — a language slot pointed at an orientation model, whose declaration carries no `code`. The binding fails with the new `kind-refused` reason, decided with the reference check's own acceptance rule, and that reason is reported by **nothing** — not `RESOURCE_RULE_SKIPPED` / `REFERRER_RULE_SKIPPED`, because coverage did not vary invisibly here and a second diagnostic about the rule's internals blames the kind's author for the manifest author's mistake. The eighth warning was this.

  **An evaluation-time rule failure is one diagnostic per rule, where the reader can act on it.** A rule that throws on a subject the static check could not foresee, or that exhausts its 50 ms budget, reported per site: one upstream defect produced 107 diagnostics across 99 lines, every one pointing at a line the reader does not own and cannot fix. It is now reported once per `(declaring kind, rule code)` per analysis, anchored where the reader can act on it, with its severity following from whether that reader can fix it: a **warning** at the `imports:` entry that brought the kind in, since a consumer cannot change a dependency's rule and an error there would block `telo check` on a line they do not own; an **error** at the rule's own declaration (`schema.x-telo-resource-rules[<n>]` / `schema.x-telo-referrer-rules[<n>]`) for a kind of the workspace's own modules, where the reader is the author and a declared rule that cannot run is checking nothing. The first site it was seen at is named in the message as the example. A diagnostic count that grows with the consumer's manifest size for a single upstream defect is noise whose cost is superlinear in the thing being checked, not an actionable error. Both rule families take it through the half they already share.

### Patch Changes

- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
  - @telorun/cel@0.109.0
  - @telorun/templating@0.109.0

## 0.108.0

### Minor Changes

- 8c94cc0: The analyzer's CEL half now runs on `@telorun/cel`; `@marcbachmann/cel-js` is no longer a dependency of it. The editor's CEL symbols read the new engine's types with it, so completion and hover answer what `telo check` resolves, and the engine bundle declares `@telorun/cel` among the workspace packages it inlines.

  **A module's own names are NAMESPACES on the environment a site is read against.** Resolution used to be a rewrite applied to a parsed tree after the fact; a qualified call is now a node of its own, produced as the expression is READ over the name set, so every walk — access chains, the unused-declaration pass, the durable-nondeterminism pass, a callable's derived flags, a rule's condition — sees the resolved shape instead of re-deriving it. A namespace is declared **open**, with each reachable callable's declared result and no parameter list: whether a call reaches a function at all, and whether its arity and arguments fit, rest on the export gate, the dependency edge and a JSON Schema per parameter, which is `FUNCTION_UNRESOLVED` / `_NOT_EXPORTED` / `_NOT_CALLABLE` / `_ARITY_MISMATCH` / `_ARGUMENT_MISMATCH` — the analyzer's own verdicts, withheld by the engine by construction rather than suppressed after the fact.

  **A name a module declares that CEL cannot read as a namespace is filtered, not refused.** A module name, an import alias and a library's `metadata.name` are YAML scalars nothing lexes where they are written — which is what `INVALID_NAME` / `INVALID_TYPE_NAME` exist to report — so a set reaching the engine routinely holds `my-module`, and the engine refuses such a set whole. Letting that throw would turn one reportable name into a crash losing every other diagnostic in the file.

  **Reading never throws and never discards what it read**, so a `try { parse } catch` is now a check for one ranged diagnostic, and a scalar an author is mid-way through typing keeps its longest-prefix tree. Three verdict MESSAGES are the engine's own words now, with the same codes: an undeclared field reads `"dbb" is not declared here (declared: db)`, an operator with no overload `no "+" is declared over int, string`, and a repair the checker builds writes CEL's own string quoting (`a.b.startsWith("x")`).

  **A branded CEL value is a plain object, so two structural walks stopped asking the prototype.** `precompileDoc` and the plain-literal decoder rebuilt a container from its entries, which drops the symbol a duration, a uint or a timestamp carries its brand under — silently turning a decoded duration into a pair of numbers — where the class instance they were written against came back untouched. Both now ask `isCelRecord`.

  `steps` is registered as a closed record rather than a named type with an `in` operator of its own, since a record is a map with named keys and the standard library's `K in map<K, V>` already answers `'<step>' in steps`.

- 8c94cc0: **An expression is never evaluated at or above a reference slot** — one rule, one static code, one runtime code, one shared reader for the position set.

  `TEMPLATE_REF_COMPUTED` is renamed **`REF_SLOT_COMPUTED`** and begins firing at a second position it never covered: an expression at or above a reference slot of a RESOURCE, in a field the kind evaluates at creation. A `Telo.Provider`'s whole root is implicitly compile-eval and providers in the standard library declare reference slots (`OpenAI.EmbeddingModel.request`, `OpenAI.ImageModel.request`), so a `!cel` written above one was accepted by every static check — a legal eval site, no concrete reference site left beneath it — and the kernel then expanded it at `create()` and left data at a `use: call` slot. The template-body message keeps its wording and its "forward it verbatim with a bare `self.<path>`" repair; the resource-level one drops that half, a resource having no enclosing instance to forward from.

  The runtime half is **`ERR_REF_SLOT_COMPUTED`**, raised at both expansion sites the kernel owns — a template body's `self`-expansion and the compile-eval expansion every resource's `create()` performs — **before** evaluating, and from the same reader the static verdict uses, so the refused positions are the reported positions by construction. It names the resource (and, for a template child, the owning template instance and the entry), the expression's path as written, the reference-slot pattern it holds, and the repair. Phase-5 injection still leaves a non-reference value at a reference site untouched and `ctx.resolveRef` still refuses one at dereference as `ERR_REF_UNRESOLVED`; that backstop is unchanged, and being lazy and conditional is why it could not be the refusal.

  **There was no kernel half before this.** The run failed — when it failed at all — on the CEL dependency's own internal refusal of a live instance inside a map literal, text that named nothing an author could act on and that Telo did not own. The agreement suite pinned that text, so swapping the CEL engine turned both of its runtime rows green with the defect still in place; pinning a dependency's internal error as a Telo refusal is what let the regression hide.

  Keyed on **provenance, never on shape**: a reference slot legitimately holds a `{kind, name}` reference, a live instance, an inline declaration, a value-branch scalar and — at a type slot — raw JSON Schema, all of which still create and run unchanged. The one exemption is a bare `self.<path>`, which a template body navigates rather than evaluates. Where `validate-references` would add a second, shapeless verdict about the same line (`must have string 'kind' and 'name' fields`), it now reads the same set and stays quiet — a slot the kind never evaluates still reports there.

- 8c94cc0: A resource or referrer rule is no longer reported as defective for a subject nothing showed it, and one evaluation-time failure is one diagnostic.

  **An absent pointer stays absent in what a `resolve:` rule reads.** The resolver short-circuits a pointer that resolves to nothing by handing back the absent value, and the rewriter wrote the key regardless — so after `resolve: [/nodes, /relationships]` on a store declaring no `relationships:`, the subject carried a `relationships` key that existed and held nothing. `self.?relationships` answered _present_, `.orValue([])` yielded nothing, and the comprehension over it got a non-collection range: a rule whose optional-field guard was exactly right reported as a defect in the rule, over the consumer's manifest. The field now stays absent, which is the line `in:`'s subject walk and the peers binder already drew ("an absent collection is an empty one"), so all three subject views agree — absent means absent, never a present key holding nothing. Seven of the eight `RESOURCE_RULE_INVALID` warnings a census over 1196 manifests reported fell to this, every one a `GraphSql.Store` omitting `relationships:`; the stores writing `relationships: []` explicitly always evaluated, and both now answer the same.

  **A rule is not evaluated over a declaration its slot refuses, and reports nothing.** Where a reference names a resource of a kind the slot does not accept, the resource is already refused at that very slot (`REFERENCE_KIND_MISMATCH`) and the condition would read fields off a shape it was never shown — a language slot pointed at an orientation model, whose declaration carries no `code`. The binding fails with the new `kind-refused` reason, decided with the reference check's own acceptance rule, and that reason is reported by **nothing** — not `RESOURCE_RULE_SKIPPED` / `REFERRER_RULE_SKIPPED`, because coverage did not vary invisibly here and a second diagnostic about the rule's internals blames the kind's author for the manifest author's mistake. The eighth warning was this.

  **An evaluation-time rule failure is one diagnostic per rule, where the reader can act on it.** A rule that throws on a subject the static check could not foresee, or that exhausts its 50 ms budget, reported per site: one upstream defect produced 107 diagnostics across 99 lines, every one pointing at a line the reader does not own and cannot fix. It is now reported once per `(declaring kind, rule code)` per analysis, anchored where the reader can act on it, with its severity following from whether that reader can fix it: a **warning** at the `imports:` entry that brought the kind in, since a consumer cannot change a dependency's rule and an error there would block `telo check` on a line they do not own; an **error** at the rule's own declaration (`schema.x-telo-resource-rules[<n>]` / `schema.x-telo-referrer-rules[<n>]`) for a kind of the workspace's own modules, where the reader is the author and a declared rule that cannot run is checking nothing. The first site it was seen at is named in the message as the example. A diagnostic count that grows with the consumer's manifest size for a single upstream defect is noise whose cost is superlinear in the thing being checked, not an actionable error. Both rule families take it through the half they already share.

### Patch Changes

- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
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

- ced88ae: A manifest fetch answered `404` or `410` now throws the new exported `ManifestNotFoundError`, carrying the `url` fetched and the `status`, so a caller can tell "not published there" from a transport failure without reading the message. The message is unchanged, and every other non-OK status is still a plain `Error`.
- ced88ae: A file an `!include-text` / `!include-bytes` names is now checked at load, like a `!module-path`: a missing one is `INCLUDE_FILE_NOT_FOUND` in `telo check` and every editor. Both checks now cover every module the entry reaches through a filesystem-path import (`source: ./lib`), not only the entry module, since such a module is never published and so never verified on its own. Registry imports are still left to their publish.

  `telo run` and `telo install` refuse the load on either finding (`ERR_MANIFEST_VALIDATION_FAILED`), before any resource is created, rather than failing when the resource holding the tag is created.

  Both findings name the absolute path checked and, when one entry of that directory is a plausible typo of the missing name, offer it as a fix (`Did you mean './primr.md'?`); when the directory itself is missing they say so instead.

  `telo install` now exits 1 when its analysis pass fails, printing the kernel's diagnostics and an error count; it used to warn and succeed, so an image whose manifest could not boot built green.

  API: `LoadedGraph.modulePathDiagnostics` is renamed `moduleFileDiagnostics`, `EngineFileClaim` gains a required `notFoundCode` — the code an engine's missing claim is reported under — and `ManifestSource` gains optional `locate` and `listDirectory`, implemented by `LocalFileSource`.

- ced88ae: `telo publish` refuses to move the pin of a published version: when the `telo.yaml` it is about to push differs from the one already published at that `metadata.version`, the publish (and `--dry-run`) fails, naming `<destination>@<version>`, both pins, and each payload layer that moved — or that the manifest itself changed. Identical bytes still republish. Previously only payload layers were compared, so a manifest-only edit silently re-pinned a published version.

  `telo publish --annotation <key>=<value>` (repeatable) writes author annotations onto the pushed OCI manifest beside the ones derived from `metadata`; a derived key is refused naming the `metadata` field to set, and the pushed set replaces the published one. Transports gain `checkAuthoredAnnotations` / `publishedAnnotations` and `PublishOptions.annotations`.

  `telo module manifest --json` reports a `Telo.Application`'s declared `variables`, `secrets` and `ports` as `application` (`null` for a library), read by the analyzer's new `readApplicationContract`; no secret value is ever included.

### Patch Changes

- e620eef: A `!cel` argument at a call site is held to the target's declared `inputType` by `telo check`, as a resource's own fields already were. A step's `inputs:`, an Application boot target's inline step, every reference slot's `inputs:` map (an `Http.Api` route, `Stream.Tap`, `Schedule.Interval`, `RecordStream.EndHandler`) and a templated `Telo.Definition`'s top-level `inputs:` (whose literal half stays `TEMPLATE_TARGET_MISMATCH`) now report `CEL_TYPE_ERROR` at the argument when its expression's type does not fit the slot — a string into an `integer`, a map into a `string`, `duration(...)` into a `string`, a chain declared a string into an `integer` — where the manifest checked clean and failed at dispatch with `ERR_INPUT_INVALID`. A plain chain reading a value its producer declares nullable into a field or argument whose declared type takes no null is `CEL_TYPE_ERROR` too, naming the source and the guard to write (`x != null ? x : <fallback>`); a guarded, computed or `dyn(...)` expression, and a result its producer does not declare, are left to the runtime. A `$ref` in a declared schema is read as the shape it names — a named shape, or a document-local pointer (`#`, `#/$defs/Row`) resolved against the root of the document that declares it — on the producer's side at every hop of the chain and on the slot's side at its leaf and union branches, so a nullable or mistyped producer behind a reference is reported where it was silent. A named shape referenced from inside another named shape is not read, and a literal beneath one is not checked, as before. On the producer's side the declaring document is known for a value read from `steps.<name>.result` (the producing step's `outputType`); a document-local pointer met in a value read from anything else — `inputs`, `variables`, a step that forwards part of another's result — is not followed, so what lies behind it is left to the runtime. A plain chain that continues past a union (`anyOf` / `oneOf`) in its producer's declared schema is held to what the alternatives declare for the member it reads, not to the union it passed through, at fields and call sites alike: an alternative no value could have the member in (a `null` branch, a scalar, a closed object that does not declare it) is left out, and one that could hold the member but does not declare it leaves the value unchecked. Three findings disappear — `CEL_TYPE_ERROR` "no alternative matches" for a member that fits its slot, the "may be null" finding raised for a `null` alternative crossed on the way, and `HOST_PATH_UNTYPED_SOURCE` "a union with no host-path branch" for a member declared a host path — and a member that does not fit is newly reported with its own types named (`source is 'string', target expects 'integer'`), as is one an alternative declares nullable. An expression at a path that is both a field and an argument map (a whole-map `inputs: !cel`) is reported once: against the target's `inputType`, and against the field only when that passes. One rule decides the code when a plain chain's declared shape conflicts with its slot, at a resource's own field and at a call site alike: `CEL_TYPE_ARGUMENT_MISMATCH` exactly when every conflict lies beneath a type argument of a value type both sides name (a stream of bytes into a stream of strings, at any depth), `CEL_TYPE_ERROR` for everything else — two different value types, `Telo.Bytes` against `type: object`, two JSON types neither of which contains the other, a missing required member. An own-field conflict outside a type argument therefore moves from `CEL_TYPE_ARGUMENT_MISMATCH` to `CEL_TYPE_ERROR`. JSON types compare by containment in the shared schema comparison: a declared `integer`, and a value type whose base is one (`Telo.TcpPort`, `Telo.Uint64`), satisfies a `number` slot, while a `number` into an `integer` slot stays a conflict. Integer-into-number is therefore no longer reported by any check built on that comparison — `CEL_TYPE_ERROR`, `CEL_TYPE_ARGUMENT_MISMATCH`, `FUNCTION_RETURN_MISMATCH`, `FUNCTION_ARGUMENT_MISMATCH`, `CONTRACT_NOT_SUBSTITUTABLE`, `TEMPLATE_FORWARD_INCOMPATIBLE`, `REFERENCE_OUTPUT_MISMATCH`, a callable slot's structural match.
- c5528e2: `registerValueBrands` — the nominal value brands' static CEL registration — now lives in and is exported by `@telorun/templating`, and the analyzer registers the brands through it.
- 789a410: A computed value at a slot whose items or required members name a shape is no longer refused. The stand-in built for an expression read a node that names its shape — a named shape, or a document-local `#/…` reference — as undescribed and produced `null`, which the shape then rejected: a `!cel` list at a `minItems` slot whose items are a named shape, or a whole argument map computed by one expression, failed `telo check` and load-time analysis with `CONTRACT_INPUTS_MISMATCH` (`/…/0 must be object`), a templated kind forwarding one failed with `TEMPLATE_TARGET_MISMATCH`, and a config field written that way failed with `SCHEMA_VIOLATION` and, at resource creation, `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`.

  The stand-in now resolves the reference before building from a node, at every descent — the node itself, a list's items, a required member, a union branch, an `allOf` branch whose constraints are folded — with a `#/…` reference inside a named shape resolved against that shape's own document. A reference already open on the descent stands in as undescribed, so a shape that contains itself terminates. The kernel hands the same builder the resolver and document it already holds where it strips compiled values before validating a resource, so `telo check` and the kernel give such a value one verdict.

  A declared `default` stands in for a computed value only when it fits the node's resolved constraints — its type, `enum` / `const`, numeric bounds, `minLength`, `minItems` and each item, an object's required members and the members its `properties` describe, and one union branch at a node with no `type` — judged with references resolved and `allOf` folded as the stand-in itself is built. A default that does not fit is passed over and the stand-in is built from those constraints; a fitting one is used unchanged, and `pattern`, JSON Schema's own formats, `not` and conditionals are not judged. This stops three refusals of a value written as one expression at a node whose default its conjoined type rejects (`default: {}` beside a type requiring a member): `CONTRACT_INPUTS_MISMATCH` at a call (`/context is missing required property …`), `SCHEMA_VIOLATION` at a config field, and `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` at resource creation. An omitted argument is still judged as its default, and a literal as written.

  API: `celPlaceholderForSchema` and `producedPlaceholder` take an optional `{ root, external }` (`StandInOptions`, exported by `@telorun/analyzer`); called without it they resolve document-local references against the schema they were given and no named shape, as before.

- e620eef: A value written through a tag is no longer judged against value constraints it cannot satisfy before it exists. `telo check` and the kernel's create-time validation judge a `!cel` value not at all, and an `!interpolate`, `!include-*` or `!module-path` value only for the type the tag produces: a correct `!interpolate` at a slot declaring `minLength`, `pattern` or `format` (an argument at a call site, a resource's own field such as `OTLP.Sink.timeout`, `Timer.Delay`'s `duration`) and a `!cel` object passed into a contract whose members declare `format` or `pattern` now check and run, where they were refused with `CONTRACT_INPUTS_MISMATCH` / `SCHEMA_VIOLATION` or `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`. A string tag at an `integer` slot is still refused, and a `!literal` is judged by its text. When the kernel refuses a resource holding an expression, it names the remaining finding rather than the first error its validator met.

  A stand-in excuses only what it decides. A union is decided by validating its value against each alternative on its own: one whose alternatives are all references (`anyOf: [{ $ref: … }, { $ref: … }]`, document-local or named shapes) now accepts a correct `!interpolate`, and a constraint stated beside the union — a `$ref` on the same field, or an earlier `allOf` member — is still reported (`/cfg is missing required property 'b'`) when a stand-in satisfies one of the union's alternatives. A `default:` inside a union alternative is never applied when the union is decided: a resource whose alternatives each default a discriminator is created, and an alternative requiring a member it merely defaults is not satisfied. `uniqueItems`, `const` and `enum` at a value that contains expressions are judged on the written parts: two different expressions in a `uniqueItems` list are no longer compared with each other; the same deterministic expression written twice is still refused, naming the pair (`must NOT have duplicate items (items ## 0 and 1 are identical)`), as are two equal literals beside expressions; an object with an expression member is held to an `enum` / `const` only by its written members. The values are judged again once they exist: a call's arguments at dispatch (`ERR_INPUT_INVALID`), and a resource's own field after its expressions are evaluated at creation, where equal computed items in a `uniqueItems` list, or an object matching no `enum` value, are refused with `ERR_RESOURCE_SCHEMA_VALIDATION_FAILED` naming the field.

- 5b7e56e: A step body whose steps produce no result (only `if:` / `while:` / `switch:` / `throw:`) now has an empty `steps` map and, where the resource is invocable or runnable, `inputs` in CEL scope typed from the input contract, instead of reporting every read as `CEL_UNKNOWN_IDENTIFIER`.

  `inputs` in an Application's boot targets (a target's `when:` or an inline target's `inputs:`) is now `CEL_UNKNOWN_IDENTIFIER` in every Application. Where the Application had a named inline invoke target it used to pass `telo check` and fail at run with `Unknown variable: inputs`.

- Updated dependencies [c5528e2]
- Updated dependencies [c5528e2]
- Updated dependencies [c5528e2]
- Updated dependencies [ced88ae]
- Updated dependencies [e620eef]
  - @telorun/templating@0.107.0

## 0.106.0

### Minor Changes

- f37047a: A reference slot is now reached wherever a kind's schema writes it: behind a local `$ref` (`target: { $ref: "#/$defs/Target" }`), inside a root `anyOf` / `oneOf` / `allOf` branch, under a root `additionalProperties` (every key but the declared ones and `kind` / `metadata`), and at every depth of a recursive `$defs` shape, as deep as the resource's data goes. Before, `telo check` was clean at such a slot while the kernel handed a `!ref` to the controller raw, never created an inline declaration written there (the run failed with "must be a `!ref`"), and `!ref nosuch` there went unreported. Now a `!ref` arrives as the live instance, an inline declaration is extracted and runs, and a missing target is `UNRESOLVED_REFERENCE` at its concrete path — the same as a plain `properties` slot. Every consumer — Phase-5 injection, scope creation, the inherited-controller path, inline extraction, `!ref` resolution, reference validation, the dependency and call graphs, invocation contracts, observed state, peer binding, template bodies and the editor's port list — reads one enumeration of the kind's reach, so `telo check` and the kernel cannot disagree about where a reference is. A step body is still not a slot — a step's `invoke:` resolves at dispatch — except a step list whose items are themselves references, as an Application's `targets:` are. `TEMPLATE_REF_COMPUTED` and a module graph's forwarded edges now find a value written above a reference slot at any depth of a recursive shape too. An `x-telo-schema-from` failure the kind alone decides (`INVALID_SCHEMA_FROM`, an alias-qualified anchor naming nothing) is still reported for every resource of the kind at the declared pattern, now also at patterns behind a local `$ref` or in a root branch; `CONTRACT_SLOT_INPUTS_UNSATISFIABLE` and `CONTRACT_INPUTS_AT_RUN_SITE` name the concrete path.

  A reference slot is paired with an argument map by its own `x-telo-ref` `inputs:` pointer, at every shape the reach covers. A site where a slot declares one is checked at the call site against the target's contract (`CONTRACT_INPUTS_MISMATCH`) and is exempt from `CONTRACT_SLOT_INPUTS_UNSATISFIABLE` / `CONTRACT_INPUTS_AT_RUN_SITE` — so a route behind a `$ref`, in a root branch or under a root `additionalProperties` whose `inputs:` supplies what its target requires checks clean and runs, exactly as a plain route does. A sibling marked `x-telo-topology-role: inputs` no longer pairs a reference slot on its own. A case map's selector `default:` and the editor's port `use` are read from the object enclosing the slot as the reach recorded it, so a slot under a root `additionalProperties`, behind a `#/definitions/` pointer or inside a schema-from anchor classifies as a plain slot does; a default a sibling branch declares is never read.

  A key one `anyOf` / `oneOf` branch declares a reference slot and a sibling branch a plain value (`target: { type: string }`) — at the schema root or any depth below it — takes that value where the whole object fits that branch: `target: hello` checks clean and reaches the controller as written. One level below the root this was refused as `INVALID_REFERENCE_FORM` at check and at boot. In a discriminated union the rest of the object decides — `{ mode: ref, target: hello }` beside a `mode: text` branch declaring `target` a string is still `INVALID_REFERENCE_FORM`, while `{ mode: text, target: hello }` is a value. A value no branch accepts is still refused, and an `allOf` member or a base `properties` entry beside a branch is not an alternative. Each value branch is validated against the document its slot is declared in, so one using `#/$defs/…` compiles.

  `x-telo-scope` is legal only on a named top-level property — one in the schema root's `properties` or in a root variant's, written directly or through a local `$ref` — and a scope there (a root `anyOf` branch, a `$ref`'d `with:`) is now stood up. Anywhere else (nested under an object, on an array item, under `additionalProperties`, inside a recursive shape, below an `x-telo-schema-from`) is `SCOPE_SLOT_MISPLACED` at `telo check`, and the kernel refuses the definition at registration with `ERR_SCOPE_SLOT_MISPLACED`, a dependency's kind included.

  `@telorun/analyzer`'s field-map API is replaced by the reach: `buildReferenceFieldMap`, `isRefEntry`, `isScopeEntry`, `ReferenceFieldMap` and `shapeMatches` are removed from the package exports; `reachSites` and `scopeSlotProblems` (with the types `ReachSite`, `ReachRef`, `DeclaredReach`, `DeclaredReference`, `SchemaFromResolver`, `ScopeSlotProblem`) are added, and a kind's declared patterns are read through `DefinitionRegistry.declaredReachOf`. A `ReachRef` carries its slot's schema `node`, the `enclosing` conjunct declarations of the object holding it, and its value `alternatives` at the site, each with the union members it diverged through and the value at each union's position. `PeerBinderRegistry` takes `declaredReachOf` and `referenceSites` in place of `getFieldMap` / `getFieldMapForKind`. `ProjectionScope.referenceSlots` / `ProjectionModules.referenceSlots` return CONCRETE paths (`tables[0]`) rather than patterns (`tables[]`) — a host still returning patterns matches no hop. `AnalysisRegistry.iterateFieldEntries` is replaced by `referenceSitesOf`; `ModuleGraphDeps` gains `refSites` and `refPositions`, and each `refFields` entry a required `uses`; a `RefSiteEvent` carries the site's `refs` and a `StepGraphNode.refSlots` entry its `uses`; a `PeerBinderEnv` supplies `refSitesOf` beside `refSlotsOf`.

### Patch Changes

- 31b22f5: A template body entry whose `inputType` names a shape (`!ref Shape` or `!ref <Alias>.<Shape>`) now types `inputs` in its CEL exactly as an inline `inputType: { kind: Telo.JsonSchema, schema: … }` does: `telo check` reports a misspelled argument as `CEL_UNKNOWN_FIELD` instead of accepting it (or typing it against the entry kind's own contract).
  - @telorun/templating@0.106.0

## 0.105.0

### Minor Changes

- 57045e6: `x-telo-schema-projection-from` derives a projection rather than only naming a slot. Its pointer crosses references — only at a path the holding declaration's kind declares as a reference slot — continuing inside each declaration a reference names, with every hop resolved in the scope of the module that declared the declaration holding it; a hop into a library's internals resolves against that library's own documents, and a library resource input continues to what its importer supplies. The object form `{ from, pick?, omit? }` types a slot as one entry (`pick`) or without some (`omit`). Written on a kind document, it makes every declaration of the kind project as that derivation. `telo check` and the kernel's contract binding resolve all three identically: a hop that yields no single declaration, a kind-level cycle, or a selector naming an absent entry, holding no name or landing on an expression is `SCHEMA_PROJECTION_FROM_UNRESOLVED` / `ERR_SCHEMA_PROJECTION_UNRESOLVED`, and a malformed annotation is `SCHEMA_PROJECTION_INVALID`, reported wherever it is written inside a schema — a resource's own contract and a named shape as well as a definition. The kernel resolves a contract's projections when the resource is created, so an unresolvable one fails boot rather than the first call; a reference resolves only in its holder's module scope, never by name across the whole set. `ProjectionScope` gains `referenceSlots`, and `resolveManifest` / `resolveDefinition` take the holding declaration; `readProjectionFrom` returns the derivation instead of a string. Every analysis over a flattened set now takes the imported libraries' documents (`AnalysisOptions.moduleDocuments`) — `telo publish` passes them too.

  An entry that omits a projection modifier reads the `default:` that applies to that entry: its field's own, or the one the selected `then` / `else` of an `if` over the entry declares, the `if` evaluated as JSON Schema against the entry as written (a computed value matches no `const`). A modifier default declared in more than one place — on the field and in a branch, or in two conditionals — or decided by an `if` that does not compile is `SCHEMA_PROJECTION_INVALID` at the kind.

### Patch Changes

- @telorun/templating@0.105.0

## 0.104.0

### Minor Changes

- 4641afc: Added: trace export. A root Application's `tracing: { sinks: [...] }` turns tracing on as soon as one trace sink is attached, and every finished span — each `invoke` / `run` dispatch, the application's boot run, and every span a controller opens — reaches the attached sinks with its `traceId`, `spanId`, `parentSpanId`, name, start and end, `outcome` (`ok | rejected | failed | cancelled | parked`), `error.type` on a failure, `telo.cancellation.reason` on a cancellation, and its declared attributes; never its inputs, outputs or scope. `tracing:` is evaluated at load like `logging:`, and on a `Telo.Library` it is refused.

  Sink lists: an entry of `tracing.sinks` and of `logging.sinks` is a sink (`!ref` or inline) or `{ sink, when }`, `when` a boolean (default `true`) evaluated once at load; `false` leaves the sink created and unattached. The kernel attaches exactly the sinks the lists name, right after creating each (an import's exported instance once the graph is up), and the undo flushes, detaches and closes it. A listed instance that does not expose the sink contract (`sinkId`, `write`, `flush`, `flushSync`, `close`) is refused with `ERR_SINK_CONTRACT_MISSING`. Breaking: a sink no longer attaches itself, so a sink declared but not listed — at the top level or in an imported library — receives nothing, and `telo check` warns `SINK_UNATTACHED` at it. When no listed log sink is attached, the zero-config console sink is added, as if `sinks:` were omitted.

  New built-in kinds: `Telo.TraceSink`, the abstract every trace sink extends, and `Telo.LogTraceSink`, which writes each finished span as one `telo.span` record through the logging pipeline at its `level` (default `info`), carrying the span's own trace and span ids.

  New annotation: `x-telo-span-attribute: "<name>"` on a scalar property of an `inputType` / `outputType` puts that value on the resource's dispatch span under that name. A mark is read wherever the contract reaches it through `properties`, following `$ref` into `$defs` entries and named shapes; `telo check` runs the kernel's own walk over the same contract. It reports a malformed or runtime-reserved name as `SPAN_ATTRIBUTE_INVALID`, and as `SPAN_ATTRIBUTE_MISPLACED` a non-scalar mark or one beside `x-telo-sensitive: true` (at the mark), a mark reached at the contract root or through an array item or map value (at the property that reaches it), and a mark no contract reaches; the kernel refuses such a contract at first dispatch with `ERR_SPAN_ATTRIBUTE_INVALID`. `x-telo-sensitive` follows the same reachability: a mark in a `$defs` entry or named shape a contract reaches is now read and redacted, and only an unreached one is `SENSITIVE_ANNOTATION_MISPLACED`.

  SDK: the `SpanRecord` / `TraceSinkInstance` contract for trace sinks; `ctx.logging.attach` / `detach` are removed (a sink controller returns the sink as its instance and attaches nothing); `openSpan` now parents a span under the span its base context carries (a span opened inside a dispatch is its child), and `settle` accepts `attributes` merged over the ones the span was opened with; `RecordBuffer` is generic over its record type. `@telorun/sdk` exports `errorTypeOf`, the one rule for a span's `error.type` (an error's structured code, else its class name), which the kernel's dispatch spans and a module's own spans both use.

  The Rust kernel refuses a module doc's `tracing:` with `ERR_UNSUPPORTED_MANIFEST_FEATURE`.

  Breaking: predicates are booleans. A step's `when` (an invoke step's and a `try:` step's), `if`, `elseif[].if` and `while`, and a boot target's `when` (gated `{ ref, when }` or inline `{ invoke, when }`), must evaluate to `true` or `false`; anything else is refused with the new ambient code `ERR_PREDICATE_NOT_BOOLEAN` (`data: { site, produced }`; catchable, never retried, never counted toward `throws:`) instead of being read by truthiness — a string `"false"` used to run the branch. `InvokeStep.when` and a gated target's `when` are now `type: boolean`, and a `try:` step declares its `when` (`type: boolean`). `telo check` now types every `!cel` value inside a union-typed slot against the one branch the value selects, and where several branches fit the written value, against every one of them (reported only when none accepts the expression's type), so a predicate, a sink entry's `when` or any other union-held field whose expression is typed wrong is `CEL_TYPE_ERROR` at its own path (`tracing.sinks[0].when`, `targets[0].when`, `steps[0].if`); `selectUnionBranch` also selects over a union beside a shared base. At runtime every compile-eval result is held to its slot's schema once expanded: the root Application's `logging:` / `tracing:` at load (`ERR_MANIFEST_VALIDATION_FAILED`, before any sink is created — a sink `when` of `"false"` no longer attaches it) and a resource's compile-eval fields at creation (`ERR_RESOURCE_SCHEMA_VALIDATION_FAILED`, after the host-path and format refusals). Where the written value does not decide a union's branch, the evaluated subtree is held to the whole union rather than to a guessed branch. Validation fills no schema defaults: the controller receives exactly what the expression produced, and an object an expression returned (`variables.x`, a published resource) is never modified. The SDK exports `predicateResult` and `ERR_PREDICATE_NOT_BOOLEAN`; the analyzer exports `compiledResultSlots` / `formatSlotPath`.

### Patch Changes

- @telorun/templating@0.104.0

## 0.103.2

### Patch Changes

- @telorun/templating@0.103.2

## 0.103.1

### Patch Changes

- @telorun/templating@0.103.1

## 0.103.0

### Minor Changes

- 8f53492: `x-telo-ref` gains an optional `outputType:` key — a JSON Schema the referenced target's output contract must be assignable to. `telo check` resolves the target's output the way `steps.<name>.result` is typed (the target's own `outputType`, its kind's, the keys of its `outputs:` map) and reports `REFERENCE_OUTPUT_MISMATCH` at the slot on a definite mismatch; a target declaring no output gets no verdict. A non-object value is `X_TELO_REF_INVALID_OUTPUT_TYPE`. The verdict is shared: `ManifestAnalysis.outputRefusal` and `AnalysisRegistry.outputRefusal` answer it for editors, and ide-support no longer completes a target (kind or resource) such a slot would refuse. Breaking for a module that adopts the key: an older analyzer refuses it as `X_TELO_REF_UNKNOWN_KEY`, so such a module declares a `requires: telo:` floor.

### Patch Changes

- @telorun/templating@0.103.0

## 0.102.0

### Minor Changes

- eadb75a: Removed: `AnalysisOptions.teloVersion` and `ValidateRequiresOptions.teloVersion`. An analysis always checks `requires: telo:` against the surface generation the analyzer itself implements (`TELO_SURFACE_VERSION`); editing against another telo version means running that version's own engine (`@telorun/language-server`). `manifestCompatibility` still takes the version to check a candidate against.
- eadb75a: Added: `@telorun/language-server`, the telo language-server engine. `dist/language-server.mjs` is one self-contained ES module with no imports; its `serve(port)` speaks LSP over any message port (a Web Worker scope, a `MessagePort`, an adapted Node `parentPort`) and answers `initialize` with `serverInfo: { name: "telo", version: <its identity> }` — the telo version it is, or `X+unreleased` when built while a release of the line is pending, which its `prepack` refuses to publish — and `experimental.telo.protocol: 1`. It publishes the diagnostics `telo check` reports for every file an open module reaches, and serves completion, hover, go-to-definition, rename, signature help, semantic tokens, quick fixes (carried in `Diagnostic.data`), import-upgrade code lenses and the `telo-workspace.yaml` checks and completions. It does no I/O of its own: every file, import and hub answer is a `telo/*` request its host serves, and it expands `include:` globs itself over `telo/listDirectory` with the kernel's matching rule (regular files only, never through a link), every `file:` URI it sends is in the protocol's canonical form (a UNC share's host kept, lowercased), and after each analysis it sends `telo/requirements`. `package.json` declares `teloEditorProtocol: 1`, the generation a host selects it by. It also declares `teloInlines`, the workspace packages its bundle inlines, which its build verifies against the bundle. The analyzer gains `rangeInterval(range)`, a `requires:` range reduced to its `{ min?, max? }` edges with their inclusivity.
- eadb75a: Changed: the telo runtime packages share one version line. `@telorun/sdk`, `@telorun/templating`, `@telorun/analyzer`, `@telorun/kernel`, `@telorun/cli`, `@telorun/ide-support` and `@telorun/language-server` form one changesets `fixed` group (the `linked` group is gone): a changeset naming any of them releases all of them at one version, so this release puts every member on the same number, and that number is the manifest surface generation a module's `requires: telo:` range is written against. `TELO_SURFACE_VERSION` is the line's version with any pending bump applied, and the Rust twins (`telo-kernel`, `telo-cli`, `telo-analyzer`, `telo-templating`, `telorun-sdk`) carry their Node twin's version in `Cargo.toml` and `Cargo.lock`.

### Patch Changes

- Updated dependencies [eadb75a]
  - @telorun/templating@0.102.0

## 0.84.0

### Minor Changes

- e42957e: Fixed: a CEL expression at a field that unions a constant with a `Telo.HostPath` (`SQLite.Connection.file`: `":memory:"` or a host path) is type-checked. A `const` / `enum` branch with no `type` accepted any expression, so a plain string, a port or `module.version` passed `telo check` there and failed at creation; a constant branch is now filled only by that literal written as the whole expression (`!cel "':memory:'"`), a string source is `HOST_PATH_UNTYPED_SOURCE`, and a value that is not text is `CEL_TYPE_ERROR` naming the union's branches (`'":memory:" | Telo.HostPath'`). A branded source is matched against a union's branches before it degrades to its base, so a `Telo.HostPath` variable still fills the path branch. Every host-path finding at such a field adds the constants it also accepts, so `":memry:"` points at `:memory:`, and `HOST_PATH_RELATIVE` reads the same for a literal and for an expression.

  Added: a module's `variables:` / `secrets:` entries are checked like any other schema. An unknown `x-telo-type` there is `X_TELO_TYPE_UNKNOWN` (it silently left the input a plain string), a `type:` its value type's base contradicts is the new `X_TELO_TYPE_BASE_MISMATCH` (reported wherever a schema is written), and a `default:` that does not satisfy the entry is the new `DEFAULT_INVALID` — the static twin of the kernel's `ERR_MANIFEST_VALIDATION_FAILED` at boot, reading an Application binding's default as the kernel does (through each value type's plain encoding, a relative host path anchored). An empty `env:` name is a `SCHEMA_VIOLATION`.

  Changed: a CEL read of a name the site does not declare (`variables.dbFil`, `module.verison`) is `CEL_UNKNOWN_FIELD` naming what is declared (`'variables.dbFil' is not defined (available: dbFile)`) rather than the checker's `No such key: dbFil` under `CEL_TYPE_ERROR`. The engine gains `AnalyzeEnv.explainSchema`, consulted only to explain a rejection the checker already made. A `CEL_TYPE_ERROR` naming a value brand says how to use it (`string(…)`, and `.joinPath('sub/dir')` for a host path). A value of the wrong JSON type is reported once rather than again as each keyword it then fails, `!module-path` on a doc that is never instantiated is reported as `MODULE_PATH_OUTSIDE_RESOURCE` alone (no `MODULE_PATH_NOT_FOUND` beside it), and a tagged `metadata` value no longer draws `METADATA_INVALID_TYPE` beside its tag's own finding.

  Fixed: the structural schema comparator no longer treats `Telo.HostPath` as gradual. A source declaring a plain type (`{type: string}`) no longer satisfies a host-path target, a union target only through a branch that takes it, while a source declaring nothing stays compatible — so template forwards, contract substitutability and step inputs refuse a plain string where a host path is declared, and tag completion no longer offers `!include-text` at a host-path field.

  Fixed: `CEL_UNKNOWN_FIELD` replaces the checker's `CEL_TYPE_ERROR` only for a chain the checker itself rejects, so an overload error in an expression that also reads a name the site's context does not describe is no longer hidden. At a union beside a host path, the constant branch is decided on the parsed expression (`(':memory:')` fills it) and a source declared `const` / `enum` over the union's constants fills it too. A module input's `default:` holding a tag at any depth is left to the tag's own finding. The engine's `AnalyzeResult` gains `stringLiteral` (the string the whole expression is a literal of) and `readTypes` (the checked types of the chains a rejected expression reads), which the brand hint on `CEL_TYPE_ERROR` now reads instead of the checker's wording.

- e42957e: Added: completion for a value's YAML tag. Typing `!` at a value (`root: !mo`) offers the tags that field takes — `!cel`, `!interpolate`, `!literal`, `!include-text`, `!include-bytes`, `!module-path`, or `!ref` alone at a reference slot — by the rule studio's schema form already applied: a tag's produced type must fit the field's declared schema (a union is compared branch by branch), and an expression tag is offered only where `telo check` evaluates the field. A field of an inline resource is resolved against its own kind. After `!include-text`, `!include-bytes` or `!module-path`, the value completes as a path relative to the module root (never the declaring file's directory), listing directories first, hiding dot-entries until the typed name starts with `.`, and offering nothing above the root or for an absolute path; a directory under a file-only tag inserts its `/` and reopens completion. VS Code and studio's source view gain `!` as a trigger character. The tag vocabulary is shared as `offeredValueTags` / `valueTag`, which studio's schema form now reads. `IdeEnvironmentAdapter` gains a required `listModuleEntries(relPath)`, resolved against the module root, and `CompletionResult` gains `retrigger` plus the `file` and `keyword` kinds. `AnalysisRegistry.celEvalModeAt(kind, path)` answers whether a field is evaluated, with the sites and gate the analysis pass uses for `CEL_IN_NON_EVAL_FIELD`.

### Patch Changes

- 53e8f07: CEL now types the members of a named shape nested in any contract: a `!ref` below an `inputType` or `outputType` property types `inputs`, `steps.<name>.result` and a route's `result` against that shape's fields, so a misspelled field under it is `CEL_UNKNOWN_FIELD` in `telo check` and the editor offers the shape's fields in completion. A shape that refers to itself is expanded once and stays open below the point where it recurs.
- Updated dependencies [e42957e]
  - @telorun/templating@0.25.0

## 0.83.0

### Minor Changes

- cf3d802: Added: `x-telo-eval` is honoured below a map (`additionalProperties` / `patternProperties`), a list (`items`) and a document-local `$ref`, including a shape that refers to itself — so a kind whose configuration is a recursive collection can let a field at every depth be computed with `!cel`. An `x-telo-eval` written beside a `$ref` applies to that field itself. `telo check` accepts an expression there, types it against the field it sits in, and still reports `CEL_IN_NON_EVAL_FIELD` beside it; the kernel evaluates each occurrence at creation without rewriting the manifest the resource is created from. A computed value that fails a Telo format at creation is reported with the field's JSON Pointer (`/fields/a/selector must be a css-selector: …`).
- 5c3ec2f: Added: the `!interpolate` tag — literal text with `${{ expr }}` holes, always a string. Its meaning is exactly the CEL expression joining the text with `string(<hole>)` for each hole, so a hole converts through CEL's own overloads (RFC 3339 for a timestamp, UTF-8 for bytes) rather than the host's. `telo check` type-checks each hole, reports one whose type CEL cannot convert to text as `INTERPOLATION_HOLE_NOT_CONVERTIBLE` and a nullable one as `CEL_NULLABLE_ACCESS`, and checks the result against the field like any other string — an integer field is a type mismatch, a `Telo.HostPath` field `HOST_PATH_UNTYPED_SOURCE`. A `dyn` hole that is null, a list or a map at runtime fails with `ERR_INTERPOLATION_HOLE_NOT_CONVERTIBLE`, naming the hole. `!sql` and `!interpolate` read holes with one grammar that understands CEL string literals, so a hole may hold a map literal or a string containing `}`, and `${{ '${{' }}` yields a literal `${{`. The CEL catalog gains `string(duration)`, rendering the `Telo.Duration` plain encoding (`5400s`, `1.5s`), and a value brand whose base is not a string renders as text statically too, so `string(ports.http)` and a port in a hole type-check.

  Added: `TemplatingEngine.expressionRegions(source)` says where a tag's CEL sits — the whole `!cel` scalar, each hole of a tag with holes — and `celExpressionsOf(engine, source)` reads it; editors colour, complete, hover and rename inside the holes of any tag through it. The migration vocabulary gains `match.scalar` (`lone-hole` | `interpolated`, an untagged string scalar by its text; a core entry may pair it with `inKind` / `under` `*`) and `set-tag`'s `source: text | hole`.

  Changed: a plain string holding `${{` is no longer an expression. The core migration `untagged-interpolation` rewrites it at load — a lone hole to `!cel "<expr>"`, text with holes to `!interpolate` with the text unchanged — and reports `DEPRECATED_UNTAGGED_INTERPOLATION` in the entry module's own files; `telo migrate` writes the same rewrite to disk. One read without migrations, or a `${{` no hole can be read out of, is refused: `UNTAGGED_INTERPOLATION` at `telo check` — in an imported library, at the consumer's import of it — and `ERR_UNTAGGED_INTERPOLATION` at load. Under `!interpolate` a hole that is null at runtime is an error where the untagged form printed an empty string. `compileString`, `toParameterized`, `TEMPLATE_REGEX`, `EXACT_TEMPLATE_REGEX` and `CompiledValue.parts` are removed; `readInterpolationHoles` / `interpolationShape` replace them.

  Changed: a deferred runtime expression in a `Created` event's `properties` — and in an expression failure's message — is rendered as the tag it was written with (`!cel "request.body"`, `!interpolate "hi ${{ name }}"`) rather than as `${{ source }}`.

- cf3d802: Added: `x-telo-schema-projection` takes `nested: <entry field>` — an entry carrying a sub-collection of entries of the same shape projects to the closed object that sub-collection projects to, recursively, typed statically and enforced at dispatch. An entry that omits `array` or `nullable` now reads the field's declared `default:`. The annotation is closed: an unknown key, or a `nested` field that is not a collection of the same entries, is `SCHEMA_PROJECTION_INVALID`.
- cf3d802: Added: Telo validating formats, starting with `format: css-selector` — a Selectors Level 4 selector list without pseudo-elements, namespace prefixes or a leading combinator, with `:scope` for the element it is matched from. A relative selector (`+ p`, `> a`) is accepted only inside `:has()`, `:has()` does not nest, and `:nth-child()` / `:nth-last-child()` take a selector list after `of` (`:nth-child(odd of .a, .b)`). The vocabulary is data in `analyzer/formats/`, with a conformance set every runtime's checker must agree with, and every analyzer and kernel validator checks it, including validators served from the kernel's on-disk cache, whose key covers the format vocabulary. A value outside the grammar is refused with the position and the expected token (`/selector must be a css-selector: Expected attribute name at offset 3 of "div["`), identically by `telo check` and by the kernel. A `!cel` or `!interpolate` value at such a slot is typed as a string by `telo check`, and its result is checked at creation, or at dispatch for a call's `inputs:`; a result that is not a string at all is refused at creation, naming the field.

### Patch Changes

- cf3d802: Fixed: a `!cel` value below any document-local `$ref` — a draft-07 `#/definitions/F` as well as `#/$defs/F` — is now typed against the field the reference names. Before, only `#/$defs/<name>` and `#` were followed, so an expression under `#/definitions/…` in an `x-telo-eval` field was evaluated with its result type unchecked.
- Updated dependencies [5c3ec2f]
  - @telorun/templating@0.24.0

## 0.82.0

### Minor Changes

- fd9e61f: Added: a `Telo.Abstract` may declare `throws: { codes }`, and an ancestor's `throws:` list is now a ceiling every descendant's codes must fall within. The kernel used to refuse `throws:` on an abstract at boot while `telo check` accepted it. A descendant declaring a code its nearest ancestor with a literal `throws:` list does not is reported as `THROWS_NOT_SUBSTITUTABLE` and refused at registration with `ERR_THROWS_NOT_SUBSTITUTABLE`, for a dependency's definition too. On an abstract, `inherit` / `passthrough` are refused, and `THROWS_ON_NON_DISPATCH_CAPABILITY` now covers abstracts. The shape of a `throws:` block and the capabilities allowed to declare one are now one rule both halves read: `telo check` reports a malformed block (`SCHEMA_VIOLATION`) that used to fail only at boot, and the kernel now refuses `throws:` on a declared capability outside `Telo.Invocable` / `Telo.Runnable`, a third party's included, as `telo check` already did. A ceiling above an `inherit` / `passthrough` ancestor still bounds the descendants below it. A dispatch through a library's kind-only `resources:` input now resolves to that kind's nearest declared list, and to an unbounded union when none is declared, where it used to read as throwing nothing — so a library's `catches:` against such an input is checked against the codes the real implementation may throw, and one over an abstract with no list needs a catch-all (`UNBOUNDED_UNION_NEEDS_CATCHALL`).
- fd9e61f: Added: a root Application reads its command line through declared bindings. A `variables:` entry may carry `arg:` beside or instead of `env:` — a flag name, `{ flag, short? }`, or `{ position }` — and one bound by `arg:` alone needs a `default:`, since a runner session supplies inputs through the environment; a `ports:` entry may add `arg:` beside the `env:` it still requires. Precedence is a value supplied by name, then the command line, then the environment, then `default:`. A repeated flag fills an array-typed entry, each token read by `items.type`; a boolean is `--x` / `--no-x`; `--` ends options. An argument nothing declares, a missing flag value, a surplus positional or a value failing its type is refused before boot in `ERR_MANIFEST_VALIDATION_FAILED`, naming what the application declares, and `--help` prints the usage the bindings describe instead of running — a synopsis (`[<name>] [--tag|-t <string>]... [--[no-]verbose]`) then one line per argument; the analyzer exports the same rendering (`renderArgumentSynopsis`, `renderApplicationUsage`) for other hosts. `telo check` reports a malformed `arg:` as a schema violation, a conflicting binding as `ARG_BINDING_INVALID`, a secret bound to the command line as `ARG_BINDING_ON_SECRET`, and `arg:` in a library as `LIBRARY_ARG_KEY_REJECTED`.

  Changed: every argument after the manifest path now belongs to the application — `telo run [options] <path> [application arguments]`, as `node [options] app.js [args]` — so `telo run app.yaml --watch` becomes `telo run --watch app.yaml`. Before the path, `--inspect` reads a following `[host:]port`; a bare host is written `--inspect=<host>`. Controllers no longer receive the command line: `ctx.args`, `ParsedArgs` and a controller's `args` export are removed from the SDK (the kernel still hands an already-published controller an empty `args`).

- fd9e61f: Added: a resource rule may declare `resolve:`, a list of JSON Pointers to its kind's own reference slots. Inside the condition each one reads as the declaration it references, one level deep: a single slot as that declaration, a collection of references as the same collection with each entry resolved. This lets a rule state a relation across the resources a slot lists, such as distinct language codes. When a reference cannot be resolved, or names a library's kind-only `resources:` input, the rule reports `RESOURCE_RULE_SKIPPED` for that resource instead of running over a partial set. The same kind-only case now skips a referrer rule's `peers:` binding too, where it used to bind a declaration with no fields. A `!module-path` inside a bound declaration now compares as the path its author wrote; it used to make every rule binding that declaration skip.

### Patch Changes

- fd9e61f: Fixed: `telo release status` and `telo release check` no longer fail with `MODULE_PATH_NOT_FOUND` for a `!module-path` naming a file the module's own `sources:` block stages as a module file (an entry an `assets:` pattern selects, or a source's notice), or a directory such a file lies beneath, when that file is not yet staged on disk. Release commands digest staged files from their pins, so such a file ships from its pin, and a directory claim covers every staged file beneath it as well as what is on disk. `telo publish` and `telo package`, which read staged files from disk, still refuse a path with nothing there (`MODULE_PATH_NOT_FOUND`) and an empty directory (`MODULE_PATH_EMPTY`). The analyzer exports the shared rule (`stagedModuleFiles`, `pathsAtOrBeneath`) that `telo check` applies to the same question.
- fd9e61f: Fixed: `telo check` no longer reports `MODULE_PATH_NOT_FOUND` for a `!module-path` naming a file the module's own `sources:` block stages as a module file (an entry an `assets:` pattern selects, or a source's notice), or a directory such a file lies beneath. The kernel stages that file on first use, so in a fresh checkout the check failed a module that runs. A path no entry stages, a staged native file, and any path while the `sources:` block cannot be read are still reported.
  - @telorun/templating@0.23.0

## 0.81.0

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

## 0.80.0

### Minor Changes

- 95762d6: Host paths and module paths: a path is anchored by what declares it

  `x-telo-type: Telo.HostPath` is a new value type for an absolute path on the machine running the application. In CEL it is a type of its own: extend one with the new `.joinPath('sub/dir')`, which joins with the host's separator (`\` on Windows) and keeps it a host path, and read it as text with `string(path)`; a plain string where a host path is required is a static error. Every value-type brand now converts to its base the same way (`int(ports.http)`). A relative one is refused wherever it is held — `HOST_PATH_RELATIVE` at `telo check`, with a repair to `!module-path`, and `ERR_HOST_PATH_RELATIVE` at creation for a relative path an expression computes — except in an Application `variables:` / `secrets:` entry typed `Telo.HostPath`, whose env value or `default:` is resolved against the working directory at load. That is the directory `.env` is read from, and for a packaged executable started by double-click, the one it sits in.

  Nothing else anchors a relative host path, and `telo check` says so where it is written: a relative `default:` at a host-path field of a kind's schema or a library variable is `HOST_PATH_RELATIVE` at the declaring document, and a plain CEL reference feeding a host-path field from a source declared as something else (a `type: string` variable) is `HOST_PATH_UNTYPED_SOURCE` — at the resource field, and where an import supplies a library's host-path variable. A relative literal an import passes to a library's host-path variable, and an expression starting with a relative literal (`'data/' + variables.name`), are `HOST_PATH_RELATIVE` as well. A union field with a constant branch (`":memory:"`) beside a path now reads each value as the branch it names, statically and at runtime.

  `!module-path <path>` is a new tag naming a file or directory that ships with the module by its location. The kernel resolves it at resource creation to the absolute path on disk (`ERR_MODULE_PATH_NOT_FOUND` when nothing is there). `telo publish` and `telo package` carry everything beneath a named directory with no `files:` entry and refuse one that is missing or empty (`MODULE_PATH_NOT_FOUND` / `MODULE_PATH_EMPTY`). A missing one in the entry module is also reported by `telo check`, VS Code and Studio: the loader asks the new optional `ManifestSource.exists(base, relative)`, implemented by the Node, VS Code, Tauri and File System Access sources, and records it as `LoadedGraph.modulePathDiagnostics`. A tag on a document that is never instantiated is `MODULE_PATH_OUTSIDE_RESOURCE`, and `DiagnosticFix.tag` gains `module-path`. The Rust templating crate reads the tag and the Rust kernel resolves it.

  Studio offers `!module-path` as a path tag wherever its produced `Telo.HostPath` fits the field.

### Patch Changes

- Updated dependencies [95762d6]
  - @telorun/templating@0.22.0

## 0.79.0

### Minor Changes

- 2cbf883: Open a templated kind's body as a canvas of its own

  A templated kind in the module drawer now opens its body as a module graph: each `resources:` entry is a box with its own rows, ports and edges, references between entries are edges, and the definition's `targets:` (or its single `run:` target) mark the entries it starts. Edits on that canvas write back into the definition — an entry's rows, slots and wires into its `resources:` entry, a resource created for a slot as a new sibling entry, and "Start at boot" into `targets:` (a lone `run:` becomes `targets:` once a second entry is added). The analyzer exports `templateModule`, which lays a definition's body out as a module for `buildModuleGraph`. A module resource the body references is drawn read-only (ownership `enclosing`), and a slot forwarding `self.<path>` is an edge to a node standing for what the instance supplies (ownership `forwarded`). A write to a name the body declares twice is refused with an error rather than sent to the first entry.

  A boot target written as an inline invoke step now marks the resource it invokes ("invoked at boot", with its position, step name and `when:`), and the boot toggle on such a resource removes that entry instead of appending a duplicate `!ref`.

- 2cbf883: Check a template body's entries the way the kernel creates them

  An inline declaration inside a template body entry — a route's `handler: { kind: Run.Sequence, … }` — is now extracted into an entry of its own, so it is created with the rest of the body instead of failing at request time as not invocable, and its CEL is typed by its own kind. `telo check` also validates each entry against its kind's schema (`SCHEMA_VIOLATION`), resolves a step's `invoke: !ref` inside an entry (`TEMPLATE_REF_UNKNOWN`) and refuses two entries under one name (`DUPLICATE_RESOURCE_NAME`) — each already a boot-time failure. A diagnostic inside an extracted declaration is anchored at the position the author wrote and never names the generated entry.

  A CEL diagnostic's message no longer quotes its own position: `Kind/name: !cel at 'path': …` is now `Kind/name: !cel: …`, and `CEL syntax error at path: …` is `CEL syntax error: …`. The position is where every host already anchors the diagnostic (`data.path`, file:line:col in `telo check`).

- 2cbf883: Templated kinds can start several entries with `targets:`

  A templated `Telo.Service` / `Telo.Runnable` definition may list `targets:` — `!ref`s to its `resources:` entries, started in order when an instance runs — instead of a single `run:`, so a kind can start a server beside the poller that feeds it. `telo check` reports `TEMPLATE_TARGETS_INVALID`, `TEMPLATE_TARGET_UNKNOWN`, `TEMPLATE_TARGETS_CAPABILITY` and `TEMPLATE_TARGETS_WITH_RUN`; the kernel refuses the same definitions at registration as `ERR_<code>`.

  Two template fixes ship with it: `self` now reads the schema's `default:` values, at every depth, wherever the instance leaves a field out; and an expression calling a non-deterministic function (`uuidv4()`, `nowMillis()`) or any module function (`Self.fn()`) is no longer evaluated once for the whole instance — the compiled value carries a new `volatile` flag for the former.

### Patch Changes

- Updated dependencies [2cbf883]
  - @telorun/templating@0.21.1

## 0.78.0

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

- abe08ab: Check a value forwarded through a template body as the entry's own field

  A template body that hands a value to an entry with a bare `!cel "self.<path>"`
  (`routes: !cel "self.workflows"`) gives the entry exactly what the consumer wrote,
  and the entry validates it at boot. `telo check` validated only the enclosing
  kind's own schema, so a forwarded route with `status: notanumber` checked clean
  and failed at boot with the router's `ERR_INVALID_VALUE`. Now each such value is
  checked as a field of a resource of the entry's kind — its schema (with
  `x-telo-schema-from` resolved), its reference slots and their `inputs:`, and its
  CEL in the entry's contexts — and every finding is reported on the consumer's own
  line (`workflows[0].returns[0].status`). A forwarded expression is typed where it
  is evaluated, so a wrapper no longer needs to restate the entry's `x-telo-context`
  blocks for its consumers' CEL to be checked.

  New diagnostic `TEMPLATE_FORWARD_INCOMPATIBLE`: the schema a templated kind
  declares for a path it forwards is not assignable to the entry field receiving it.

### Patch Changes

- @telorun/templating@0.21.0

## 0.77.1

### Patch Changes

- 815f566: `telo release apply` now moves a module's crate version in the `Cargo.lock` that records it, beside `telo.yaml`, `nodejs/package.json` and `rust/Cargo.toml`. A lockfile left behind still named the crate's previous version, so every `cargo --locked` invocation had to re-resolve — which means reaching the network, which `--locked` forbids. Only a path package is addressed; a registry package of the same name is left alone, and a name recorded more than once without a source is refused rather than guessed at.

## 0.77.0

### Minor Changes

- 0796a3c: Reject a resource declared with an abstract kind, and stop offering one as
  something to create.

  `kind: Telo.Invocable` and `kind: Sql.Connection` passed `telo check` and then
  failed at boot with "is abstract and cannot be instantiated directly" — the
  checker was more permissive than the runtime it predicts, and the config
  validation that followed checked the declaration against the abstract's own
  schema, reporting nothing about the one thing that was wrong. The new
  `ABSTRACT_KIND_INSTANTIATED` error covers both shapes a declaration takes: a
  resource document, and an inline `{ kind, …config }` at a reference slot, which
  an abstract declaring no `schema:` used to slip past entirely. It names the
  implementations in the ALIAS form the author would write — the canonical
  `sqlite.Connection` the registry is keyed on is not something anyone can type.

  The editor half is the same question from the other side. `userFacingKindsForRef`
  — what every "create one here" affordance reads — returned the abstracts in the
  accepted set, so `Telo.Invocable` and `Telo.Runnable` were offered at every
  step's `invoke:` and every boot target, both extending `Telo.Executable`. The
  accepted set keeps them, because substitutability and constructibility are
  different questions; only the creation answer drops them. `implementationsOf`
  drops them too, so the kernel's own "instantiate a concrete implementation" hint
  no longer lists kinds it would refuse.

  One reader answers it now (`isInstantiableDefinition`), which the completion /
  "did you mean" list already had its own copy of.

- 0796a3c: Draw a library root's exports instead of boot targets it cannot have.

  The module graph stamped `targets` on every root, empty or not, on the premise
  that a boot list is something a root always has. That is true of a
  `Telo.Application` and false of a `Telo.Library`, where `targets:` is forbidden
  — so a library was drawn a branch, and an add affordance, for a field it may not
  declare.

  A library root now lists what it exports: `exports.kinds` and
  `exports.resources`, as two arrays rather than one, because a kind and an
  instance are different things to export — a kind lets an importer construct its
  own, an instance is one the library already built and hands over. Entries are
  carried as written, so an `Alias.Name` re-export reads as the author typed it,
  and an entry that resolves to nothing keeps its row: a name the library lists
  but nothing provides is a fact about the manifest, and dropping it would hide
  the one export that is broken.

  Each exported INSTANCE gets an edge to the node it names, classed `holds` — the
  module owns it and hands it out, and control never transfers along that edge.
  An exported KIND gets none: kinds are a separate plane, deliberately, so that
  things which exist at runtime and things which do not are not drawn among each
  other, and selecting a kind already rings its instances.

  The new `export` row kind is not ordered. An export list is a set, so there is
  no entry before any other and a "move up" would be an affordance over a
  distinction that does not exist.

  Export edges are minted outside the call-graph projection, which flags every
  edge leaving the root as a boot target on the premise that the root has no other
  slots. That premise held while `targets:` was the root's only reference; an
  export reported as a boot target would claim the library starts something.

  `Telo.Library`'s `exports.kinds` / `exports.resources` gain schema titles, which
  is where the editor reads a branch's label from — naming them in the schema is
  what keeps resource-kind knowledge out of the view.

### Patch Changes

- 0796a3c: Stop the module graph declaring a port for a slot nothing can fill.

  `Http.Server` drew `notFoundHandler` twice — once wired to its handler, once as
  an empty socket that refused every drop. A port is a place a value is or could
  be written, and that second one was neither: `notFoundHandler` carries two ref
  slots, `invoke` and an `encoder` the `returns:` schema pulls in through
  `x-telo-schema-from` at `returns[].content.{}.encoder`, and a slot nested past
  an array and a map has no write site until the item and the key exist. Rail
  ports are grouped under their top-level property and drawn one line per port, so
  the dead slot surfaced as a second, identical, unfillable `notFoundHandler`.

  `buildPorts` already declined to invent a write site for those shapes, and
  `appendPathFor` already declined to offer one — the port was emitted anyway. It
  is now dropped when it is neither occupied nor fillable, which is the rule the
  synthesis comment had stated all along ("it offers an affordance and then
  refuses"), applied to the port rather than only to the path.

  Emptiness is what decides, never the shape of the path: an encoder somebody
  actually wrote keeps its port and its edge, and `mounts[].mount` on a server
  with no mounts keeps its empty port, because one array deep the append path is
  determined.

  - @telorun/templating@0.21.0

## 0.76.0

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

- 8f12158: `telo check` reports a loop in the resource dependency graph as `DEPENDENCY_CYCLE` (error), one diagnostic per loop, anchored on a resource in it and tracing the loop in the same wording as the kernel's `ERR_CIRCULAR_DEPENDENCY`. Only loops with a resource in the entry's own modules are reported. Because `telo run` analyzes before booting, an application whose own resources form a loop now fails at load with this diagnostic instead of at boot.
- 8f12158: A function's determinism is derived. A function written in CEL is deterministic and host-free exactly when everything it calls is — catalog functions and other module functions alike — and a native function is always host-backed and deterministic only where the kind supplying its controller declares `deterministic: true`. Every message about it names the chain to the leaf that decided it (`Billing.isStale → now()`). A module call's `CallSite` carries both flags, supplied through the new `AnalyzeEnv.moduleCallFlags`.

  The consumers read the derived flags: `DURABLE_NONDETERMINISM` inside an `idempotent` region, the `CEL_NONDETERMINISTIC_IN_COMPILE_FIELD` warning, and rule conditions. A rule condition (`x-telo-resource-rules`, `x-telo-referrer-rules`) may now call a deterministic function written in CEL, which `telo check` evaluates; a call reaching a non-deterministic or host-backed leaf is refused naming the chain, and the refusal follows an edit to the body with no edit to the rule. A consumer's analysis now holds the private functions a library's exported functions call, so what those reach is derived rather than guessed.

  A function satisfies a slot constrained to a callable abstract by `extends` or by its signature: results covariant, parameters contravariant, by position and by name — a holder calls it with the names the abstract declares — and, where the abstract requires it, determinism. A mismatch is `REFERENCE_KIND_MISMATCH` naming the parameter or the chain.

- 8f12158: Module calls are first-class in the editor. Completion after `Self.`, a module's own name or an import alias offers the functions that call can name, each with its signature; hover on a call shows the function's signature, description and derived determinism, naming the chain to a non-deterministic or host-backed leaf; the new `buildSignatureHelp` highlights the argument being written; go-to-declaration jumps from a call to the function resource (and from its alias to the import); and a call's receiver is coloured as a namespace. Renaming a function renames its calls, and renaming a named shape proposes a type-level name — `buildRename` takes the analysis, and `ManifestAnalysis.nameLevel` answers whether a resource's name denotes a type or a value.

  `CelScope` gains `moduleFunction` and `moduleFunctionsOf`. The module graph draws each module call as a `holds` edge from the calling resource to the function (`slot: cel`, the function named in `call`), and a shape a contract or signature names (`params[0].schema: !ref Money`) is a `schema` reference in the call graph, so it is a `shape` edge rather than an untyped one.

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

- 8f12158: A native function has a contract. `@telorun/sdk` exports `FunctionController`, `FunctionInstance`, `FunctionContext` and `ERR_FUNCTION_ASYNC`: a callable kind's controller receives a context offering only `resolveControllerFile`, `resolveNativeFile`, `log` and `effect`, and returns an instance whose `call(args)` is synchronous — a `call` returning a promise fails the TypeScript build. A kind that extends a native callable kind and inherits its controller, with `base:` or by merge, creates its ancestor's instance as any inheriting kind does.

  The kernel binds every function's `call` — a `Telo.Function` as well as a native one — to its signature when it creates the instance, so every holder reaches the bound one: defaults fill (a fresh copy per call), declared scalars normalize, and arguments and result are validated (`ERR_INPUT_INVALID` / `ERR_OUTPUT_INVALID`); anything else the function throws is `ERR_FUNCTION_FAILED` naming it as `<kind>/<name>`. A CEL call is bound and validated once. A promise returned at runtime is `ERR_FUNCTION_ASYNC`, and its later rejection is logged; a controller with no `create`, an instance with no `call` or an `async` `call` is `ERR_CONTROLLER_INVALID` naming the function. What `create` allocates through `ctx.effect` is released at teardown and reload. The analyzer exports `callableBodyField` and `parameterSchemaOf`, which the kernel uses to tell a native function from one written in CEL; `callArgumentBinding` gains `name`, and `bindNamed` leaves an omitted required parameter absent for validation to report.

- 8f12158: A native function can be written in Rust. The Node kernel loads a `pkg:cargo` function built with the Rust SDK's `#[function(entry = "…")]`: its entry namespace exports `createFunction`, the instance is created as an effect of the resource's `create` — so teardown and reload destroy it and its `Drop` runs then — and every call crosses as typed frames, so a timestamp written at `+02:00` compares with a later `Z` one as an instant and bytes arrive byte for byte. A panic fails the calling expression as `ERR_FUNCTION_FAILED` carrying `ERR_CONTROLLER_PANIC`. A configuration its `Config` type cannot read fails creation with `ERR_FUNCTION_CONFIG_INVALID`; an `entry` that is not ASCII letters, digits and underscores is a compile error naming the attribute; and a panic in `Drop` for an instance the garbage collector releases undestroyed is written to stderr rather than aborting the process.

  The Rust controller ABI moves to version 3, which adds the function vtable: a prebuilt `pkg:telo/local/dylib` candidate states `abi=telo-3`, and a dylib built against version 2 is refused when the Rust kernel opens it. `CONTROLLER_DYLIB_ABI_MISSING` and the `abi` axis examples name `telo-3`.

- 8f12158: A diagnostic's repair can be a tagged scalar. `DiagnosticFix` gains an optional `tag` (`ref` | `cel`), carried by `telo check -o json` (`fix.tag`), by `CheckDiagnostic` on the SDK's runtime seam, and by ide-support's `replace` suggestion; `renderFixReplacement` takes it as a third argument and writes `!ref <replacement>` or `!cel "<replacement>"`, so the VS Code quick fix now writes the tag instead of quoting it into the value.

  `FUNCTION_TYPE_NAME_FORM` now repairs `schema: Money` as `{ replacement: "Money", tag: "ref" }` rather than the untaggable value `!ref Money`. `INVALID_REFERENCE_FORM` gains a repair for a bare-name string reference (`handler: onMessage` → `!ref onMessage`) — not for a dotted FQN or the `{ kind, name }` object, whose target would be a guess — and an untagged rule `condition:` (`RESOURCE_RULE_INVALID` / `REFERRER_RULE_INVALID`) is repaired by tagging the same expression `!cel`.

### Patch Changes

- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
  - @telorun/templating@0.21.0

## 0.75.0

### Minor Changes

- 3372dac: Add `ctx.resolveControllerFile(relative)`, which resolves a module-relative reference against the module that declares the resource's controller rather than the module that declared the resource, so a controller can reach its own module's assets. A `sources:` entry may now stage a file an `assets:` pattern selects: it ships in the `assets` layer, publish reads it from its pin, and in a source checkout every staged file at or beneath a resolved reference is brought to its pin (`ERR_MODULE_FILES_UNAVAILABLE` when it cannot be) — for `ctx.resolveModuleFile`, `ctx.resolveControllerFile` and `!include-*` alike. A module whose `sources:` block does not read resolves no module file.

  A kernel running from a source checkout now stages a `sources:` file on first use: a missing or stale native file, module file or prebuilt `napi` addon is fetched from its archive under a per-archive lock in the module's `.telo/staging/` and written only once it matches its pin, so a fresh clone runs a manifest with no `telo release stage` step; the kernel prints one line naming the entry and URL when a fetch starts. A module-file reference stages only the module files beneath it (asset-claimed entries and notices), never another platform's native file. An unpinned entry is still refused. A prebuilt controller whose archive cannot be fetched falls through to the next candidate and a stale copy on disk is never opened; an archive not holding the pinned file is `ERR_STAGED_FILE_INVALID`, and any other staging failure (a lock, a write) is the new `ERR_STAGING_FAILED`. The staging sequence moves from the CLI into `@telorun/kernel`, and `telo release stage` runs it under the same lock.

### Patch Changes

- @telorun/templating@0.20.1

## 0.74.0

### Minor Changes

- d47a229: Module artifact selectors gain an `abi` axis, so a native file built for one runtime ABI can be declared on a bundled controller candidate (`&abi=node-137`), an `exports.code:` entry and a published layer selector, and is matched, keyed and described like `os`, `arch` and `libc`. Its value must be `<family>-<version>` (`node-137`, `telo-2`); a bare number is refused wherever a selector is read, with a message naming that form. The Node kernel reports `abi=node-<process.versions.modules>` and leaves it undetermined under Bun, so an abi-constrained layer never matches there. `telo install` gains `--abi <family>-<version>`; `--platform` parses as before, `abi` is never taken from the host, and without `--abi` no abi-constrained layer is warmed; install now reports every code layer it skips only because the target leaves an axis undetermined (an `abi`, or a `libc` that `--platform` omits). The axis names are now data (`analyzer/artifact-axes/axes.json`), generated into the analyzer at `prepare`; release ledger keys of layers without `abi` are unchanged.
- d47a229: A `sources:` entry may name how its files are built in the repository, keyed by build system: `build: { cargo: <module-relative crate directory>, inputs: sha256-<base64url> }`, `inputs` being the digest of that crate's build inputs. `telo check` reports a `build.cargo` outside the module or a `build.inputs` not in that form as `SOURCE_INVALID`, and a `build` recording no `inputs` as `SOURCE_BUILD_UNPINNED`. `telo release stage --pin` records `build.inputs` as a byte splice: a digest over the files git tracks in the crate and in every path crate it reaches transitively — through a path dependency (with `workspace = true` resolved against `[workspace.dependencies]`) or a `[patch]` entry — the `Cargo.lock` packages those crates reach, every `.cargo/config(.toml)` and `rust-toolchain(.toml)` git tracks from the crate's directory up to the repository root, and from the workspace root's `Cargo.toml` the inherited `[workspace.dependencies]` entries, `[patch]`, `[replace]`, `[profile]` and `[workspace]`'s `resolver`, `package` and `lints`. A lock entry no such crate reaches and a file git does not track move nothing, and a crate git does not track is refused. `telo release check` recomputes it from the manifests without running cargo, and fails naming the module and the source when it differs, was never recorded, or the manifest does not parse.
- 40a5d50: The shared decorator dispatcher (`resolveInvocableDispatcher`) now dispatches a run-only target — one with `run()` and no `invoke()` — exactly as a step's `invoke:` does: through `invokeResolved`, which starts it with `run()` and drops the arguments it cannot take. A kind whose slot accepts `Telo.Executable` (`Schedule.Interval`, `Schedule.Cron`, `Lease.Critical`, `Idempotency.Once`, `Stream.Tap`) therefore runs a run-only target that `telo check` already accepted, where it used to fail at dispatch with `Resource must have 'kind' property`. `Cache.View` and `Run.Detach` constrain their slot to `Telo.Invocable`, so a run-only target stays refused there statically. An injected instance that can be neither invoked nor run is refused with a message naming the owning resource, the slot and the target.

  `telo check` now refuses a value written literally at a slot whose value type is live (`Telo.Stream`) — at a call's arguments (`CONTRACT_INPUTS_MISMATCH`) and in a resource's own configuration (`SCHEMA_VIOLATION`) — because a literal can never be a live instance: `must be a live Telo.Stream — a value written in the manifest can never be one; pass the result of a step that produces it, with a !cel expression`. A `!cel` value at such a slot is unaffected, and a literal another union branch accepts still passes. The rule is static only: at dispatch a live value stays exempt from validation, and the stage that pulls from it keeps its own refusal. A manifest carrying such a literal passed `telo check` and could only fail at run time; it now reports an error.

- d47a229: `telo check` reports `CONTROLLER_DYLIB_ABI_MISSING` at a `pkg:telo/local/dylib` controller candidate that states no `abi`, or an `abi` outside the `telo` family, and `SOURCE_LINK_TARGET_UNRESOLVED` at a `sources:` link whose target ships in a different layer than the link (another `native:` or platform-qualified candidate selector, or `common` for a notice).
- 40a5d50: Inline declarations inside a step body are now extracted when a manifest loads, at every nesting depth (`then` / `elseif` / `else` / `do` / `cases` / `default` / `try` / `catch` / `finally`), together with whatever those declarations hold inline in turn. Before, the composer registered only a step's own inline `invoke:` target at `init()`, so a declaration nested inside it — a stream handler, a command's `host:` — passed `telo check` and failed at run (`Resource 'Unnamed…' not found`, `'host' must be a !ref`). An `inherit` kind written inline in a step now has an exact throws union, so a `catches:` entry may name the code its target documents.

  An extracted step target keeps the name the step engine always gave it (`<OwnerKind><ownerName><step path><stepName>`), carries no declaration pointer, and so keeps the durable identity a journal recorded it under. The rule is `inlineStepTargetName`, exported from `@telorun/sdk` and used by both the load pass and `StepEngine.resolveInvokes`, which now names only bodies assembled at runtime. For an `extends` child the owner is the kind whose controller runs the body, and a `base:`-form child's body keeps the parent field it is mapped onto; a body `base:` reshapes other than verbatim is left for the runtime to name.

  A declaration inside a `with:`-scoped resource is created in that scope, and an inline entry in a sequence's `targets:` is created in the sequence's scope — it failed at run with `ERR_RESOURCE_NOT_RUNNABLE` before. A step target written beside a `with:` block is still created where its sequence is, so a reference from inside it to a name that block declares — by `!ref` or as `resources.<name>` in CEL — is now the error `SCOPED_NAME_OUT_OF_REACH` instead of a run-time failure. This and the newly type-checked CEL inside inline step targets can report errors on a manifest that checked clean before — notably an inline target still declaring its contract as an `inputs:` property map, which is now `CONTRACT_INPUTS_SCHEMA_FORM` exactly as it is on a named resource; move the map to `inputType:`.

  A CEL context binding whose type cannot be resolved (`x-telo-context-from-root` / `-from-ref-kind` naming a field the resource leaves out, such as `Stream.Scan`'s `acc` without `accType:`) is now untyped rather than an open map, so `acc + item.text` no longer reports `no such overload: map<dyn, dyn> + dyn`.

  What extraction pulls out of an imported library's exported instance is stamped as that library's code (`forwardedInternal`) and is never counted as an export, so a consumer's analysis treats it exactly as the export it came from.

  A consumer's CEL `resources` now holds only its own resources and its own import aliases, which is what the kernel publishes. It used to also list a library's exports by their bare names (read as `resources.<Alias>.<name>`), the names extraction generates inside them, and the aliases a library imports for itself — so `resources.<such name>` passed `telo check` and failed at run with `cannot read '<name>'`. It is now `CEL_UNKNOWN_FIELD`, and neither those messages nor editor completion offer those names.

  Diagnostics about an inline step target now name the extracted resource and anchor at the inline position. Editing an inline step target and reconciling a running kernel rebuilds the target and the sequence holding it, instead of failing with `ERR_DUPLICATE_RESOURCE`; at teardown the sequence now unwinds before its targets.

- d47a229: A published layer index (`layers:` in a published `telo.yaml`) carrying a layer role or a selector axis this runtime does not recognize now stays readable, so a later release can add both without making every module that uses them unreadable to this one. An entry with an unknown `role` was already skipped by the parser but rejected by the index schema, so `telo check` reported a `SCHEMA_VIOLATION`; the schema now accepts any non-empty `role` and no longer constrains `selector` (the parser still validates a known role's selector, and `telo check` runs the parser), so the selector of an unknown-role entry is not examined at all. An entry whose `selector` carries an unknown axis used to throw `INVALID_ARTIFACT_SELECTOR` during load; it is now skipped whole — never read with the axis dropped, which would collide two layers onto one address — and `normalizeSelector` returns `undefined` for it. Structurally malformed entries still fail, and every entry's `blob` and `integrity` digests are now checked by the parser before a role or axis decides to skip it, matching what the schema already required.
- d47a229: A `Telo.Library` or `Telo.Application` doc may declare its platform-specific files in a `native:` block, one closed entry per file per platform tuple (`name`, `format`, `os`, `arch`, optional `libc` and `abi`, module-relative `path`). `telo check` reports `NATIVE_NODE_ABI_MISSING` (a `format: node` entry without `abi`), `NATIVE_NAPI_ABI_FORBIDDEN` (a `format: napi` entry with one), `NATIVE_LIBC_OFF_LINUX`, `NATIVE_ENTRY_DUPLICATE` (one name, one selector, twice), `NATIVE_PATH_SHARED` (different selectors, one path), `NATIVE_PATH_NESTED` (a path running through another as a directory), `NATIVE_PATH_CLAIMED` (a path the module also names as a controller candidate's `path=`, an `exports.code:` entry or an `!include-*` embed, naming that declaration), `NATIVE_PATH_ESCAPES_MODULE` and `NATIVE_ENTRY_INVALID` (a name or selector value outside the token grammar), for the entry module's own block; a controller candidate and an `exports.code:` entry report the N-API and libc rules as `CONTROLLER_NAPI_ABI_FORBIDDEN` / `CONTROLLER_LIBC_OFF_LINUX` and `LIBRARY_NAPI_ABI_FORBIDDEN` / `LIBRARY_LIBC_OFF_LINUX`. The layer index recognizes `native` as a selector-carrying role, one layer per selector, where it was previously skipped as unknown. `telo publish` places each entry's file in its selector's `native` layer, ahead of `files:`, `assets:` and `siblings=` patterns selecting it; refuses a file also named by a controller candidate, an `exports.code:` entry or an `!include-*` embed; fails naming an entry whose file is absent; and publishes the `native:` block unchanged. A module adopting the block needs a `requires: telo:` floor at this release.
- d47a229: A `Telo.Library` or `Telo.Application` doc may declare a `sources:` block beside `native:`: a map of named sources, each `{ version, url, archive, notices, entries }` with an optional `build`, whose entries are keyed by the module-relative path they produce and are either a file (`upstream`, `member`, and the pins `sha256` / `executable`) or a link (`target`). `url` is an `https://` template — plain `http://` only for a loopback host — and `archive` is `tar.gz`. `telo check` reports `SOURCE_URL_PLACEHOLDER_UNKNOWN`, `SOURCE_URL_INSECURE`, `SOURCE_ENTRY_UNCLAIMED` (a path no `native:` entry, platform-qualified controller `path=` or notice names), `SOURCE_ENTRY_UNPINNED` (a file entry with no pin), `SOURCE_LINK_TARGET_UNRESOLVED`, `SOURCE_LINK_CYCLE` (a link that never reaches a file), `SOURCE_ENTRY_INVALID`, `SOURCE_ENTRY_DUPLICATE`, `SOURCE_ENTRY_NESTED` (a path running through another) and `SOURCE_INVALID` for the entry module's own block; the analyzer exports the block's reader as `readModuleSources`, `resolveSourceUrl` and `sourceUrlProblem`. New `telo release stage [--pin] [--module <path>]` fetches each source's archive once per module, following at most ten redirects each vetted by the `url` rule before it is requested and bounded at five minutes, 512 MiB downloaded and 2 GiB decompressed; it extracts and verifies every file against its pin, writes it with its executable bit, creates link entries, and skips the fetch for a file already staged and matching its pin. `--pin` first writes `sha256` and `executable` into `telo.yaml` as a byte splice in block and flow mappings alike, keeping the file's line endings and leaving the rest of the file unchanged, and writes only when the edited text reads back with exactly the pins computed, replacing the file in one step. The kernel's `readTarGz` takes a `maxBytes` bound on the decompressed size.
- 40a5d50: `throws: { inherit: true }` now counts dispatch through reference slots, not only step bodies. A kind declaring it gains the effective union of every `x-telo-ref` slot target whose `use`, resolved for that resource, can hand a failure back to its caller: `call` (the failure returns into the invocation) and `trigger.consumer` (the failure rejects the value the caller drains). `detached`, `trigger.inbound`, `dependency` and `schema` slots contribute nothing. A `use` case map is decided by the resource's own selector or the schema default; when neither decides (a `!cel` selector, a literal matching no case, or no selector and no default) the slot counts when any case would. Previously such a kind's escaping errors were missing from its union: a route using it was reported covered while the error escaped, and a `catches:` entry naming the target's code was `UNDECLARED_THROW_CODE`.

  `Run.Sequence`'s union now includes what its `targets:` entries throw, so a route whose handler is a sequence can be asked to cover those codes (`UNCOVERED_THROW_CODE`).

  A reference slot on the legacy bare-string form, which declares no `use`, now reads as `call` for every throws question — a kind's `inherit` union, and the denominator of a scope-level `catches:` list (`x-telo-catches-for: ""`), which previously skipped such a slot. A scope list may therefore name a code only such a slot's target throws without `UNDECLARED_THROW_CODE`, and a scope's union can grow, which a route relying on that scope for coverage sees. No standard-library kind carries a legacy slot these questions reach.

  Every throws question now reads one set of slots: the reference field map's reach (nested objects, array items, `additionalProperties` map values, `oneOf` / `anyOf` / `allOf` branches) plus local `$ref`s, the root's own union branches, and a recursive shape followed as deep as the data goes. A slot a kind declares only behind a `$ref`, in a root-level union branch or under `additionalProperties` now contributes to its `inherit` union, its scope list's denominator and catch-scope enclosure, where before it was invisible to all three. Where several branches declare a slot at one place, every one counts — a branch that does not apply to the resource can only add codes — and an `additionalProperties` slot applies only to keys its schema does not declare, never to a resource's `kind` / `metadata`.

  `INHERIT_WITHOUT_STEP_CONTEXT` keeps its code and is now raised only when a definition declaring `inherit: true` has, anywhere that walk reaches, neither a step body nor a reference slot whose use (for a case map, in any case; a slot declaring none counts as `call`) includes `call` or `trigger.consumer`. The check and the union read the same slots, so a slot the check accepts is one the union counts.

### Patch Changes

- Updated dependencies [40a5d50]
  - @telorun/templating@0.20.1

## 0.73.0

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

- f4ac842: **An application named after one of its own imports passed `telo check` and died at
  boot.** `metadata.name: Scheduler` beside `Scheduler: oci://…/scheduler` declares
  `Scheduler` twice, and the kernel refused it with `ERR_DUPLICATE_RESOURCE` naming only
  the string — nothing about the two lines looks like one name written twice, so the
  error read as a runtime mystery rather than as a manifest defect.

  **The duplicate-name check modelled a narrower namespace than the kernel's.**
  `registerManifest` keys on `metadata.name` alone, per module context, for EVERY kind, so
  an import alias, a kind definition and an ordinary resource are one namespace. The check
  excluded `Telo.Import` outright — on the stated grounds that an alias "lives in a
  separate namespace from resources", which is false — and let `Telo.Definition` /
  `Telo.Abstract` fall through the ref-validation skip set, which answers a different
  question. Three collisions therefore checked clean and failed at boot: an alias against
  the module's own name, an alias against a resource, and a kind definition against a
  resource. All three are now `DUPLICATE_RESOURCE_NAME`, whose message names what each
  side IS — an alias is not a resource, and a module's own name is not a declaration
  inside it, so calling all three "resource name" described two of them wrongly.

  **Grouped per declaring module, which is what makes including imports sound.** A
  library's own `Telo.Import` / `Telo.Definition` docs are forwarded into a consumer's flat
  set, so an app and a library it imports both aliasing `Console` is ordinary rather than a
  collision; a scope whose module doc is absent is a dependency's, left to that
  dependency's own `telo check`. A module doc carries no `metadata.module` and is its own
  scope, which is what puts an application's name beside its imports.

  **Kept apart from the by-name resolution lookup it shared a map with.** That map holds
  resolution TARGETS alone — an alias and a kind definition are neither — so the two
  questions disagree about membership by design, and merging them re-keys every bare-name
  reference into an `UNRESOLVED_REFERENCE`. Two imports sharing an alias stays exactly one
  `DUPLICATE_IMPORT_ALIAS`, since that code says what to do about it.

  Pinned in `tests/check-run-agreement.yaml` in both halves: statically where the analyzer
  now reports it, and at a consumer of a library carrying the collision, whose entry-scoped
  analysis is silent by design and where `ERR_DUPLICATE_RESOURCE` is the only thing left.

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

- 5e89ea5: `telo-workspace.yaml` gains per-subtree release settings and an `env:` block, and every field now lives in a block scoped to what it governs.

  **`modules:` moves under `release:`.** This is a breaking edit to every existing marker: indent the list one level. Top-level `modules:` is a recognized-and-moved key whose message names the move rather than a generic unknown-field rejection, and no second spelling is kept. It is a release inventory, not an inventory of manifests, and leaving it at the top level made it read as a fact about the tree — which is why a runner had to seed `modules: ["*"]` into every session workspace to satisfy a reader that never runs there. A marker whose whole content is comments is now valid, so it seeds one.

  `release:` carries `registry:` (the publish base), `ignore:` (module-relative gitignore-style paths whose changes ask for no changelog fragment — the built-in default is now `**/`-prefixed, so a nested `nodejs/tests/` suite stops being reported as a semantic change) and `modules:`. An entry is a bare pattern or `{path, registry?, ignore?}` overriding the block's keys key-wise, evaluated last-match-wins.

  `env:` carries `roots:` (how far up `telo run` walks collecting env files) and `files:` (which filenames, later winning within one directory). Both default to today's behaviour exactly.

  Also:

  - **Destinations are checked before any payload is built.** `DESTINATION_COLLISION` when two modules resolve to one ref; `IMPORT_DESTINATION_CONFLICT` when a relative import does not agree about where its target publishes.
  - **The registry cascade is entry → block → `--registry` → `TELO_OCI_REGISTRY` → the ledger.** The ledger is last, where it used to win; a disagreement is now a per-module `LEDGER_REGISTRY_MISMATCH` inside a plan that is still produced, rather than an abort.
  - **The ledger records a base per entry**, unconditionally. A top-level `registry:` is read as every entry's and never written again.
  - **`telo release order` emits `{key, destination}`**, so a publisher no longer derives a destination of its own.
  - **`telo run` reads the marker's `env:` block** and nothing else in it: a problem elsewhere is printed and the run proceeds; one inside `env:` fails the run rather than widening the walk.
  - **The marker gets diagnostics and completion**, in the editor and in `telo release` alike, including three checks that need to see the repo — an entry matching nothing, an entry a later one shadows, and a marker nested under another.
  - **`@telorun/glob` gains `lastMatchIndex`**, which reports _which_ pattern decided a path rather than reducing the walk to a boolean. That is what makes a module's settings attributable to the entry that claimed it, and what the shadowed-entry check reads.
  - **`@telorun/runner-core` seeds a marker with no blocks at all.** It used to write `modules: ["*"]` — release scope a session never reads — purely because an empty list was a parse error, so every session workspace carried a release claim the runner did not mean.

### Patch Changes

- Updated dependencies [f4ac842]
  - @telorun/templating@0.20.0

## 0.72.0

### Minor Changes

- 2d93519: Declaring a kind whose author marked it `metadata.deprecated` now reports a
  `DEPRECATED_KIND` warning at the resource's `kind:` line, carrying the author's own
  `reason` and, when one is declared, the successor.

  The block already existed and was read by exactly one audience it was not written for:
  the hub indexed it, while every manifest declaring the kind stayed silent. A deprecation
  nothing surfaces at a use site is a note in a file nobody opens.

  It is a WARNING, not an error — a deprecated kind still works, and refusing to run a
  manifest over a successor recommendation gets the cost backwards. The rule is the one
  every other "not the consumer's to fix" check follows: reported only for the entry's own
  modules, so a library's internal use of a kind its own author deprecated is that author's
  concern rather than a line the consumer is told about and cannot act on.

  `replacedBy` is resolved in the DECLARING module's alias scope before it is quoted —
  `Self.Thing` is how a library names its own kind and means nothing where the warning
  lands — and degrades to the author's spelling when it resolves to nothing, which
  `DEPRECATION_REPLACEMENT_UNRESOLVED` already reports at the declaration. No quick fix is
  offered: a successor needs its own import and usually a different configuration, so it is
  not a whole-value replacement for one node.

  Emitted from the per-resource walk rather than a pass of its own, so it reads the kind
  that walk resolved. Kind resolution is alias-aware, gate-aware and scope-dependent, and a
  second implementation of it would eventually disagree about which definition a name means.

  **`AnalysisDiagnostic` gains `tags`**, LSP's `DiagnosticTag` — declared whole
  (`Unnecessary`, `Deprecated`) for the reason the severity ladder beside it is: it is
  someone else's closed vocabulary, and a partial copy of one is what drifts. It is
  orthogonal to severity, which is the point — severity says how loudly a thing asks to be
  dealt with, the tag says what KIND of thing it is, and only the second can tell an editor
  to strike the range through rather than merely colour it. Carried through
  `normalizeDiagnostic` verbatim and mapped by each host (VS Code `DiagnosticTag`, Monaco
  `MarkerTag`), never derived from the diagnostic's code — which diagnostics are
  deprecations is the analyzer's to say, and a code list in a host would be a second place
  to remember every time one is added.

  `DEPRECATED_KIND` and the manifest-migration deprecations both carry it. A migration is a
  deprecation by construction — a legacy spelling still read, and the one an author is being
  asked to stop writing — so it gets the tag whatever severity its entry chose.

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

- a9d05db: `NAME_CASE_CONVENTION` no longer fires on a named shape whose kind inherits
  `capability: Telo.Type` rather than declaring it.

  Which half of the naming convention a resource name falls under is decided by its kind's
  capability: a `Telo.Type` resource names a shape, so PascalCase is correct for it, and
  everything else names a value. That decision read the leaf definition's own `capability:`
  field — but capability is inherited and immutable along `extends`, so a kind that omits it
  to take its ancestor's answered `undefined` and fell through to value level.

  `Type.JsonSchema` is exactly that kind: a pure alias of the kernel built-in
  (`extends: Telo.JsonSchema`, no `capability:` of its own). So a shape declared through the
  deprecated spelling was reported as miscased while the identical declaration written as
  `kind: Telo.JsonSchema` was not — and acting on the report is worse than the warning,
  because `extends:` between two named shapes is not a reference slot and so does not move
  with the name: renaming the shape silently severs the inheritance and changes what its
  children declare.

  The fix reads the inherited capability through `inheritedCapability`, the resolver
  `validate-extends` and the kernel's definition controller already share, so all three agree
  about which capability a kind has. The chain is walked with the module-scoped definition
  resolver, because an `extends` alias belongs to the file that declared it and a chain
  crossing module boundaries has to re-scope at every hop.

- Updated dependencies [8cfb01c]
  - @telorun/templating@0.19.0

## 0.71.0

### Minor Changes

- 61ad85e: Two defects a library's exported entry point exposed, and the diagnostic that
  was missing behind one of them.

  A `resources:` entry is constrained by kind alone, so its kind-only stand-in
  routinely IS an abstract — and identity did not satisfy an abstract slot, so
  every use of that name inside the library was reported as a kind mismatch
  against the very kind the author wrote. Identity now satisfies it for that
  stand-in and for nothing else: a resource genuinely declared `kind: <some
abstract>` is refused by the kernel at `create()`, and is now reported as
  `ABSTRACT_KIND_INSTANTIATED` at its declaration, carrying the same "instantiate
  a concrete implementation: …" hint the kernel's own refusal does.

  And the throws walk stopped at a `!ref` still carrying its parse-time sentinel,
  reading "cannot see it" as "throws nothing": a consumer's flat set holds a
  library's exported instances and not the siblings they invoke, so an entry point
  that raises its own code through an internal guard presented an empty union and
  had the consumer's `catches:` rejected for the code it documents. Such a name is
  library-internal, so it resolves in the declaring library's own documents first —
  asking the consumer's flat set first let any resource that happened to share the
  name supply an unrelated union. An alias-qualified source resolves through the
  declaring module's alias table; ambiguity, and a target in neither set, are
  unbounded rather than empty.

  The tag's grammar now has one reader (`refSentinelTarget`). Three passes had
  grown their own parse and disagreed about what `!ref Alias.name` names; each
  keeps its own reduction over the shared parse.

  `ZoneModuleDocuments` is renamed `ModuleDocuments`: the zone stage's
  per-library export derivation was its first consumer and the throws walk is
  its second, so a third should not have to import "zone" to ask about
  something else again. The CLI's patch is that call site and nothing more.

- 7658f43: A library's own CEL is typed against the kind its own alias resolves to, so `request` / `result` inside a route an imported library declares no longer read as unknown identifiers — in `telo check` and in an editor alike.

  An application analysis is flattened, so an imported library's resources are checked in the consumer's pass — but the kind on such a resource (`kind: Http.Api`) is written in the alias scope of the module that DECLARED it. Resolving it through the entry's aliases alone found no definition, and every binding the kind's `x-telo-context` regions provide went missing: a route's `inputs:` and `returns:` were reported as unknown-identifier errors, anchored on a library file the consumer cannot edit, and the only way out was importing the transport in a manifest that never mentions it.

  The rule now has one reader instead of six copies and one omission. The omission was the CEL scope query — the way an editor asks what a site sees — so completion, hover, go-to-declaration and colouring resolved no definition for exactly the manifests the checker had started accepting. A completion list is a claim that the name it offers will pass `telo check`, so the two resolve a kind identically or neither answer can be trusted.

  Go-to-declaration on a context binding also carries the declaring module, and resolves a kind two libraries both declare to the right one — a definition name is unique inside its module and not across a flattened set, so matching by name alone landed on whichever document came first.

  Also adds `CONTRACT_NOT_SUBSTITUTABLE`: a definition that replaces the `inputType` / `outputType` declared by an ABSTRACT it extends must still stand in for it. Contracts resolve to the nearest declaration in both halves, so a child that declares its own was compared against its abstract by nothing — not the analyzer, not dispatch — and an abstract could state a floor for its implementors that held only for the implementations declaring nothing. Extending a concrete kind is untouched: `base:` and `inputs:` / `result:` exist to reshape a call signature there, and a direction the child bridges is skipped for the same reason.

### Patch Changes

- @telorun/templating@0.18.0

## 0.70.0

### Minor Changes

- ad690e8: `diffManifests` answers what a second load of a manifest set actually changed:
  which resources survive untouched, which have to be rebuilt, which are new and
  which are gone. It is the first piece of manifest reconciliation, and it is in
  the analyzer rather than the kernel because it is pure data in and data out and
  the editor wants the same answer — to show which resources a save would restart,
  in a browser, where no kernel runs.

  Identity is `nodeIdFor`, so it is module-scoped and two libraries each declaring
  a resource named `store` are two entries rather than one. `stale` is every
  removal and every change, which is what a host unwinds once it has closed that
  set under the resources that hold them; `pending` is every addition and every
  change, which is what it then creates.

  `declarationSignature` renders one declaration so that two equal declarations
  render identically, and normalizes away three things that would otherwise report
  a change that is not one. Loader stamps go first, `metadata.sourceLine` above all
  — inserting a line shifts it for every resource below, so leaving it in would
  mark a whole file changed on any edit and defeat the mechanism. A compiled
  expression compares by its source text, since what the author wrote is the
  declaration. Anything that is not plain data renders as a constant, because a
  host that has injected live instances over its reference slots is holding
  manifests that are no longer declarations, and walking one reaches a controller's
  cyclic object graph.

  That leaves the half a declaration cannot answer: `!cel "variables.port"` reads
  the same however the environment moves. Only the host that resolved the
  environment knows, so `modulesWithChangedConfig` is an input rather than
  something derived, and every resource of such a module is reported changed.

  One visible consequence: an inline resource's name is synthesized from its
  position (`api_routes_0_handler`), so inserting a route above one renames every
  inline below it and those read as a removal plus an addition. That costs a
  restart it did not have to cost; it never misses a change.

  `canonicalJson` is now shared with the module graph's row identity rather than
  duplicated, since both compare the result for equality and two implementations
  would eventually disagree about key order.

  `previousSignatures` lets a caller supply the previous set's signatures instead
  of having them computed. A host that INSTALLS manifests does not keep
  declarations — the kernel registers the very objects it loaded, and resolving a
  reference writes a live instance into one — so signing that side later renders
  the slot opaque and reports a change that never happened.

### Patch Changes

- @telorun/templating@0.18.0

## 0.69.0

### Minor Changes

- 7ddd502: Add the module graph — the projection an editor draws a module from.

  `AnalysisRegistry.moduleGraph(manifests, { root, entryModule })` folds the call
  graph, the reference field map, the zone-containment walk and each kind's own
  schema into what a picture needs:

  - **Boxes** — every resource, whatever declaration form it arrived in (named,
    inline, `with:`-scoped, imported, injected), plus the module root.
  - **Rows** — the ordered entries inside one: steps, entry-list items, boot
    targets, each carrying where its call resolved and where its arguments are
    written.
  - **Edges** — classed by what happens at the site: `flow` for the four control
    transfers, `holds` for `dependency`, `shape` for `schema`, and `data` for a
    CEL read of another resource's published state, which no slot declares and the
    reference graph cannot carry.
  - **Regions** — the three genuine containments: inline ownership, `with:`
    scopes, and execution zones (with the attributes each guarantees and the
    author's reason verbatim).
  - **Kinds** — the second plane: every `Telo.Definition` / `Telo.Abstract` with
    its lineage, whether it is abstract, whether it carries a body of its own, and
    the instances declared of it.
  - **Error contracts** — what invoking a resource can raise, resolved through the
    same union `telo check` validates a `catches:` block against, plus a marker on
    the rows that discharge one.

  Three properties the previous editor-side model did not have:

  - **Declared-but-empty ports.** A slot is a port whether or not anything fills
    it, so an unwired `notFoundHandler` is visible — and fillable — rather than
    absent.
  - **Name-anchored identity.** A step keeps its identity when a sibling is
    inserted above it; an unnamed entry is keyed by what matches it, never by its
    index.
  - **Module-scoped resource identity.** A resource name is scoped to its module,
    so `(kind, name)` was never unique across a flattened set: two libraries each
    exporting an `Http.Api` named `routes` collapsed onto one call-graph node, the
    second overwriting the first and taking its edges and steps with it. Identity
    now carries the declaring module wherever the loader stamped one (a manifest
    that never crossed a boundary keeps the bare form), and a bare `!ref <name>`
    resolves in the module that WROTE it — a name declared in exactly one module
    still resolves from anywhere, while an ambiguous one resolves to nothing
    rather than being guessed. `!ref <Alias>.<name>` resolves to the instance it
    names.

  `findZoneRegions` is now a filter over a new `findZoneProviders`, so a consumer
  wanting regions regardless of the attributes they declare — an editor drawing
  the enclosure — no longer has to enumerate the attribute vocabulary and silently
  miss whatever is not in it.

  The editor's Topology tab renders it as one canvas, laid out and routed by ELK
  (layered, orthogonal, fixed ports): an edge leaves the exact row that declares
  it and goes around the boxes in its way, rather than starting at an arbitrary
  point on its source and crossing whatever lies between. Work reads left to
  right with infrastructure partitioned last, owned declarations nested inside
  their owner, row-level reorder / remove / argument editing where a write can
  land, and a kinds drawer that becomes the whole canvas for a module that
  declares only kinds. It replaces the two containment views,
  which drew a tree inferred from reference reachability: a relation the manifest
  does not have, which put a mounted router "inside" its server on the strength of
  a `use: dependency` slot and gave a shared resource one parent per referrer.

  The canvas is also never replaced now. A view used to be resolved per focus, so
  selecting a route or a step re-rooted the topology tab onto that resource's own
  editor and the graph vanished; the kind-declared editors (Routes, Steps,
  Entries, Fields) render in the detail panel beside the graph instead, and
  following a call from either surface peeks rather than navigates. The focus
  path, containment tree, breadcrumb, view picker and property rail go with it.

  **A body is a tree, and a declaration written at a dispatch site is part of it.**
  A slot may hold `invoke: { kind: …, …config }` rather than a name, and the graph
  could see none of it: no node, no edge, and a step row identical to one that
  dispatches nothing — 590 of the ~630 runtime inline declarations in this repo
  sit at a step's `invoke:`. Worse, the references _inside_ one were invisible
  too, so a connection reached only from inline declarations was reported as
  referenced by nothing and drawn as unwired.

  `GraphRow` now carries two further kinds. An **`inline`** row stands for the
  declaration, named by the kind it declares (`declares`, plus `unknownKind` when
  that kind resolves to nothing) and addressed at the site, so an editor can open
  and edit it where it was written. A **`reference`** row stands for each
  reference the declaration fills, and carries a real `GraphEdge` — which is what
  puts the hold back on the graph, and why these are rows rather than a label: a
  reference needs somewhere for its line to leave from. Both nest recursively.
  `isOrderedRow(row)` says which rows are positions in an array, so a consumer
  offering reorder or removal asks rather than assuming: a declaration borrows its
  host's `array` to group into the right branch and has no sibling to be moved
  past. `StepGraphNode.refSlots` records the sites, because a step array's
  items sit behind a local `$ref` that the reference field map deliberately never
  reaches, and the step walk is the only place a step's schema and its value are
  both in hand.

  The editor draws that tree: rows of a body group under the top-level field at
  every depth, and each row that owns children carries its own control. Grouping
  by the concrete array each row sits in had given a `while`'s contents a branch
  of their own that no control could reach — collapsing `Steps` hid the two
  top-level rows and left the loop's five statements on screen under a label
  reading `2`.

  **An ambient hold is picked, not wired.** A slot whose `use` is `dependency` and
  whose constraint resolves only to `Telo.Provider` / `Telo.Type` draws a select
  over the names that may fill it instead of a socket, a chevron and a static
  name — the same acceptance rule a drag onto that slot obeys, plus `New <Kind>`
  where nothing of the kind exists yet. A branch that reaches nothing loses its
  collapse control entirely, since collapsing it would hide nothing.

  **A column is hop distance from the way in.** ELK's layering minimises total
  edge length, which answers a different question — on the agent template it put a
  boot target three columns out from the application that boots it, and a console
  handler three columns past the sequence that calls it, both one hop away. The
  ranks were already computed and never handed over; they are now the layer
  constraint, ranked over the edges the view actually draws. Layout is also one
  connected component, or the partition applies to nothing: separated components
  are packed afterwards with no regard for it, which put a connection held only
  through collapsed chips — no drawn edge at all — in the leftmost column, ahead
  of the application, instead of last with the rest of the infrastructure.

  **What is HELD is a drawer, not a box.** Every relation reaching a connection, a
  store, a font or a named shape is a hold or a type annotation, and the canvas
  draws neither — so these arrived as boxes with no line at either end, in a
  column of their own, saying nothing a reader could not read off the holder
  (three of three resources in one shipped library; a quarter to a third across
  the examples). A named shape was worse: the referring slot is not on the rail
  either, so `inputType: !ref SalesRows` appeared at neither end. A shape has no
  runtime instance, so it is listed with the kinds; a provider is an instance, so
  it gets a drawer of its own, with its held-by count and its diagnostics.
  Selecting either rings every box that reaches it. The test for leaving the
  canvas is a drawn EDGE rather than a capability, which is what keeps the picture
  connected: `Ai.Model` declares `capability: Telo.Provider` and is genuinely
  called, so it keeps its box and its line. With them gone the infrastructure band
  goes too — it existed to pin exactly those, and a column now means only how far
  along the flow a box sits.

  One drawer beside the canvas lists everything the module has that is not one of
  its own boxes, in four groups split by why: **Providers** and **Types** (off the
  canvas, because nothing draws a line to them), **Kinds** and **Resources** (both
  imported — declared in another module). Selecting any of them rings every box
  that reaches it.

  **An imported instance is a drawer row, not a box**, and unlike an ambient hold
  that does not turn on whether a line reaches it. It is not this module's
  declaration — it is configured, versioned and edited in the library that wrote
  it — so a box spends the canvas on something offering none of a box's
  affordances; in a five-line application the two `Console` handlers were two of
  its three boxes. An edge into one is summarised at its source the way a hold is,
  so a row still states the name it dispatches to and a held slot still states the
  name it holds. It is filed under **Resources** whatever its capability, so one
  instance does not change group according to whether something happens to call
  it.

  **Create-and-wire at any outgoing site.** `GraphRow.dispatch` states where a
  row's call is written and what may fill it — a step's `invoke:`, an entry's
  `handler:`, a boot target — present even when nothing fills it yet. A step's
  slot is declared on the step item schema, behind a local `$ref` the reference
  field map never descends, so it reaches the row through `StepGraphNode.refSlots`
  (which now records every declared slot, filled or empty, replacing the
  inline-only list). That closed a gap in the editor as well: nothing resolved a
  step row's handle to a slot, so edges left those rows and no drag could be
  started from one. `RefWrite` gains `createName`, so a picker that asks for a
  name can honour it. The editor offers a `+` beside each socket and the same
  thing on a drag that ends on the canvas, both opening one dropdown menu at the
  point of the gesture: what is already declared and would fit, then the kinds one
  could be created as. What it offers is the same rule the drag and a picked
  slot's select use, so the three ways of filling one slot cannot disagree about
  what fills it.

  **Clicking a row opens the ENTRY it stands for** — the boot target, mount, route
  or step itself, at its own pointer — rather than its host resource or the
  resource at the far end. An entry carries the configuration a reader came for
  (`when:`, `inputs:`, `retry:`, a route's `path` and `method`), it is always in
  this module's own YAML, and the resource it dispatches to already has a box.
  Which shape the entry IS comes from the analyzer's own `selectUnionBranch` (now
  exported alongside `collectProperties`), so the panel and the runtime agree about
  which branch a value was written against. A row whose entry the form cannot
  render in full — a bare reference, an entry no branch fits, or a control-flow
  step, whose arms are arrays of the recursive step grammar the form cannot follow
  — falls back to selecting its host rather than drawing a text box where a list of
  statements belongs.

  **A kind is resolved in the module that WROTE it**, and `GraphNode.canonicalKind`
  carries the answer. A library declares its own instances as
  `kind: Self.WriteLine`, where `Self` means that library; flattened into an
  application the spelling survives and resolves to nothing, so every consumer
  joining on a kind missed a whole imported library at once — which slots accept
  it, which instances a kind has, what schema a form uses — with no diagnostic,
  because the two names never matched. The kind plane keys its instance lists on it
  too.

  **A dispatch site is several SPELLINGS**, and `GraphRow.dispatch.alternatives`
  carries them. A boot target takes a bare `!ref` to a
  `Telo.Runnable | Telo.Service` and an invoke step whose `invoke:` takes any
  `Telo.Executable`; reporting only the first made every `Telo.Invocable` in an
  application unbootable from an editor — legal in the manifest, offered nowhere.
  They are listed once per CONSTRAINT: a boot target's `ref:` accepts exactly what
  its bare form does, so the two are one site and the plainer spelling wins. A
  reader picks a resource and never a syntax; the reference lands at whichever
  spelling accepts its kind.

  `GraphRow.dispatch` also reports whether the slot is already occupied by a
  declaration written at the site, which is what lets a consumer tell the two
  states apart: a socket is drawn only where a wire could start, so an occupied
  declaration and the declaration row itself draw none; the slot offers `+` while
  empty and _empty this slot_ once filled (the same write for a reference and a
  declaration); and a declaration additionally offers the one operation that
  applies to nothing else — moving to its own document, leaving a reference
  behind.

  **A row says what KIND of statement it is, and what it turns on.** Every line of
  a body read alike — a name and an arrow — so a `while` and a dispatch were
  indistinguishable without opening the source. `GraphRow.variant` carries the
  grammar branch the step matches, in the schema's own words, matched on the
  branch's required keys rather than a keyword list; `GraphRow.predicate` carries
  the expression it turns on, found through `x-telo-topology-role: predicate`. The
  shared dispatch site's `when:` is annotated as a predicate for that reason — it
  is the same fact a loop's condition is — which also gives a gated boot target
  its guard, where before it read as running always.

  **A shared resource is drawn once and mirrored everywhere else.** A utility
  absorbs the picture — in `durable-orders` one `Console.WriteLine` takes 11 of
  the module's 22 drawn edges — while seven other shipped apps have nothing above
  three. The first call site keeps the real edge; every later one gets a mirror
  beside the row that calls it, sized as one line, carrying a name and a kind and
  nothing else, with `×N` on the original. No threshold: the rule is "after the
  first". Mirrors are laid out by the solver like any other node, one column past
  whoever calls them.

  An array-valued picked slot adds and removes in place: the appending line
  carries a `+` and each entry carries its own remove. An array entry is no longer
  offered "nothing" — an array has no holes, so emptying one can only mean
  removing it — while a single slot keeps it, where it means unset.

- 8dc6e35: Remove the Telo HTTP registry. Modules resolve over `oci://` and direct `https://` URLs only; the bare `<namespace>/<name>@<version>` ref form and the `registry.telo.run` origin are gone.

  **Breaking.** A manifest whose `imports:` names a bare ref no longer resolves — rewrite it to the module's `oci://` ref. `--registry-url` (run / check / install / upgrade / migrate / module), `--registry` (publish), `TELO_REGISTRY_URL` and `TELO_REGISTRY_TOKEN` are removed, as is `Kernel`'s `registryUrl` option; `defaultTransports` / `defaultTransportRegistry` / `defaultSources` take no argument. `RegistryTransport` becomes `HttpTransport` — it keeps direct `https://` module URLs and the `.telo/manifests/url/…` cache subtree, and enumerates no versions. `RegistrySource`, `parseModuleRef` and `isRegistryRef` are removed from `@telorun/analyzer`, and `withRefVersion` now accepts only `oci://` refs. The `registry/<host>/…` manifest-cache subtree is no longer written or read. `SessionConfig.registryUrl` leaves the runner `/v1` contract, `sessionConfigSchema` loses its `registryUrl` option, and the k8s chart drops `build.teloRegistryUrl` (which also changes every per-app image tag, since the registry URL was a digest input).

## 0.68.0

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

## 0.67.0

### Minor Changes

- 7d49da2: A reference is now checked against an abstract constraint even when the analysis
  holds **no implementation of that abstract** — which is exactly the case where
  the check was needed and never fired.

  `checkKind` skipped a slot whenever the target abstract had no loaded subtypes,
  on the grounds that partial context cannot tell a mismatch from a missing
  dependency. But that leniency is about the CANDIDATE, not about the population:
  an application whose imports declare no `Telo.Runnable` is an application whose
  boot targets are all wrong, and every one of them passed. `targets: - !ref x`
  naming an invocable — a `JS.Script`, a durable workflow — reported nothing and
  then failed at boot with `Resource not found for invocation: undefined`.

  The leniency now turns on whether the candidate's own ancestry is fully loaded —
  asked of the registry, which owns those edges in both directions
  (`parentsOf` / `ancestryResolved` beside `getByExtends`). Every kind the
  candidate names through `capability:` / `extends:` resolving means what it
  implements is settled, so reaching the target or not is a verdict; a missing hop
  still skips, for an abstract target and a concrete one alike.

  A candidate the registry never saw cannot be judged on what it implements, so it
  stays lenient. Whether its NAME is resolvable is a separate question, asked of
  the alias resolver rather than of the string's shape: a qualified kind whose
  prefix names no import in scope (`NotAnAlias.Script`) is a bad name and is still
  reported, while one reached through a DECLARED alias resolves even when the
  target's definitions are absent, and a canonically-written kind the registry
  holds is identified without any alias at all.

  With no implementation list to suggest, the message says what the kind IS
  instead — `'javascript.Script' does not implement 'Telo.Runnable' — it declares
'Telo.Invocable'` — which points at the repair, an invoke step rather than a
  boot target.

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

- Updated dependencies [46295b2]
  - @telorun/templating@0.18.0

## 0.66.0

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

- 68aa6dc: An `extends` child no longer reports `CEL_IN_NON_EVAL_FIELD` for a CEL-bearing
  field it inherits from its parent.

  Without `base:`, a child is authored against merge(parent, own), and the kernel
  stamps that merged schema at definition registration — so it expands an
  inherited `x-telo-eval` / `x-telo-context` field correctly. The analyzer built
  its eval paths from the child's OWN schema, so the same expression the runtime
  evaluated was reported as never evaluated. The two halves now read the same
  schema.

- c829d25: **Peer rules** — a referrer rule may declare `peers:`, a JSON Pointer naming a
  collection of the referrer to resolve, binding that collection's other entries as
  `peers` and the referrer's own entry as `entry`.

  A rename marker is wrong only in relation to the _other_ declarations a schema
  lists; an enum a column names is unlisted only in relation to the same set. A
  resource rule sees one resource and a plain referrer rule sees a pair joined by
  one reference, so neither can state a relation between siblings.

  - **The field map decides what is a reference**, never the value's shape. A
    `{kind, name}` object is what a resolved `!ref` looks like and also what author
    data carrying two common keys looks like; the referrer kind's ref-slot paths are
    the authority, and the caller already holds them.
  - **Entries bind as written, with the references inside them resolved one level**
    — a peer is the declaration where the entry is a bare `!ref`, and the
    declaration with its siblings beside it where it is not. One level only, since a
    self-referencing foreign key and a mutual pair are both cycles.
  - **A peer rule evaluates once per entry**, anchored at that entry's slot path,
    and excludes `self` **by slot path** rather than by identity — by index for an
    array collection and by key for a map, which spell an entry's path differently.
  - **A resolved declaration is scanned for `!cel` leaves where it is known to be a
    manifest.** `findDynamicLeaf` stops at any nested `{kind}` object, so the whole
    peer set would otherwise be exempt and a duplicate hidden behind an expression
    would compare against a sentinel and silently hold.
  - **A collection is resolved once per referrer and pointer**, shared by the
    evaluation and the exercised check. Re-resolving per entry is quadratic at the
    editor's keystroke-time analysis, and the rule budget then reports a correct
    rule as a defective one.
  - **Strict half at the declaring kind**: `peers:` must name a collection the
    `referrer:` kind declares whose items are, or contain, a reference, and it
    requires `referrer:`. Both are `REFERRER_RULE_INVALID`.
  - **Coverage variance is reported both ways**: a peer that resolves to nothing, or
    an absent collection, is `REFERRER_RULE_SKIPPED`; a rule whose peer set was
    empty everywhere is `REFERRER_RULE_UNEXERCISED`, which is what a typo in
    `peers:` looks like from outside.

  - **The analyzer's own binder environment lives beside the binder** —
    `analyzerPeerBinder` / `analyzerPeersTarget`, the `analyzerContractScope`
    precedent — rather than as forty inline lines of the analysis pass, which had
    come to use two different field-map accessors for one question.

  A rule's `condition:` must now carry the `!cel` tag, across both rule families.
  The readers stay lenient and a bare string still runs, but untagged the expression
  is not CEL to the editor's colouring, completion or hover — so it is reported
  rather than lost silently.

  **A `!ref` is no longer read as a dynamic value.** Both rule families skip a
  subject whose read nodes hold a value only known at creation, and the predicate
  tested `__tagged` alone — which every tagged sentinel carries, `!ref` above all.
  A column whose `type:` holds a reference therefore switched off every rule reading
  `self.columns` and reported "the value holds a CEL expression" against a manifest
  containing none. `dynamicNode` classifies by engine and the diagnostic names the
  tag it actually found (`an !include-bytes embed`), so the recursive walk and the
  peer binder's own top-level scan cannot disagree about what a reference is.

- c829d25: `x-telo-schema-projection` gains a **`reference:` path** — how an entry whose
  keyed field holds a `!ref` rather than a value from the closed vocabulary
  projects.

  The map is keyed on the field's value and a reference is not a key, so such an
  entry fell through to nothing. The path is declared as data by the backend
  (`from` names the target field to read, `keyword` the schema keyword its values
  become, `base` / `baseFrom` where the node's own type comes from), which is what
  keeps the analyzer from learning that the domain exists: nothing in it says SQL,
  column or enum, and a backend that declares none projects exactly as before.

  A deliberate exception to the projection's lossiness. Length, precision and
  collation stop at the boundary because the database enforces them; a domain
  crosses because it _is_ the type at the granularity a consumer acts on.

  Two reader changes follow. `x-telo-schema-map` is now found on a **branch** of a
  union, peeled the way the ref-slot reader already peels one — and so is the
  `enum` the map's completeness is checked against, which would otherwise have
  silently stopped being checked. An entry whose reference cannot be read is
  reported (`entry-reference`) **and projected OPEN** rather than dropped. The two
  failures are not the same failure: an unmapped value is a gap in the kind's own
  vocabulary, so there is no entry to speak of, while an unreadable reference names
  an entry the declaration plainly has and only leaves its type unknown. Dropping it
  made the projection deny the entry exists, so a row naming it was told the
  property is not allowed — blaming the row for the reference's mistake.

  `no-projection` is split into `no-projection` / `no-projection-map` /
  `no-entries`. One message ("declares no 'x-telo-schema-projection'") was printed
  for a kind that declares one whose key field carries no map, and for a declaration
  whose entry collection is simply absent — accusing the wrong author of the wrong
  omission in both. `readProjectionRef` reads the unresolved `!ref` sentinel too,
  which is exactly the shape present when a projection failure is reported and was
  previously named `<unnamed>` in it.

- c829d25: Two analyzer changes the declared-schema surface needs.

  **A projection can be pointed at its own resource.** `x-telo-schema-projection-from`
  with the EMPTY pointer names the declaration it is written on rather than a slot
  holding a reference to another — resolution is skipped, the declaration is already
  in hand. That is what lets a kind type its own data against its own entries: a
  table's seed rows against its `columns:`, so a misspelled column is an error on
  the row's own line. Projections are now resolved when validating a resource
  against its kind's schema, per resource, because a projection is
  declaration-derived — the same kind schema yields a different row shape for every
  table. A failure to resolve one is reported there as
  `SCHEMA_PROJECTION_FROM_UNRESOLVED`, which had been reported only for contract
  slots.

  `resolveSchemaProjections` now returns a node **by identity** where nothing
  projected. `DefinitionRegistry` memoizes its compiled AJV validator per schema
  OBJECT — every resource of a kind is checked against the same one at keystroke
  time — so rebuilding each node unconditionally missed that memo for every resource
  in the analysis and recompiled the whole kind schema per resource. The
  inheritance-merged author schema and its injected `kind` / `metadata` are memoized
  per definition for the same reason. On `apps/hub` that is 723 ms of AJV compilation
  down to 94 ms, and it applies to every kind rather than only to projecting ones.

  **A migration entry, `schema-prepare-bucket`**, rewriting `beforeMigrations:` to
  `prepare:` on the two backend schema kinds. A manifest published with the old
  spelling keeps loading; the region is the key itself, which is the tightest
  containment the vocabulary can state.

- c829d25: A schema slot may now union a **value branch with a reference branch** — a
  declared column's `type:`, holding either a storage class from a closed
  vocabulary or a `!ref` to a named shape.

  A bare string at any slot carrying an `x-telo-ref` was `INVALID_REFERENCE_FORM`,
  so the value half of such a union was rejected outright. Where the reference
  constraint is a _branch_ rather than the node's own annotation, a **scalar** is
  now read as a value and left to that branch — including a misspelled one, which
  AJV reports as an unknown value rather than as a broken reference, since telling
  an author to write `!ref txt` converts a typo into a reference. An **object** is
  still checked for the removed `{kind, name}` form unless a branch describes that
  shape.

  Both reference passes apply the narrowing: `validateReferenceForms` and
  `validateReferences`, the second because an object-shaped value branch would
  otherwise reach the structural check and be reported as a reference missing
  `kind` and `name`.

  The narrowing is what keeps the rule intact everywhere it still applies: a
  node-level `x-telo-ref` with branches beneath it (an Application `targets` entry)
  uses those branches to describe the post-resolution shapes a _reference_ takes,
  and a bare string there is still the removed string-reference spelling.

  `RefSlot` gains `valueBranches`, carried onto the field-map entry. Both passes
  narrow through one `satisfiesValueBranch`, and a branch AJV cannot COMPILE is not
  a branch a value satisfies — `validateWithRefs` swallows a compile failure by
  design, so reading that as "no issues, therefore a value" would switch the
  reference-form rule off for the slot silently.

### Patch Changes

- b9c0dbe: Doc and comment updates for the Telo Editor -> Telo Studio rename. Prose only —
  no behaviour, no API surface, and no shipped code path changes in any of these
  packages.
- Updated dependencies [cbc2a4d]
  - @telorun/templating@0.17.0

## 0.65.0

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

### Patch Changes

- @telorun/templating@0.16.0

## 0.64.0

### Minor Changes

- 839fb45: Make the CEL scope a QUERY, and give CEL expressions completion, hover and
  go-to-declaration on top of it.

  What an expression is typed against — the CEL environment plus the resolved
  `x-telo-context` schema — used to be assembled inline inside the analysis pass,
  built for one `engine.analyze` call and discarded. Nothing outside that loop
  could obtain it, so an IDE wanting to say what a cursor sees had only two
  options: re-implement the rule, or read a map keyed by paths the last analysis
  happened to visit. The first drifts silently the day the scope gains a name
  (`x-telo-bindings-from` did, value-type parameters did), because no test can
  hold two implementations of an open rule in agreement; the second cannot answer
  mid-token, which is exactly when the question is asked.

  `CelScopeResolver` (`cel-scope.ts`) is now the one answer, and the pass is one of
  its callers. `CelScopeQuery` (reached through `AnalysisRegistry.analysisOf(manifests)`) is the
  way in from outside: it resolves for an ADDRESS — a manifest and a concrete path,
  indices and all — recomputing the `x-telo-context` match exactly as the manifest
  visitor does, so a site the last analysis never walked still types. A completion
  list is therefore a claim that what it offers will pass `telo check`, rather than
  a second model of what CEL sees.

  On that: `buildCompletions` now completes inside a `${{ }}` / `!cel` body — the
  scope's root names and a context property's members, plus the global functions
  the environment declares — and offers nothing where the scope declares no shape,
  rather than guessing. `buildHover` gained a CEL branch it never had, reporting an
  identifier's type and description. `buildDefinition` gained `steps.<name>`
  navigation, the one CEL scope whose members are written in the manifest but
  reached through no reference slot; it is found through the declaring kind's own
  step-body annotation and the shared nesting walk, so a step inside a branch
  resolves and no resource kind is named.

  It also navigates CEL CONTEXT BINDINGS — `request.query` to the route's own
  `request.schema.query`, `self.<field>` to the definition's `schema`,
  `result.<field>` to the INVOKED resource's `outputType`. These are the same
  category one level out: a binding exists because an `x-telo-context-*`
  annotation derived it, so the site is found by re-walking that annotation, and
  one walk covers every transport and every kind that declares one. `scopeAt`
  resolves the annotation into a schema and loses the provenance, so the
  declaration side is its own method (`contextDeclarationSite`) rather than an
  origin field on `CelScope` that every type consumer would ignore. Each candidate
  path is checked against the manifest before it is returned, so a binding the
  author never declared — an annotation's static fallback properties — resolves to
  nothing rather than to a guessed node or to a dependency's schema.

  `telo check` validates a call made through a REFERENCE SLOT, not only one made
  from a step. The step driver found its argument map through the step grammar
  plus a sibling `x-telo-topology-role: inputs`, so an HTTP route's `handler:` +
  `inputs:` pair — which is neither — went unchecked: a misspelled key or a missing
  required input surfaced at dispatch inside the callee. Discovery is now driven by
  the same `x-telo-ref` `inputs:` pointer the editor reads, with the step case as
  one caller of one check, so every kind that names its argument slot is checked
  without the analyzer learning about routes or steps.

  Completion offers the keys an invoked target declares. A slot that transfers
  control names its argument slot on its own `x-telo-ref` (`inputs: /inputs`, a
  pointer relative to the enclosing object) — the only thing tying an `inputs:` map
  to the resource it holds arguments FOR, since the map is an open object and the
  reference sits in a sibling whose name no walker may assume. Reading that pointer
  means the keys offered are the ones the shared contract resolver produces, so
  they are what `telo check` validates the call against and what the kernel binds
  at dispatch, instance declaration winning over the kind's.

  The queries that need BOTH this registry and a manifest set now hang off one
  object, `ManifestAnalysis` (`AnalysisRegistry.analysisOf(manifests)`), replacing
  `celScopeQuery`. Four such questions arrived in short order — CEL scope, step
  declarations, context-binding declarations, invocation contracts — and each was
  otherwise another factory on the registry and another optional parameter on every
  IDE entry point. Naming the pairing once stops that accretion; each facet keeps
  its own honest name rather than piling onto whichever one existed first. Nothing
  re-implements an answer: `contractFor` IS the shared `resolveContract`, given the
  scope to run in. `analyzerContractScope` moved beside that resolver, where it
  belongs, rather than living in the CEL scope module.

  Completion offers the values a schema says a slot may take, in the two positions
  where a schema says so, and the open/closed distinction is the KEYWORD rather
  than a flag: `enum` constrains, `examples` only suggests. For a NAME-KEYED map —
  an HTTP `content:` block, whose keys are media types the author chooses —
  `propertyNames` is JSON Schema's own vocabulary for what a key may be, so
  `propertyNames: { examples: [...] }` is an open list of known keys with no
  validation footprint. For an ordinary field, `enum` / `examples` on the field
  itself. Both are stock JSON Schema, so nothing in the analyzer learns what a
  media type is and any name-keyed field gains the behaviour by declaring one.
  Value-slot completion did not exist at all before this — a field with a declared
  `enum` offered nothing, though hover already reported the allowed set.

  Completion and hover now follow `x-telo-schema-from`. A slot annotated with it
  declares no `properties` of its own — an `Http.Api` route's `request:` is exactly
  this, deriving its shape from `HttpDispatch.Request/$defs/Matcher` — so the
  schema walk landed on an empty node and offered nothing at all under it. Silent,
  and it made a whole field of the standard library behave like an unknown one.
  `AnalysisRegistry.resolveSchemaFrom` resolves the annotation in the DECLARING
  kind's module scope (anchors are alias-qualified), sharing one rule with the
  field-map expansion that already resolved it for Phase-5 injection; only the
  static dotted-anchor form resolves, since a relative anchor names a sibling
  property whose value is known per resource.

  Function candidates are one per FUNCTION, not one per overload. The CEL registry
  declares a signature per accepted argument list — `double` has four — so mapping
  each to its own item produced four identical labels an author cannot choose
  between; the overloads are now folded into one entry, counted on its detail line
  and listed in its documentation. A CEL type name is separately registered both as
  a variable of type `type` and as the conversion function of the same name, which
  is a second way one label arrived twice: the callable form wins the slot and its
  documentation records the other reading.

  `buildSemanticTokens` now colours the inside of a CEL body, which under a stock
  YAML grammar is painted as the string it is not. Doing it in the semantic layer
  rather than in a grammar is what makes one implementation serve both hosts — they
  already share this function, while a Monarch tokenizer beside the VS Code
  TextMate one would be a second CEL lexer to keep in agreement. It is also the
  only layer that can be right about names: a grammar knows the roots someone
  hardcoded into it (which is why `request` and `steps` went uncoloured), while the
  scope query knows what is in scope at that exact site. So a name the scope
  confirms is coloured and one it cannot is left alone — the quiet signal an
  unresolved `kind:` already gives. With no query, names are coloured
  syntactically instead, so a CEL body never reads as a plain string.

  The ROOT of a chain is a `namespace` and its members are uniformly `property`,
  so `request.params.turnId` reads as scope · path rather than one undifferentiated
  run. Colour encodes what a symbol IS — the invariant every language holds to —
  and a CEL root is not data the author declared, it is a scope the runtime
  injects. Colouring by the SHAPE of the value behind a name (object vs scalar) was
  considered and rejected: it is type-directed highlighting, so the palette becomes
  a type legend, a name changes colour as analysis resolves, and it says nothing
  exactly where the scope declares no shape.

  `SemanticTokenType` gains `property`, `function`, `number`, `string`, `keyword`,
  `operator` and `namespace`, appended to `SEMANTIC_TOKEN_LEGEND` — never inserted,
  since a host registers the legend once at activation and an insert would repaint
  every existing token as something else. All seven are stock LSP names, so themes
  colour them with no extra configuration.

  Each of these takes an optional `CelScopeQuery`; without one, CEL support is
  silent (or, for colouring, syntactic) and every existing behaviour is unchanged. Structural traversal (`resolveLocalRef`,
  `gatherPropertySchemas`, `walkStepArray`) moved to `schema-walk.ts` so the scope
  rule and the analysis pass can both reach it without either importing the other;
  all three are re-exported from `analyzer.js` unchanged.

### Patch Changes

- @telorun/templating@0.16.0

## 0.63.0

### Minor Changes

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

- 18a5d61: An unusable import is reported as itself, and an upgrade only offers a version this telo can run.

  **One shape for every unusable import.** Loading no longer distinguishes _how_ an
  import is broken. Unreachable, malformed, resolving to an application, resolving
  to something that is not a library, resolving to a library that names no module —
  each records a failure against that import, registers no dependency edge, and
  lets the rest of the graph load. The check now runs per import declaration rather
  than once per distinct target, which closes the case where an import pointing at a
  module something else already reached (the entry application above all) skipped it
  entirely. An application target used to abort the whole load; it is now a
  diagnostic on its own line, and still fatal at run time because the runtime
  refuses to start on any of these.

  Three codes, because three different people fix them: `INVALID_IMPORT_SOURCE`
  (not a module reference), `IMPORT_UNRESOLVED` (well-formed but not obtainable) and
  the new `INVALID_IMPORT_TARGET` (obtained, but not importable).

  **No guessing about module identity.** The analyzer used to derive a module name
  from an import's source string whenever the loader had stamped none. For a pinned
  ref that produced a canonical kind no registry can hold —
  `http-dispatch@0.11.1#sha256-….Outcomes` — and every consumer of the alias then
  failed in its own vocabulary, reporting a _dependency_ as schemaless when the real
  fact was that the import never resolved. The fallback is gone: an import with no
  resolved identity registers no alias, and uses of it say `cannot resolve alias
'<X>'`, which names the import the author can fix.

  **Upgrade affordances filter by `requires.telo`.** `manifestCompatibility` moves
  the verdict (`yes` / `too-new` / `unreadable` / `unknown`) into the analyzer, where
  the `requires:` grammar already has its single reader; `telo upgrade` now calls it
  rather than carrying its own copy. `@telorun/ide-support` gains the selection rule
  on top — walk candidates newest-first, stop at the first hostable one, report what
  was held back and why — so the editor's Imports view and the VS Code lenses answer
  "which version does this move to" identically. `buildImportUpgrades` takes an
  environment (`listVersions` + `isCompatible`) instead of a bare lookup, so a host
  cannot silently skip the check; one that genuinely cannot read candidate manifests
  passes `uncheckedVersionCompatibility`, which says so. A version that cannot be
  read or reached is never treated as incompatible, and only the telo axis is checked
  in an IDE — an IDE is not the host that will run the manifest.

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

- c7fdbd9: `x-telo-referrer-rules`: a kind declaring, as data, what must be true of whoever
  references one of its resources — the mirror of `x-telo-resource-rules`, which
  relates the fields of one resource and so cannot reach across a reference.

  Declared by the kind that HAS the requirement rather than the one that must
  satisfy it, which is what makes it sound: written on the referring side, a rule
  must name the target kind as a string, and a manifest spells a kind with the
  alias its own author imported it under — so such a rule silently passes on every
  manifest that picked a different alias. Declared on the referenced kind, the
  subject is chosen by the reference itself and no kind literal appears there at
  all. It is also the only direction that scales: a third-party mount carries its
  own requirement without the server kind learning it exists.

  In scope: `self` (the referenced resource) and `referrer` (the one that reached
  it). The optional `referrer:` filter names a kind in the alias-qualified grammar
  `extends:` uses, canonicalized in the declaring scope; a filter that resolves to
  nothing is reported at the kind, since it would match nothing and leave the rule
  inert. Violations are reported on the referrer at the slot path that reaches the
  resource, under `REFERRER_RULE_VIOLATED` with the author's own code in
  `data.rule`; `REFERRER_RULE_UNEXERCISED` reports a rule nothing ever matched,
  which is what a typo in `referrer:` looks like from the outside.

  Polarity, the host-backed and non-deterministic refusals, the condition cache and
  the 50 ms budget are shared with resource rules rather than reimplemented.
  Guide: `docs/extend/referrer-rules.md`.

- 7463386: `x-telo-resource-rules` — a kind declaring, as data, relationships between the
  fields of ONE resource that JSON Schema cannot state: an index naming a column
  its table does not declare, a foreign key whose two sides differ in length, a
  `renamedFrom:` pointing at a column the table still declares. Every rule of that
  form was previously a controller guard at boot, which needs a database to run at
  all, fires in several cases only after an earlier phase has already changed it,
  and is invisible to the editor.

  The predicate is CEL rather than a closed vocabulary of named rules. Correlating
  two collections — a foreign key's own columns against its own references, not
  every other key's — is the part a pointer language gets wrong, and a
  comprehension closure gives it for free; `"id" in self.columns` reads map keys,
  so a `*`-means-keys grammar never arises. The vocabulary is borrowed from
  `Telo.JsonSchema.rules` (`condition` TRUE when the rule HOLDS, the subject bound
  as `this`, plus `code` and `message`), because two CEL rule vocabularies with
  opposite polarity is a trap an author falls into once per rule.

  `in:` names the collection to iterate and IS the diagnostic's anchor, so a
  reported path exists by construction; omitting it gives the whole-resource form
  that a `severity: warning` on a discouraged value wants. Violations report under
  one analyzer-owned `RESOURCE_RULE_VIOLATED` with the author's code in
  `data.rule`, keeping the diagnostic-code namespace closed.

  Both ways coverage can vary invisibly are reported rather than dropped:
  `RESOURCE_RULE_SKIPPED` when a value the condition reads holds a `!cel`
  expression (per element, narrowed to the nodes the condition actually reads), and
  `RESOURCE_RULE_UNEXERCISED` when a rule's collection was empty on every resource
  of its kind. Rules may not call host-backed or non-deterministic functions, and
  are budgeted at 50 ms per resource. Guide: `docs/extend/resource-rules.md`.

- 321f153: Retry parity: a step's retry policy gains `nonRetryable` (error codes that end the loop immediately) and a step gains a per-attempt `timeout:`.

  The leaf's built-in exclusions are the ones decidable without judgement — cancellation, and the kernel's verdicts on the shape of the call. Whether a DOMAIN failure is worth re-attempting is not decidable there at all, so without `nonRetryable` every terminal domain failure was retried to exhaustion. It sits as a sibling of the shared `RetryPolicy` fragment rather than inside it (the way `Http.Request.retry` adds `honorRetryAfter`), because it matches an error CODE while an HTTP retry classifies on a response STATUS.

  `timeout:` bounds ONE attempt, matching Temporal's start-to-close, and is enforced by cancellation: the step mints a scope linked to the caller's token and threads it into the dispatch, so a target that honours cancellation stops rather than running on unobserved. On elapse the step fails `ERR_STEP_TIMEOUT` — a code of its own rather than a cancellation, since the two want opposite follow-ups and `catch:` can only tell them apart by code.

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

  - @telorun/templating@0.16.0

## 0.62.1

### Patch Changes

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

## 0.62.0

### Minor Changes

- 17584a7: Every author-written name is now checked, and the convention behind it is stated
  in one sentence: **case encodes what a name denotes.** PascalCase names a type —
  a module `metadata.name`, a kind name, an import alias, or a resource whose
  capability is `Telo.Type`. camelCase names a value — a resource instance, a `Run`
  step, a `variables:` / `secrets:` / `ports:` key, a CEL binding.

  That distinction is the only thing separating `kind: Console.WriteLine` from
  `!ref Console.writeLine`, which are character-identical grammars, and the pair is
  not hypothetical: it is the sanctioned singleton shape, where a library declares
  `kind: Self.WriteLine`, exports the instance and withholds the kind. The docs
  previously recommended PascalCase for instances on a CloudFormation logical-ID
  analogy — the wrong precedent, since CFN logical IDs sit in a dedicated `!Ref`
  slot with no expression language beside them, while a Telo name _is_ a CEL
  identifier and sits next to `variables.` in the same expression.

  Three tiers, each with a different severity, because they fail in different ways:

  - `INVALID_NAME` (error, every surface) — not `^[A-Za-z_][A-Za-z0-9_]*$`, or a
    CEL keyword.
  - `INVALID_TYPE_NAME` (error) — a type-level name not starting uppercase.
  - `NAME_CASE_CONVENTION` (warning) — a value-level name not starting lowercase.

  The grammar tier is an error because the name is otherwise unreferenceable _or
  silently mis-referenced_. Probed against the CEL engine the runtime actually
  uses: `resources.in` and `resources.2fa` are ParseErrors, but
  `resources.my-server.url` **evaluates**, as `resources.my - server.url`. Where a
  bare name is in scope — which `x-telo-bindings-from` deliberately makes possible
  — a hyphenated resource name therefore yields a wrong number with no diagnostic
  anywhere. This replaces the old dot-only `INVALID_RESOURCE_NAME`, which was the
  strictest special case of the same rule; checking one character while the rest
  went unchecked is what left the hole. The reserved set is the whole keyword list
  rather than the subset today's parser rejects in field position (`for` and
  `package` currently parse) — which keywords tokenize there is a property of a
  dependency, and a name that breaks on a parser upgrade was never safe.

  The type-case tier is an error rather than a warning because half the reference
  grammar already rejected the alternative: `EXTENDS_ALIAS_PATTERN` hard-rejects
  `extends: foo.Bar`, while nothing rejected the `metadata.name: foo` that produced
  it. A lowercase kind is a kind nothing can extend, so this only moves an existing
  failure to where it is fixable. Value-level case stays a warning, Rust's
  `non_snake_case` posture: a name is occasionally dictated from outside and Telo
  has no way to silence a diagnostic locally.

  Only the **first character** is checked. The type/value signal is all it carries,
  and a full pattern would relitigate `httpApi` vs `httpAPI` and `OAuthClient` vs
  `OauthClient` while rejecting an all-acronym type name like `SQL` or `AI`. There
  is deliberately no quick fix: a `DiagnosticFix` is a whole-value replacement for
  one node, and a rename is correct only when every reference moves with it.

  Scoped to the entry's own modules at every tier, errors included — a published
  dependency's naming is not the consumer's to fix — and a name synthesized by
  inline extraction is skipped, since the author never wrote it. Step names come
  from the call graph rather than a walk of their own, which already owns the
  analyzer's only step-array recursion and carries each step's name, owner and
  concrete path.

  Two latent bugs surfaced in this repo: the `workflow` and `workflow-temporal`
  modules were stragglers from the module-name PascalCase migration, and a hub step
  named `record-failure` could never have been read as `steps.record-failure.result`.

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

- d08c3bd: Add declared runtime requirements: a module states, in a top-level `requires:` block,
  the range of Telo it is verified against.

  Telo closes every extension vocabulary and rejects an unknown token, which is right for
  a typo and wrong for a version — so a module adopting new syntax broke on older runtimes
  with a message blaming its own author. A declared range turns that into one accurate
  diagnostic (`MODULE_REQUIRES_NEWER_RUNTIME`), and stops `telo upgrade` selecting versions
  the running Telo cannot read at all.

  `telo:` is a semver range over the manifest surface generation — one scale every kernel
  reports, so there is no range per kernel — and host requirements nest under `host:`, where
  `node` is the only axis for now, since an axis is added when something compares it and not
  before. `^` and `~` are rejected: pre-1.0 they allow only one minor, and Telo
  ships breaking changes as minor bumps, so they would pin a module to a single release
  generation. An upper bound must name a version that already exists.

  The claim is verified by running the CLI at each edge of the declared range, in
  `telo publish`'s preflight and across the workspace in `telo release check`. A module
  declaring nothing carries no requirement.

### Patch Changes

- @telorun/templating@0.16.0

## 0.61.0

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

## 0.60.0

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

- 58bc988: One release system for Telo modules, in the CLI: `telo release add | status | order | check | apply | verify`, over the modules discovered inside a workspace declared by a `telo-workspace.yaml`. A module has one version across `telo.yaml`, `nodejs/package.json` and `rust/Cargo.toml`, and one changelog.

  A Telo module's artifact **embeds its dependencies** — esbuild inlines a sibling library's source into the controller bundle, and publish pins each relative import to a hash of the sibling's manifest — so bumping the dependents is a correctness requirement rather than a courtesy. Neither previous ledger could see that: changie has no dependency graph, and changesets' stops at the npm boundary. Two mechanisms now cover it. A **payload digest**, exact and taken from the bytes, decides _whether_ a module bumps, so it fires for an inlined sibling, a shared-library fix and a lockfile-only transitive bump alike. An **edge graph**, built from the controller build's own metafile plus in-repo relative `imports:`, decides _at what level_, mirroring a dependency's level onto its dependents. A digest that moved with nothing to attribute it to takes a patch and is reported as unattributed rather than passing silently. Both are recorded in `.changes/ledger.yaml`, so the PR gate and the publish gate compute the same number — and the PR gate needs no credentials, which is what lets a fork run it.

  Three changes make the published bytes a pure function of the commit, which is what makes "the same number" true rather than aspirational. Import pins are **authored and verified, never discovered**: `telo publish` no longer fetches a hash for an unpinned remote import (previously best-effort, so one commit produced different bytes depending on network reachability, and an unresolvable import shipped silently unpinned) — it refuses one, and verifies the pins the author wrote. Manifest re-serialization is unconditional. And a relative sibling's pin is derived from the sibling's own locally-built published bytes, in topological order, so a whole release batch is plannable offline.

  The controller layer is now **built by the kernel on the publish path**, as it already was on the run path (`buildControllerBundle`), instead of read as a prebuilt `.mjs` staged by `pnpm run build:bundles`. The shipped bytes and the digested bytes are the same bytes by construction, and the edge graph gets its metafile from the same run. On this path a host without esbuild is a hard failure rather than a fallthrough to a possibly-stale file.

  New CEL binding **`module.<field>`** — the declaring module's own `metadata`, typed per field and closed, so `module.version` reads a module's version instead of restating it and `module.verison` is a diagnostic. An imported library reads its own metadata, not its importer's; the loader's derived stamps (`source`, `sourceLine`, …) are filtered out.

  `ModuleFileClaim` for a bundled controller now carries `localPath`, the source its entry point is built from. `assertWithinModule` aggregates missing payload files into one message and takes a set of paths whose content the caller supplies in memory — a built controller entry point is gitignored and legitimately absent, so the guard runs _after_ the build rather than demanding a prestep that no longer exists. `--frozen` is removed from `telo publish`: it selected between best-effort pinning and a hard error, and best-effort is gone.

  `Output` gains `progress()`, a stderr write gated on the stream being a TTY. `errLine` must write in every format because silencing it loses the reason a command failed; a progress tick explains nothing, so its gate is whether a human is watching rather than which format was asked for.

### Patch Changes

- Updated dependencies [831c0c4]
  - @telorun/templating@0.16.0

## 0.59.0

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
  - @telorun/templating@0.15.0

## 0.58.0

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
  - @telorun/templating@0.14.0

## 0.57.0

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

## 0.56.1

### Patch Changes

- 0ea1b8b: A library's CEL is no longer validated against the importing application's variable contract.

  An application analysis is flattened: `selectModuleManifestsForAnalysis` forwards an imported library's `Telo.Definition` / `Telo.Abstract` / `Telo.Import` docs and the instances named in its `exports.resources`, and drops the library doc itself — so the only module doc in the set is the entry's. The per-resource validation loop already skipped forwarded exports for precisely that reason ("their kind/CEL are authored in that module's scope"); the CEL pass did not, so a forwarded export's `variables.x` was chain-checked against the consumer's `variables:` block.

  That was wrong in both directions. A library reading a variable it declares and the app does not reported `CEL_UNKNOWN_FIELD` — a hard error, with no author-side fix, that only appeared once the library was imported and only for reads in a slot carrying an `x-telo-context` (a `Run.Sequence` step's `inputs:`), since a plain resource field types `variables` permissively and never rejects. In the other direction, a library reading a variable it never declared passed silently whenever the app happened to declare that name.

  `selectModuleManifestsForAnalysis` now carries the declaring module's `variables` / `secrets` / `ports` blocks across as `metadata.moduleGlobals` — the only point where a manifest and its module doc are both in hand — and the CEL pass types each resource's globals from its own module. The read is still checked; it is checked against the right contract.

  Skipping forwarded exports in the CEL pass would not have been equivalent: it retires every other diagnostic for them (`CEL_SYNTAX_ERROR`, `CEL_NULLABLE_ACCESS`, `CEL_IN_NON_EVAL_FIELD`, `UNKNOWN_ENGINE`, `OBSERVED_STATE_*`), and `OBSERVED_STATE_NEVER_RUN` is answerable only in the consumer's analysis, since a library declares no `targets:` of its own.

  `resources` is deliberately left open for a forwarded manifest rather than narrowed to a carried name list: the flat list holds only the library's exported instances and no `with:`-scoped ones, so any list built from it would report names that exist as missing.

  - @telorun/templating@0.12.0

## 0.56.0

### Minor Changes

- 8cede51: Add `x-telo-binary: true` — a declared identity for schema slots carrying raw bytes.

  Bytes have no JSON Schema type. `type: object` was the closest fit and it costs a real check: every object satisfies it, so a mistyped literal at a byte slot passed `telo check` and failed inside the controller. `type: binary` is not an alternative — AJV refuses to _compile_ an unknown type, with no setting to allow it, and a published `telo.yaml` would stop being JSON Schema for the hub, the editor and any third-party reader. An `x-` keyword is ignored by unaware tooling by specification, so it degrades to "unconstrained" instead of "cannot validate this kind at all".

  The accessor and the AJV keyword live in `analyzer/nodejs/src/binary-slot.ts` (browser-safe), registered by the analyzer's `createAjv()` and by every kernel AJV site. Three details are load-bearing: the keyword is AJV **codegen** rather than a `validate` function, so it inlines into the standalone validators the kernel compiles and caches; `celPlaceholderForSchema` hands a CEL leaf at a byte slot a real `Uint8Array`, so the static and runtime rules are one rule rather than two kept in step; and it is exempt from `stripTeloAnnotations`, whose premise was that no annotation affects the validator — stripping it would silently reduce the slot to an empty schema.

  What this buys is a check no JSON Schema type expresses: **bytes always arrive by reference**, so an inline literal at such a slot is rejected statically, and a non-byte value from a CEL expression is rejected by the input contract at dispatch instead of reaching a controller.

  Note for schema authors: a union with a byte branch must use `anyOf`, never `oneOf`. A consumer that does not know the keyword reads the branch as an empty schema matching everything, so under `oneOf` a plain string would match both branches and fail.

## 0.55.0

### Minor Changes

- 2373398: Close the validator-cache warm gaps that made `telo run` recompile — and try to rewrite — schema validators on every boot, producing EACCES noise on a read-only image even after `telo install` had warmed the cache.

  - The validator cache key now describes what AJV compiles, with `x-telo-*` annotations stripped before hashing. The analyzer canonicalizes `x-telo-ref.kind` to `<module>.<Kind>` and the warm pass bakes that view, while the kernel's controller registry keeps the authored `Self.<Kind>` — two keys for one validator, so every kind whose schema declares an alias-qualified ref missed on every boot. Data-bearing keywords (`const` / `default` / `enum` / `examples`) and name-keyed maps (`properties`, `$defs`, …) are exempt from the strip, so an annotation-shaped key inside a matched value or a property name survives.
  - Contract validators (`inputType` / `outputType`) are warmed from the resolved schema the runtime compiles, through the same resolver (`resolveTypeFieldSchema`, extracted from `ResourceContextImpl`) plus the `x-telo-stream` skip. The warm previously compiled the raw declaration — `{kind: Telo.JsonSchema, schema: …}`, not a JSON Schema — and baked a validator no dispatch would ask for. Resource-level narrowings are warmed too, not only kind-level declarations.
  - Named types are registered before the contract warm, from the module graph rather than the flattened view, so a contract written as a `$ref` to one resolves the way it will at runtime. Flatten forwards every module's definitions but only the entry's resource instances, and a named type is a resource instance — a library that declares its shapes once and `$ref`s them (`oauth-client`, `vector-store`) had no type doc in the warm's view at all.
  - `AnalysisRegistry.resolveSchemaTypeRefs(manifests)` canonicalizes `telo://Self/<type>` references in a caller's own projection of the manifest set, in each doc's declaring scope. `analyze()` already did this to its internal view; the warm holds a separate projection, where an un-canonicalized `$ref` resolved to nothing while the runtime resolved it fine.

### Patch Changes

- @telorun/templating@0.12.0

## 0.54.0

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

- Updated dependencies [0938ed4]
  - @telorun/templating@0.12.0

## 0.53.0

### Minor Changes

- 3bd2de9: Modules now report which kernels can run them, and deprecation is structured
  rather than prose.

  `telo module manifest --json` gains a `runtime` block classifying every kind by
  the kernels that can host it, derived from its `controllers:` PURL candidates:
  `pkg:cargo` runs on both kernels (the Node kernel builds the crate as a napi
  addon, the Rust kernel opens it as a cdylib), `pkg:npm` and a bundled
  `pkg:telo/local/js` on Node alone, and a format no kernel hosts contributes
  nothing. Telo is polyglot, so this is a capability rather than trivia — without
  it a consumer composing for the Rust kernel is offered kinds it cannot load.

  The classification is per KIND, and the module roll-up distinguishes full from
  partial coverage, because coverage genuinely differs within one module:
  `std/console` ships Rust controllers for two of its four kinds, so a boolean
  would claim the whole module runs on the Rust kernel. A kind declaring no
  controllers is reported as `portable` — no kernel constraint — rather than
  having today's kernels enumerated into it, which would make the record wrong
  the day a third kernel ships. Language is tracked as a separate axis from
  runtime and is left blank for a `napi`/`wasm` bundle, whose source language the
  PURL does not determine.

  `@telorun/analyzer` gains the first validation of the `metadata:` block on
  `Telo.Application` / `Telo.Library` docs, which previously had no schema at all.
  Known fields are type-checked, the vocabulary stays open, and an unknown key is
  reported only when it is a near-miss of a known one — nothing in the kernel
  reads these fields, so a mistyped `licence:` or `deprecatd:` has no runtime
  failure mode and would otherwise ship unnoticed.

  Two new fields are recognized: `metadata.homepage`, and `metadata.deprecated`
  with a `reason` and an optional `replacedBy`. The replacement is resolvable
  rather than free text, and its form follows the level — a module doc names
  another module ref, a kind doc names an alias-qualified kind (`Self.Migrations`,
  `Telo.JsonSchema`) resolved through the declaring file's own imports, exactly as
  `extends:` is. `INVALID_DEPRECATION` and `DEPRECATION_REPLACEMENT_UNRESOLVED`
  report a replacement a consumer could not follow.

## 0.52.0

### Minor Changes

- bd6398e: Upgrading an import from an editor now writes the new version's integrity pin
  instead of dropping it.

  `telo module manifest --json` emits an `integrity` field — the owning
  transport's `manifestHash`, never a hash re-derived from the manifest text,
  since only the transport knows what its own reads verify against. The hub stores
  it per version and serves it from `/module/versions`, so an editor gets the pin
  in the request it already makes and no browser has to speak OCI to produce one.

  In `@telorun/ide-support`, `ModuleVersionLookup` now returns
  `{version, integrity?}` entries, and `buildImportUpgrades` reports two
  categories: imports that are behind (bumped and re-pinned in one edit) and
  imports at the newest version carrying no pin (pinned in place, matching
  `telo upgrade`'s `ensurePinned`). Pins are written in the shape the author
  wrote — a scalar shorthand takes a `#sha256-…` fragment, an object-form
  `integrity:` has its value replaced — which also lets a flow-style
  `{source: …, integrity: …}` entry be re-pointed instead of skipped. With no pin
  available for the target version the previous behaviour is unchanged: the
  version is bumped, the stale pin removed, and the host told to say so.

  A pin arriving over the network is spliced into the author's YAML, so it is
  validated before it is written: `@telorun/analyzer` exports
  `isCanonicalIntegrity`, and a value that is not `sha256-<43 base64url chars>`
  is treated as no pin rather than written through — a malformed one would
  corrupt the manifest, which is the one failure install-time verification cannot
  catch. `parseModuleVersions` (also new, in `@telorun/ide-support`) is the single
  reader for the route's body, so a host no longer hand-rolls the parse.

- f94ff85: `x-telo-context-from-root` now resolves a `telo#Type` slot to the schema it names, which **tightens an existing check**.

  A type field is written as an inline `{ kind, schema }` wrapper, a `!ref` to a named type, or a bare name. Pointing the annotation at one used to type the CEL variable as the _wrapper_ — exposing `kind` / `schema` instead of the contract — and forced every such variable to be an object, so a scalar contract could not be expressed at all. It now resolves to the declared schema. A raw JSON Schema still resolves to itself and a plain property map is still used verbatim.

  **This can turn a previously-passing manifest into a `telo check` failure.** `Telo.Definition`'s built-in context types a template body's `inputs` with `x-telo-context-from-root: "inputType"` — a type slot. Where that resolved to the wrapper (which declares no `type` / `properties`), `inputs` was typed permissively and any member access passed; it is now typed from the declared contract, so `inputs.<typo>` inside a template definition's `inputs:` / `resources:` body is a `CEL_UNKNOWN_FIELD`. The diagnostic is correct — it catches real typos that used to reach runtime — but it is a new failure on unchanged input, which is why this is a minor rather than a patch. A definition whose `inputType` is undeclared is unaffected (the annotation falls back to an open schema).

  This is also what lets `Collection.Fold` type `acc` from its declared `accType`, including a scalar accumulator.

- 0bbbc3f: Named CEL bindings: a kind can declare a `bindings:` map whose names are in scope inside its own expressions.

  A kind opts in with `x-telo-bindings-from: "<field>"` on the `x-telo-context` node of every field that sees the names — the same annotation family as `x-telo-context-from` / `x-telo-context-element-from`, so no kind is named in analyzer code. `analyzer/nodejs/src/cel-bindings.ts` (exported as `resolveBindingOrder` / `findBindingSites` / `bindingContextProperties` / `bindingPathChain` / `schemaAtChain`) derives each binding's dependencies from the **root of every member-access chain its expression parses to** — never from a token scan, which would read `inputs.total` as depending on a sibling binding named `total` and reject a correct manifest — merges the names into the CEL context so they type-check, and reports `BINDING_CYCLE`, `BINDING_NAME_RESERVED` (any name `buildCelEnvironment` already binds at that site, kernel globals included, plus CEL's keywords, which can never be read as a reference) and `BINDING_FIELD_AMBIGUOUS` (a kind whose contexts point the annotation at two different fields).

  The kernel adds `ctx.bindScope(bindings, scope)` (`ControllerContext` / `EvaluationContext`), which extends a scope with accessor properties evaluated lazily and memoised per returned scope, so a binding nothing reads is never evaluated and one read repeatedly is computed once. `expandWith` merges such a scope by property descriptor rather than by value — copying the values would force every getter at merge time — so the returned scope must reach `expandValue` by identity. A name already in scope is skipped, the caller's own and the **ambient globals on the context** alike, which bounds a reserved name the static check did not foresee to a dead binding rather than a hijacked global. A binding that reaches itself raises `ERR_BINDING_CYCLE`.

  `x-telo-step-context` accepts an optional `value` field naming the step key that produces a result without dispatching. Such a step registers `steps.<name>.result` typed from its expression when that expression is a plain chain into something already typed (an earlier step's result, the kind's `inputType`), and permissively otherwise.

### Patch Changes

- @telorun/templating@0.11.1

## 0.51.0

### Minor Changes

- 424aacf: Go to definition now covers kinds and CEL scope variables, not just `!ref`.

  `buildDefinition` dispatches on what the cursor sits in rather than on the field
  it happens to be under, so three symbol classes navigate:

  - **Alias-qualified kinds** (`kind: Http.Server`, `extends:`, `x-telo-ref`) jump
    to the `Telo.Definition` / `Telo.Abstract` that registers the kind, following
    `exports.kinds` re-exports to the owning module the way the kernel resolves
    the kind at runtime. `Self.<Kind>` stays in the declaring module; a
    `Telo.<Kind>` built-in has no manifest and resolves to nothing.
  - **CEL identifiers** — `variables` / `secrets` / `ports` jump to their block on
    the module doc and their member to that block's entry (`variables.port` →
    `variables:` then `port:`); `resources.<name>` and `resources.<Alias>.<name>`
    go through the same instance lookup a `!ref` uses. A chain nested inside a
    call or operand resolves too.
  - The **alias half** of any qualified value — a kind's or a `!ref`'s — jumps to
    the `imports:` entry that declares it, so `Http` and `Server` in
    `kind: Http.Server` are separately navigable.

  Signature and return shape are unchanged, so hosts pick this up without edits.

  The export gate is resolved through the analyzer's own `resolveExportedKinds`
  fixpoint and `parseExportEntry` rather than a local walk, so navigation cannot
  disagree with `telo check` about what an import exposes: `exports.kinds: []`
  gates everything while an absent block gates nothing, a kind re-exported from an
  ungated module resolves straight to it, and `exports.resources` is strict — it
  has no permissive default, so an instance the target does not export navigates
  nowhere instead of pointing at wiring the kernel refuses to resolve.

  `@telorun/analyzer` gains `CelParseError`, thrown by `CelSegment.ast()` when a
  CEL body doesn't parse. A consumer that wants to be lenient about an expression
  the author is still writing can now catch that specifically, rather than a bare
  `catch` that would also hide a defect in the AST wrapper. The third-party
  parser's own error type stays internal, exactly as its AST type does.

### Patch Changes

- @telorun/templating@0.11.1

## 0.50.0

### Minor Changes

- e52a2bf: `telo publish`: a bundled controller's entry point no longer has to be restated in `files:`.

  `controllers:` already names it, so it joins the payload from there — matching the module-artifact spec, which defines a controller layer by its candidates' entry points and says nothing about `files:`. A module whose only payload is its controller now declares no `files:` at all, and `files:` keeps its role for what the manifest cannot otherwise name: assets, static files, sidecars. Symlink confinement moved from the pattern match to the whole partition, so it covers every file that actually ships.

  `telo publish` also refuses to publish changed bytes at an unchanged `metadata.version`. A bundle inlines its dependencies, so a fix in a shared TS library — or a transitive bump the lockfile alone moved — changes a module's shipped bytes while touching no file under its own directory and moving no package version; no path-scoped rule and no version ledger can see that, and the fix would ship to nobody. Publish now builds the payload and compares each layer's `integrity` digest against the artifact already published under that version, naming the digest that moved. Exact rather than inferred: it cannot miss what no version records, and identical bytes hash identically so it cannot fire spuriously.

  The analyzer accepts `local_path` as a known qualifier on a bundled-controller PURL. It names the source `path=` was built from, contributes nothing to the layer selector, and is inert in a published artifact.

- 3e9f802: Surface outdated `imports:` entries in the IDE, the way the telo editor's Imports view already does.

  `@telorun/analyzer` gains `newestModuleVersion(versions, { includePrerelease })` beside `isNewerModuleVersion`. Both halves of an upgrade check have to come from one rule: a host that decides "behind" through the shared ordering but reads "latest" off the head of a version list is answering with whatever order its index happened to return. For a module whose newest tag is a prerelease, list-order said the import was behind while the ordering rule said it was current — the same manifest against the same hub, two answers. Unparseable tags (an OCI digest, a moving `latest`) are dropped rather than ordered, and prereleases are excluded unless asked for, matching `telo upgrade`'s default. The editor's Imports view now derives its "latest" through it, so its badge no longer offers `-rc` builds as automatic upgrade targets; the per-import dropdown still lists every version for a deliberate pick.

  `@telorun/ide-support` gains `buildImportUpgrades(text, listVersions, docs?)` — a host-neutral builder that locates every `imports:` entry of a module document, asks a caller-supplied `ModuleVersionLookup` for each distinct base ref's versions, and returns the source edits that re-point the ones that are behind. Both authored shapes are handled: for the object form the now-stale `integrity:` line is deleted alongside the source rewrite, because the pin hashes the `telo.yaml` of the version being replaced and carrying it forward would turn the next install into a tamper error. An entry whose pin shares a line with other fields is reported as a skip — carrying its anchor and versions, so a host renders it in place of the upgrade affordance rather than showing nothing for an import that is behind.

  The VS Code extension renders it as CodeLenses: a summary lens on the `imports:` key (`2 imports outdated · Upgrade all`), a per-entry lens (`↑ 0.9.0 → 1.0.0`), and a warning lens for a skip. Version lists come from the hub, memoized so lens resolution stays off the keystroke path — failures are memoized too, on a shorter clock, or an unreachable hub would fire a request per base ref on every keystroke. A click that changes nothing now says which of the three reasons applied: a lookup that failed, a skip that named a reason, or genuinely current. Hub failures go to a new `Telo` output channel, reachable from the failure notification. New setting `telo.importUpgrades.enabled` turns the feature and its hub traffic off; new command `Telo: Check Imports for Updates` drops the memo and re-checks.

  `@telorun/cli` drops its private copy of the module-kind list in favour of the analyzer's `isModuleKind`.

### Patch Changes

- @telorun/templating@0.11.1

## 0.49.1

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

- Updated dependencies [89ffea7]
  - @telorun/templating@0.11.1

## 0.49.0

### Minor Changes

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

- @telorun/templating@0.11.0

## 0.48.0

### Minor Changes

- d23de89: Layered module artifacts: a published module is now one artifact of several layers instead of one tarball, and each layer is materialized only when something needs it.

  `telo.yaml` gets its own layer, so reading a manifest no longer downloads (and discards) the whole payload. The rest of `files:` is partitioned into one layer per bundled-controller selector — `format` plus optional `os`/`arch`/`libc` PURL qualifiers — plus an `assets` layer for what the new optional `assets:` list claims and a `common` layer for everything else. A Node kernel never fetches a `napi` layer, a `linux/amd64` host never fetches the `darwin/arm64` binary, and an app that imports a module for its API alone never fetches its frontend.

  This fixes a cold-start failure: bundled controllers used to resolve against an `oci://` base URI that was read as a filesystem path, because the payload was written to disk by a CLI hook running _after_ `kernel.load()`. The first run of any OCI-imported module with bundled controllers failed and the second succeeded. Controller layers now materialize at resolve time through a module-scoped `ModuleArtifact`, built during load where the pinned import ref and the verified manifest are both available — so verification stays anchored to the importer's `#sha256-` pin rather than to whatever is in the cache.

  `ctx.resolveModuleFile(relative)` is the new, URI-returning way to reach a file that ships with a module; it materializes the asset layer on first use. `Http.Static`, `mcp-client`, `assert`'s manifest loader and `Test.Suite` all use it, which also fixes a silent bug where a non-`file://` module resolved a relative root against the process working directory and served the wrong directory instead of failing.

  Also: `telo install --platform os/arch[/libc]` pre-fetches layers for a platform other than the build machine's, the layer index and selector grammar are specified normatively in `kernel/specs/module-artifact.md`, and the cross-process cache lock is shared between the npm loader and layer materialization instead of duplicated.

  Modules published before layers keep resolving: the manifest read path still accepts a single-blob artifact, which contains `telo.yaml` — so nothing that ships no payload needs anything done to it, and npm-backed modules are entirely unaffected. What such an artifact cannot supply is a layer index, so a module that _does_ ship a payload resolves its manifest and then fails at the controller with an actionable "republish" error. That is the six modules shipping `files:` — `oauth-client`, `scheduler`, `kv-store-memory`, `kv-store-redis`, `kv-store-sql`, `idempotency` — which must be republished, with consumers bumping to the new versions.

### Patch Changes

- @telorun/templating@0.11.0

## 0.47.0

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

### Patch Changes

- 6376a66: Fix a credentialed request losing the content-type derived from its body.

  The credential path rebuilt the header set from the client and request maps, but
  the `content-type` inferred for an object body was mutated into the merged map
  only — so every POST/PUT with a JSON body through a client carrying a credential
  was sent with no content-type, and arrived unparsed. Derived headers are now kept
  separately and filled in last, only where nothing else set the key.

  The analyzer's sentinel pass reads `x-telo-scope` from the declaring kind's field
  map instead of inferring a scope structurally from any array of named inline
  resources. The heuristic happened to coincide with `Run.Sequence.with` today, but
  this pass is shared with the kernel, so it would have baked a guess into the
  runtime manifest tree the first time a kind carried such an array without being a
  scope.

  - @telorun/templating@0.11.0

## 0.46.0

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

- @telorun/templating@0.11.0

## 0.45.0

### Minor Changes

- 3729559: Add `parseVersionedRef` / `withRefVersion` — the browser-safe, transport-neutral half of an import upgrade (split a ref into `{ baseRef, version, integrity }`, re-point it at a new version). The OCI and registry transports' `refVersion` / `withVersion` now delegate to it, so the ref grammar has one implementation shared by `telo upgrade` and hosts that have no transport at all (the telo editor, which reads versions from the hub instead). `withRefVersion` throws for a ref whose grammar carries no version segment (a relative path, a bare `https://` URL) rather than fabricating one, matching the transport-specific parsers it replaces.

  Export the SemVer ordering that version reconciliation already used — `parseModuleVersion`, `compareModuleVersions`, `isNewerModuleVersion`, `isSameModuleVersion` — from `module-version-order.ts`. Still pure and dependency-free, so it stays browser-safe; it is now the one version-precedence rule available to every host rather than being private to `reconcile-module-versions.ts`.

## 0.44.0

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

- @telorun/templating@0.11.0

## 0.43.0

### Minor Changes

- adc8459: Add the `x-telo-value-schema-from` schema annotation.

  The value at an annotated node must satisfy the type declared at the resource's
  named field, resolved with the same `telo#Type` semantics as `inputType` /
  `outputType`. It targets kinds with ONE declared output contract and SEVERAL
  slots that must each produce it — a decision table's rows, a switch's arms —
  where only the branch that wins at runtime would otherwise ever be checked, so a
  mistyped branch ships and fails on the one input that selects it.

  CEL leaves are replaced with schema-shaped placeholders before validation, so an
  expression is accepted wherever its declared type would be; what the check
  catches is structural disagreement no runtime value could fix. A field that
  resolves to no schema is skipped — declaring the contract is what opts in.
  Generic and topology-driven: no resource kind is hardcoded.

### Patch Changes

- @telorun/templating@0.11.0

## 0.42.0

### Minor Changes

- de6c2aa: Reject `!ref` references in `x-telo-scope` fields (e.g. `Run.Sequence`'s `with:`). Such an entry previously registered a config-less resource and failed deep in the controller with a misleading schema error; the kernel now throws `ERR_SCOPE_ENTRY_NOT_INLINE` and `telo check` flags it statically as `SCOPE_ENTRY_NOT_INLINE`, pointing at the offending entry. Scope fields declare inline resource definitions; reference an outer resource from a sibling field like `targets:` instead.

  Also remove the unwired `keepAlive` field from the `Telo.Application` schema — process liveness is governed by resources acquiring a kernel hold (e.g. an HTTP server), not by this flag, which had no runtime effect.

## 0.41.1

### Patch Changes

- Updated dependencies [ab4a911]
  - @telorun/templating@0.11.0

## 0.41.0

### Minor Changes

- 0c1c8fd: IDE completion is now driven by a read-only AST instead of line/regex/indent
  heuristics, and accepting a completion replaces the whole existing node.

  **Analyzer — read-only AST substrate.** The analyzer owns its own `yaml`-free
  node model (`AstNode` / `AstMap` / `AstSeq` / `AstScalar` / `AstPair` /
  `AstDocument`, via `parseToAst` / `documentToAst`) and a matching read-only CEL
  tree (`CelNode`, `CelSegment`, `wrapCelAst`, `buildCelSegments`), so no
  third-party AST type leaks through the public surface. `buildPositionIndex` /
  `buildDocumentPositions` now take `AstDocument` (was `yaml.Document`), and
  `LoadedFile` gains `astDocuments` — the read-only view built from the same
  parse — while `documents` stays `yaml.Document[]` for the editor's mutable
  model. `celSegments()` locates `${{ }}` / `!cel` regions in document offsets and
  parses CEL lazily; open (unclosed `${{`) regions are recovered too.

  **ide-support — AST-driven context + whole-node replacement.** `detectContext`
  resolves the cursor against the AST (`resolveNodeAtPosition`): structure comes
  from the parsed tree, and the cursor column only places empty-space key
  positions. `CompletionResult.replaceFromColumn` is replaced by `replaceRange`
  (the full source span of the value), so `kind: Sql.Co|nnection` + accept
  overwrites the whole `Sql.Connection` scalar instead of leaving a `nnection`
  suffix. Prop-key completion now works inside inline resources: a key position inside
  `mount: { kind: Crud.Resource, … }` is completed against `Crud.Resource`'s own
  schema (nearest enclosing `kind:`, path made relative to it) instead of the
  outer ref slot's `{kind, name}` shape.

  `buildCompletions` / `detectContext` accept an optional pre-parsed
  `AstDocument[]`; hosts thread the analyzer's parse in (guarded by text
  identity), falling back to a local parse otherwise.

## 0.40.0

### Minor Changes

- 6418e2a: Surface broken `imports:` sources as structured diagnostics through one shared
  code path, so every host reports them identically.

  Import-resolution failures were collected into `LoadedGraph.errors` as raw
  `Error`s with no diagnostic code. Each host assembled its own diagnostic list
  from the graph, and they drifted: the CLI re-threw the first error as a bare
  message, while the VS Code extension dropped the channel entirely — a manifest
  with an unresolvable import showed **no** in-editor diagnostic.

  The channels split cleanly across two layers:

  - The analyzer owns the raw conversion: `importResolutionDiagnostics(graph)`
    turns `graph.errors` into coded `AnalysisDiagnostic`s — `INVALID_IMPORT_SOURCE`
    for a source no transport can ever resolve (e.g. `not-found@whatever`) and
    `IMPORT_UNRESOLVED` for a well-formed ref that failed to fetch (404, missing
    file). Each adopts the `{ filePath, path: "imports.<alias>" }` shape
    version-reconciliation diagnostics already use, so the shared `findPositions` /
    `resolveRange` routing anchors them on the offending import line with no
    host-specific code.
  - `@telorun/ide-support` owns the presentation policy:
    `assembleGraphDiagnostics(graph, analysis)` folds parse, version, import, and
    static analysis into one list and partitions out the cascade that would bury
    the real cause — the analysis diagnostics of any file that failed to parse
    **or** whose import failed to resolve (both have unreliable kind resolution).
    It returns `{ diagnostics, suppressed }`: hosts surface `diagnostics` and may
    render `suppressed` dimmed. The compromised-file set is exposed on its own as
    `compromisedFiles(graph)` so the multi-closure telo-editor applies the exact
    same policy the single-closure VS Code host does — the two show identical
    info. The CLI, VS Code extension, and telo-editor all route through this one
    source, so a channel can never again be surfaced by some hosts and forgotten
    by others.

  `GraphLoadError` gains `alias`, `source` (the author-written import string), and
  `sourceLine` to support precise anchoring and messages that quote what the
  author wrote rather than a resolved `file://` URL.

  `telo check` now renders import-resolution failures as coded diagnostics
  alongside everything else — with a file:line:col and code — instead of throwing
  the first as an uncoded message, and suppresses the secondary kind-resolution
  cascade a broken import would otherwise trigger.

## 0.39.0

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

- @telorun/templating@0.10.1

## 0.38.0

### Minor Changes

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

### Patch Changes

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

  - @telorun/templating@0.10.1

## 0.37.0

### Minor Changes

- ec524cd: Enforce the `exports.kinds` gate statically. The analyzer's gate was dead code — it read `exports.kinds` off the `Telo.Import` doc, which has no such field, so the list was always empty and no unexported kind was ever rejected. `flattenForAnalyzer` now stamps the target library's resolved `exports.kinds` (re-exports included) onto each `Telo.Import` as `metadata.exportedKinds`, and the analyzer registers it, so `telo check` agrees with the kernel instead of being silently more permissive.

  An unexported kind now reports `KIND_NOT_EXPORTED` naming the module and its exported kinds, rather than an `UNDEFINED_KIND` whose "did you mean" echoed back the kind just rejected.

  `registerImport` / `registerModuleImport` take `kinds?: readonly string[]`, separating cases the previous empty array conflated: a declared gate (`["A"]`), a gate that exports nothing (`[]`), and a target declaring no `exports.kinds` at all (`undefined`, the legacy permissive default). This is the groundwork for making kinds private by default; that default is unchanged for now, since already-published module versions cannot gain the block retroactively.

  The gate is consulted before any definition-registry lookup. The registry is keyed `<module>.<Kind>`, so a library whose `metadata.name` equals the alias it is imported under made the raw kind string a valid key — the definition resolved directly and an unexported kind was accepted, while the kernel threw at boot.

  `resolveExportedKinds` distinguishes a module that declares no `exports.kinds` from one that declares an empty list, so a re-export (`exports.kinds: [Alias.Kind]`) whose source module is ungated still resolves, matching the kernel instead of rejecting a manifest that runs.

  `registerUngatedAlias` replaces the ungated form of `registerImport` for `Self` and the `Telo` built-ins. Those cross no import boundary and must never be gated; keeping them on a separate method leaves the legacy permissive import as the only remaining ungated `registerImport` call, so making kinds private by default is a single greppable site.

  `AnalysisRegistry.registerImport` takes the gate as optional too, and gains `registerUngatedAlias`, so IDE/editor consumers express the same three intents as the kernel.

### Patch Changes

- @telorun/templating@0.10.1

## 0.36.0

### Minor Changes

- bd4f3ac: Support direct `https://` module refs in the manifest-cache key contract. `analyzer` gains `isHttpsModuleRef` and `urlManifestCacheCoords(ref, version)` — a URL addresses one file whose version lives inside it, so the version is supplied by the caller rather than parsed from the ref; a trailing `telo.yaml` is dropped so the key doesn't duplicate the filename, and refs carrying a query or userinfo are rejected (both would let distinct URLs collide onto one key, or smuggle an authority). `telo module manifest --json` now emits a `cacheKey` for `https://` refs, built from the `metadata.version` the fetched manifest declares.

## 0.35.0

### Minor Changes

- 56c810b: Remove the `KIND_MISSING_DESCRIPTION` diagnostic. Exported-kind descriptions feed semantic discovery but are no longer gated by the analyzer — the discovery hub indexes whatever description exists.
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

## 0.34.1

### Patch Changes

- cd3ec0b: Fix a false positive in `base:` mapping validation: a `!cel` value in a `base:`
  mapping is a raw tagged sentinel at analysis time (not a compiled value), so
  `containsCel` missed it and the sentinel was AJV-checked against the parent
  field's type — wrongly raising `BASE_SCHEMA_MISMATCH` ("must be string (got
  undefined)") for any CEL mapping (e.g. `baseUrl: !cel "self.url + '/api'"`) when
  the defining library was analyzed as a root. CEL leaves in `base:` are now
  skipped (their runtime type isn't statically knowable); literal values are still
  fully validated.

## 0.34.0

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

- @telorun/templating@0.10.1

## 0.33.0

### Minor Changes

- 3961e35: Add the `KIND_MISSING_DESCRIPTION` warning: a `Telo.Library` that exports a
  locally-defined kind whose `Telo.Definition` has no `metadata.description` now
  gets a non-blocking warning. The description is the primary text the
  federated-discovery hub embeds for semantic `search_resources`, so exported
  kinds should carry one. Re-exported kinds (`exports.kinds: [Alias.Kind]`) and
  non-exported internal kinds are not flagged, and the check only fires when a
  library is analyzed directly — importing an under-described library never leaks
  warnings to its consumer.
- b5a325f: Validate `Run.Sequence`-style step `invoke` references. The reference field map
  deliberately does not descend into step `invoke` slots (they sit behind the
  shared step `$ref`, and descending would make Phase 5 inject live instances
  there), so these slots escaped `validateReferences` entirely — a step
  `invoke: !ref <name>` that named a missing instance, or a _kind_ instead of an
  exported instance (`invoke: !ref Stream.Of`), passed `telo check` and only
  failed at runtime with `ERR_RESOURCE_NOT_FOUND`. A new pass covers exactly those
  slots in two dimensions: after sentinel resolution, an invoke value still a
  `!ref` sentinel is reported as `UNRESOLVED_REFERENCE` (missing instance /
  kind-instead-of-instance), and a resolved instance whose capability structurally
  has no invoke/run method (`Telo.Provider` / `Telo.Mount` / `Telo.Type` /
  `Telo.Template`) is reported as `REFERENCE_KIND_MISMATCH` — the static mirror of
  the runtime `ERR_RESOURCE_NOT_INVOKABLE` (`Telo.Service` is excluded, since some
  services are invocable). Generic and topology-driven — it walks steps via the
  same `x-telo-step-context` / `x-telo-topology-role` annotations as the
  step-context builder (through a shared step-walker), so nested branches
  (then/else/do/catch/cases) are covered and no resource kind is hardcoded, and it
  applies the same cross-module partial-analysis guard as `validateReferences`.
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

- Updated dependencies [9a92bf1]
  - @telorun/templating@0.10.1

## 0.32.0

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

## 0.31.0

### Minor Changes

- 36af5f5: Surface YAML parse failures as error diagnostics. A document that fails to
  parse (e.g. an unquoted scalar containing `: ` that the parser reads as a
  nested mapping) previously produced a mangled `toJSON()` projection that
  static analysis silently accepted — `telo check` reported "passed" while the
  registry rejected the same file on push. The loader now aggregates every
  file's YAML `parseErrors` into `LoadedGraph.parseDiagnostics` (fatal `Error`
  diagnostics carrying the parser's line/column range), surfaced by `telo check`
  / `telo publish` / the editor / VS Code and treated as fatal by the kernel at
  load.

## 0.30.1

### Patch Changes

- 5dd71ee: Fix Phase-5 reference injection for resources inside an imported library. `expandedFieldMapForResource` resolved a resource's own kind through the global alias scope, so a library-internal resource whose kind uses a library-local import alias (e.g. `Ai.AgentStream` in a library that imports `Ai`) produced no ref-field map — and its references (a model, tool providers, …) were silently left uninjected, surfacing at runtime as `'model' is not a live instance` (ERR_INVALID_REFERENCE). The kind is now resolved through the resource's own module alias scope, so imported-library resources get their refs injected like root resources do.

## 0.30.0

### Minor Changes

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

- 2d9323c: Stop warning on additive pre-1.0 version hoists. When the same module is
  imported at different versions within one major, the graph already resolves
  every importer to the highest version — a non-lossy, by-design redirect. It no
  longer emits a `MODULE_VERSION_HOISTED` warning per import edge (which flooded
  `telo check` and `telo run` output for normal version skew).

  A `MODULE_VERSION_HOISTED` warning is still raised for the genuinely ambiguous
  case — two sources claiming the same version with differing content — and an
  incompatible major mismatch remains a hard `MODULE_VERSION_CONFLICT` error.

## 0.29.0

### Minor Changes

- ebca26a: Add a `CEL_IN_NON_EVAL_FIELD` analyzer diagnostic: a `!cel` (or `${{ }}`) in a field the runtime never evaluates — one with no `x-telo-eval` and outside every `x-telo-context` / `x-telo-step-context` / `x-telo-error-context` region — is now an error instead of passing silently. This closes the static gap that let a `!cel` `concurrency` on `Run.Projection`/`Run.Iteration` read as a literal and degrade to `[null, …]` at runtime. The check resolves eval-paths from both the resource's own schema and its capability abstract (so provider fields, all implicitly `x-telo-eval`, stay live) and stops at nested inline `{ kind }` resource boundaries (their CEL is governed by their own kind).

  `x-telo-eval` path handling now lives in `@telorun/analyzer` and is re-imported by the kernel, so the runtime and the analyzer share it rather than re-implementing it. Both halves are shared: `buildEvalPaths` (schema → eval paths) and the containment rule `evalPathCovers` (does an eval path cover a concrete path). The analyzer's coverage check (`evalPathsCover`) and the kernel's compile/runtime exclusion (`isExcluded`) both route through `evalPathCovers`, so a change to the matching semantics applies to both at once. The kernel's `expandPaths` keeps its own tree-walk for expansion (it mutates the value tree, not a coverage test), structurally consistent with the shared rule because eval paths are property-only.

## 0.28.1

### Patch Changes

- a9ac4ba: Resolve `Type.JsonSchema` `extends` into a single self-contained object schema (a deep-merge of the parent schemas and the own schema) instead of an `allOf` wrapper, and expose the resolved schema as readable `schema` state on the Type instance.

  The merge is now a single shared function, `mergeTypeSchemas` in `@telorun/sdk`, called by both the runtime `type` controller and the analyzer — so static analysis and runtime validation can never disagree on a type's effective shape. This fixes a false `CEL_UNKNOWN_FIELD` the analyzer raised when CEL accessed a field inherited through `extends` (it previously saw only a child type's own properties).

  The merged form carries no `$ref`s, so a named type's effective shape is directly usable as a validation schema (e.g. an HTTP request body) without bundling, and it removes the `allOf` + `additionalProperties: false` footgun where each branch independently rejects the other branch's properties. `required` is unioned across all levels and child properties win on a key conflict. Composition keywords (`allOf` / `oneOf` / `anyOf`) declared on a parent or own schema are preserved as intersected `allOf` branches — never silently dropped — so an inherited constraint still applies.

  - @telorun/templating@0.10.0

## 0.28.0

### Minor Changes

- 5ea5ff3: Inject manifest sources into the `Loader` constructor instead of constructing built-ins inside it.

  `new Loader(...)` now takes `(sources: ManifestSource[], options?: { celHandlers? })` — the caller (composition root) decides which concrete sources exist and supplies them. The previous behaviour of self-constructing `HttpSource`/`RegistrySource` (gated by `includeHttpSource`/`includeRegistrySource` flags) and the `extraSources`/`registryUrl` init options are removed. A new exported `defaultSources(registryUrl?)` bundles the browser-safe built-ins (HTTP + registry) for the common case, so consumers compose them explicitly: `new Loader([localFileSource, ...defaultSources(registryUrl)])`.

  This removes a dependency-inversion violation: the `Loader` now depends only on the `ManifestSource` abstraction and no longer imports concrete source implementations.

- 5ea5ff3: Reconcile module versions to one version per identity within an import graph.

  When the same `<namespace>/<module-name>` is reached at multiple versions (a diamond import), the loader now collapses them onto a single version before any controller, definition, or kind is registered — fixing the spurious `DUPLICATE_IMPORT_ALIAS` and the silent last-writer-wins controller collision that two versions of one module previously caused.

  - Same major → the highest version wins (a non-lossy hoist given the additive-only pre-1.0 policy), reported as a `MODULE_VERSION_HOISTED` warning on the lower-version import line.
  - Different major → a fatal `MODULE_VERSION_CONFLICT`; `telo run` refuses to start and `telo check` errors.
  - Same version from two sources with differing content → a `MODULE_VERSION_HOISTED` warning; identical content is deduplicated silently.

  Reconciliation lives in the shared analyzer loader, so `telo check`, the kernel runtime, and the editor all resolve the same single version. `LoadedGraph` gains `overrides` and `versionDiagnostics`.

## 0.27.0

### Minor Changes

- dded615: Templated definitions can now produce a mountable HTTP surface, and their dispatch targets are created once instead of per call.

  - **`mount:` template dispatch** — a `Telo.Definition` with `capability: Telo.Mount` may declare `mount: <child>` (sibling to `invoke:` / `run:` / `provide:`) naming a `resources:` entry that is itself a `Telo.Mount` (e.g. an `Http.Api`). The template instance's `register()` delegates to that persistent child, so a library can ship a self-contained, declarative HTTP resource. The analyzer validates the new field (`MOUNT_ON_NON_MOUNT`, `MOUNT_DISPATCHER_CONFLICT`, `MOUNT_TARGET_UNKNOWN`, `MOUNT_TARGET_NOT_MOUNTABLE`).
  - **Persistent dispatch targets** — the template controller no longer re-creates its `invoke:` / `run:` / `provide:` target on every call (`withEphemeral` is removed). Every `resources:` entry is created once at `init()` and reused; per-call data flows exclusively through the top-level `inputs:` sibling. A resource body may reference only `self`; `${{ inputs.* }}` inside a target body is no longer supported (move it to the top-level `inputs:`).
  - **Library-scoped child resolution** — a template's `resources:` are spawned in a child context rooted on the _defining_ library's module context (new `EvaluationContext.spawnChildContext()`), so their internal kind aliases and `!ref`s resolve against the library's own imports rather than the consumer's.
  - **http-server** — a route declared at `/` now sits at the mount root (`/todos` + `/` → `/todos`) instead of a trailing-slash variant Fastify treats as a distinct, unmatched URL, so collection-style mounts respond at the mount path itself.

### Patch Changes

- @telorun/templating@0.10.0

## 0.26.0

### Minor Changes

- 12f6d6f: Add `files:` for bundling static assets into a published module. A `Telo.Application` or `Telo.Library` may declare a `files:` list of ordered, `.gitignore`-style patterns (matched with the `ignore` engine: positive patterns opt in, `!` patterns carve out, last-match-wins). When present, `telo publish` packs `telo.yaml` plus the selected files into a `module.tar.gz` and PUTs it to the registry; `telo install` / `telo run` extract that archive into the local cache next to the cached `telo.yaml`, so a relative `Http.Static` `root:` (e.g. a built SPA in `./public`) resolves on the consumer exactly as it does in development. An always-on ignore set (`node_modules/`, `.git/`, `.telo/`, `.telobundle.*`) is never shipped. The CLI's `include:` resolver moves from `minimatch` to the same `ignore` engine.

## 0.25.0

### Minor Changes

- d7fda97: Add module-scoped JSON Schema `$ref`s for named `Telo.Type` resources. A `Type.JsonSchema` now registers its schema under a canonical URI `$id` of `telo://<module>/<name>`, so any `inputType` / `outputType` / config `schema` can reference it with a standard JSON Schema `$ref`. Authors write the reference through an import — `telo://Self/<name>` for the declaring module's own type, `telo://<Alias>/<name>` for an imported module's — and the loader resolves the authority to the module name (the version is carried by the `imports:` entry, never the URI).

  - `@telorun/sdk` exports `canonicalTypeSchemaId`, `parseTeloTypeRef`, and `TELO_TYPE_SCHEME`.
  - `@telorun/analyzer` rewrites `telo://Self|Alias/Type` schema refs to their canonical id in both `analyze` and `normalize` (so the kernel runtime, import loads, and static analysis agree), registers named-type schemas in its AJV, and emits `SCHEMA_TYPE_REF_UNRESOLVED` / `SCHEMA_TYPE_REF_UNKNOWN_ALIAS` diagnostics for refs that resolve to nothing.
  - `@telorun/type` registers each `Type.JsonSchema` under its canonical `telo://` id in the runtime schema registry.

  This lets a module declare a shared schema fragment once (e.g. a filter grammar) and reference it from several definitions without duplicating it, while keeping references statically analyzable and version-pinned through the import.

### Patch Changes

- @telorun/templating@0.10.0

## 0.24.1

### Patch Changes

- Updated dependencies [0c16f41]
  - @telorun/templating@0.10.0

## 0.24.0

### Minor Changes

- aaa760d: Add the `x-telo-context-element-from` CEL-context annotation. On a context variable, it derives the variable's schema from the element type of a sibling collection expression — when that collection is a member-access chain into the resource's typed `inputs` contract, the variable is typed as the array's `items`; non-chain or untyped collections fall back to `dyn` (no false positives). This lets `std/run`'s `Run.Iteration` / `Run.Projection` type `item` automatically from `collection`, so `item.<unknownField>` is a `CEL_UNKNOWN_FIELD` with no author annotation.

### Patch Changes

- Updated dependencies [aaa760d]
  - @telorun/templating@0.9.0

## 0.23.2

### Patch Changes

- d59e847: Fix a false-positive `INVALID_REFERENCE_FORM` diagnostic on `!ref` slots. The
  analyzer's inline-normalization and sentinel-resolution passes mutated their
  input manifests in place, rewriting `!ref` sentinels to `{kind, name}`. When a
  caller reused the same manifest objects across analyses (notably the editor's
  `LoadedFile.manifests` parse cache while a file stayed clean), a later pass saw
  the already-rewritten `{kind, name}` and rejected it as an unsupported reference
  form. `normalizeInlineResources` now deep-clones its input (treating compiled-CEL
  nodes as opaque by-reference leaves), so analysis never mutates caller-owned
  manifests.

## 0.23.1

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

## 0.23.0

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

## 0.22.0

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

- Updated dependencies [ee8926f]
  - @telorun/templating@0.8.0

## 0.21.0

### Minor Changes

- 8586b39: Resolve resource references uniformly across import boundaries and execution scopes.

  - **http-server**: `mounts[].type` is now an injected `Telo.Mount` reference (`!ref <name>`, or `!ref <Alias>.<name>` for a mount exported by an imported library) instead of a dotted kind-string. The server consumes the live injected instance, so an `Http.Api` / `Mcp.HttpEndpoint` defined in another library can be mounted across the boundary. The bare `Kind.Name` string form is removed.
  - **s3**: `bucketRef` is now an `x-telo-ref: "std/s3#Bucket"` slot (`!ref <bucket>` / `!ref <Alias>.<bucket>`); controllers consume the injected `S3.Bucket` instance, so S3 operations can reference a bucket exported by another library. The `{ name }` form is removed.
  - **analyzer**: `resolveRefSentinels` recurses into `x-telo-scope` resources, so a `!ref` inside a scoped resource (e.g. a `Run.Sequence` `with:` server's mount) is canonicalized to `{kind, name}` like any top-level slot.
  - **kernel**: Phase-5 dependency injection targets the (compile-CEL-expanded) resource the controller actually receives, so injected instances reach reference fields that also carry `x-telo-eval: compile` (e.g. `Http.Server.mounts`).
  - **sdk**: `CreatedResource` gains an optional `resource`, letting a factory return the expanded manifest the controller was created with.

- 2292a84: Upgraded cel-js package to 7.6.1

### Patch Changes

- Updated dependencies [2292a84]
  - @telorun/templating@0.7.0

## 0.20.0

### Minor Changes

- 06cfcbf: Instantiating an abstract kind directly (e.g. `kind: Sql.Connection`) now fails with a clear message — "Kind 'X' is abstract and cannot be instantiated directly; instantiate a concrete implementation: …" — listing the concrete kinds that extend it, instead of the generic "No controller registered". Adds `AnalysisRegistry.implementationsOf(kind)`.

### Patch Changes

- Updated dependencies [06cfcbf]
- Updated dependencies [06cfcbf]
  - @telorun/templating@0.6.0

## 0.19.1

### Patch Changes

- Updated dependencies [64debb5]
  - @telorun/templating@0.5.0

## 0.19.0

### Minor Changes

- 81ebf47: Add `AnalysisRegistry.acceptedKindsForRef(ref)` — the canonical (`module.Type`) kinds that satisfy an `x-telo-ref` constraint (an abstract expands to its implementations, a concrete kind yields itself), import-independent so it also covers locally-defined kinds. `userFacingKindsForRef` now derives from it. Lets editor hosts narrow ref candidates by kind satisfaction instead of base capability, so a slot typed to a specific abstract (e.g. an `Mcp.SessionProvider`) only offers that abstract's implementations rather than every `Telo.Provider`.
- 81ebf47: Add `AnalysisRegistry.outputTypeForKind(kind)`, mirroring `inputTypeForKind`: resolves a kind's `outputType` (own definition, then the `extends`-declared abstract) to its JSON Schema for editor hosts that render a typed output signature. Inline and raw-schema forms resolve; a bare named type reference is left unresolved.

### Patch Changes

- ea57e10: CEL type-checking now descends into `additionalProperties` map values, applying the map's value schema to every entry. Previously CEL inside an open-keyed object map (e.g. a migration's `sql:` body) was typed against an empty schema and went unchecked.

## 0.18.0

### Minor Changes

- d2294de: Type `inputType` / `outputType` on `ResourceDefinition` (they were read through an untyped cast). Add `AnalysisRegistry.refFieldsForResource()`, `capabilityForRef()`, and `inputTypeForKind()`. `refFieldsForResource` returns every `x-telo-ref` field a resource's definition declares — path, arity (`isArray`), accepted constraints, and the capabilities each slot may target — derived purely from the schema field map, so it lists slots even when the manifest leaves them empty. `capabilityForRef` resolves an `x-telo-ref` constraint to the base capability it targets (a user-defined abstract's declared `capability`, not its kind). `inputTypeForKind` resolves a kind's `invoke()` input schema (own `inputType`, falling back to the `extends`-declared abstract's). Together they let editor hosts render reference fields as node ports (drag-to-wire for node-capability targets, inline picker for ambient ones) and edit an edge's invocation `inputs` as a typed form — without hardcoding any resource kind.

### Patch Changes

- @telorun/templating@0.4.1

## 0.17.0

### Minor Changes

- 69a0a8d: Align the telo-editor's static-analysis projection with the CLI's import boundary. Extract `flattenForAnalyzer`'s local/foreign forwarding rule into a shared `selectModuleManifestsForAnalysis` helper so the editor and the CLI cannot drift, and have the editor apply it per closure: the closure root stays fully local while imported modules forward only their definitions/abstracts/imports plus `exports.resources` instances (flagged `forwardedExport`). The editor now also anchors a closure at every workspace-local module (not just Applications), so a library imported by an app is validated in its own scope instead of the consumer's. Fixes cross-module `!ref Alias.export` (e.g. a flat `targets` invoke step) reporting spurious `SCHEMA_VIOLATION` / `UNDEFINED_KIND` in the editor while passing `telo check`.

## 0.16.1

### Patch Changes

- c1432a6: ai: `Ai.Agent` tool-use loop + `Ai.ToolProvider` / `Ai.Tools`, with MCP discovery via `@telorun/ai-mcp`

  Adds a tool-use agent to the AI module. `Ai.Agent` (`Telo.Invocable`) runs a buffered
  loop over any `Ai.Model`: it advertises a tool set, executes the tools the model
  requests, replays the results, and loops until the model produces a final answer or
  `maxSteps` is reached. The loop lives in the controller (provider-agnostic, observable
  via the returned `steps` trace), not in the provider.

  Tools come from one field, `toolProviders` — a list of `Ai.ToolProvider` references.
  `Ai.ToolProvider` is a new `Telo.Abstract` (`capability: Telo.Mount`) exposing
  `listTools()` / `callTool()`; the agent mounts providers the way `Http.Server` mounts
  `Http.Api`s. Two implementations ship:

  - `Ai.Tools` (in `@telorun/ai`) — a static list of tools, each wrapping any
    `Telo.Invocable`, with a required model-facing `parameters` schema and optional
    `inputs:`/`result:` CEL mappings for invocables whose call shape diverges.
  - `AiMcp.ToolProvider` (new package `@telorun/ai-mcp`) — discovers a whole MCP server's
    tools at run time (`tools/list` → descriptors, `tools/call` → dispatch). It is the only
    module depending on both `@telorun/ai` and `@telorun/mcp-client`; the `ai` core stays
    MCP-agnostic and `mcp-client` stays a pure transport.

  The `Ai.Model` contract is extended additively: optional `tools` on input, optional
  `toolCalls` on output, a `tool` message role with `toolCallId` correlation, and a
  `tool-calls` finishReason. `Ai.Text` / `Ai.TextStream` never pass tools and are
  unaffected. `@telorun/ai-openai` wires tools through Vercel `generateText({ tools })`
  and translates the tool-role / assistant-tool-call messages.

  Loop bounds are configurable: `maxSteps` (default 8), `onMaxSteps` (`throw` | `return`,
  default `throw`), and `onToolError` (`feedback` | `throw`, default `feedback` — a failed
  or unknown tool is recorded in `steps` and returned to the model so it can recover,
  never silently swallowed).

  Analyzer fix (patch): seed the `Self` alias for every module that contributes
  definitions, not only modules whose `Telo.Library` doc is present in the flattened
  manifest set. `flattenForAnalyzer` forwards an imported library's definitions but not its
  module doc, so a kind declaring `extends: Self.<Abstract>` (an abstract in the same
  library) previously mis-keyed its `extendedBy` edge under the literal `"Self.<Abstract>"`
  when the library was imported rather than analyzed standalone. The bug stayed invisible
  until a second module implemented the same abstract (e.g. `Ai.Tools` + `AiMcp.ToolProvider`
  both implementing `Ai.ToolProvider`), at which point a valid reference to the
  `Self`-extending kind was wrongly rejected as not implementing the abstract.

## 0.16.0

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

- @telorun/templating@0.4.1

## 0.15.0

### Minor Changes

- 55b4ec5: Add exported resource instances: a `Telo.Library` can declare a resource and export it as a ready-made singleton via `exports.resources`, and consumers reference it across the import boundary with `!ref Alias.name` (and read value-flow exports in CEL as `${{ resources.Alias.name }}`). `std/console` now exports `writeLine` / `readLine` singletons, so a consumer can `!ref Console.writeLine` instead of declaring its own `Console.WriteLine` instance.

  Reference grammar: every `!ref` is `<Alias>.<name>`, split on the first dot — a bare name (or `Self.`-qualified) resolves locally; a non-`Self` alias resolves into that import's `exports.resources`. A resource name may no longer contain a dot (new `INVALID_RESOURCE_NAME` diagnostic), since the dot separates alias from name.

  `Self` now resolves a library's own kinds **ungated** (no longer bound to `exports.kinds`) — `exports` gates importers, not internal use — and the kernel registers `Self` in each import's child context, so a library can declare an instance of a kind it doesn't export (`kind: Self.WriteLine`).

  `std/assert` likewise exports its config-free assertions (`equals`, `matches`, `contains`) as singletons, so a test can `!ref Assert.equals` — including inside a `Run.Sequence` step — instead of declaring an `Assert.Equals` instance.

  Mechanics: the analyzer forwards a library's exported instances across the import boundary (gate = what's forwarded), and the kernel injects/boots them from the import's child context. Cross-module refs resolve on every consumption surface — Phase 5 injection (threads the alias; an unresolved ref defers to a later init pass), flat boot targets, `Run.Sequence` step invokes (via `resolveChildren` + `executeInvokeStep`), and CEL `${{ resources.Alias.name }}`. Lifecycle is unchanged — an exported instance is the import child context's existing singleton.

### Patch Changes

- adc248b: Loosen the `@telorun/sdk` peer dependency range from an exact pin to `*`.

  The sdk is a host-provided peer (the kernel supplies the single shared instance, so `Stream` and other sdk class identities stay intact for CEL's runtime type-checker). Pinning it via `workspace:*` published as an exact version, which made every sdk release fall out of range and forced a spurious major bump of all peer-dependents. Declaring the peer range as `*` (with a `workspace:*` devDependency to preserve local linking) keeps the single-instance guarantee while preventing the false major-bump cascade.

- Updated dependencies [adc248b]
  - @telorun/templating@0.4.1

## 0.14.0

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
- Updated dependencies [222b3d6]
  - @telorun/sdk@0.13.0
  - @telorun/templating@0.4.0

## 0.13.0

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

- 1c37ee1: Add `visitManifest` — one shared manifest visitor that emits the annotation
  sites (`RefSite`, `ScopeBoundary`, `SchemaFromSite`, `CelSite`, plus resource
  enter/exit bookends) the analyzer's passes previously each rediscovered with
  duplicated scaffolding. `validate-references`, `dependency-graph`, and the CEL
  context walk now consume it; behaviour is unchanged (full analyzer + integration
  suites pass).

  Path-driven sites (ref / scope / schema-from) come from the per-kind field map;
  CEL sites are found by scanning the value tree, with the field map supplying the
  matched `x-telo-context`. Scope is per-resource: `ScopeBoundary` carries both the
  source-enclosure prefixes (for ref candidate scoping) and the enclosed-resource
  name set (for dropping boot edges to scoped targets), so no cross-resource
  ordering or global state is needed.

  Exposes `AnalysisRegistry.visitManifest` as the public host seam, and adds the
  editor `buildOverviewGraph` adapter that projects `RefSite` events into
  capability-classified edges (Service/Invocable/Runnable/Mount) and "uses" chips
  (Provider/Type).

### Patch Changes

- Updated dependencies [bfe4967]
  - @telorun/templating@0.3.1

## 0.12.1

### Patch Changes

- 6ce1a52: Fail loud instead of silently accepting manifests the analyzer can't fully process. A `Telo.Definition` whose schema AJV cannot compile (e.g. an unresolvable local `$ref`) previously had its compile error swallowed, silently skipping schema validation for every resource of that kind — it is now reported once as `SCHEMA_COMPILE_ERROR` on the definition. An expression tagged with an unregistered templating engine (`!foo`) was silently left unanalyzed and is now reported as `UNKNOWN_ENGINE`.
- 6ce1a52: Validate inline resources nested inside resource bodies. Inline resources sitting at `x-telo-ref` slots reached only through a local `$ref` (notably `Run.Sequence`'s `steps[].invoke`) were never analyzed, so a manifest like `invoke: { kind: Console.ReadLine, prompt: "…" }` — where `prompt` belongs in the step's `inputs` — passed analysis but failed at runtime. The analyzer now walks each resource against its definition schema and, at those reference slots, validates each inline resource's config against its own kind's schema and reports an unknown inline kind (`UNDEFINED_KIND`) — neither of which any field-map-driven pass could see.

## 0.12.0

### Minor Changes

- c0129c0: Tighten `StaticAnalyzer.analyze()`'s position-info contract and fix two `DUPLICATE_RESOURCE_NAME` reporting issues exposed by the telo editor.

  - **Contract.** `analyze()` now requires `metadata.source` (non-empty) and `metadata.sourceLine` (number) on every non-system manifest. Production callers — the `Loader`, `flattenForAnalyzer`, the telo-editor's `emitDocsFor`, the VSCode extension — already stamp these. Programmatic callers (tests, ad-hoc scripts) should pass inputs through the new `withSyntheticPositions(manifests, source?)` helper before calling `analyze()`; a missing position now throws a clear error instead of silently producing wrong diagnostics.

  - **Pipeline-echo false positives** — same physical doc emitted twice through an analyzer host's pipeline (e.g. a workspace file reachable from multiple modules) — now collapse cleanly. The dedup keys on `(kind, name, source, sourceLine)`, so identical docs are deduped while two textually-distinct duplicates in the same file (different `sourceLine`) keep separate fingerprints and still trip the diagnostic.

  - **Squiggle placement on real same-file duplicates.** When a user textually duplicates a resource in a single file (same kind + name, different `sourceLine`), the diagnostic now carries an explicit `range` pointing at the duplicate's line. Editor hosts that resolve diagnostic positions via a `${file}::${kind}::${name}` map otherwise collapse all instances onto whichever one the map happened to record — the explicit `range` short-circuits that lookup so the squiggle lands on the new duplicate, not the original.

  The new helper is exported from the package root:

  ```ts
  import { withSyntheticPositions, StaticAnalyzer } from "@telorun/analyzer";

  const diags = new StaticAnalyzer().analyze(withSyntheticPositions(manifests));
  ```

- 0331069: Static analyzer now catches two classes of bugs that previously surfaced only at kernel boot or request time.

  - **`DUPLICATE_RESOURCE_NAME`** — emitted when two non-system resources share a `metadata.name` (e.g. `Telo.Application HelloApi` and `Http.Api HelloApi`). The kernel's resource registry uses a single namespace across non-system kinds and rejects collisions at boot with `ERR_DUPLICATE_RESOURCE`; the analyzer now matches that behaviour so `pnpm run check` surfaces it.

  - **Fixes a silent bypass in object-form `{kind, name}` reference validation.** A `Telo.Application` (or `Telo.Library`) declared without a `metadata.namespace` was overwriting the registry's built-in `"telo"` identity (`registerModuleIdentity(null, moduleName)` in `definition-registry.ts`). As a result, every `x-telo-ref` keyed off `"telo#…"` (e.g. `Http.Api.routes[].handler`'s `"telo#Invocable"`) resolved to a nonexistent `<UserApp>.<Capability>`, the kind-mismatch check short-circuited on partial context, and the analyzer reported zero issues for manifests that exploded at runtime with `ERR_RESOURCE_NOT_INVOKABLE`. User-level modules without a namespace no longer claim that built-in identity.

  Together these two changes turn the canonical "`kind: JavaScript.Script`-when-the-alias-is-`JS`" mistake into a clear static `REFERENCE_KIND_MISMATCH` diagnostic instead of a runtime crash.

  New regression coverage at `analyzer/nodejs/tests/duplicate-and-bad-alias.test.ts`.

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

### Patch Changes

- 77c1c86: Fix diagnostic line attribution in multi-doc YAML files that start with `---`. The leading `---` is the start marker for doc 0, not a separator before an empty doc; treating it as a separator drifted every subsequent doc's `sourceLine` by one entry, so diagnostics for doc N landed inside doc N-1's text (e.g. an `Http.Server` error squiggling on a preceding `Telo.Import` block).
- Updated dependencies [7889023]

  - @telorun/templating@0.3.0

- e411584: Reference and schema diagnostics now resolve to the correct line in the editor. Two bugs were stacking to make `x-telo-ref` errors land on the resource's top line — or, for inline-extracted children, on the wrong document entirely:

  - `validateReferences` and the schema-from validator stored the field-map path (with `[]` wildcards, e.g. `routes[].handler`) in `data.path`, but `buildPositionIndex` keys on concrete indices (`routes[0].handler`). The lookup always missed and the diagnostic fell back to the resource's first line. `resolveFieldValues` now also yields the concrete dotted path for each value (new `resolveFieldEntries` API; old function kept as a value-only wrapper), and every ref / schema-from diagnostic emits that concrete path.
  - Synthetic manifests produced by `normalizeInlineResources` (e.g. an inline `{kind: JS.Script, code: ...}` in `routes[0].handler`) had no top-level YAML doc, so `findPositions(graph, …)` could not locate them and routed every diagnostic on a synthetic to the first manifest of the file. `normalizeInlineResources` now stamps each extracted manifest with `metadata.xTeloOrigin = { parentKind, parentName, pathFromParent }`, and a final analyzer pass (`rewriteSyntheticOrigins`) rewrites diagnostics on synthetics by walking the origin chain to the real root and concatenating the parent-relative paths. The IDE's existing lookup-by-resource flow then resolves to the parent doc, and the position-index lookup hits the concrete nested path.

  Telo.Definition template bodies (`resources` / `invoke` / `run` / `provide` on a Definition) are still not walked — that case has a separate CEL-context concern (synthetics extracted from a Definition need the parent's `self` / `inputs` typings during CEL validation) and will land in a follow-up.

- e411584: Completion now works inside `x-telo-ref` slots. Two missing pieces of context made VS Code silent (and the editor app, by extension) when the cursor was inside a slot like `routes[].handler` or `steps[].invoke`:

  - **`navigateSchema` didn't peel `anyOf` / `oneOf`.** Library schemas place the slot's object form inside a combinator branch (`anyOf: [{type: string}, {type: object, properties: {kind, name, inputs}}]`), so the navigated leaf had no `.properties` of its own and `propKeyCompletions` returned nothing. The walker now traverses combinator branches at every step and, at the leaf, unions every branch's `properties` into a synthetic node (intersecting `required`). `lookupRefConstraint` is exported alongside so callers can still see `x-telo-ref` declared next to the combinator.
  - **`detectContext` didn't recognize indented `kind:` lines.** The regex was anchored to column 0 and would only fire for top-level `kind:`. A nested `kind:` inside an inline-resource shape fell through to prop-key completion which suggested it as a key, not a value. Indented `kind:` now returns a `{type: "kind", docKind, yamlPath}` context, `buildYamlPath` descends transparently through `- ` list-item markers so the array's parent key joins the path, and `buildCompletions` calls a new `AnalysisRegistry.userFacingKindsForRef(refString)` to filter the kind list to the definitions that satisfy the slot's `x-telo-ref` (abstract: implementations; concrete: itself). Falls back to the unfiltered list when the slot has no constraint or the ref can't be resolved.
  - **Completion went silent when the cursor sat on an existing property name.** `|version:`, `ver|sion:`, and `version|:` all returned nothing because `isKeyLine` only matched lines that were a bare key (no value), and `extractKeysAtIndent` was self-filtering — `version` ended up in `existingKeys` and got removed from suggestions. The key-line check now fires whenever the cursor is on the key portion of `key: value` (cursor column ≤ colon position), and the existing-keys extractors take a `skipLine` parameter so the cursor's own line is excluded from the "already present" set. Sibling keys on other lines stay filtered as before.
  - **`kind:` line treated as a value slot even when the cursor was on the key.** The detection ignored cursor position and returned `{type: "kind"}` for any cursor column on a `kind: …` line, so `|kind: Sql.Query` and `ki|nd: Sql.Query` both showed resource-kind values instead of suggesting `kind` itself. The check now respects the colon: cursor at or before the `:` falls through to prop-key completion (key-editing); cursor past `: ` triggers value completion. Mirrors the rule used for the rest of the key-line logic.
  - **`kind` / `metadata` were filtered out of root-level prop-key completion unconditionally.** A blanket `if (yamlPath.length === 0 && (prop === "kind" || prop === "metadata")) continue;` hid these even when the cursor was on the very line that owned them — so cursoring on `|metadata:` gave no suggestion to autocomplete the key. The filter is now removed; deduplication is handled by `existingKeys` (which the previous bullet's `skipLine` already excludes the cursor's own line from), so fresh docs still see `kind` / `metadata` on a blank line and existing docs don't see duplicates of keys that live elsewhere.
  - **`buildYamlPath` lost descent through `- key:` list-item headers.** When the cursor sat inside e.g. `routes[].request.method`, the walker stopped at `routes:` and missed `request`, so completion drew from the array-item schema instead of `request`'s. The list-item branch now inspects the post-dash key: when the cursor's current target indent is greater than the key's column, the descent goes through that key (`request` joins the path); when the indents match, the key is a sibling of the cursor's branch (e.g. `handler:` peer of `request:`) and is correctly skipped. `inferIndentForBlankLine` also defers to `character` when the line has whitespace — VS Code parks the cursor at the end of the indent on Enter, so the cursor's column already tells us where the user means to type.

  `packages/ide-support` gained a vitest suite (`tests/completion-anyOf.test.ts`, `tests/completion-build.test.ts`) covering every fix end-to-end.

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
  - @telorun/templating@0.3.0

## 0.11.0

### Minor Changes

- 0f80fc5: `Bench.Suite.scenarios[*]` and `Http.Server.notFoundHandler` follow the canonical sibling shape: `invoke:` describes the dispatch target only; `inputs:` carries the call-time arguments as a sibling. The previously-accepted nested `invoke.inputs` form is gone — the benchmark runtime now reads `scenario.inputs` and the http-server runtime now reads `notFoundHandler.inputs`. Five benchmark manifests, one example, and `apps/registry/telo.yaml` migrated to the sibling form.

  Statically validate CEL expressions inside `Telo.Definition` template bodies. The analyzer now registers `self` (typed from the definition's `schema:`) and `inputs` (typed from `inputType:`, falling back to the `extends:`-declared abstract's `inputType:`) as available variables in `resources:` / `invoke:` / `run:` / `provide:` / top-level `inputs:` / top-level `result:` fields, catching typos at load time instead of first invocation.

  Aligns Telo.Definition's template-body shape with how Run.Sequence steps factor dispatch from data: `invoke:` / `provide:` / `run:` describe the dispatch target only; `inputs:` (values passed to the target) and `result:` (provide-only post-call mapping) live as top-level siblings on the definition. The previous nested `invoke.inputs` shape is gone — the kernel template controller now reads `definition.inputs`, and `modules/sql-repository/Read` migrates to the sibling form.

  Inside top-level `result:`, the `result` CEL variable is typed from the dispatch target's `outputType:`. The produced top-level `result` value is also AJV-checked against the abstract this definition `extends` (`outputType`); top-level `inputs` is AJV-checked against the dispatch target's `inputType` when declared. Mismatches surface as a new `TEMPLATE_TARGET_MISMATCH` diagnostic.

  Adds two reusable context-annotation forms used by the `Telo.Definition` builtin schema and available to any module that needs the same capabilities:

  - `x-telo-context-from-root: "<path>"` — root-anchored navigation (replace semantics), used to type variables sourced from a top-level field regardless of where the CEL appears.
  - `x-telo-context-from-ref-kind: "<refPath>#<field>"` — reads a kind name from `manifestRoot.<refPath>`, resolves it via the definition registry, and returns that kind's `<field>` schema.

  Schema-extracted contexts are now sorted by scope specificity (longest first) so the first-match-wins resolver picks the most-specific context. No existing module relied on the previous ordering (no overlapping scopes), so this change is observably backward-compatible.

## 0.10.1

### Patch Changes

- Updated dependencies [58362c4]
  - @telorun/sdk@0.11.1
  - @telorun/templating@0.2.3

## 0.10.0

### Minor Changes

- 65647e0: Phase 2 inline normalization and Phase 5 reference injection now follow `x-telo-schema-from` indirections, so refs nested inside a sub-schema (e.g. an encoder at `Server.notFoundHandler.returns[].content[mime].encoder`, declared by anchoring at `HttpDispatch.Outcomes/$defs/Returns`) are extracted and injected the same way as locally-declared refs. Previously such slots were silently skipped — inline `{kind: Octet.Encoder}` survived Phase 2 untouched and Phase 5 produced "Encoder ref … is not a live Invocable" 500s at request time. Only static absolute schema-from paths with a dotted alias anchor (the kind owner's import scope) are expanded; relative anchors keep their existing per-resource validation path and remain unchanged.

  - `@telorun/analyzer`: `DefinitionRegistry.expandedFieldMapForResource` resolves schema-from anchors through `aliasesByModule` and merges nested ref/scope entries into the iterated field map; `AnalysisRegistry.iterateFieldEntries` and `normalizeInlineResources` consume the expanded map. `normalizeInlineResources` now accepts an optional `aliasesByModule` parameter.
  - Releases also fix `scripts/publish-packages.mjs`: a single failing manifest push no longer aborts the loop, so every changed module in a release gets a push attempt before the script exits non-zero.

## 0.9.0

### Minor Changes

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

- 50ae578: Unify diagnostic position resolution so the Telo Editor and the VS Code extension report the same line/column for every analyzer diagnostic.

  Previously, the editor's in-memory YAML pipeline projected manifests via `doc.toJSON()` and never stamped `positionIndex` / `sourceLine` onto `metadata`. With those fallbacks missing, `normalizeDiagnostic` collapsed every analyzer diagnostic to `(0,0)` — every squiggle landed on line 1 of the file, regardless of the actual problem location. The VS Code extension didn't have this issue because it goes through `Loader.loadModuleForFile`, which stamps the metadata as a side effect of reading from disk.

  - `@telorun/analyzer`: extract the position-stamping helpers (`buildPositionIndex`, `documentLineOffsets`, `buildLineOffsets`, plus `buildDocumentPositions` / `attachPositionIndex` composers) out of the private bowels of `manifest-loader.ts` and export them. `Loader` itself now consumes the same exported helpers, so editor frontends that parse YAML in-memory can produce identically-stamped manifests without duplicating the offset / AST-walk logic.
  - `@telorun/ide-support`: `NormalizedDiagnostic` now carries the original `data` field through normalization. Editor UIs (popovers, "at &lt;path&gt;" hints, future CodeAction wiring) can read the analyzer's stamps from a single normalized shape instead of holding a raw `AnalysisDiagnostic` alongside.

### Patch Changes

- 07c881a: Fix: schema-from anchors that reference an imported library's alias now resolve correctly when validation runs through `StaticAnalyzer.prepare()` (the kernel-boot path), not just through `analyze()`.

  `AnalysisRegistry` now stores `aliasesByModule` (per-library alias scopes for `Telo.Import`s forwarded from inside imported libraries) alongside its existing `aliases` field, and exposes it via `_context()`. `StaticAnalyzer.analyze()` writes into the registry's map instead of a local one, so populations persist across the `analyze() → prepare()` sequence the kernel runs at boot. `prepare()`'s `validateReferences` call now sees both alias scopes and can resolve aliased `x-telo-schema-from` anchors like `"HttpDispatch.Outcomes/$defs/Returns"` (where `HttpDispatch` is an alias declared inside http-server's library, not the consumer's manifest).

  Before this fix, the schema-from anchor on `Server.notFoundHandler.returns` / `.catches` (added in the http-dispatch carrier POC) silently worked only when validating http-server's own `telo.yaml`. The same fields in user manifests that imported http-server would have failed with `SCHEMA_FROM_MISSING_PATH: cannot resolve alias 'HttpDispatch.Outcomes'` — but no test exercised that path because no test fixture used `notFoundHandler` with a carrier anchor. The bug surfaced when migrating `Api.routes[].request` to the same anchor pattern.

  No behavioural change for manifests that did not use forwarded-library schema-from anchors.

- Updated dependencies [f1c35bc]
- Updated dependencies [47f7d83]
  - @telorun/sdk@0.10.0
  - @telorun/templating@0.2.2

## 0.8.1

### Patch Changes

- 30bcfef: Catch references to nonexistent step results in Run.Sequence-shaped manifests at static-analysis time.

  Two analyzer gaps let a broken CEL chain like `steps.parseManifest.result.docs[?0].?kind` slip past `telo check` and only fail at runtime with `No such key: parseManifest`:

  - `@telorun/analyzer`: `buildStepContextSchema` registered every named step in the steps map, including control-flow wrappers (`try`, `if`, `while`, `switch`, `throw`) that never produce a result. With a permissive `result: { additionalProperties: true }` placeholder under each wrapper, the chain validator treated every typo or stale reference as valid. Now only steps that carry an `invoke` field register a result-producer entry; wrappers are still descended into via `x-telo-topology-role: branch`, so their inner invokes are unaffected.
  - `@telorun/templating`: `extractAccessChains` only descended into `node.args` when it was an array. cel-js represents unary operators (`!_`, `-_`) with a single `ASTNode` directly in `args`, so any chain inside `!(...)` or `-(...)` was dropped from validation. The walker now also descends when `args` is a single `ASTNode`.

  Both fixes are needed for the typical "negated optional-access chain in a try-wrapped step" pattern (e.g. an `if: "${{ !(steps.<wrapper>.result.docs[?0].?kind ...) }}"` predicate).

- Updated dependencies [30bcfef]
  - @telorun/templating@0.2.1

## 0.8.0

### Minor Changes

- 88e5cb4: Introduce per-property templating engines via YAML tags. New `@telorun/templating` package owns the shared CEL core (compile, chain validator, walker, environment) and a pluggable engine registry. Two built-in engines ship: `!cel` (single CEL expression — no `${{ }}` wrapping) and `!literal` (opaque text — no interpolation, no analysis). Untagged `${{ }}` strings continue to compile as CEL exactly as before. The kernel, analyzer, telo editor, and VS Code extension now share one source of truth for engine registration and YAML tag parsing.

### Patch Changes

- 88e5cb4: Schema validation now substitutes `!cel` / `!literal` tagged sentinels with type-appropriate placeholders, the same way it already does for untagged `${{ }}` strings. Previously a tagged scalar against a typed field (e.g. `instructions: !literal "..."` on `type: string`) emitted a spurious `SCHEMA_VIOLATION` because the parsed sentinel object didn't match the declared type.
- Updated dependencies [88e5cb4]
  - @telorun/templating@0.2.0

## 0.7.0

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

## 0.6.1

### Patch Changes

- 40ae3ea: Recurse into nested step arrays via `x-telo-topology-role` annotations (`branch` / `branch-list` / `case-map`) when building the `steps.<name>.result` CEL context for kinds that opt into `x-telo-step-context`. Previously the analyzer hardcoded a fixed set of `Run.Sequence` field names (`then` / `else` / `do` / `catch` / `finally` / `try` / `default` / `cases`) and never descended into `elseif` branches at all — so step names defined inside `elseif` were invisible to later `${{ steps.X }}` references, producing spurious `CEL_UNKNOWN_FIELD` diagnostics. The recursion is now schema-driven: `elseif` is covered, and any future composer that tags its branch fields with the same roles works without analyzer changes.
- 0335074: Surface a clear error when a `Telo.Import` target does not resolve to a `Telo.Library`. Previously the loader silently dropped the import when the fetched manifest contained no library doc, which produced misleading downstream `UNDEFINED_KIND` diagnostics on every kind the import was supposed to provide. Now the loader throws with the resolved URL and the kinds it actually found, so the failure points at the real cause. The built-in `RegistrySource` additionally detects S3/R2-style XML error bodies served with a `200` status and surfaces the upstream code/message rather than letting the body parse as YAML.

## 0.6.0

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

- Updated dependencies [b62e535]
  - @telorun/sdk@0.7.0

## 0.5.0

### Minor Changes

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

## 0.4.0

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

### Patch Changes

- 80c3c03: Two follow-up fixes uncovered while building `@telorun/ai-openai` against the alias-form `extends` pattern from PR #37:

  - **Kernel:** `Telo.Import` controller now resolves relative `source` paths against the manifest's own stamped `metadata.source` instead of the parent module context's source. When a Telo.Library imports another library via a relative path, that path is written relative to the declaring library's file — not relative to whatever root manifest happens to load the chain. Without this fix, nested transitive imports would resolve against the wrong base directory at runtime (the analyzer was already correct).
  - **Analyzer:** `loadManifests` now forwards `Telo.Import` docs from imported libraries into the analysis manifest set, and re-stamps `resolvedModuleName` / `resolvedNamespace` on Telo.Import docs that re-encounter an already-loaded import URL through a different chain. Required so alias-form `extends` declarations inside imported libraries (e.g. `ai-openai/telo.yaml`'s `extends: Ai.Model`) resolve through the library's own `Telo.Import name: Ai`, even when the consumer doesn't import `Ai` directly.

  No behavioural change for existing modules — both fixes only affect cases that were already broken at runtime or that previously emitted spurious `EXTENDS_MALFORMED` diagnostics.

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

- Updated dependencies [f76dd0f]
- Updated dependencies [fc4a562]
  - @telorun/sdk@0.5.0

## 0.3.0

### Minor Changes

- c97da42: Add `AnalysisRegistry.validUserFacingKinds()` and `AnalysisRegistry.suggestKind(badKind)` for editor hosts and diagnostic enrichment. The `UNDEFINED_KIND` diagnostic now appends a `Did you mean '…'?` hint when a close-by valid kind exists (Levenshtein over the alias-form kind list, case-sensitive) and stamps `data.suggestedKind` on the payload so editor hosts can wire CodeActions without re-running the search. The previous verbose `Known imports: … | kinds: …` suffix is removed; CLI users get the concrete suggestion instead.

### Patch Changes

- e35e2ee: Add `AnalysisRegistry.aliasesFor(moduleName)` (and the underlying `AliasResolver.aliasesFor`) so callers can convert a canonical kind key (e.g. `http-server.Server`) back into its user-facing import alias form (e.g. `Http.Server`). Used by the VS Code extension to stop suggesting invalid canonical kinds in `kind:` autocomplete.

## 0.2.1

### Patch Changes

- Updated dependencies [3c4ac58]
  - @telorun/sdk@0.3.2

## 0.2.0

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
  - @telorun/sdk@0.3.0

## 0.1.4

### Patch Changes

- Automated release.

## 0.1.3

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/sdk@0.2.8

## 0.1.2

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/sdk@0.2.7

## 0.1.1

### Patch Changes

- Automated release.
- Updated dependencies
  - @telorun/sdk@0.2.6
