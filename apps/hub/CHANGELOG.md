# Changelog

## 0.44.0 - 2027-01-02
### Added
* Breaking: the authoring guides write a need read as `needs.<name>`, not `resources.<name>`, as the telo that refuses the old spelling requires.
* The `build-ui` guide covers page titles, `Ui.Card`, `style: stat`, an overview page, what is drawn without being written, and `delete` on `CrudUi.Admin`.
* The hub answers `GET /access` for a publisher's API key and lists `authorization` in `/.well-known/telo-hub`.
### Fixed
* `…/x@1.2.0` and `…/x` are one module, and a temporary module registry outage answers `POST /register` with `503` instead of `400`.

## 0.43.0 - 2026-12-31
### Added
* A `purpose` filter on the hub's reads; modules whose `metadata.purpose` is `example` or `starter` are now left out by default.
  - `purpose` on `/search/*`, `/refs`, `/categories`, `/publishers`, `search_resources`, `list_categories` and `suggest_module_refs` selects modules by their declared purpose.
  - `solution`, `example` and `starter` are always accepted; another undeclared value is refused with `ERR_UNKNOWN_PURPOSE`.
  - `/search/modules` counts the examples and starters it left out as `hidden.purpose`.
  - The `400` for an unknown category or purpose carries its `code`.
* The build-ui guide covers charts, dashboards, filters kept in a page's address, Ui.Grid and Ui.Collapsible; the design-library guide says a part written inline in a kind's body follows its own kind.
* The `guide_build_ui` guide covers private conversations, `conversation: latest`, `messageContext` and showing a chat on another site.
* The hub's interface-building guide lists Ui.UnionField, the form field entering one of several record shapes.
* The interface-building guide shows a custom component with an address as a property and unsaved input held by `holdUnsaved()`, and the library guide shows a code only one input raises.

  - The library guide says a child kind setting that input itself cannot be supplied to a library input of its parent kind.
### Fixed
* The advisory pass no longer fails when a tracked version is dropped while it runs.

## 0.42.0 - 2026-12-29
### Added
* The build-ui and design-library guides show every node and navigation entry as a kind and say how a library exports its own element.

  - The design-library guide covers a screen part extending Ui.Element, and exporting a kind where it reads a root its placement binds (x-telo-context-from-referrer "*")
  - The build-ui guide spells nodes, list columns and navigation entries as kinds, with Ui.Placement for style, when, visible and fill
* The interface-building guide of the hub says what a chat page shows for an agent's background tasks with no field to write.
* The library design guide says a blueprint serving HTTP requires `authentication` and forwards it to its mount, typed `telo://Http/Authentication`.

## 0.41.0 - 2026-12-26
### Added
* The `guide_build_ui` and `guide_design_library` guides teach routers, menus, named inline pages and exporting a `Ui.Router` kind for a feature of several pages.
* The library-design guide covers declaring a hazard, a mark and a repeated slot.
* The library design guide says how a host supplies a need type of your own: from a provisioner application its admin registers as an offering.
### Fixed
* Importing `hub-registry.yaml` without an `ingestRev` now defaults it to 15, matching the hub's ingest pipeline, so failed versions are no longer re-armed under a stale revision.

## 0.40.0 - 2026-12-23
### Added
* The hub announces its manifest caches at `GET /.well-known/telo-hub`, read from the new `MANIFEST_CACHES` variable and the chart value `manifestCaches`.
* The hub chart carries the site as web.*, on by default: set web.hubBrowserApiOrigin and a web route host or web.enabled=false; service.port is removed.
### Fixed
* search_resources lists a kind that extends only a built-in role such as Telo.Operation as a hit of its own with its module and version, and no longer repeats the role as its extends.

## 0.39.0 - 2026-12-21
### Added
* Authoring guidance teaches that drawn interface kinds are `Telo.Component`s and that a custom composite writes `invoke:`.
* SEED_REFS takes local patterns such as `./modules/**` (with ALLOW_LOCAL_REFS), seeding every module directory they match; one matching none stops the boot with ERR_SEED_PATTERN_UNMATCHED.
* The build-ui and design-library guides cover Ui.RepeaterField and exporting a named shape through exports.resources.
* The hub's API, MCP tools and database call a kind's role `role`, replacing `capability`.

  - Breaking: read `role` instead of `capability` in every response; it is `null` where a kind reaches no role.

  - Every tracked version is re-read, and one whose origin `telo` reports no `kinds` fails ingest with INGEST_KINDS_MISSING.
### Fixed
* A module with more than 32 entries gets its semantic search vectors from an embeddings server that limits a request's size; EMBEDDER_BATCH_SIZE (default 32) sets how many inputs one carries.

## 0.37.0 - 2026-12-16
### Added
* /register/status no longer returns nextAttemptAt: a failed module is read again when its digest, INGEST_REV or the hub version changes.
### Fixed
* A module version that failed to ingest is read again once when the hub version or INGEST_REV changes, not on every pass; an unreachable origin is retried inside the run.

## 0.36.0 - 2026-12-13
### Added
* Ingest reads the `reexports` member of `telo module manifest --json` and registers every owner it names; `get_kinds` on a backend answers a re-exported kind from its owner at the version the backend pins (`re-exported from`, `, definition not indexed` until the owner is indexed) and on an owner's kind says `re-exported by`; `search_resources` hits carry `reexportedBy` and `find_implementations` rows `reexportsFrom`. Ingest revision 14 re-reads every version; a library that re-exports while the CLI reports no `reexports` fails its ingest with INGEST_REEXPORTS_MISSING.
* The build-ui guide covers inline fields and writes ordered by the paths they name, and no longer mentions `concurrency` on `Ui.Mutation`.
* The design-library and write-integration-tests guides teach reexport: true: a backend re-exports its contracts' selection instead of hand-listing kinds, and tests import the backend alone.
### Fixed
* The integration-test guide says a Studio session where it said a runner session: where a test finds the container engine a session gives it.
* The library design guide's outbox example uses `QueueSql.TransactionalEnqueue`, renamed from `QueueSql.Enqueue`.

## 0.35.0 - 2026-12-07
### Added
* The build-ui authoring guide teaches the collection source and endpoint model: screens name a Ui.CollectionSource, relations name a Ui.CollectionEndpoint, and a collection's label and query.search are the default for how a related record is shown and searched.
* The build-ui guide covers uploading files with `Ui.FileField`: a byte-stream property or a list of them, a button or a dropzone, the browser's checks, the drop anywhere on the window and the multipart body.
* The library design guidance covers events a contract library declares for its implementations to announce: that library is lifecycle: shared, the implementing kind announces from its template body, and the application declares no emit.
* The library design guidance states how a backend module re-exports its contracts — every concrete kind with a reference slot for the backend's kinds, every shape those kinds name and every instance the contract exports, never an abstract — that a re-export keeps the owner's identity, and that a name is exported once per list.
* The library design guide covers reference slots whose holder passes arguments itself and paths read through a type.
* The library design guide covers x-telo-synthesized-schema, x-telo-property-name-of and a rule's kinds: with satisfies.
* The library design guide names the `stringify` schema-expression operator.
* The library design guide tells a library generic over a store to key its zone on the store and have the store kind enlist its connection.
* The stored application contract's ports carry the application protocol, transport and exposure; ingest revision 13 re-reads every tracked application so a stored port reads back in the new entry shape.

## 0.34.0 - 2026-12-05
### Added
* `GET /implementations` and a `GET /search/modules` hit's `implementations` now answer the transitive implementation-of relation (any module, never an abstract, derived at query time). The MCP `find_implementations` rows gain `runtimes` and `deprecated`, `search_resources` folds a backend into the abstract it implements as `matchedImplementations`, and `list_libraries` gains `abstracts`.
* The build-ui authoring guide says the Telo.OpenUrl listed after the server opens the address of an optional Telo.PublicUrl need named site, falling back to the server's localUrl.
* The build-ui authoring guide teaches changing a screen's look in one order: the element's own key, then the application's defaults (UiReact.App defaults, replacing pageWidth), then the brand's design tokens, then a stylesheet; pages are full width unless a page writes width: contained, and the width words are sm, md and lg.
### Fixed
* A search filtered by `runtime` now answers the built-in vocabulary's kinds and module under either kernel, on `search_resources` and on `GET /search/resources` and `GET /search/modules`. The filter dropped them before, since the vocabulary records no runtime facts.

## 0.33.0 - 2026-11-29
### Added
* The build-ui authoring guide covers the viewer's time zone: a time node is drawn in the zone the server resolved for the request (request.timeZone) unless the node's own timeZone fixes one.
* The build-ui authoring guide covers toasts: posting one from a write's onSuccess or onFailure list with a View link and an Undo call, Ui.Close, and why a toast must never be the only way to act on an outcome.
* The integration-test authoring guide covers testing against a chosen time: `TELO_HOST_CLOCK_START` in `Test.Suite.env` shifts the kernel clock and every application the test starts reads it.

## 0.32.0 - 2026-11-27
### Added
* Requires the telo release that checks an HTTP route's request and response schemas before the app runs, as the http-server module it is built with does: an older telo no longer selects this version.
* The authoring guidance says a schema's pattern, its patternProperties keys and format: regex are RE2, refused before the app runs wherever a schema is written — an exclusion is written as a positive pattern beside not: — that a field holding JSON Schema $refs telo://manifest#/$defs/JsonSchema7, and that a field holding a path template declares format: path-template.
* The build-ui guide covers writes declared once as Ui.Mutation and run by calls, Ui.Form's onSubmit, autosave and onSuccess, and queries and listings that follow a form through form.
* The library design guide says a library input typed `Text` is judged in the importer's language and read by the library as that importer's `TextRecord`.
### Fixed
* The get_kinds tool description names Self.MutationCall, not the removed Self.BoundAction, as its example of a named shape.

## 0.31.0 - 2026-11-24
### Added
* The build_ui guide teaches that a record's screens are pages: a Ui.Form with record { presentation, key? } and initialValues on a create page and on an edit page reading its record in a query node, the listing's create and edit as presses to a Ui.OpenPage, and any Ui.Surface for the opened page.

## 0.30.0 - 2026-11-22
### Added
* The hub reports the known vulnerabilities of each tracked version and of every module it pins. Ingest stores each version's third-party components, a scheduled pass checks every distinct component against OSV, and get_module, list_module_versions and their HTTP routes serve advisories and advisoriesComplete (an empty list is clean only beside true); get_kinds states them on an # Advisories: line after the import line, never on it. INGEST_REV defaults to 12, so the deploy re-ingests every tracked version once.
* The hub stores one component per package URL, version and revision, reading the vcs_url qualifier of each component of a module's bill of materials — one that does not split into a repository and a full commit is stored with no repository, never failing the ingest — and checks a revisioned component by its commit through Osv.Query, so embedded C code declaring its repository counts toward advisoriesComplete; each stored advisory says whether the version or the commit matched it.

## 0.29.0 - 2026-11-19
### Added
* The `build-ui` guide teaches where a press goes: `to` holding a `Ui.Navigate` or a `Ui.OpenPage` on links, menu items, values, columns, relations, option sources, navigation `link` entries and `onSuccess`, in place of `href` and `onSuccess.navigate`; `press: { to, label }` on the `box`, `stack` and `columns` nodes, `Ui.Listing` and `CrudUi.Admin`; and the listing layout contract `ui_react_layouts-2`, whose records carry their `press`.
* The design-library guide and the authoring primer cover library `migrations:`: when a library author writes one, the `Self.<Name>` rule, the closed `match`, legacy-spelling fixtures under `tests/__fixtures__/manifest-migrations/`, and retiring one as a breaking removal.
* The library-design guidance teaches `x-telo-context-withheld` beside `x-telo-context-from-referrer` — a binding typed where a referrer binds it and refused, with its reason, everywhere else — and an `x-telo-context` at a kind's schema root, in scope at every field and inherited by children extending the kind without `base:`.

## 0.28.0 - 2026-11-15
### Added
* The build-ui authoring guide describes composable pages: a UiReact.App layout of header, aside and footer, panes (Ui.Navbar, Ui.NavigationColumn), per-page layouts, the title text style, Ui.Aside inside Ui.SplitView and the static check that every linked page is listed.
### Fixed
* The embedder client retries a failed embeddings call twice with a short backoff, so a search no longer fails with ERR_MODEL_TIMEOUT on one slow response.
* The hub indexes final module versions only: a prerelease version is never listed, and one already indexed is removed on the next reconcile pass.

## 0.27.0 - 2026-11-12
### Added
* The design-library guide teaches x-telo-context-from-path-template, typing a binding as the variables of a path template the resource holds, completedWhen on x-telo-ref and pointer $ref reuse of a closed shape's members; the build-ui guide teaches page variables and params, reloadEvery, the markdown, time and button nodes, Ui.BoundAction, list styles, relative filter values and Crud.Reader over a SELECT with scope.

## 0.25.0 - 2026-11-11
### Added
* Imports of workspace modules are relative paths in the source tree; the published form is written at release.

## 0.24.0 - 2026-11-09
### Added
* The build-ui guide teaches search in a filter bar: a collection's query.search and the search= request parameter, the bar's search, the Ui.SearchBoxPlacement search box with its typed filter tokens, and show, controls and summary written on the filter placement.

## 0.23.0 - 2026-11-08
### Added
* A publisher's API key sent as Authorization: Bearer <key> to POST /register skips its per-address rate limit when it grants register:unlimited; a key that is presented and refused is answered 401, never served anonymously. Keys are stored as digests in the hub's own database and issued, listed and revoked with admin.yaml (telo run admin.yaml issue|list|revoke), a separate application the image warms beside the hub so it runs offline in the hub's container.
### Fixed
* The built-in vocabulary is never tracked at a release-candidate tag, so the newest telo the hub knows, and the default of get_kinds, is always a final release.

## 0.22.0 - 2026-11-06
### Added
* The build_ui, design_library and write_integration_tests guides are written for any reader and are published on telo.run as well: exact schemas and imports lines are pointed to on the hub, with get_kinds named as the MCP route to them.
* The design_library guide teaches declaring the codes a mount raises, referrer-typed nullable bindings, outputTo, the reserved issuer key and coReferrers on a resource rule.

## 0.21.0 - 2026-11-04
### Added
* The build_ui guide drops UiReact.App's words: and teaches translating ui's own texts by listing its shipped Ui.*Translations, and rewording one key with a Ui.Translations of the application's own.
* The build_ui guide teaches translating a UI through the application translations: block.
* The library-design guide describes splitting a SQL-backed store into a generic, a -sql and per-engine modules, and where a rule over the stores sharing one table is declared.

## 0.20.0 - 2026-11-01
### Added
* An application's contract carries its requiredness: each input's `required` is true only where some configuration of the application requires it, with `requiredWhen` listing those configurations, a `default` is served only where one is declared, and `dimensions` names each key's values and the environment variables it is read from. Ingest revision 10 re-ingests every tracked version to record them, and refuses an application whose `telo module manifest --json` payload carries no `dimensions`.
* An application's reported dimensions carry a member dimension's member, which a reader no longer splits out of the key; INGEST_REV defaults to 11, so the deploy re-ingests every tracked version once.

## 0.19.4 - 2026-10-29
### Fixed
* The library design guide says a library inside an application's directory ships inside that application's artifact.

## 0.19.3 - 2026-10-28
### Fixed
* The integration-testing guide shows a feature library as a plain file beside its application (orders.yaml, imported as ../../orders.yaml from tests/integration/) instead of a directory of its own.

## 0.19.0 - 2026-10-25
### Added
* The library design guide says how a kind declaring a catch list marks its caught code and data with `x-telo-caught-member`.
* The refusals of an unknown telo version, category or entry type carry their words as a display message, with the values they name in `data`.
### Fixed
* get_kinds reads an empty version as the latest, as it already did an omitted one, so a model that fills every tool argument with an empty string gets the definitions instead of being told the ref is not tracked; a ref the hub tracks, asked for at a version it does not hold, is now answered with its latest version and the versions it does hold rather than as an untracked ref.

## 0.18.1 - 2026-10-23
### Fixed
* The reconcile pass reads every version's digest with one `telo module versions --digests` process per module instead of one `telo module digest` process per version, which cut a pass's CPU roughly by the module's version count. It now runs hourly by default (`TRACK_CRON` still overrides it), and the chart requests 1500m CPU.

## 0.18.0 - 2026-10-23
### Added
* The build-ui guide covers navigation icons: an entry's icon is a UiLucide.Icon from ui-lucide — declared inline where one entry uses it, named when several share it — or a Ui.FileIcon, drawn in its text's colour and alone in a sidebar's rail.
* The build-ui guide covers texts over data ({ text, values }), the required words: of UiReact.App, and serving an application translated with translator: and a per-request lang:.
* The build-ui guide covers Ui.Data readers, shown conditions over data, query, values and row, value and list nodes, field shown and Action enabled.
* The build-ui guide describes an action's result and failure trees, onSuccess, concurrency and clearAnswerOn, and row actions on tables and list nodes with their own enabled.
* The build-ui guide describes form field kinds, option sources, groups and kept form state.
* The build-ui guide names the navigation placements — the header, a sidebar collapsing to a rail and keeping its open groups, a menu button's drawer and a bottom tab bar, the last two what a narrow screen uses — and the tabs node, its chosen tab kept in the page address.
* The build-ui guide names ui-react-radix's theme, drawn with Radix, says a theme of your own takes its controls whole or none of them, and says no two entries of a theme's controls implement one control, even one set listed through two aliases.
* The build-ui guide names UiReact.App's header slot: nodes on every page before the title and after the navigation, evaluated per request with no query in scope.
* The build-ui guide's themes section covers theme and brand as two keys: theme: is the required look of every part and its control sets, and tokens: is the brand over it, a closed design-token set or a list chosen per request. It covers control sets: any of the fifteen controls drawn in place may be replaced in any subset, while the nine layer controls (select, multi-select, dialog, drawer, popover, confirmation, menu, tooltip, navigation) are replaced as one unit.
* The design-library guide says an inline declaration holds the kind's own fields, a name among them when the kind declares one, and that { kind, name } for a kind declaring no name field is the removed reference form.
* The design-library guide tells a library that keeps files across restarts to declare a Telo.DurableDirectory need rather than a data-directory variable.
### Fixed
* The build-ui guide counts nine layer controls, Navigation among them, replaced by a control set as one unit.
* The build-ui guide's address rule and examples now serve the API under the application's mount: mounted at /admin, an app-relative source.basePath or source.path is requested under /admin, so the example mounts the API at /admin/api/tasks, and Crud.Ui's basePath is its path under the application's mount.

## 0.17.1 - 2026-10-19
### Fixed
* get_kinds finds a definition whose kind: or metadata.name is a quoted YAML scalar, where it answered NOT DEFINED beside an export list naming the kind (http-client's Client and Request). get_kinds takes implementation: true for debugging an inherited kind: each document keeps its base:, controllers: and template body, and a base: kind's parent is returned too.

## 0.17.0 - 2026-10-18
### Added
* The database is the application's databaseAccess need (Postgres.DatabaseAccess, asking for pgvector), still read from DB_CONNECTION, so a server without the pgvector extension refuses to start with ERR_NEED_UNMET instead of failing at the first vector query. The server binds its port under listen:, as http-server 0.38.0 requires. Requires telo >=0.117.0.
* The hub tracks the built-in vocabulary every telo release publishes, at BUILTINS_REF (default oci://ghcr.io/telorun/telo), registered on every boot before SEED_REFS: a Telo.Builtins root is indexed (root kind Builtins, no runtime facts) and registrable there and refused with INGEST_ROOT_KIND_UNSUPPORTED anywhere else. Search hits and list_libraries entries from it carry builtin: true. get_kinds takes a telo version and reads every built-in at it (the latest tracked by default), heads the vocabulary's own kinds with a no-import line, closes every answer over the schema fragments, value types, zone attributes and formats it names, and refuses an untracked version (ERR_UNKNOWN_TELO_VERSION); its telo argument is a release as telo --version prints it, never an X+unreleased build, whose built-ins come from that CLI's telo builtins. Need types are indexed as kinds, with the runtime reach the CLI reports for them (the kernels serving need types, nodejs today), so a runtime filter selects them; an extends or replacedBy prefix of Telo resolves to BUILTINS_REF and a module's own name to the module, where Telo used to leave the ref empty. Ingest revision 9 re-ingests every tracked version once.

## 0.16.0 - 2026-10-17
### Added
* The MCP endpoint serves its three authoring guides as argument-less tools a model calls — guide_build_ui, guide_write_integration_tests, guide_design_library — instead of as prompts, which an MCP client offers only to its user, never to its model. The server instructions name the guide tools first and stay within 4096 characters, past which Claude Code cuts them, and serverInfo reports the hub's own version instead of a fixed 0.6.2.

## 0.15.0 - 2026-10-14
### Added
* The MCP endpoint serves three authoring guides as prompts — build_ui, write_integration_tests and design_library — each answering one user message with the guide's text (at most 32768 UTF-8 bytes), and the server instructions name them.

## 0.14.0 - 2026-10-13
### Added
* A Helm chart, apps/hub/chart, published as oci://ghcr.io/telorun/charts/hub at the hub's own version. It deploys the hub alone as one unprivileged instance; the database, the manifest bucket and the embeddings server are supplied, and every credential is read from a named Secret.
* Discovery tools shaped for a model's context. The search_resources tool takes several queries in one call (queries, each answered under results) and a limit per query (default 8), groups hits under the module that owns them so a module's ref, version and description are stated once, and leaves out members that say nothing. New get_kinds tool returns the definitions of exactly the kinds named, across modules, with each module's imports line (ref, version and integrity pin), the shapes and parent kinds a definition references, and no controllers. New list_libraries tool lists every tracked library in one line each, optionally for one publisher. Search ranking gains an identity arm: a query spelling a module and kind name (http server) leads with that module's kinds. Breaking: the search_resources tool no longer answers a flat hits list with the categories facet on every response; read results[].modules[].hits, and list_categories for the facet. The HTTP search routes are unchanged.
* Four additions to the discovery surface. GET /search/modules and /search/resources (and the search_resources tool) take publisher, narrowing to the modules whose module.publisher equals it; the new GET /publishers lists the publishers that hold a searchable module with their module counts. GET /search/modules takes sort (relevance, name, recent), where recent orders by when the hub first tracked the listed version and each hit carries that instant as module.trackedAt. Both parameters are echoed in the response, so a caller can tell a hub that applied them from an older one that ignored them. The new GET /module/manifest serves a tracked version's telo.yaml as text. Ingest now records what each version imports: /module and get_module carry imports and a dependents count, and the new GET /dependents and find_dependents tool list the modules importing a given one. INGEST_REV defaults to 7, so the deploy re-ingests every tracked version once.
* GET /search/modules takes deprecated and contractOnly (include, the default, or exclude), applied before the page is cut, so total and every page count what is listed; the response echoes both and reports what they left out as hidden.deprecated and hidden.contractOnly. total is now reported for a page with no hits. GET /dependents is paged with limit (1 to 100, default 50) and offset and reports total; find_dependents takes the same two arguments and returns each importer as ref, name and a one-sentence summary instead of its whole description. The search resource refuses a sort outside relevance, name and recent for every caller, not only on the HTTP route.
* The embedder is configurable: EMBEDDER_MODEL, EMBEDDER_DIMENSIONS, EMBEDDER_QUERY_PROMPT and EMBEDDER_PASSAGE_PROMPT name the model, its vector length and its prompt wrappers, and an optional EMBEDDER_API_KEY is sent as a bearer token to an embeddings API that asks for one. The defaults are embeddinggemma-300m's and no key, so an existing deployment is unchanged. Changing the model, the vector length or a wrapper is a re-embed of the whole index.

## 0.13.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.12.0 - 2026-10-03
### Added
* New `GET /modules` lists every module the hub can describe with its latest version, paged by a stable sequence number, so sites can build complete sitemaps of the catalogue.
* The hub registers and indexes Telo applications. `POST /register` accepts a root `Telo.Application` as well as a `Telo.Library` (anything else is refused naming the root kind); an application is tracked, pinned and cached like a library and indexed by its declared `variables` / `secrets` / `ports` contract, which `/module` and `get_module` return as `application` (null for a library; no secret value is ever stored or served). `/search/resources`, `/search/modules`, `/categories` and the `search_resources` / `list_categories` tools take an `entry` filter (`kind`, `instance`, `application`; default `[kind, instance]`, so no application displaces an existing result); `runtime` combined with `application` is refused as `ERR_RUNTIME_FILTER_UNSUPPORTED`, and `/refs` / `suggest_module_refs` never list an application. Breaking: `TELO_BIN` is replaced by `TELO_COMMAND`, a JSON array (default `["telo"]`) naming the telo the origin reads run, which must be the hub's own generation; the development image points it at the checkout's CLI. `INGEST_REV` defaults to 6, so the deploy re-ingests every tracked version once: a version's root kind can only be learned from its manifest, and applications seeded earlier had their own kinds stored as exported.

## 0.11.0 - 2026-09-24
### Added
* Search ranks exported instances exactly as it ranks kinds: each is embedded and matched, and a hit on /search/resources, search_resources or a module hit's matchedKinds carries entry (kind or instance), name, kind and kindRef. The separate instances list on /search/resources and search_resources is removed; its entries are now hits. A module that only packages ready-made instances, such as one module per OCR language model, is a search result like any other; matching instances of one kind fold into the best-ranked hit as siblings, and so do modules whose every match is one. A module hit lists its implementations, the modules extending its kinds, and a kind is also found by the words of the contract it extends. Instances are also reached from the kind they instantiate: GET /instances and the new find_instances MCP tool list every instance of a kind across modules, and every kind in a search hit or on /module carries an instances count. /categories counts only modules that export a kind or an instance. Existing versions pick up the kind owner on their next ingest; INGEST_REV now defaults to 5, which re-embeds every module. /module and get_module now also list the kinds a module re-exports from an import, marked reexported and described by their owning module, and every listed kind carries its owner's ref; re-exported kinds are not search hits. The web module page shows re-exported kinds and expands a kind's instances. The authoring agent's primer uses find_instances.
* SEED_REFS may name a ./-relative module directory read from the hub's own disk when ALLOW_LOCAL_REFS is true, recorded under a new local transport; the compose stack uses it to index the checkout's unpublished modules. A local module's relative imports are resolved against its own ref, so its extends targets and instance kind owners link to the modules seeded beside it. POST /register still refuses a path. A seed entry that is neither oci://, https:// nor an accepted local path now stops the boot with ERR_INVALID_MODULE_REF instead of being recorded as a url module.

## 0.10.0 - 2026-09-22
### Added
* Five new MCP tools mirror the hub's keyed-read HTTP routes: get_module, list_module_versions, find_implementations, list_categories, and suggest_module_refs.

## 0.9.1 - 2026-09-19
### Fixed
* The hub declares the telo release it is actually readable by: 0.87.0 refuses nine of its routes, reading a CEL condition or a computed Retry-After against the scalar the shape declares, and 0.88 and 0.89 still refuse a module it imports. The authoring agent's primer gains the pattern for running and conversing with an application.

## 0.9.0 - 2026-09-17
### Added
* search_resources and GET /search/resources return an instances list beside the kind hits: exported resources whose name or description matches the query, each as { name, kind, description, module: { ref, version, name }, score }, so a ready-made function such as hmacSha256 is found by what it does even when its kind is unexported or a built-in Telo.Function. The kind hits keep their shape; instance matching is lexical, runs only for a non-empty query, and follows the category and runtime filters through the instance's kind where its own module declares that kind, and through the module's categories otherwise. The ingest revision moves to 2, so every tracked version is re-ingested once to record which instances are of the module's own kinds.
### Fixed
* An exported Telo.Function instance is indexed with its kind and metadata.description like an exported instance of a module-defined kind; it used to be recorded with both empty because every built-in document kind was skipped. Existing versions pick it up on their next ingest (raise INGEST_REV to re-ingest them all).

## 0.8.0 - 2026-09-07
### Added
* The hub is now a composition root over six libraries — schema, origin, ingest, search, catalog and registry — each handed the one connection, bucket, embedder, vector index and shell host it needs, so a change is read against one concern instead of a 2600-line file. Ingest is a durable run per module version: the manifest read, the bucket write and the relational writes are recorded step by step, the writes commit as one transaction on the connection the journal records through, and a transient origin failure parks rather than sleeps. POST /register answers 202 and schedules the work instead of ingesting inside an anonymous request; GET /register/status?ref= reports progress. A new version_ingest table decides what is due and mints each attempt's identity in one write, so two concurrent passes collapse to one run and a failed attempt never burns the id its retry needs. TRACK_INTERVAL and TRACK_LOOP are replaced by TRACK_CRON and TRACK_ENABLED, and INGEST_REV is the whole-registry re-ingest control.

## 0.7.0 - 2026-09-03
### Added
* BREAKING. The Telo HTTP registry is gone, so the hub no longer tracks bare `<namespace>/<name>` refs. `/register` now requires an `oci://` or `https://` scheme on the submitted ref, and the transport a registration records is `oci` or `url`. A migration DELETEs the rows already stored under transport `registry` and adds the CHECK constraint the column never had. Deleting is the honest option rather than filtering them out of reads: those refs resolve nowhere, so `telo module versions` on one exits non-zero and the row fails every tracking pass forever, while leaving them readable means search and `get_module_manifest` hand a caller a ref they cannot import — worse than a 404. The delete cascades to `module_versions`, `resource_kinds` and `module_resources`; rows orphaned in the pgvector backend's own table are left alone, since the hub does not reach into it and the RRF query joins vector ids back to the relational rows, so an id with no row yields no hit.

## 0.6.6 - 2026-08-30
### Fixed
* Both apps declare an `Http.Client` account — bearer token where there is one, no credential where the endpoint needs none — and reference an `Http.Request` from their model resources, which is what `openai@0.2.0` requires. They were left writing the removed `apiKey:` field when their pins moved, so neither could boot. The hub's embedder keeps its own base URL, which now sits on the client rather than on the model.

## 0.6.3 - 2026-08-16
### Fixed
* Import pins moved to the current module releases

## 0.6.2 - 2026-08-15
### Fixed
* A `category` outside the declared vocabulary silently selected nothing, and an empty hit list is indistinguishable from "no such kind exists" — the hazard `runtime` is enumerated to avoid, which an open vocabulary cannot fix with an enum. On both /search/resources and /search/modules an unknown category is now a bad argument (400 / JSON-RPC -32602) naming the real slugs; a known one that selects nothing for the query re-runs the search unfiltered and reports `categoryFilterDropped`; and every response carries the `categories` facet, so one search teaches the vocabulary instead of leaving a caller to guess it. One resource now owns "what slugs exist" — it answers /categories and backs the guard, over the union of module-level and kind-level categories, so the hub can no longer reject a slug it advertises.## 0.6.1 - 2026-08-11
### Fixed
* Search reports total as an integer instead of a double. The count came back from the query as a 64-bit integer and was cast to a double only because a CEL integer could not previously reach the JSON encoder; both branches of the fallback now stay integers. JSON has one number type, so the wire value is unchanged.## 0.6.0 - 2026-08-03
### Added
* Runtime, language and deprecation facets, plus a module detail route. resource_kinds gains runtimes/languages/portable and a resolved deprecation (reason + replaced_by_ref/replaced_by_kind, resolved through the declaring manifest's imports exactly as extends is); module_versions gains homepage, deprecation, a languages list, a portable flag, and the runtime roll-up as `runtimes` (every kernel with at least partial reach) plus `runtimes_full` (the subset covering every kind) — split so a filter reads one column while a UI can still say "Rust (partial)". All of it comes from `telo module manifest --json`, so this app parses no PURLs: the mapping from a controller PURL to the kernels that can load it is loader knowledge, and a second copy here would drift. Publisher is derived from the ref by a new `module_publisher(ref, transport)` function rather than declared — ownership is a property of the host, and a `url` module is attributed to its host alone since its path segments are a directory, not an organisation. /search/resources, /search/modules and the search_resources MCP tool take a `runtime` filter (`nodejs`, `rust`); a portable kind satisfies every runtime. New GET /module returns everything a module page renders in one call — metadata, every exported kind with its own runtime and deprecation, exported instances and the tracked version list — keyed by ref and able to serve a non-latest version, neither of which a search hit can do. `module_versions.runtimes` is nullable and NULL means "never asked", so versions tracked before this backfill themselves on the next sync pass with no separate job. Whether the block was ASKED for is recorded separately (`runtimes_asked`) from the answer, so a hub running against a CLI too old to report it settles in one pass instead of re-entering the whole ingest branch — an origin pull, an R2 put, a kinds and resources rewrite, and a vector purge plus re-embed — on every pass forever. The runtime filter is enumerated (`nodejs`, `rust`) on both HTTP routes and the MCP tool, so a wrong value is a 400 rather than a near-empty result set that reads as "no such module"; the labels match an `imports:` entry's `runtime:` field rather than coining a third spelling for the same two kernels.

Export lists on a /search/modules hit now carry full detail instead of bare names, so a client can preview any kind or instance of any result without a second request — which is what makes scanning results cheap. `exportedKinds` entries become objects (capability, description, extends, runtime, deprecation) rather than strings; `matchedKinds` stays separate because only it carries a relevance score. `exportedResources` entries likewise become objects, gaining the `kind` each instance instantiates and that instance's own description, read from its declaring doc (`module_resources.kind` / `.description`) — a bare name told a reader they could write `!ref Alias.writeLine` but not what they would get. Both are empty for a re-export, whose declaring doc belongs to another module; the verbatim `declared` entry distinguishes the two.

Module hits also carry the declared `metadata.name` as `name`. It was already stored and served by GET /module but not by search, so a result list had only the ref's last path segment to title a row with — which reads as `telo-s3` for a module that calls itself `S3`, and renders two modules of the same name on different hosts identically. Display identity only: the ref remains the locator and a name is not unique across the federation, so a client shows it alongside the ref, never instead of it.
* Relevance floor on the semantic search arm (VECTOR_MIN_SCORE, cosine similarity, default 0.5). An ANN search always returns its nearest topK however far away they are, so a query the index has nothing like still came back with 50 neighbours that RRF ranked and the response presented as answers — "pause execution" returned the timer kind plus an object-storage bucket, a codec and a lease. Matches below the floor are dropped before fusion, so a query with no good answer now returns nothing instead of a page of noise. The floor applies to the vector arm only: the lexical arm has its own gate (a full-text match or a name substring) and thresholding it too would regress the exact-name lookup that hybrid ranking exists to protect. An empty query skips the vector arm entirely, so browsing a category is unaffected. Pinned to the embedding model exactly as the stored vectors are — a different model scores on a different scale, so re-tune alongside a re-embed.## 0.5.0 - 2026-08-03
### Added
* Per-version import integrity. module_versions gains a nullable integrity column holding the `sha256-<base64url>` pin an editor writes into an `imports:` entry, taken from `telo module manifest --json` rather than derived from the manifest text (only the owning transport knows what its own reads verify against). GET /module/versions now returns `[{version, integrity}]` objects instead of bare version strings; `integrity` is omitted for a version nothing can hash. The tracker re-ingests a version whose stored integrity is NULL, so everything tracked before this backfills itself on the next sync pass; a ref nothing can hash records an empty string instead and settles after that one pass rather than re-ingesting forever.## 0.4.0 - 2026-07-20
### Added
* Updated modules to latest version## 0.3.0 - 2026-07-19
### Added
* Index and serve each module's declared repository and license alongside its description, on /search/modules, /search/resources, /refs, and the search_resources MCP tool.## 0.2.0 - 2026-07-18
### Added
* Index a library's exported singleton instances (`exports.resources`), not just its kinds — a new `module_resources` table, surfaced as `exportedResources` on a module search hit and in the hub-web detail drawer. A public surface is two lists, so a module like std/console (which exports no kinds at all, only `writeLine`/`readLine`) previously showed none of its entry points. Search now also returns only exported kinds — one gated out of `exports.kinds` is not importable, so returning it handed callers a reference they could not write.
* Open self-service registration — POST /register validates a submitted module ref (shape gate, then the telo module versions/manifest CLI verbs), registers it, and indexes its latest version inline so a 200 means it is immediately searchable. Rate-limited per client IP (default 5 per 10m, 429 + Retry-After); the periodic tracker stays on as the reconciler and backfills older versions. The browser-facing form is the new apps/hub-web SPA on hub.telo.run.
* Register a library from a direct https:// manifest URL — a third transport (`url`) alongside registry and OCI, cached at `url/<host>/<path…>/<version>/telo.yaml`. Plaintext http and URLs carrying userinfo or a query are refused. Registration now also requires the manifest's root doc to be a Telo.Library — a Telo.Application cannot be imported, so registering one used to store a record that indexed zero kinds.
### Fixed
* GET /module/versions now returns versions newest-first, matching the `telo module versions` CLI verb it mirrors. It previously returned oldest-first, which contradicted the CLI contract and would make an IDE version completion label the oldest version as "latest".## 0.1.0
