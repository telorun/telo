# Changelog

## 0.49.0 - 2026-12-21
### Added
* Forms edit a map of records as a table, the detail panel can be resized, and the canvas shows which boxes are still being updated.

  - A map of records, such as a table's columns, has a row per entry, with its other fields and its `value` / `!cel` pickers under a per-row toggle.
  - Every form drop-down is the Radix select, not the browser's own.
  - The value-tag picker is a compact chip above a block or checkbox, and stays joined to an input or drop-down.
  - Drag the detail panel's left edge to resize it; the width is remembered and a double-click resets it.
  - A canvas box whose change is not drawn yet shows a spinner, and an undo or module bar edit shows "Updating…".
  - A field's info icon shows its description on hover, and a click keeps it open.
* Step, target, route, queue-worker and tool pickers list no drawn kind, and the body pickers of a templated kind offer only the kinds that body accepts.
* Studio shows a kind's role instead of its capability and offers the declarable roles at a declaration's `extends:`.

  - Slot pickers list what `telo check` accepts, and a call to a task has no arguments map.
### Fixed
* A Studio development build on Windows now reads modules from the checkout it is served from.
* Studio fixes forms showing a provider's `!cel` as `[object Object]`, Move inline opening a panel, and a release losing its desktop installers.

  - A provider's `!cel` field, written inline or not, shows its expression instead of `[object Object]`.
  - A box's Move inline button moves the resource without opening the detail panel.
  - The `Set…` entry that did nothing is gone from the value-or-reference drop-down.
  - The fields of a map entry that is an object, such as an index, line up under its key.
  - A release no longer skips the desktop installers when a later step of the Studio server release fails.

## 0.48.0 - 2026-12-20
### Added
* A reference picked on a canvas box (a connection, an entry of a list of tables) has an Edit button that opens the resource it names.
* A Studio URL with ?open= is no longer indexed by search engines (X-Robots-Tag and a robots meta tag set noindex), and /robots.txt answers as plain text instead of the app page.
* The canvas draws inline resources as cards, gains Targets and Exports nodes and template roots, drags steps and cards, the explorer collapses to a rail, and dev builds import checkout modules.

  - Inline resources are drawn as cards inside the slot that holds them; a filled slot shows the name and kind it references.
  - Steps, targets, mounts and list references are blocks that collapse, reorder and remove, with an add button under each list.
  - An Application's canvas draws a Targets node and a Library's an Exports node; drag from it to a resource, or a resource onto it, to add a target or export it.
  - A template's canvas draws its root, and lets you drag inline cards, move body rows, and extract a card to a resources: entry.
  - Drag a step row into an empty branch such as an if without else, or drag an inline card out of its slot to make it a named resource.
  - The explorer sidebar collapses to a narrow rail with the Collapse button at its bottom, and stays collapsed across reloads.
  - A development build imports a checkout module by absolute path (/telo/modules/console) and follows each saved edit to it; Add import adds such hub hits.
  - A created call starts with an empty inputs map, and a named resource's Move inline button says why when disabled.
  - The details panel leaves references and lists to the canvas and groups the rest as Call and Step or Resource and Contract; a call's inputs follow its target's contract and cannot be cleared.
  - Clicking the Targets or Exports title opens no detail panel, since the canvas draws the whole list; a row still opens its own form.
  - Clicking an if, while, switch, try, throw, rethrow or value step opens its own form, where its condition or expression is a CEL field.
  - A form shows descriptions behind an info icon and its value-tag dropdown joined to the control; a call's inputs sit open, and CEL fields expand and are coloured as the source view is.
  - A `!cel` or `!interpolate` value with line breaks is written as a block scalar with \n breaks, and a `!cel` field's trailing whitespace is trimmed when you leave it.
  - Every optional field holding a value has a Clear button that removes its key, including booleans, which show unset or their default instead of false; an emptied number is unset, not null.
  - The add menu on a step, target or mount list offers Empty and, on a step list, if/else, while, switch, try/catch, throw, rethrow and value, each written with its missing parts flagged.
  - The add menu has a filter, and creating a resource opens the Create Resource dialog with search over only the kinds that fit the slot, named and linked or written inline.
  - The Create Resource dialog has a Built-in chip that lists the platform's own kinds, such as Sequence, Value and the sinks.
  - A field whose value is a union of shapes (a path or `:memory:`) offers them in a submenu of `value` in its tag menu, not as tabs; clicking `value` selects the open shape.
  - Boxes nothing connects to Targets or Exports are laid out in columns right of all the others, behind a dashed vertical divider, so they are easy to attach.
  - A shared box is mirrored by a ghost only at calls whose target is more than one column away; a target in the next column gets a real wire.
  - Edges into one box run on tracks of their own instead of lying on each other.
  - The Add target menu no longer lists an "invoke" shape beside Empty and Create new and link it…, since linking or creating already writes the right spelling.
  - The add menu draws its divider only when a list follows the pinned items, and its Create new items carry no + icon.
  - A new resource, named or inline, starts with its kind's required constants, lists and objects (steps: []), as the engine states them; a kind with no engine answer starts empty.
  - A box draws its slots and lists in the order its kind's schema declares them, so a fallback such as the HTTP server's Not Found Handler reads last.
  - The Create dialog takes built-in kinds from the engine's model of the module's own telo version, so Telo.Sequence starts with steps: []; an engine without them keeps the bundled list.
  - A list of entries with none yet (mounts, steps) shows a dashed "empty" placeholder above its add button.
  - A drag lifts a copy of the real card, step or entry and dims its original; drop areas light up for a card or a wire in hand, and a wire shows blue or amber as its drop is valid or not.
### Fixed
* A boot step calling an imported instance now draws that instance on the canvas as a box with its boot badge, labelled by its import alias, instead of leaving the canvas empty.
* A boot step's arguments panel labels its chip with the called kind as written (Console.WriteLine) instead of Telo.Application.
* A localhost link printed in a session run's output now opens the app's address, and one to a port the session does not route is plain text.
* Clicking a boot-invoked imported box, or its play badge, opens that boot step's arguments.
* Opening a boot-invoked box's panel pans the canvas, briefly animated, to keep the box fully visible instead of cutting it off.
* Signing in no longer leaves Run unavailable or ends the debug stream with invalid_dpop_proof.
* Signing out of or removing a control plane first suspends its workspace session, and a sign-out that fails leaves the session to Try again.
* The canvas, module bar, forms, run controls and sessions behave correctly across reloads, removal, reordering, extraction and fitting.

  - Extracting an inline declaration proposes a valid name for its kind, with a numeric suffix (designTokens1, designTokens2) when taken, so one click on Extract succeeds.
  - Extract to a resource from the detail panel on a template entry adds a named entry to the template's resources instead of moving it out of the template.
  - A module canvas opens fitted at a readable zoom (24 px margin, at least 60%), clear of the Add resource button and overlays, keeps its viewport per tab, and no longer refits when the dock toggles.
  - A box just created is revealed below the Add resource button, not under it.
  - A canvas with a step inside a branch list (steps[0].then[].invoke) draws again, and a card in a list inside an entry is drawn under that list's name and in written order.
  - A form field under a key holding a dot shows its diagnostics, and a slot under it is filled at that key.
  - A reference held as a schema to an instance, or in a list's entries, is drawn as a slot with its edge, labelled by the list (Items on a navbar's navigation).
  - Studio's step and target lists, on the canvas and in the detail panel, no longer flag a reference to an imported instance (Console.readLine) as unresolved.
  - Removing a list entry or reordering a row draws at once, Undo draws it back at once, and removal shows a Removed toast with Undo, with Remove apart in red.
  - Every list that takes a new entry has a + on its header opening the Link / Create menu (Add step, named step<N>, on a step list); a trailing + row shows only where an entry with no reference fits.
  - Targets and Exports nodes add an entry by dragging from anywhere on the node, a + circle or the Add target / Add resource button; the node stays pinned and selecting an entry keeps it visible.
  - Every Targets row shows its entry kind as a chip; the title opens the list form, a row's name its entry's form, and its arguments action the arguments.
  - The Targets list form draws each entry as the shape its written value matches, instead of a Reference/Inline toggle.
  - Adding a reference to a tagged list, such as a navigation entry, writes a valid tagged item, and the form edits arrays of tagged object variants (a navbar's Items, Start, End).
  - The reference picker names an imported instance by its alias and kind, and a Listen-style object field renders its tagged members in their editor.
  - Object and map forms keep the entry count clear of Clear, and a reference chip truncates from its end with a full-text tooltip.
  - The form of a kind that inherits through extends shows the inherited fields (a navbar's Navigation and Size), and no form lists fields a tool writes (readOnly) until they hold a value.
  - Forms offer !cel on a step's if, when, inputs, timeout and retry, not name or invoke, and on a module's own fields only where Telo reads them; name and description no longer do.
  - Switching a field to !cel or !interpolate keeps its value as an expression and switching back restores a literal; a !cel scalar such as timeZone opens in its CEL editor.
  - Editing a call's arguments offers each field the mode the analyzer reads there, and the detail panel's step form offers each called step's typed inputs contract.
  - The module bar lists every property of the module's schema except the list the canvas draws as a node, hiding release-tooling or unread fields unless set.
  - The module bar's Time zone, Language and Lifecycle open a control to set the value, and the Metadata form and summary list the keys the file holds, such as title, but no loader stamps or defaults.
  - The Collapse button grays on hover and keyboard focus while the explorer is expanded.
  - A hot reload or remount of the editor no longer suspends the workspace's session; only closing it, Edit only or another server does.
  - A reloaded workspace's session connects, resumes and streams at once, and opening a workspace no longer warns that an application's ports could not be read.
  - Run right after a page reload, on an app whose telo version is still resolving, or on automatic restart waits for the engine's first analysis and starts instead of failing.
  - Run pressed right after a reload no longer fails with "The session is running." or "The session is starting."; it waits for the session and starts.
  - After a reload, a live run shows as the app's run with its output and events; Stop ends it, the run bar and dock show it stopped, and runs cleared from the history stay cleared.
  - A refused debug stream reads the server's own reason, and a session still coming up no longer shows 'The debug stream of <app> ended … HTTP 404'; it opens when the app is served.
  - Starting or resuming a session no longer raises a debug-stream toast, and a dropped debug stream reconnects from its last frame.
  - A module the telo engine cannot analyse shows the reason instead of "Analyzing module…" forever, and Run shows it as the dock's blocker.
  - The run dock no longer shows a green EXITED 0 beside a failed run: a run whose generation failed reads Failed, with the reason as its tooltip.
  - The dev server follows a rebuilt telo engine without a restart: it reloads onto the new file and answers 404, not the page HTML, for a stale engine file name.
  - The telo version menu names a pinned local engine "0.144.0 (local)" after a reload too, not "0.144.0+unreleased" until opened.
  - Removing, reordering and undoing on the canvas draw in the click's own frame, and only the boxes whose drawing changed re-render; layout runs in a background worker.
  - The canvas draws each Targets and step entry's call as a full-width slot: a reference shows its name and kind, an inline card overhangs the node's edge, and each slot collapses.
  - Edits made in quick succession (canvas moves and removals, form edits, undo, redo) all land in order and none overwrites another; Redo draws at once, as Undo does.
  - The canvas draws a declaration written inline in a type slot (`inputType`, `model`) or at an entry's other sites (a mount's `guard`) as a card in that slot; it was not drawn at all.
  - The run chip, the run dock's generations and header, and the sidebar's app dot now show one status for a run, including a run stopped before or after a reload.
  - A run Studio did not see start (adopted after a reload or rebuilt from the session's replay) no longer shows the reload time and "0s", but no time at all.
  - An adopted run's terminal says "Output from before this page loaded is not shown here." instead of "This run produced no output here."
  - Closing a workspace and reopening it brings back every open tab, in order, with the same one active, as a page reload does.
  - Step lists nested in a step (`then`, `else`, `do`, a case) show a small header with an "Add step" `+` that appends into that list.
  - The Link list of a box's Add step menu no longer offers the box itself.
  - Slots keyed by a dotted name (`font.body`) are labelled `font.body` instead of `["font.body"]`.
  - A reference slot in a box (such as `UiReact.App` Pages) shows the kind of what it names instead of "unresolved".
  - A slot or reference field with nothing to link says "No <Kind> to link here. Import a module that provides one."; on the canvas "Find a module…" opens the add-import search for that kind.
  - A reference field shows the reference as written (`Console.writeLine`, `todosPage`), with its kind as secondary text.
  - A step's or target's Inputs in its own form are typed by the called kind's input contract, and a sequence's `with:` is drawn as its list of declarations instead of a text box.
  - A collapsible field's header keeps its title whole at any inspector width; its description gives way first, and its count never overlaps Clear.
  - A field label focuses its control for keys holding dots, brackets or quotes (`color.background`), and the control has its accessible name.
  - Tab rows scroll, field columns shrink and the panel header wraps, so nothing is cut at the inspector's right edge at 320 px.
  - A new list entry is written in the style of its siblings (flow when they are flow), and editing a value inside a flow map keeps it on one line.
  - A reference a library's shape writes as `Self.<Kind>` (a Navbar item's Icon) lists that kind's candidates and is named as the open module reaches it (`Ui.Icon`).
  - A rename of a resource no longer overwrites a canvas or form edit made just before it; it is planned on the latest text, or refused naming the file.
  - A Source-view edit that changes no value (a comment, spacing) is now saved, and one made while a form edit lands keeps the text you typed and shows a notice naming the file.
  - Deleting a module, or creating, renaming, moving or deleting files in explorer, runs in order with pending edits; an edit to a file deleted or renamed meanwhile is dropped with a notice naming it.
  - Kinds imported under another name (Http for HttpServer) show their field titles, typed entry forms and required slots on the canvas.
  - Emptying a slot no longer leaves an empty optional block behind (notFoundHandler: {}), which the server read as a handler.
  - A canvas slot nested in an object is labelled by its whole path (Create › To, Edit › To), so two slots no longer read the same.
  - A canvas node opens its panel only from its header, a row from its name or kind chip; a click on a node's body no longer opens it or moves the view.
  - A diagnostic on the canvas shows on the step, list entry or inline card it points into, and on the node header only when it points at no block.
  - Every hint in Studio is a styled tooltip, shown on hover and keyboard focus and on disabled buttons too, instead of the browser's own title tooltip.
  - A picker line holds no empty remove slot in a box without a list, and the + of an empty step branch lines up with the row's remove button.
  - The Not on the canvas drawer no longer lists the kinds and instances an import brings (From <module>), which buried the module's own providers and types.
  - A page a link opens (OpenPage's Page) now orders the layout's columns like any reference, so its target is placed right of its source instead of left, with the edge looping back.
* The canvas's "Analyzing module…" notice shows a spinner and no longer adds that the engine is not analysing the module.
* The disabled Run button's tooltip, in the run bar and the sidebar, closes when the pointer leaves and no longer covers the top bar.
* The import search card ends with a +N more chip, its tooltip listing the hidden matches.
* The top bar no longer offers Try again while signed out.

## 0.47.0 - 2026-12-16
### Fixed
* The module graph drawn in a configuration shows the reference slots a named shape declares in some configurations only as that configuration holds them, and draws the callsCoReferrers fan-out there.

## 0.46.0 - 2026-12-13
### Added
* A form field offers the analyzer's known values as a picker with their descriptions; any other value can still be typed
* A session whose agent fails to start or stops keeps running its apps: the agent panel and the Agent toggle under Run on say why, with a Retry and a restart count, and a message sent meanwhile fails at once with the reason.
* Deploy to… and a Deployments tab for a signed-in control plane: pick an environment of telo-workspace.yaml or name a control plane and stage (a first deploy writes the deploy: block), then see each environment's address, history, logs, variables, rollback and Resume. A deployment records the commit it was packed from (a desktop folder refuses a dirty one, and a repository git refuses to read is an error showing git's words rather than a deploy with no check) and the digest of its source archive.
* Deploy to… deploys the opened workspace by source: Studio packs the folder as a source archive (without node_modules, .telo, .git and sensitive env files) and the control plane builds it, so controllers compiled from source, native files and fetched sources deploy from Studio. A control plane that takes no source versions is refused naming the upgrade, and a build that fails lists its diagnostics in Deploy to… and the Deployments history, opening the files they name.
* Each workspace now runs on a server of its own, chosen under Run on in the workspace menu: This computer, any server the desktop lists by its name (the desktop app lists the public one, cp.telo.run, titled Telo, on first launch), Add server…, or Edit only (formerly Only on this device), with Agent beside them. This replaces the global runner list and its Run settings, and the question asked the first time a workspace opened is gone: a new workspace runs with the agent on This computer on the desktop, and on the server that serves Studio on the web, or Edit only where there is none; a failure to find the page's server changes no saved workspace. Breaking: every session now belongs to the account signed in on its server — sign in with the top bar's Sign In — so resume secrets, the hosted runner and its settings are removed; saved workspaces move to the new choices once on load, keeping their session where it was on This computer or the page's server. The desktop app deletes the runner sign-ins and workspace resume secrets earlier versions kept in the system credential store: on every start for those it indexed, and, as each saved workspace moves, for the ones it did not. Deploy to… lists only servers that let you deploy, and says when one only runs your apps while you try them.
* Studio desktop now works with a control plane pinned to a private CA: every request its window makes to that control plane and to its sessions — runs, terminals, debug streams, deploys and the Agent panel — is carried by Studio's own process and verified against the pinned CA alone, while the window still signs each request itself. Large uploads and endless log or debug streams are held in bounded memory. A certificate the pinned CA does not vouch for is refused, naming the host and the control plane.
* Studio desktop runs the whole Telo stack on this computer through its bundled telo-studio-server in place of the host runner: the shell holds the server's standard input, reads its announcement, lists it as the control plane This computer and signs in with the code it prints, tries again for up to 10 s where another Telo Studio window holds the root, and quits it by closing its input (ending it only if it still runs after 10 s). Remove local data… does the same before deleting the state directory, control-planes.json and the credential store entries.
* Studio desktop signs in to servers. The desktop shell keeps the list in control-planes.json in the app's local data directory ({ controlPlanes: [{ address, title, ca }] }); a first launch lists the public server cp.telo.run titled Telo. Each listed server appears under Run on in the workspace menu by its name, with Run here, Sign In, Sign out and Remove from Studio in its submenu, and the top bar's Sign In signs in to the open workspace's server. Add server… is a window of its own: it asks the address nothing until Continue, shows the server's name and, for one a private CA vouches for, the SHA-256 fingerprint of the CA from /.well-known/telo-ca.pem, pinned as ca once confirmed so every request the shell sends there is verified against that CA alone; Sign in runs in the system browser over a loopback redirect. A workspace whose deploy: block names a server Studio does not list opens Add server… with the address filled in, and Deploy to… is offered on the desktop with none signed in. The local stack's announced sign-in code is redeemed with no browser, listing it as This computer. Each refresh token is kept in the OS credential store under com.telo.studio and never reaches the window, which holds a non-extractable key per sign-in, signs every proof itself and keeps access tokens in memory. Remove local data… in Settings stops the local stack, deletes its directory and control-planes.json, deletes every credential Studio keeps under com.telo.studio, and quits. The shell's leftover docker-runner supervisor is removed.
* Studio edits on a control plane. A runner is dialled by the control plane's address: discovery finds its runner protocol at /runner/v1, and a session's workspace, terminal tickets and byte channel, and each application's debug stream are reached at the session's own sessionUrl, only for the families its sessionFeatures names, with a sign-in token for that origin. Every runner refusal is read as an RFC 9457 Problem by its code; a workspace change set is split under the 64 MiB request bound; port mappings carry the env variable their number is supplied through. A resume refused session_target_unavailable offers Start a new session, which deletes the stranded session (its app data and agent conversation are lost; the workspace files stay). The web build signs in to its control plane — the origin that served it, or the controlPlaneUrl of /config.json — with an authorization code, PKCE S256 and DPoP-bound tokens, keeping its non-extractable key and refresh token in the page and signing out through /oauth/revoke; a sign-in code handed over as #sign-in-code= signs the page in with no click. /config.json now carries controlPlaneUrl (chart value controlPlaneUrl), and accountsUrl: null means no products menu. Breaking: the editor-managed local Docker runner is removed; a saved runner of it is dropped and the desktop runs on This computer.
* The create palette lists what each import re-exports under the import's own alias, and a slot's create list names each kind once, under the first import that exports it.
* The Deployments tab says an environment its user closed was closed by the user.
* The desktop shell no longer passes its webview's origins in `--allow-origin` to the local server, which admits them itself; only the dev server's origin is passed, in a development build.
* The local-process runner (@telorun/host-runner) and the runner core (@telorun/runner-core) are removed; the desktop build runs applications through the telo-studio-server sidecar, which the release stages from the published apps/studio-server release.
### Fixed
* Ships its own Sustainable Use `LICENSE`: the package's license field and the container image's `/LICENSE` name it, no longer the repository's root license, which is now MIT with a list of the Sustainable Use directories.
* Studio creates a session with only the settings the user chose from the runner's own schema; it no longer adds a container image of its own, which a control plane refused.
* The sign-in callback listener's test no longer fails when the operating system hands its freed port to another socket.
### Security
* serde_json is updated to 1.0.157, fixing RUSTSEC-2026-0649 (a RawValue read from a map skipped JSON validation) and RUSTSEC-2026-0650 (a crafted RawValue could bypass the nesting limit and overflow the stack).

## 0.45.0 - 2026-12-07
### Added
* The port editor edits a ports entry's application protocol, transport and exposure, accepts a default of 0 for an OS-assigned port, and creates a new port as http.
* The Variables tab and a run's port mappings read the engine's applicationContract; a run sends each port's protocol, transport and exposure. A module edited against an older engine keeps the previous file read and sends no transport.

## 0.44.0 - 2026-12-05
### Added
* An app opening its own public address asks, and is remembered by "Always open this app", as its own page rather than as another site; the address is opened exactly as the app asked for it. An address of a kind Studio does not know still asks, naming its host.

## 0.43.0 - 2026-11-29
### Added
* Rename a resource from the detail panel: the language engine renames every reference to it in the module, the new name is checked first, and a refusal is shown in words.
* Schema forms and the source view know delegated fields and `!path`.
### Fixed
* A field shaped by another module's schema is drawn and edited like one written inline: a route's matcher shows its method, path and request schemas, `catches` is a list and a mount's `authentication` an object. Forms follow a `$ref` to a named shape (and a pointer into one) and both forms of `x-telo-schema-from`, each in the module that declares it, and a workspace loads what its dependencies import so the shapes are there. A shape that cannot be loaded is named at the field instead of "No schema fields." or a text box.
* A field whose schema type is a list now shows its label as "object | boolean" instead of the names run together.
* A long CEL expression in a form field wraps, and the box grows with it up to eight lines before it scrolls.
* A map or list entry holding an object or a list its field does not describe is drawn read-only in words ("object with 2 keys" and its JSON) instead of an editable text box reading [object Object].
* A new list item leaves a required number, string or boolean unset unless the schema gives a default, const or single enum value, instead of inventing 0 or an empty string.
* A new port's suggested environment variable avoids the ones the application's variables and secrets already bind.
* A resource rename that meets unsaved text, a paused editor or a failed save changes nothing and says why, instead of renaming the wrong place or reporting success; Enter while it runs asks once.
* A resource's form keeps its work in progress to that resource: an unfinished map row no longer follows the selection to another entry or resource, leaving one resource no longer writes another's entries, a reorder or relocation is not undone by the next field edit, and the whole-resource form follows undo, agent writes and Source edits.
* A run whose session was suspended, restarted or failed under it reads "Ended — the session was restarted" instead of staying live: Run is offered again, its address is no longer shown as reachable, and Stop on a run that is not live settles it. A request that meets the session's workload being replaced is sent again.
* Adding a route opens its form at once, and a route nothing is written in reads "New route" (by the item's own title) instead of "Empty object". The header of an entry's selection reads in words — "Port · http", "Variable · x", "server › Mount 1" — and the resource's name in it goes back to its whole form. The canvas brings a node selected from a list, or just created, into view. A new port starts usable: an env name derived from its key (PORT for http) and the next free default port.
* An application with an import that could not be loaded no longer takes down the whole editor in Agent or Manual mode, and neither does opening a remote (oci) import: it opens read-only, with its manifest in the Source view and a note in place of its graph. An import that failed to load is marked Unresolved with the reason in the Outline and has no Open button.
* An empty module canvas offers a way to start: a standing "Add resource" button on the module canvas, and an empty-canvas prompt with "Add import" and "Add resource". The create-resource dialog is searchable, groups kinds by import with entry points first and shows each kind's description (also on the import row's + menu), and offers "Add import" when there is no kind to create.
* Exactly one chip always says the session's status: the run bar's while the session is not up, and the top bar's otherwise, including for an idle running session.
* Forms list required fields first, mark them, open a required object field, show a field its schema deprecates only while it holds a value, and keep long object and map descriptions inside the card. Every control is named by its field's label (or by what it is a part of), and icon-only buttons carry a name.
* Opening a manifest that fails to parse no longer takes time quadratic in its length while Studio reads its module kind: a file holding a long run of blank lines is read in linear time.
* Studio draws an object with no declared members as a map of named values (value, !cel or !interpolate each) when it is evaluated or declares additionalProperties, instead of a JSON Schema editor; a bare object schema keeps the schema editor.
* Studio edits a CEL expression in every scalar field with the completing CEL editor, and the evaluation chip reads in words (at start, per call, in the browser) with the technical term in its tooltip.
* Studio forms draw the built-in kinds (Telo.Value, Telo.Sequence, Telo.OpenUrl and the rest the vocabulary lets a module declare) from their definition, and the create-resource dialog offers them under a Telo group.
* Studio offers the file tags (!include-text, !include-bytes, !module-path) only where the analyzer reads them: never on a module document's own fields, and !module-path only on a host-path field.
* Studio's JSON Schema editor offers a Format choice for string properties, from the formats the runtime validates, keeps a format it does not list, and no longer drops keys it does not draw when a property's type changes.
* The create-resource dialog always opens on the kind list, names its second step, labels its back button and pre-fills a free name; an empty canvas keeps its prompt when imports fill the drawer; the selected node stays in view after a layout change, and the canvas has a Fit to view control.
* The detail panel's Form for a resource whose kind has an entry list, a router or a step body now shows every field: the body (mounts, routes, steps) is a section under the field's title with its Add action always available, and the remaining fields follow in the ordinary form. An empty list names itself ("No mounts yet.") instead of "No entries yet.".
* The graph canvas no longer takes Space or Backspace while you type in the CEL editor, the YAML pane or any other panel: its keys act only from the canvas itself.
* The import row's type badge is hidden while its actions show, the Add import search box has a real label, a chosen result exposes its selection, and a module the manifest cache does not hold (404) is asked for once per workspace session, until Retry.
* The Outline lists every resource the module declares (a Telo.Value included) except the module document and the documents that declare a kind or a CEL environment, which are listed under Definitions, and its Kinds table no longer lists the built-in vocabulary.
* The whole-resource form shows each diagnostic at its field, a missing required field included, and a removal made from an entry list no longer comes back when a field is edited before the editor re-reads the resource.
* The whole-resource form (the detail panel's Form tab) now gives a !cel value the CEL editor with completion instead of a plain text box, and every value-tag choice is offered there as in the entry form.
* The whole-resource form writes as the entry form does: 250 ms after typing pauses, and when the selection changes or the form is left, instead of only when a field loses focus. A CEL editor inside a map row is now named by its entry key ("Inputs name").
* Typing in a form field is never interrupted: a commit, a re-analysis, a diagnostic arriving or a sibling edit no longer remounts the control being typed in or puts older text back — a CEL editor inside a map entry kept losing focus and characters. Rows of a map keep their identity through a rename, a change of how the value is written and an outside edit.
* Typing quickly in a CEL or code field no longer loses characters or closes the completion popup: the editor owns its text while it is typed in, and a late re-render of the form cannot write an older value over it.

## 0.42.0 - 2026-11-27
### Added
* A boot step that calls something can now be added: the Boot + offers Call beside Start, listing every resource and imported ready-made instance a step can invoke, and opens the new step's arguments form.
### Fixed
* Add import lists each kind once, shows ready-made instances by their own name, and no longer offers the built-in vocabulary. The new application and library dialog labels its name field and takes any text: a name that is not an identifier is saved under one derived from it (new app becomes NewApp, shown before Create) and kept as metadata.title. Every dialog now has a description.
* Backspace or Delete with a field of a box selected no longer deletes the whole resource, a failed delete now shows an error instead of the node silently reappearing, and the Boot list offers Call for every resource an invoke step accepts however the module's schema spells it. The new module dialog opens at once from the last known starter catalog and refreshes it in the background, the Add runner dialog has a description, a runner keeps one name — the one stored for it — everywhere, with the name it advertises shown beside its description in Settings, and declining a runner's terms, or switching to another runner, no longer brings that runner's terms back or reads a workspace from a session that is not running.
* Start from a starter now lists the starters on a first visit, and the landing screen scrolls from its top in a short window.
* Studio no longer shows a program as running after it has finished: under watch the run chip reads Finished or Failed and its timer stops. The runner terms now wrap to the dialog, the graph's off-canvas drawer is titled and grouped by import alias with kinds written as the module writes them, a lone node is no longer zoomed past its natural size and stays in view when the detail panel opens, boot step selections get readable headers, import search results are titled by module name, the boot add button is titled Add to boot, and a deleted resource leaves the graph at once.
* The browser-stored workspace now reopens after a page reload instead of offering a folder picker, and a resource can be deleted from the graph (Delete key, the node's delete button or context menu), the detail panel and the Outline.

## 0.41.0 - 2026-11-24
### Fixed
* Regular expressions that could take polynomial or exponential time on crafted input now run in linear time with the same results.
* The desktop app builds again: it moves to Tauri 2.12, the release its locked Tauri crates belong to. The web image runs nginx mainline with Alpine's security fixes applied, since the stable image pinned an nginx release older than its fixes.
### Security
* The desktop webview now uses cookie 0.18.3, which fixes RUSTSEC-2026-0594 (private cookie nonces could repeat in a process that forks).
* Updated the url crate to 2.5.9, which fixes a stack overflow in Url::origin() on deeply nested blob: URLs (RUSTSEC-2026-0592).

## 0.40.0 - 2026-11-22
### Added
* Studio reads the runner /v1 contract from @telorun/runner-protocol and no longer keeps a mirrored copy of its types.
### Security
* Updated dompurify beneath monaco-editor to 3.4.18, fixing the sanitizer bypass advisories reported against 3.2.7 (for example GHSA-v2wj-7wpq-c8vv, GHSA-h8r8-wccr-v5f2).

## 0.39.0 - 2026-11-19
### Added
* The desktop build ships one sidecar, telo-host-runner-<triple>, instead of telo-<triple>, and supervises it as its local runner. The local adapter is named Local (host runner) and its field Host runner executable, where empty means the host runner bundled with Studio; a path saved there by an earlier Studio named a telo executable and must now name a host runner, or be cleared to use the bundled one. The docker runner's container is now telo-docker-runner and its volume telo-docker-runner-bundles; starting it stops and removes a telo-local-runner container left by an earlier Studio, and the old volume is left alone.

## 0.38.0 - 2026-11-15
### Fixed
* The image is built from only the files it uses: a `Dockerfile.dockerignore` beside the Dockerfile admits the workspace packages it installs and the inputs of the root `prepare`, and the install is filtered to this image's packages.

## 0.37.1

### Patch Changes

- Updated dependencies [4f3d623]
- Updated dependencies [330c28e]
  - @telorun/analyzer@0.136.0
  - @telorun/sdk@0.136.0
  - @telorun/ide-support@0.136.0
  - @telorun/templating@0.136.0

## 0.37.0

### Minor Changes

- 2189641: Opening an app from a URL copies the files its modules claim with `!module-path`, `!include-text` and `!include-bytes` beside its manifests, so an app that embeds a file (the chat example's `telo-mark.svg`) runs from the copy. A claimed file that cannot be fetched is listed as an error in the import preview, and a binary file, which the workspace cannot store, as a warning.
- 2189641: An app that asks to open a page (`Telo.OpenUrl`) now gets it opened by Studio at the address you can reach it on: a dialog asks "Open <app> in another tab?" for a run you started, with an "Always open this app" choice per workspace and app, and a page on another site always asks first. A run Studio did not start, such as one still live after a reload, shows the link in the run dock instead of asking, and an address that is not one of the app's declared ports is shown and never opened.

### Patch Changes

- Updated dependencies [07c52fa]
- Updated dependencies [2189641]
- Updated dependencies [2189641]
- Updated dependencies [8e04ab6]
  - @telorun/sdk@0.135.0
  - @telorun/analyzer@0.135.0
  - @telorun/debug-wire@0.4.9
  - @telorun/templating@0.135.0
  - @telorun/ide-support@0.135.0
  - @telorun/debug-ui@0.6.11

## 0.36.0

### Minor Changes

- 3a083fe: The agent's panel shows the result of a text call — the change set the agent ran for the `telo-edit` and `telo-file` blocks of one reply — as a tool card, with each file it changed listed with its own line diff.

### Patch Changes

- 292c41f: The starter gallery follows the telo version the workspace is edited against: it loads that release's starters, falls back to the newest older release that publishes a gallery, names the version it shows and reloads when it changes.
- Updated dependencies [292c41f]
- Updated dependencies [04094d3]
- Updated dependencies [e74098b]
  - @telorun/analyzer@0.134.0
  - @telorun/sdk@0.134.0
  - @telorun/ide-support@0.134.0
  - @telorun/templating@0.134.0

## 0.35.0

### Minor Changes

- 93ef2a4: A module's `requires.telo` is now a measured floor and a published version can be restricted after the fact. `requires.telo` is floor-only (`>=<version>` or `>=unreleased`); an upper bound in a module's own source is refused. A new `restrictions:` list on a library or application states what measurement cannot see (a ceiling found after publish, a runtime feature, a Node bound), each entry with a reason, and a later version's entries hold earlier versions back: running above a ceiling is the new `MODULE_REQUIRES_OLDER_RUNTIME`, a malformed entry is `RESTRICTIONS_INVALID` in `telo check` and at load. The load gate now applies to imported libraries too. `telo release floor` measures each workspace module's floor by running published CLIs, `telo release check` verifies it (`REQUIRES_FLOOR_TOO_LOW` / `REQUIRES_FLOOR_TOO_HIGH`), `telo publish` refuses `>=unreleased` and a `requires.telo` upper bound, and `telo upgrade`, the editor's upgrade lenses and Studio's version picker name the restriction that holds a version back.

### Patch Changes

- Updated dependencies [0c63ff5]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [228d94f]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [93ef2a4]
- Updated dependencies [0d833e3]
- Updated dependencies [0df6d94]
- Updated dependencies [0d833e3]
  - @telorun/sdk@0.133.0
  - @telorun/analyzer@0.133.0
  - @telorun/debug-wire@0.4.8
  - @telorun/templating@0.133.0
  - @telorun/ide-support@0.133.0
  - @telorun/debug-ui@0.6.10

## 0.35.0-rc.0

### Minor Changes

- 93ef2a4: A module's `requires.telo` is now a measured floor and a published version can be restricted after the fact. `requires.telo` is floor-only (`>=<version>` or `>=unreleased`); an upper bound in a module's own source is refused. A new `restrictions:` list on a library or application states what measurement cannot see (a ceiling found after publish, a runtime feature, a Node bound), each entry with a reason, and a later version's entries hold earlier versions back: running above a ceiling is the new `MODULE_REQUIRES_OLDER_RUNTIME`, a malformed entry is `RESTRICTIONS_INVALID` in `telo check` and at load. The load gate now applies to imported libraries too. `telo release floor` measures each workspace module's floor by running published CLIs, `telo release check` verifies it (`REQUIRES_FLOOR_TOO_LOW` / `REQUIRES_FLOOR_TOO_HIGH`), `telo publish` refuses `>=unreleased` and a `requires.telo` upper bound, and `telo upgrade`, the editor's upgrade lenses and Studio's version picker name the restriction that holds a version back.

### Patch Changes

- Updated dependencies [0c63ff5]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [228d94f]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [93ef2a4]
- Updated dependencies [0d833e3]
- Updated dependencies [0df6d94]
- Updated dependencies [0d833e3]
  - @telorun/sdk@0.133.0-rc.0
  - @telorun/analyzer@0.133.0-rc.0
  - @telorun/debug-wire@0.4.8-rc.0
  - @telorun/templating@0.133.0-rc.0
  - @telorun/ide-support@0.133.0-rc.0
  - @telorun/debug-ui@0.6.10-rc.0

## 0.34.6

### Patch Changes

- e457b1a: A released Studio loads its starter gallery from its own release tag's `starters/` instead of main's, so the starters it offers match the telo it ships with. A build without `VITE_TELO_STARTERS_URL` still loads main's.
- Updated dependencies [1bcbfd7]
- Updated dependencies [e457b1a]
- Updated dependencies [1bcbfd7]
- Updated dependencies [e457b1a]
- Updated dependencies [eac0220]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [1bcbfd7]
  - @telorun/sdk@0.132.0
  - @telorun/analyzer@0.132.0
  - @telorun/editor-protocol@0.3.1
  - @telorun/language-host@0.4.1
  - @telorun/debug-ui@0.6.9
  - @telorun/debug-wire@0.4.7
  - @telorun/glob@0.3.2
  - @telorun/ide-support@0.132.0
  - @telorun/templating@0.132.0

## 0.34.6-rc.0

### Patch Changes

- e457b1a: A released Studio loads its starter gallery from its own release tag's `starters/` instead of main's, so the starters it offers match the telo it ships with. A build without `VITE_TELO_STARTERS_URL` still loads main's.
- Updated dependencies [1bcbfd7]
- Updated dependencies [e457b1a]
- Updated dependencies [1bcbfd7]
- Updated dependencies [e457b1a]
- Updated dependencies [eac0220]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [1bcbfd7]
  - @telorun/sdk@0.132.0-rc.0
  - @telorun/analyzer@0.132.0-rc.0
  - @telorun/editor-protocol@0.3.1-rc.0
  - @telorun/language-host@0.4.1-rc.0
  - @telorun/debug-ui@0.6.9-rc.0
  - @telorun/debug-wire@0.4.7-rc.0
  - @telorun/glob@0.3.2-rc.0
  - @telorun/ide-support@0.132.0-rc.0
  - @telorun/templating@0.132.0-rc.0

## 0.34.5

### Patch Changes

- Updated dependencies [c578599]
  - @telorun/sdk@0.131.0
  - @telorun/analyzer@0.131.0
  - @telorun/ide-support@0.131.0
  - @telorun/templating@0.131.0

## 0.34.4

### Patch Changes

- Updated dependencies [6aa9a85]
- Updated dependencies [1b0ddbe]
- Updated dependencies [6aa9a85]
- Updated dependencies [2ee5ef4]
- Updated dependencies [1b0ddbe]
- Updated dependencies [1b0ddbe]
- Updated dependencies [ba87b7a]
- Updated dependencies [2ee5ef4]
  - @telorun/analyzer@0.130.0
  - @telorun/sdk@0.130.0
  - @telorun/ide-support@0.130.0
  - @telorun/templating@0.130.0

## 0.34.3

### Patch Changes

- Updated dependencies [b9f2b23]
- Updated dependencies [b9f2b23]
- Updated dependencies [bfc0827]
- Updated dependencies [a16bc53]
- Updated dependencies [a16bc53]
- Updated dependencies [bfc0827]
  - @telorun/sdk@0.129.0
  - @telorun/analyzer@0.129.0
  - @telorun/templating@0.129.0
  - @telorun/ide-support@0.129.0

## 0.34.2

### Patch Changes

- Updated dependencies [9013d2b]
  - @telorun/analyzer@0.128.0
  - @telorun/ide-support@0.128.0
  - @telorun/sdk@0.128.0
  - @telorun/templating@0.128.0

## 0.34.1

### Patch Changes

- Updated dependencies [614124e]
  - @telorun/analyzer@0.127.0
  - @telorun/ide-support@0.127.0
  - @telorun/sdk@0.127.0
  - @telorun/templating@0.127.0

## 0.34.0

### Minor Changes

- 769b40d: A diagnostic that holds in some configurations of an application now carries `data.configurations` (and `telo check -o json` `configurations`) as partial assignments: one entry per block of the irredundant cover its message label is read off, each naming only the dimensions it narrows, so a finding in one flag's configurations no longer lists every assignment of the others. A dimension an entry leaves out holds every value; the finding holds in a configuration when some entry agrees with it on every key it names. The entries denote the same configurations as before, and the label is unchanged. The editor protocol generation is now 2 (`TELO_EDITOR_PROTOCOL`, `teloEditorProtocol`), because a host reading entries as complete assignments would misread them; a host speaks both generations, since a complete assignment reads correctly as a partial one, so every published engine is still offered. An application input's `requiredWhen` is evaluated the same way at the running configuration, and a reported dimension of a member carries its `member` (`telo module manifest --json`, `telo needs report`).
- 769b40d: The topology view gains a configuration picker for a module that writes `!if` / `!switch` choices: one select per dimension the choices read — a library's `resources.<input>` presence included — each starting at its default, and the module graph is redrawn in the picked configuration. A declaration-position choice stays one box as the picker changes its kind and shows the alternative it takes; a template body's family is drawn as one box marked with the collection it repeats over and a `!for-each` in a list as one row. Saving a module keeps every `!if` / `!switch` / `!for-each` tag, its mapping, key order and `...` keys as written.

### Patch Changes

- 9c17f98: Test fixtures and a comment that named the templated CRUD mount now use its current kind, `Crud.Api`.
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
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
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
  - @telorun/analyzer@0.126.0
  - @telorun/ide-support@0.126.0
  - @telorun/debug-wire@0.4.6
  - @telorun/editor-protocol@0.3.0
  - @telorun/templating@0.126.0
  - @telorun/sdk@0.126.0
  - @telorun/language-host@0.4.0
  - @telorun/debug-ui@0.6.8

## 0.33.2

### Patch Changes

- @telorun/sdk@0.125.1
- @telorun/templating@0.125.1
- @telorun/analyzer@0.125.1
- @telorun/ide-support@0.125.1

## 0.33.1

### Patch Changes

- 8a09248: A publication refused because an import names a library inside another module's directory now says so, naming the import and the module, and tells the user to move the library out of that directory to share it.
- Updated dependencies [8a09248]
  - @telorun/analyzer@0.125.0
  - @telorun/ide-support@0.125.0
  - @telorun/sdk@0.125.0
  - @telorun/templating@0.125.0

## 0.33.0

### Minor Changes

- ad18a4f: The sidebar shows modules nested in another module's directory (a test application in an application, a library in an application) as a tree under their parent, and deleting a module, or its `telo.yaml` in the file explorer, deletes its directory with every module nested in it, pruning the imports of those modules from the modules outside them.
- ad18a4f: Each workspace has a Resume session on refresh setting in the workspace menu. Off, a refresh leaves a suspended session suspended until a Run asks for it, and the mode can be switched without waking it. Switching a workspace to Only on this device also suspends a session that is still starting, instead of leaving it up on the runner.
- ad18a4f: The top bar shows the workspace's runner session at all times — running, starting, suspended, deleted, failed or unavailable — instead of only on one application's Run bar, which also no longer goes silent while the session is up.
- ad18a4f: Upgrade imports across the whole workspace in one click: the top bar offers "Upgrade imports" when any app or library has an import with a newer hostable version, and the Applications and Libraries headers offer the same for their modules. Each upgrade moves to the newest version the telo can host, as the module bar's "Upgrade all" does.

### Patch Changes

- ad18a4f: A folder created in the explorer of a browser workspace stays in the tree while it is empty, and is kept, moved and removed with its contents.
- ad18a4f: Creating a file or folder, or renaming, from the file explorer's right-click or actions menu now opens its name field after the menu closes, so the field keeps focus and a typed name is no longer cancelled.
- ad18a4f: Hub lookup failures for imports are shown as a warning in the Imports view, the module bar and the workspace header, naming each import and the reason, instead of being logged to the console.
- ad18a4f: The Run button on an application, and its Run control in the application tree, are disabled while the workspace's session is unavailable, and say why: the Run bar names the failure next to its status, and the button's tooltip repeats it.
- ad18a4f: A workspace session that fails to start, or whose files cannot be pushed to it, shows one error in the top bar's session status instead of a toast per attempt, and a Try again button there opens the session again. A failed push is no longer retried by itself, so it cannot loop.
  - @telorun/sdk@0.124.0
  - @telorun/templating@0.124.0
  - @telorun/analyzer@0.124.0
  - @telorun/ide-support@0.124.0

## 0.32.1

### Patch Changes

- Updated dependencies [7b1f7d5]
  - @telorun/analyzer@0.123.1
  - @telorun/ide-support@0.123.1
  - @telorun/sdk@0.123.1
  - @telorun/templating@0.123.1

## 0.32.0

### Minor Changes

- 3a59a93: `telo runner` serves the durable workspace session (breaking). A session is a directory under the state root, `sessions/<sessionId>/` with `workspace/` (the application's files, its seeded `telo-workspace.yaml` and its `.telo` module cache) and `agent/`, all `0700`, kept by id across suspends and runner restarts; the session store is `sessions.sqlite` in the same state root. The state root is `--state-dir`, then `RUNNER_STATE_DIR` (which now names the whole state directory rather than the store's alone), then the per-user application-state directory — `$XDG_STATE_HOME/telo/runner` (`~/.local/state/telo/runner` when unset) on Linux, `~/Library/Application Support/telo/runner` on macOS, `%LOCALAPPDATA%\telo\state\runner` on Windows — instead of the system temp directory, so sessions survive a reboot; with none resolvable or writable (no `HOME`) the runner refuses to start (exit 2), naming `--state-dir` and `RUNNER_STATE_DIR`. The `-o json` result's `stateDir` is the root in use. Nothing runs until Run: each Run spawns the argv the runner core builds (`telo run --watch --no-input --inspect … --no-open <entry>`) of the running executable, or of the release an application names, in the session workspace as its own process group, with the run's env over the runner's own; Stop sends SIGTERM to the group and SIGKILL after the grace, and the run's exit code or signal is reported as the app's ending. Suspend ends the runs and keeps the directory; deleting the session or retention removes it. At boot every stored session that was running is suspended — a local run never outlives the runner — and the sweep removes only the session directories the store does not know, replacing the per-PID directories and their sweep. The runner offers no co-resident agent, so `features.agents` is absent. `--watch-sessions` and `features.watch` are removed, with one-shot run sessions and the bundle upload; the command's `-o json` result no longer carries `watch`.

  The desktop app now starts its local runner with a state root under the app's local data directory (`runner/`) instead of the system temp directory, so a workspace's local session, its files and its module cache survive an editor restart.

- 3a59a93: A workspace is a runner session (breaking). The first time a workspace opens, Studio asks how it is used — Agent, Manual or Only on this device — and remembers the answer per workspace in `telo-studio:session:v1:<workspaceKey>`; the workspace menu changes it. Agent and Manual open the workspace's session on the active runner: the stored one, resumed when suspended, or a new one created with every Application of the workspace (its telo version and declared ports), seeded from the editor and kept in step with every write; closing the workspace, or switching it to Only on this device, suspends it. Only on this device contacts no runner at all and hides Run and the agent; Manual hides the agent. A request typed on the closed-workspace screen opens the workspace in Agent mode.

  Run starts the application in the session's existing container and Stop ends that run; a change to the workspace's Applications is applied to the session when it changes, waits while an agent turn runs, and starts again the apps that were running. A module importing a file outside the opened folder is refused at Run, naming the import. A change the runner answers `409 session_busy` is sent again after a growing delay rather than at once. A local runner's capabilities are read once it is up, so its telo versions and agent are offered from the first session, which is created only with an app set naming telo versions exactly when the runner takes them. A send in Agent mode on a running session whose agent could not be started, or that the runner reports no address for, fails saying why instead of waiting. Every runner request carries the session's credential, the event stream is read with it, and the terminal opens with a single-use ticket. Signed out, that is the session's resume secret as a bearer credential, kept in the workspace's entry on the web build and in the OS credential store on the desktop build (service `com.telo.studio`), so a desktop restart resumes the session too.

  Signed in, on a runner whose advertised `identity.resource` is exactly the https address Studio connects to and that lists Studio's identity provider in `authorization_servers`, a session is reached with the user's identity instead: a DPoP-bound access token (`Authorization: DPoP`, RFC 9449) and a proof signed per request with a non-extractable key, renewed 60 s before it expires and once when the runner answers `invalid_token`. The key is one per signed-in user on each installation, kept in the browser's IndexedDB (database `telo-studio`, store `runner-dpop-key`) so it survives reloads, and deleted at sign-out or when someone else signs in; IndexedDB that cannot be opened is an error, never a key that lasts one page load. The token comes from that runner's own grant, held by whoever holds the sign-in — the web build's own server (`POST /api/session/runner-token`) or the desktop shell — and never from the sign-in's own grant: the first time a runner needs one, a single authorization naming only that runner (silent first) creates it, its code redeemed with the page's proof. A runner grant the identity provider later refuses (`invalid_grant`, `invalid_dpop_proof`) is deleted and the runner authorized again, Studio saying "Authorizing <runner> again" on the desktop build; the web build sends the user to the same authorization a first use does. The token is kept in memory only; no refresh token reaches the page. Opening a workspace then finds the identity's session for it on that runner (`GET /v1/sessions?workspace=`) before creating one, so the same Telo Cloud project resumes on every device. Signing in moves this device's resume-secret sessions to the identity (`POST /v1/sessions/:id/owner`) and deletes their secrets; signing out leaves those sessions with the identity and forgets them on this device. Where a signed-in user's identity is not used, the run dock says why — for instance that the runner's advertised address does not match the address Studio connects to. An identity provider the runner or Studio cannot reach is shown as a failure to retry.

  Removed: creating a session on Run, the one-shot run, the closure-based run bundle, the standalone agent launch (the agent is the session's co-resident one, or the one at the settings' agent URL) and the run index (`telo-studio:run:index:v1`, deleted on start).

### Patch Changes

- da3791b: The step list offers the `rethrow: {}` step — a leaf created as the empty object it always is — and a `throw` step's form offers its optional `displayMessage`, both read from the step grammar like every other step kind.
- Updated dependencies [da3791b]
- Updated dependencies [f55cc35]
- Updated dependencies [3a59a93]
- Updated dependencies [3a59a93]
- Updated dependencies [da3791b]
- Updated dependencies [3a59a93]
- Updated dependencies [da3791b]
  - @telorun/analyzer@0.123.0
  - @telorun/ide-support@0.123.0
  - @telorun/templating@0.123.0
  - @telorun/sdk@0.123.0

## 0.31.0

### Minor Changes

- 76a2de5: An empty workspace whose conversation holds a turn shows that turn in place of the request input: the request, the step the agent is on, the files it has written so far (each opening in the editor), Stop and Show conversation while it runs; once it ends without a module, why — a question, a spent step budget, a stop, a failure with Retry, or a plain reply — and Continue in the conversation. The input returns only when the conversation is empty again. The first module to appear in an empty workspace opens when no tab is open, an Application before a Library.

### Patch Changes

- Updated dependencies [76a2de5]
- Updated dependencies [327907c]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
  - @telorun/analyzer@0.122.0
  - @telorun/sdk@0.122.0
  - @telorun/ide-support@0.122.0
  - @telorun/templating@0.122.0

## 0.30.2

### Patch Changes

- Updated dependencies [adf4eae]
- Updated dependencies [ad5633d]
- Updated dependencies [a6d17ff]
- Updated dependencies [a6d17ff]
- Updated dependencies [ad5633d]
- Updated dependencies [062d4d0]
- Updated dependencies [a6d17ff]
- Updated dependencies [b9e6234]
- Updated dependencies [832f24b]
- Updated dependencies [062d4d0]
- Updated dependencies [832f24b]
- Updated dependencies [a6d17ff]
- Updated dependencies [b9e6234]
- Updated dependencies [a6d17ff]
- Updated dependencies [a6d17ff]
- Updated dependencies [832f24b]
- Updated dependencies [a6d17ff]
- Updated dependencies [832f24b]
- Updated dependencies [ad5633d]
- Updated dependencies [84f7424]
- Updated dependencies [a6d17ff]
- Updated dependencies [ad5633d]
- Updated dependencies [a6d17ff]
- Updated dependencies [84f7424]
  - @telorun/analyzer@0.121.0
  - @telorun/debug-wire@0.4.5
  - @telorun/sdk@0.121.0
  - @telorun/templating@0.121.0
  - @telorun/editor-protocol@0.2.0
  - @telorun/ide-support@0.121.0
  - @telorun/language-host@0.3.0
  - @telorun/debug-ui@0.6.7

## 0.30.1

### Patch Changes

- @telorun/analyzer@0.120.1
- @telorun/ide-support@0.120.1
- @telorun/sdk@0.120.1
- @telorun/templating@0.120.1

## 0.30.0

### Minor Changes

- cc1a84e: The agent panel is more compact. The composer is one card with its actions in a row beneath the text and the turn's status beside them. Every tool call, failed, running or done, is a single row: the name, its arguments on one truncated line and the verdict last, with an exit code only when it is not 0. Its details are a preview of a few lines, and "View full output" opens everything in a dialog with Copy.
- cc1a84e: A selection in the source view or the detail panel's YAML pane now goes with the next message to the agent: the composer shows it as a chip naming the file and lines, which opens the file there and can be removed, and the message carries it as a `telo-selection` block. The user's bubble and the queued preview show the same chip, and Edit & resend keeps the selection. The "Send selection to chat" action is removed.

### Patch Changes

- cc1a84e: A run started from Studio now ships every file a manifest names with a tag — a `!module-path` file or directory, an `!include-text` / `!include-bytes` file — in the entry module and every local module it imports, as `telo publish` does; before, only `files:` patterns and `include:` partials reached the session, so such an app failed to boot with `MODULE_PATH_NOT_FOUND` / `INCLUDE_FILE_NOT_FOUND`. A file whose bytes are not UTF-8 now travels as base64 (`encoding: base64` on a bundle file and on a watch session's writes) instead of being decoded as text and corrupted; the session route declares the field, and a one-shot run on the docker and k8s runners writes it as its decoded bytes.
- Updated dependencies [cc1a84e]
- Updated dependencies [cc1a84e]
  - @telorun/analyzer@0.120.0
  - @telorun/ide-support@0.120.0
  - @telorun/sdk@0.120.0
  - @telorun/templating@0.120.0

## 0.29.5

### Patch Changes

- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
  - @telorun/analyzer@0.119.0
  - @telorun/ide-support@0.119.0
  - @telorun/sdk@0.119.0
  - @telorun/templating@0.119.0

## 0.29.4

### Patch Changes

- Updated dependencies [8d2a6a7]
- Updated dependencies [ae999ff]
- Updated dependencies [ae999ff]
  - @telorun/templating@0.118.0
  - @telorun/analyzer@0.118.0
  - @telorun/sdk@0.118.0
  - @telorun/debug-wire@0.4.4
  - @telorun/ide-support@0.118.0
  - @telorun/debug-ui@0.6.6

## 0.29.3

### Patch Changes

- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [f3071ab]
  - @telorun/analyzer@0.117.0
  - @telorun/ide-support@0.117.0
  - @telorun/sdk@0.117.0
  - @telorun/templating@0.117.0

## 0.29.2

### Patch Changes

- f72827b: Studio's top bar has a Telo products menu (the dot-grid button) listing the products accounts serves in this environment — Telo Cloud, Hub, Marketplace and Studio — each with its icon and its name in its own colour, Studio marked as the current one; it is read from `<accounts>/v1/products` once per page load, and when accounts cannot be reached or answers anything else there is no menu. The web image serves `/config.json` (`{"accountsUrl": …}`) from the `ACCOUNTS_URL` environment variable, default `https://accounts.telo.run`, set by the chart's new `accountsUrl` value (an https origin; anything else fails the render). The image now renders its nginx config from a template at start, so a deployment with a read-only root filesystem must give `/etc/nginx/conf.d` a writable volume — the chart does. The desktop build reads accounts from its build setting `VITE_TELO_ACCOUNTS_URL`.
- Updated dependencies [f72827b]
- Updated dependencies [f72827b]
  - @telorun/analyzer@0.116.0
  - @telorun/sdk@0.116.0
  - @telorun/ide-support@0.116.0
  - @telorun/templating@0.116.0

## 0.29.1

### Patch Changes

- Updated dependencies [091f35d]
  - @telorun/analyzer@0.115.2
  - @telorun/ide-support@0.115.2
  - @telorun/sdk@0.115.2
  - @telorun/templating@0.115.2

## 0.29.0

### Minor Changes

- a26f1c9: Studio: a signed-in developer creates, deploys and watches a Telo Cloud application without leaving Studio. "New Telo Cloud project…" in the workspace menu creates a project — Telo Cloud gives it one stage, Production, on the hosting the form names, which starts on the organization's default — and opens it; an organization's first project has its registry namespace claimed in the same dialog. For an Application, "Publish and deploy" publishes it and has Telo Cloud deploy the published version to the stage picked, following the deployment step by step. A new Cloud tab shows the application in each stage of its project: the version that serves, the deployment under way or why the last one failed, the stage's variables and secrets, its recent deployments, and the actions deploy a published version, revert to the previous version, promote from another stage, restart and cancel. Stopping, deleting, scaling and stages stay in the Telo Cloud console, which each stage links to.

  The desktop app asks for two more permissions at sign-in (creating projects and claiming the registry namespace), so a user signed in before this release signs in again to create a project.

## 0.28.0

### Minor Changes

- 2815bea: Studio: the web build opens the Telo Cloud project a console link names. On `/?org=<org id>&project=<project id>[&module=<module path>]` it signs the visitor in to that organization when they are signed out or signed in to another, opens the project's working copy and, with `module`, that module, then removes the parameters from the address. A project it cannot open — unknown, or not the visitor's — and a module the project does not hold are reported instead of leaving an empty editor. Until now the parameters were ignored and the last workspace was restored.

### Patch Changes

- 2815bea: Studio: the interface is set in Geist. The font was declared and downloaded but never applied — the theme wrapper around the app put its own system font stack over it — and it is now shipped in the build instead of loaded from Google Fonts, so the desktop app has it offline. The top bar's wordmark shows "Studio" in the Telo brand colour.

## 0.27.0

### Minor Changes

- 16e219b: Studio: a browser-stored workspace can be copied into a Telo Cloud project. "Copy to Telo Cloud project…" in the workspace menu writes its files into the project's working copy as uncommitted changes and opens the project; committing puts them in git, after which Studio offers to remove the browser workspace. The target must have no uncommitted changes, files the project already holds are listed before they are replaced, and a copy the repository's limits would refuse is not started.

  The view strip above a module and the run dock's header wrap in a narrow pane, so the run controls and the dock's actions stay on screen.

## 0.26.6

### Patch Changes

- @telorun/analyzer@0.115.1
- @telorun/ide-support@0.115.1
- @telorun/sdk@0.115.1
- @telorun/templating@0.115.1

## 0.26.5

### Patch Changes

- @telorun/analyzer@0.115.0
- @telorun/ide-support@0.115.0
- @telorun/sdk@0.115.0
- @telorun/templating@0.115.0

## 0.26.4

### Patch Changes

- Updated dependencies [4761218]
- Updated dependencies [4761218]
- Updated dependencies [e314d27]
- Updated dependencies [4761218]
- Updated dependencies [e0dc0bf]
  - @telorun/analyzer@0.114.0
  - @telorun/ide-support@0.114.0
  - @telorun/sdk@0.114.0
  - @telorun/templating@0.114.0

## 0.26.3

### Patch Changes

- Updated dependencies [2aec2f7]
- Updated dependencies [2aec2f7]
  - @telorun/analyzer@0.113.0
  - @telorun/ide-support@0.113.0
  - @telorun/sdk@0.113.0
  - @telorun/templating@0.113.0

## 0.26.2

### Patch Changes

- Updated dependencies [71da112]
  - @telorun/analyzer@0.112.0
  - @telorun/sdk@0.112.0
  - @telorun/ide-support@0.112.0
  - @telorun/templating@0.112.0

## 0.26.1

### Patch Changes

- Updated dependencies [587220a]
- Updated dependencies [587220a]
- Updated dependencies [587220a]
  - @telorun/editor-protocol@0.1.1
  - @telorun/glob@0.3.1
  - @telorun/sdk@0.111.0
  - @telorun/templating@0.111.0
  - @telorun/language-host@0.2.1
  - @telorun/analyzer@0.111.0
  - @telorun/ide-support@0.111.0

## 0.26.0

### Minor Changes

- 7c6fd46: Studio switches and closes workspaces from one menu in the top bar, and is usable at phone width.

  The workspace menu lists what the device can open without asking — the browser-stored workspace and the Telo Cloud working copies it holds, signed in or not — beside "Open folder…", "Open from Telo Cloud…" and "Close workspace". A closed workspace stays closed across a reload. The "No workspace open" screen names the browser workspace ("Open browser workspace") and offers Telo Cloud beside it. The top bar drops the permanently disabled "Save", shows Settings and the Cloud account as icons, and carries the workspace, module and telo version on its left.

  Below 768px the sidebar is a drawer, the top bar folds Undo, Redo and the theme into one menu, the agent panel and the topology's detail panel cover the editor, and the topology's two side columns open over the canvas instead of beside it. Every control that appeared only on hover — a tab's close button among them — is shown on a touch screen.

## 0.25.0

### Minor Changes

- 9254474: Studio opens Telo Cloud workspaces: optional sign-in on the web and desktop builds, a local working copy of the workspace's git repository, commit, update with a per-file conflict choice, and publishing a module to the workspace's registry. The web build is also released as the container image `ghcr.io/telorun/studio-web`, with the Helm chart `oci://ghcr.io/telorun/charts/studio-web` to deploy it.

  `telo publish -o json` reports one entry per manifest under `modules`: a stable failure `code` with its `details`, or the `version`, `digest` and `integrity` of what was pushed and whether it was `identical` to what is already published. Every unpublished sibling import is now reported, not only the first. A transport's publish result carries the pushed artifact's `digest`.

  The `requires.telo` edge check now starts `npx` outside the module's directory, so a `.npmrc` beside the manifest no longer decides which registry `@telorun/cli` is installed from.

### Patch Changes

- @telorun/sdk@0.110.0
- @telorun/templating@0.110.0
- @telorun/analyzer@0.110.0
- @telorun/ide-support@0.110.0

## 0.24.0

### Minor Changes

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

- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
  - @telorun/analyzer@0.109.0
  - @telorun/ide-support@0.109.0
  - @telorun/sdk@0.109.0
  - @telorun/templating@0.109.0
  - @telorun/language-host@0.2.0
  - @telorun/debug-wire@0.4.3
  - @telorun/debug-ui@0.6.5

## 0.23.1

### Patch Changes

- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
  - @telorun/analyzer@0.108.0
  - @telorun/ide-support@0.108.0
  - @telorun/sdk@0.108.0
  - @telorun/templating@0.108.0

## 0.23.0

### Minor Changes

- ced88ae: The web build's `?open=` parameter also takes a pinned published ref, `oci://<host>/<repo>@<version>#sha256-<pin>` (with `#` encoded as `%23`). Studio reads the manifest through the hub's manifest cache, verifies it against the pin, and copies it alone into `/workspace/apps/<slug>/telo.yaml`; the confirmation lists the payload layers its `layers:` index declares that are not copied. A ref with no version or pin, a pin that arrived as the page fragment, a version the cache does not hold and a pin mismatch are each refused with an actionable message. `https://` links behave as before.

### Patch Changes

- 15c4d46: Opening a workspace no longer crashes the editor with "Maximum update depth exceeded" (React error #185). The workspace bridge the editor registers with the authoring agent was rebuilt on every render, and each registration re-rendered the editor in turn; it is now rebuilt only when the workspace root changes.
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
  - @telorun/ide-support@0.107.0
  - @telorun/sdk@0.107.0

## 0.22.6

### Patch Changes

- Updated dependencies [31b22f5]
- Updated dependencies [f37047a]
- Updated dependencies [31b22f5]
  - @telorun/analyzer@0.106.0
  - @telorun/sdk@0.106.0
  - @telorun/ide-support@0.106.0
  - @telorun/templating@0.106.0

## 0.22.5

### Patch Changes

- Updated dependencies [9f62699]
- Updated dependencies [57045e6]
  - @telorun/sdk@0.105.0
  - @telorun/analyzer@0.105.0
  - @telorun/ide-support@0.105.0
  - @telorun/templating@0.105.0

## 0.22.4

### Patch Changes

- Updated dependencies [4641afc]
- Updated dependencies [4641afc]
  - @telorun/sdk@0.104.0
  - @telorun/analyzer@0.104.0
  - @telorun/ide-support@0.104.0
  - @telorun/templating@0.104.0

## 0.22.3

### Patch Changes

- Updated dependencies [722c0a3]
  - @telorun/ide-support@0.103.2
  - @telorun/sdk@0.103.2
  - @telorun/templating@0.103.2
  - @telorun/analyzer@0.103.2

## 0.22.2

### Patch Changes

- @telorun/sdk@0.103.1
- @telorun/templating@0.103.1
- @telorun/analyzer@0.103.1
- @telorun/ide-support@0.103.1

## 0.22.1

### Patch Changes

- Updated dependencies [8f53492]
  - @telorun/analyzer@0.103.0
  - @telorun/ide-support@0.103.0
  - @telorun/sdk@0.103.0
  - @telorun/templating@0.103.0

## 0.22.0

### Minor Changes

- eadb75a: Changed: every diagnostic studio shows — source view markers, form fields, topology and outline badges, the module's diagnostics summary — and the source view's completion, hover, go-to-definition, rename, signature help, semantic colouring, quick fixes and import-upgrade lenses — and the same features in a resource's YAML pane, which now edits its file's text live — come from the engine of the telo version each module is edited against, running in a Web Worker behind `@telorun/language-host`. The engine studio ships is served with the app as `engine/language-server-<content hash>.mjs` and named by its own handshake — a build of an unreleased tree shows **Telo X (unreleased build)**; other versions are downloaded from the npm registry, verified, and kept in Cache Storage `telo-engines`. A new per-workspace telo version setting (Auto, or an exact version) sits in the top bar beside a "Telo X" status that names what chose X, or the error state with "Select version" and "Retry" — an engine that crashes or never starts included. The structured views (topology, forms, canvas) keep reading studio's bundled model. Running is unaffected.

### Patch Changes

- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
  - @telorun/analyzer@0.102.0
  - @telorun/editor-protocol@0.1.0
  - @telorun/ide-support@0.102.0
  - @telorun/language-host@0.1.0
  - @telorun/sdk@0.102.0
  - @telorun/templating@0.102.0

## 0.21.0

### Minor Changes

- e42957e: Added: completion for a value's YAML tag. Typing `!` at a value (`root: !mo`) offers the tags that field takes — `!cel`, `!interpolate`, `!literal`, `!include-text`, `!include-bytes`, `!module-path`, or `!ref` alone at a reference slot — by the rule studio's schema form already applied: a tag's produced type must fit the field's declared schema (a union is compared branch by branch), and an expression tag is offered only where `telo check` evaluates the field. A field of an inline resource is resolved against its own kind. After `!include-text`, `!include-bytes` or `!module-path`, the value completes as a path relative to the module root (never the declaring file's directory), listing directories first, hiding dot-entries until the typed name starts with `.`, and offering nothing above the root or for an absolute path; a directory under a file-only tag inserts its `/` and reopens completion. VS Code and studio's source view gain `!` as a trigger character. The tag vocabulary is shared as `offeredValueTags` / `valueTag`, which studio's schema form now reads. `IdeEnvironmentAdapter` gains a required `listModuleEntries(relPath)`, resolved against the module root, and `CompletionResult` gains `retrigger` plus the `file` and `keyword` kinds. `AnalysisRegistry.celEvalModeAt(kind, path)` answers whether a field is evaluated, with the sites and gate the analysis pass uses for `CEL_IN_NON_EVAL_FIELD`.

### Patch Changes

- Updated dependencies [53e8f07]
- Updated dependencies [e42957e]
- Updated dependencies [e42957e]
  - @telorun/analyzer@0.84.0
  - @telorun/templating@0.25.0
  - @telorun/ide-support@0.24.0

## 0.20.3

### Patch Changes

- Updated dependencies [cf3d802]
- Updated dependencies [cf3d802]
- Updated dependencies [5c3ec2f]
- Updated dependencies [cf3d802]
- Updated dependencies [cf3d802]
  - @telorun/analyzer@0.83.0
  - @telorun/templating@0.24.0
  - @telorun/sdk@0.101.0
  - @telorun/ide-support@0.23.0
  - @telorun/debug-wire@0.4.2
  - @telorun/debug-ui@0.6.4

## 0.20.2

### Patch Changes

- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
  - @telorun/analyzer@0.82.0
  - @telorun/sdk@0.100.0
  - @telorun/ide-support@0.22.2
  - @telorun/templating@0.23.0

## 0.20.1

### Patch Changes

- Updated dependencies [71fb621]
  - @telorun/templating@0.23.0
  - @telorun/analyzer@0.81.0
  - @telorun/ide-support@0.22.1

## 0.20.0

### Minor Changes

- 95762d6: Host paths and module paths: a path is anchored by what declares it

  `x-telo-type: Telo.HostPath` is a new value type for an absolute path on the machine running the application. In CEL it is a type of its own: extend one with the new `.joinPath('sub/dir')`, which joins with the host's separator (`\` on Windows) and keeps it a host path, and read it as text with `string(path)`; a plain string where a host path is required is a static error. Every value-type brand now converts to its base the same way (`int(ports.http)`). A relative one is refused wherever it is held — `HOST_PATH_RELATIVE` at `telo check`, with a repair to `!module-path`, and `ERR_HOST_PATH_RELATIVE` at creation for a relative path an expression computes — except in an Application `variables:` / `secrets:` entry typed `Telo.HostPath`, whose env value or `default:` is resolved against the working directory at load. That is the directory `.env` is read from, and for a packaged executable started by double-click, the one it sits in.

  Nothing else anchors a relative host path, and `telo check` says so where it is written: a relative `default:` at a host-path field of a kind's schema or a library variable is `HOST_PATH_RELATIVE` at the declaring document, and a plain CEL reference feeding a host-path field from a source declared as something else (a `type: string` variable) is `HOST_PATH_UNTYPED_SOURCE` — at the resource field, and where an import supplies a library's host-path variable. A relative literal an import passes to a library's host-path variable, and an expression starting with a relative literal (`'data/' + variables.name`), are `HOST_PATH_RELATIVE` as well. A union field with a constant branch (`":memory:"`) beside a path now reads each value as the branch it names, statically and at runtime.

  `!module-path <path>` is a new tag naming a file or directory that ships with the module by its location. The kernel resolves it at resource creation to the absolute path on disk (`ERR_MODULE_PATH_NOT_FOUND` when nothing is there). `telo publish` and `telo package` carry everything beneath a named directory with no `files:` entry and refuse one that is missing or empty (`MODULE_PATH_NOT_FOUND` / `MODULE_PATH_EMPTY`). A missing one in the entry module is also reported by `telo check`, VS Code and Studio: the loader asks the new optional `ManifestSource.exists(base, relative)`, implemented by the Node, VS Code, Tauri and File System Access sources, and records it as `LoadedGraph.modulePathDiagnostics`. A tag on a document that is never instantiated is `MODULE_PATH_OUTSIDE_RESOURCE`, and `DiagnosticFix.tag` gains `module-path`. The Rust templating crate reads the tag and the Rust kernel resolves it.

  Studio offers `!module-path` as a path tag wherever its produced `Telo.HostPath` fits the field.

### Patch Changes

- 95762d6: No console windows on Windows

  Telo Studio no longer opens a console window on Windows when it checks for Docker in settings or starts, stops or talks to a local runner (the `docker`, `telo runner` and `taskkill` processes now start without a window). `telo runner` also starts each session's `telo run` and its `taskkill` with their windows hidden.

- Updated dependencies [95762d6]
  - @telorun/sdk@0.98.0
  - @telorun/templating@0.22.0
  - @telorun/analyzer@0.80.0
  - @telorun/ide-support@0.22.0

## 0.19.0

### Minor Changes

- 2cbf883: Open a templated kind's body as a canvas of its own

  A templated kind in the module drawer now opens its body as a module graph: each `resources:` entry is a box with its own rows, ports and edges, references between entries are edges, and the definition's `targets:` (or its single `run:` target) mark the entries it starts. Edits on that canvas write back into the definition — an entry's rows, slots and wires into its `resources:` entry, a resource created for a slot as a new sibling entry, and "Start at boot" into `targets:` (a lone `run:` becomes `targets:` once a second entry is added). The analyzer exports `templateModule`, which lays a definition's body out as a module for `buildModuleGraph`. A module resource the body references is drawn read-only (ownership `enclosing`), and a slot forwarding `self.<path>` is an edge to a node standing for what the instance supplies (ownership `forwarded`). A write to a name the body declares twice is refused with an error rather than sent to the first entry.

  A boot target written as an inline invoke step now marks the resource it invokes ("invoked at boot", with its position, step name and `when:`), and the boot toggle on such a resource removes that entry instead of appending a duplicate `!ref`.

### Patch Changes

- Updated dependencies [2cbf883]
- Updated dependencies [2cbf883]
- Updated dependencies [2cbf883]
  - @telorun/analyzer@0.79.0
  - @telorun/templating@0.21.1
  - @telorun/sdk@0.97.0
  - @telorun/ide-support@0.21.4

## 0.18.0

### Minor Changes

- abe08ab: The module graph no longer draws the module root. An Application's boot sequence (`targets:`) is shown instead as a marker on each resource it starts — its position in the boot order, drawn conditional for a gated entry with the `when:` on hover — and as an ordered Boot section in the module bar that lists every entry (bare, gated and inline invoke steps), reorders, removes and adds them. A resource whose kind may be booted offers "Start at boot" / "Don't start at boot" from its context menu. The Application's `logging:` block is edited from a Logging section in the module bar.
- abe08ab: The template gallery is now "Starters": the empty-workspace panel offers "Start from a starter", the new-module dialog lists starters, and a starter is fetched from `starters.json` (catalog key `starters`) under the new default `https://raw.githubusercontent.com/telorun/telo/refs/heads/main/starters`. The setting that overrides the source is `startersBaseUrl`; a value saved under the former `templatesBaseUrl` is read as `startersBaseUrl` on load. A custom gallery host must rename its `templates.json` to `starters.json` and its top-level `templates` key to `starters`.

### Patch Changes

- Updated dependencies [abe08ab]
- Updated dependencies [abe08ab]
- Updated dependencies [abe08ab]
  - @telorun/analyzer@0.78.0
  - @telorun/sdk@0.96.0
  - @telorun/ide-support@0.21.3
  - @telorun/templating@0.21.0

## 0.17.0

### Minor Changes

- d6ccba0: Run applications through the bundled `telo` CLI by default on the desktop, instead of only through a Docker container.

  Every desktop build now carries the `telo` executable it runs applications with, staged as a Tauri sidecar and built from the same commit as the editor — so a first launch runs a manifest with nothing installed, no image to pull, and no daemon. The shell supervises `telo runner` on loopback and the editor talks to it over the same `/v1` contract it uses for every other runner, so the new adapter is the same thin "where does the base URL come from" wrapper the Docker one is.

  Which `telo` runs is never a property of the machine: the runner's one setting is the executable, defaulting to the bundled sidecar, and nothing searches `PATH` or compares versions. A build started with no sidecar beside it names this checkout's CLI explicitly instead. A manifest whose `requires: telo:` floor is above the bundled runtime reports that at the manifest, with the floor named.

  The runner it starts allows only this editor's own webview origins, because a local API that runs code is reachable from every page the browser visits. Stopping a local runner from Settings now asks the adapter rather than a table of adapter names, so a third supervised runner needs no change there.

  The Docker runner is unchanged and stays selectable — it is the one that runs an application the way production does, and it remains the only local option in the browser build. Only a first launch picks the CLI runner; an existing selection is left alone.

## 0.16.9

### Patch Changes

- Updated dependencies [815f566]
  - @telorun/analyzer@0.77.1
  - @telorun/ide-support@0.21.2

## 0.16.8

### Patch Changes

- Updated dependencies [0796a3c]
- Updated dependencies [0796a3c]
- Updated dependencies [0796a3c]
- Updated dependencies [814cd18]
  - @telorun/analyzer@0.77.0
  - @telorun/sdk@0.93.0
  - @telorun/ide-support@0.21.1
  - @telorun/templating@0.21.0

## 0.16.7

### Patch Changes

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
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
  - @telorun/analyzer@0.76.0
  - @telorun/ide-support@0.21.0
  - @telorun/sdk@0.92.0
  - @telorun/templating@0.21.0

## 0.16.6

### Patch Changes

- Updated dependencies [3372dac]
  - @telorun/sdk@0.91.0
  - @telorun/analyzer@0.75.0
  - @telorun/templating@0.20.1
  - @telorun/ide-support@0.20.2

## 0.16.5

### Patch Changes

- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [40a5d50]
  - @telorun/analyzer@0.74.0
  - @telorun/sdk@0.90.0
  - @telorun/ide-support@0.20.1
  - @telorun/templating@0.20.1

## 0.16.4

### Patch Changes

- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [5e89ea5]
  - @telorun/analyzer@0.73.0
  - @telorun/templating@0.20.0
  - @telorun/ide-support@0.20.0
  - @telorun/glob@0.3.0

## 0.16.3

### Patch Changes

- Updated dependencies [2d93519]
- Updated dependencies [8cfb01c]
- Updated dependencies [a9d05db]
- Updated dependencies [2d93519]
  - @telorun/analyzer@0.72.0
  - @telorun/ide-support@0.19.0
  - @telorun/templating@0.19.0

## 0.16.2

### Patch Changes

- Updated dependencies [61ad85e]
- Updated dependencies [61ad85e]
- Updated dependencies [7658f43]
  - @telorun/sdk@0.87.0
  - @telorun/analyzer@0.71.0
  - @telorun/templating@0.18.0
  - @telorun/ide-support@0.18.3

## 0.16.1

### Patch Changes

- Updated dependencies [ad690e8]
- Updated dependencies [ad690e8]
  - @telorun/analyzer@0.70.0
  - @telorun/sdk@0.86.0
  - @telorun/ide-support@0.18.2
  - @telorun/templating@0.18.0

## 0.16.0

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

### Patch Changes

- Updated dependencies [7ddd502]
- Updated dependencies [8dc6e35]
  - @telorun/analyzer@0.69.0
  - @telorun/ide-support@0.18.1

## 0.15.1

### Patch Changes

- Updated dependencies [d887374]
- Updated dependencies [c15b198]
  - @telorun/analyzer@0.68.0
  - @telorun/ide-support@0.18.0

## 0.15.0

### Minor Changes

- d5b8228: Watch sessions: a session can now be a workspace that runs continuously instead
  of one run. One pod holds a shared `/workspace` volume, a `workspace` container
  serving the editor's file routes, one container per application under `telo run
--watch`, and optionally a co-resident agent from the operator's app catalog — so
  an edit costs a kernel reload rather than a pod. Off unless
  `RUNNER_WATCH_SESSIONS` is set; run sessions are unchanged.

  Session status and run outcome become two nouns on one stream. `status` is the
  session's (`starting`/`running`/`suspended`/`stopped`/`failed`), while a new `run`
  event carries one application's generation — so a one-shot Runnable finishing
  leaves the session alive and the next edit starts the next generation. `run`
  events are projected from the kernel debug stream rather than parsed out of a
  terminal, and the CLI now emits `Kernel.RunFailed` for the one case that stream
  did not carry: a manifest that fails to load at all.

  Breaking, and the ripple is the reason the version moves rather than the size of
  it: `RunnerFeatures.io` becomes a list of attach modes; `progress`, `debug`,
  `reachability` and the byte channel are qualified by application (`/io` takes
  `?app=`, and every binary frame gains a stream tag); and the `stdout` / `stderr`
  `RunEvent` variants are deleted — nothing ever emitted them, so they were a
  contract in shape only. Workload output travels the byte channel, as it always
  did in practice.

  `@telorun/debug-wire` gains no code — its README now writes down the four kernel
  events a HOST derives behaviour from (`Kernel.Starting`, `Kernel.Stopped`,
  `Kernel.RunFailed`, `Kernel.PortsResolved`) and the requirement that a stream
  with a replay buffer carry a monotonic `id:` and honour `Last-Event-ID`. The
  dotted event vocabulary is otherwise open; these four are the exception because a
  kernel that omits them leaves a runner with no run outcomes and no way to
  re-route a port, so a second runtime needs them written down.

  The CLI also honours `CLICOLOR_FORCE` for Node's colour libraries, bridging it
  onto `FORCE_COLOR` when that is not already set — one variable now reaches a
  Rust, Go or Node workload alike, and `FORCE_COLOR=0` beside `CLICOLOR_FORCE=1`
  keeps its meaning.

### Patch Changes

- Updated dependencies [7d49da2]
- Updated dependencies [46295b2]
- Updated dependencies [46295b2]
- Updated dependencies [46295b2]
- Updated dependencies [d5b8228]
  - @telorun/analyzer@0.67.0
  - @telorun/sdk@0.83.0
  - @telorun/templating@0.18.0
  - @telorun/debug-wire@0.4.1
  - @telorun/ide-support@0.17.1
  - @telorun/debug-ui@0.6.3

## 0.14.0

### Minor Changes

- b9c0dbe: Renamed Telo Editor to Telo Studio. The app moved to `apps/studio`, the package
  is `@telorun/studio`, the desktop bundle is `telo-studio` with identifier
  `com.telo.studio`, and the web build now deploys to `studio.telo.run` (releases
  to the `telorun/studio` repo, tagged `studio-v*`).

  Two consequences for existing users. The desktop app's new bundle identifier
  makes it a distinct application: an installed Telo Editor will not update to
  Telo Studio and both can be installed side by side.

  Browser storage keys were renamed to a `telo-studio:<area>[:v<N>]` scheme. A
  one-time migration at startup moves every key written under the old name, in
  both stores — `localStorage` for workspaces, history, deployments, the run
  index, settings and agent conversations, and `sessionStorage` for the per-tab
  run resume cursors — so nothing is lost on upgrade. A key that cannot be
  rewritten (an exhausted quota) is reported to the console and retried on a
  later start; readers treat their own missing key as "no persisted state", so a
  partial migration degrades rather than corrupts.

### Patch Changes

- Updated dependencies [cbc2a4d]
- Updated dependencies [68aa6dc]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
- Updated dependencies [b9c0dbe]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
  - @telorun/analyzer@0.66.0
  - @telorun/ide-support@0.17.0
  - @telorun/templating@0.17.0
  - @telorun/sdk@0.82.1

> Released as `telo-editor` / `@telorun/editor` through 0.13.17.

## 0.13.17

### Patch Changes

- Updated dependencies [ffe8ca5]
- Updated dependencies [67cafc0]
- Updated dependencies [ffe8ca5]
- Updated dependencies [6dd29e6]
  - @telorun/analyzer@0.65.0
  - @telorun/ide-support@0.16.1
  - @telorun/sdk@0.82.0
  - @telorun/templating@0.16.0

## 0.13.16

### Patch Changes

- Updated dependencies [d267c7f]
- Updated dependencies [839fb45]
  - @telorun/sdk@0.80.0
  - @telorun/analyzer@0.64.0
  - @telorun/ide-support@0.16.0
  - @telorun/templating@0.16.0

## 0.13.15

### Patch Changes

- Updated dependencies [7463386]
- Updated dependencies [321f153]
- Updated dependencies [321f153]
- Updated dependencies [321f153]
- Updated dependencies [b5dc9d5]
- Updated dependencies [18a5d61]
- Updated dependencies [c7fdbd9]
- Updated dependencies [7463386]
- Updated dependencies [c7fdbd9]
- Updated dependencies [7463386]
- Updated dependencies [321f153]
- Updated dependencies [9ac2b8a]
- Updated dependencies [321f153]
  - @telorun/sdk@0.79.0
  - @telorun/analyzer@0.63.0
  - @telorun/ide-support@0.15.0
  - @telorun/debug-ui@0.6.2
  - @telorun/templating@0.16.0

## 0.13.14

### Patch Changes

- Updated dependencies [afb2b05]
  - @telorun/analyzer@0.62.1
  - @telorun/ide-support@0.14.1

## 0.13.13

### Patch Changes

- Updated dependencies [17584a7]
- Updated dependencies [17584a7]
- Updated dependencies [987decd]
- Updated dependencies [d08c3bd]
  - @telorun/analyzer@0.62.0
  - @telorun/ide-support@0.14.0
  - @telorun/sdk@0.77.0
  - @telorun/templating@0.16.0

## 0.13.12

### Patch Changes

- Updated dependencies [f4efb4b]
  - @telorun/analyzer@0.61.0
  - @telorun/ide-support@0.13.3

## 0.13.11

### Patch Changes

- Updated dependencies [831c0c4]
- Updated dependencies [58bc988]
  - @telorun/sdk@0.75.0
  - @telorun/analyzer@0.60.0
  - @telorun/templating@0.16.0
  - @telorun/ide-support@0.13.2

## 0.13.10

### Patch Changes

- Updated dependencies [ccf56f5]
- Updated dependencies [35e1a58]
  - @telorun/sdk@0.74.0
  - @telorun/analyzer@0.59.0
  - @telorun/templating@0.15.0
  - @telorun/ide-support@0.13.1

## 0.13.9

### Patch Changes

- Updated dependencies [a434722]
- Updated dependencies [c8d457b]
  - @telorun/analyzer@0.58.0
  - @telorun/templating@0.14.0
  - @telorun/ide-support@0.13.0
  - @telorun/sdk@0.73.0

## 0.13.8

### Patch Changes

- Updated dependencies [55a7bef]
- Updated dependencies [e801bd2]
  - @telorun/templating@0.13.0
  - @telorun/analyzer@0.57.0
  - @telorun/ide-support@0.12.0
  - @telorun/sdk@0.72.0

## 0.13.7

### Patch Changes

- 51d7156: Imports view re-pins an upgraded import instead of announcing it dropped the pin.

  The hub reports an integrity pin per version on `GET /module/versions`, and `fetchHubVersions` already parsed it — the Imports view then discarded it in three places, mapping every response down to bare version names and rewriting the source with `withRefVersion` alone, which sheds the fragment pin. Every upgrade therefore came out unpinned, with a banner telling the user to run `telo upgrade` to recover what the editor was holding all along. The VS Code lens had done this correctly since it landed; the editor's model/AST path never picked it up.

  Upgrading now folds the target version's published pin into the new source, so an already-pinned import stays pinned and an unpinned one gains a pin — the same outcome `telo upgrade` produces. The banner survives for the case it was written for: the hub publishes no hash for the version being moved to.

  Where the pin lands follows the shape the author wrote. An entry with an `integrity:` sibling keeps it (its value is replaced in place); everything else carries a `#sha256-…` fragment on the source. `ParsedImport` gained `integrity` so the sibling form is visible at all — an object-form pin previously read as "not pinned", so it was deleted silently, with not even the banner to show for it.

- Updated dependencies [0ea1b8b]
- Updated dependencies [0ea1b8b]
  - @telorun/sdk@0.70.0
  - @telorun/analyzer@0.56.1
  - @telorun/templating@0.12.0
  - @telorun/ide-support@0.11.3

## 0.13.6

### Patch Changes

- Updated dependencies [8cede51]
  - @telorun/analyzer@0.56.0
  - @telorun/ide-support@0.11.2

## 0.13.5

### Patch Changes

- Updated dependencies [2373398]
- Updated dependencies [2373398]
  - @telorun/sdk@0.68.0
  - @telorun/analyzer@0.55.0
  - @telorun/templating@0.12.0
  - @telorun/ide-support@0.11.1

## 0.13.4

### Patch Changes

- Updated dependencies [8a9b494]
- Updated dependencies [0938ed4]
  - @telorun/sdk@0.67.0
  - @telorun/analyzer@0.54.0
  - @telorun/ide-support@0.11.0
  - @telorun/templating@0.12.0

## 0.13.3

### Patch Changes

- Updated dependencies [3bd2de9]
  - @telorun/analyzer@0.53.0
  - @telorun/ide-support@0.10.1

## 0.13.2

### Patch Changes

- Updated dependencies [bd6398e]
- Updated dependencies [f94ff85]
- Updated dependencies [0bbbc3f]
  - @telorun/ide-support@0.10.0
  - @telorun/analyzer@0.52.0
  - @telorun/sdk@0.65.0
  - @telorun/templating@0.11.1

## 0.13.1

### Patch Changes

- Updated dependencies [c28ee72]
- Updated dependencies [424aacf]
- Updated dependencies [642b057]
  - @telorun/ide-support@0.9.0
  - @telorun/analyzer@0.51.0
  - @telorun/sdk@0.64.0
  - @telorun/templating@0.11.1

## 0.13.0

### Minor Changes

- 3e9f802: Surface outdated `imports:` entries in the IDE, the way the telo editor's Imports view already does.

  `@telorun/analyzer` gains `newestModuleVersion(versions, { includePrerelease })` beside `isNewerModuleVersion`. Both halves of an upgrade check have to come from one rule: a host that decides "behind" through the shared ordering but reads "latest" off the head of a version list is answering with whatever order its index happened to return. For a module whose newest tag is a prerelease, list-order said the import was behind while the ordering rule said it was current — the same manifest against the same hub, two answers. Unparseable tags (an OCI digest, a moving `latest`) are dropped rather than ordered, and prereleases are excluded unless asked for, matching `telo upgrade`'s default. The editor's Imports view now derives its "latest" through it, so its badge no longer offers `-rc` builds as automatic upgrade targets; the per-import dropdown still lists every version for a deliberate pick.

  `@telorun/ide-support` gains `buildImportUpgrades(text, listVersions, docs?)` — a host-neutral builder that locates every `imports:` entry of a module document, asks a caller-supplied `ModuleVersionLookup` for each distinct base ref's versions, and returns the source edits that re-point the ones that are behind. Both authored shapes are handled: for the object form the now-stale `integrity:` line is deleted alongside the source rewrite, because the pin hashes the `telo.yaml` of the version being replaced and carrying it forward would turn the next install into a tamper error. An entry whose pin shares a line with other fields is reported as a skip — carrying its anchor and versions, so a host renders it in place of the upgrade affordance rather than showing nothing for an import that is behind.

  The VS Code extension renders it as CodeLenses: a summary lens on the `imports:` key (`2 imports outdated · Upgrade all`), a per-entry lens (`↑ 0.9.0 → 1.0.0`), and a warning lens for a skip. Version lists come from the hub, memoized so lens resolution stays off the keystroke path — failures are memoized too, on a shorter clock, or an unreachable hub would fire a request per base ref on every keystroke. A click that changes nothing now says which of the three reasons applied: a lookup that failed, a skip that named a reason, or genuinely current. Hub failures go to a new `Telo` output channel, reachable from the failure notification. New setting `telo.importUpgrades.enabled` turns the feature and its hub traffic off; new command `Telo: Check Imports for Updates` drops the memo and re-checks.

  `@telorun/cli` drops its private copy of the module-kind list in favour of the analyzer's `isModuleKind`.

### Patch Changes

- Updated dependencies [e52a2bf]
- Updated dependencies [e52a2bf]
- Updated dependencies [3e9f802]
  - @telorun/analyzer@0.50.0
  - @telorun/sdk@0.63.0
  - @telorun/ide-support@0.8.0
  - @telorun/templating@0.11.1

## 0.12.7

### Patch Changes

- Updated dependencies [15acf14]
- Updated dependencies [89ffea7]
- Updated dependencies [89ffea7]
  - @telorun/analyzer@0.49.1
  - @telorun/sdk@0.62.0
  - @telorun/ide-support@0.7.10
  - @telorun/templating@0.11.1

## 0.12.6

### Patch Changes

- Updated dependencies [bf324d2]
- Updated dependencies [2ee3598]
- Updated dependencies [bf324d2]
  - @telorun/sdk@0.61.0
  - @telorun/analyzer@0.49.0
  - @telorun/templating@0.11.0
  - @telorun/ide-support@0.7.9

## 0.12.5

### Patch Changes

- Updated dependencies [d23de89]
  - @telorun/analyzer@0.48.0
  - @telorun/sdk@0.60.0
  - @telorun/ide-support@0.7.8
  - @telorun/templating@0.11.0

## 0.12.4

### Patch Changes

- Updated dependencies [6376a66]
- Updated dependencies [6376a66]
  - @telorun/analyzer@0.47.0
  - @telorun/sdk@0.59.0
  - @telorun/ide-support@0.7.7
  - @telorun/templating@0.11.0

## 0.12.3

### Patch Changes

- Updated dependencies [8353d0e]
  - @telorun/sdk@0.58.0
  - @telorun/analyzer@0.46.0
  - @telorun/templating@0.11.0
  - @telorun/ide-support@0.7.6

## 0.12.2

### Patch Changes

- Updated dependencies [3729559]
  - @telorun/analyzer@0.45.0
  - @telorun/ide-support@0.7.5

## 0.12.1

### Patch Changes

- Updated dependencies [f3b044d]
  - @telorun/analyzer@0.44.0
  - @telorun/sdk@0.56.0
  - @telorun/ide-support@0.7.4
  - @telorun/templating@0.11.0

## 0.12.0

### Minor Changes

- 89bb36d: Add starter templates and hub-backed import search.

  Starter templates: a curated set (fetched over http(s), not bundled) offered on
  first run and when creating a module, via a shared dialog — pick a name, then a
  template or blank. Add-import now searches the telo hub and guards against
  silently clobbering an existing import alias.

### Patch Changes

- Updated dependencies [942c176]
- Updated dependencies [adc8459]
- Updated dependencies [adc8459]
- Updated dependencies [adc8459]
  - @telorun/sdk@0.54.0
  - @telorun/analyzer@0.43.0
  - @telorun/templating@0.11.0
  - @telorun/ide-support@0.7.3

## 0.11.15

### Patch Changes

- Updated dependencies [de6c2aa]
  - @telorun/analyzer@0.42.0
  - @telorun/ide-support@0.7.2

## 0.11.14

### Patch Changes

- Updated dependencies [ab4a911]
  - @telorun/templating@0.11.0
  - @telorun/analyzer@0.41.1
  - @telorun/ide-support@0.7.1

## 0.11.13

### Patch Changes

- Updated dependencies [0c1c8fd]
- Updated dependencies [2e1bb5c]
  - @telorun/analyzer@0.41.0
  - @telorun/ide-support@0.7.0

## 0.11.12

### Patch Changes

- Updated dependencies [bdc21e9]
  - @telorun/ide-support@0.6.0

## 0.11.11

### Patch Changes

- Updated dependencies [6418e2a]
  - @telorun/analyzer@0.40.0
  - @telorun/ide-support@0.5.0

## 0.11.10

### Patch Changes

- Updated dependencies [c1fef72]
  - @telorun/sdk@0.50.0
  - @telorun/analyzer@0.39.0
  - @telorun/debug-wire@0.4.0
  - @telorun/templating@0.10.1
  - @telorun/ide-support@0.4.45
  - @telorun/debug-ui@0.6.1

## 0.11.9

### Patch Changes

- Updated dependencies [2395a4a]
  - @telorun/sdk@0.49.0
  - @telorun/analyzer@0.38.0
  - @telorun/templating@0.10.1

## 0.11.8

### Patch Changes

- Updated dependencies [8af345f]
- Updated dependencies [0368e6f]
- Updated dependencies [8af345f]
  - @telorun/sdk@0.48.0
  - @telorun/analyzer@0.38.0
  - @telorun/templating@0.10.1
  - @telorun/ide-support@0.4.44

## 0.11.7

### Patch Changes

- Updated dependencies [ec524cd]
  - @telorun/analyzer@0.37.0
  - @telorun/sdk@0.47.0
  - @telorun/ide-support@0.4.43
  - @telorun/templating@0.10.1

## 0.11.6

### Patch Changes

- Updated dependencies [bd4f3ac]
  - @telorun/analyzer@0.36.0
  - @telorun/ide-support@0.4.42

## 0.11.5

### Patch Changes

- Updated dependencies [56c810b]
- Updated dependencies [d88a397]
  - @telorun/analyzer@0.35.0
  - @telorun/ide-support@0.4.41

## 0.11.4

### Patch Changes

- Updated dependencies [cd3ec0b]
  - @telorun/analyzer@0.34.1
  - @telorun/ide-support@0.4.40

## 0.11.3

### Patch Changes

- Updated dependencies [8c24da2]
  - @telorun/analyzer@0.34.0
  - @telorun/sdk@0.44.0
  - @telorun/ide-support@0.4.39
  - @telorun/templating@0.10.1

## 0.11.2

### Patch Changes

- Updated dependencies [3961e35]
- Updated dependencies [b5a325f]
- Updated dependencies [9a92bf1]
- Updated dependencies [9a92bf1]
  - @telorun/analyzer@0.33.0
  - @telorun/templating@0.10.1
  - @telorun/ide-support@0.4.38

## 0.11.1

### Patch Changes

- Updated dependencies [2ff9027]
  - @telorun/analyzer@0.32.0
  - @telorun/ide-support@0.4.37

## 0.11.0

### Minor Changes

- 721a241: Retire the Tauri-native local Docker runner in favor of a **local runner supervisor**: the desktop editor now runs the published `telorun/docker-runner` image as a local container (pinned to the docker-runner version built from the same commit; `latest` in dev) and talks to it through the standard http-runner adapter, so local runs gain everything the `/v1` contract carries — progress phases, per-port reachability, capabilities, session re-attach, and the authoring agent (`OPENAI_API_KEY` is forwarded from the host environment when present).

  Starting the runner is an explicit user action: availability reports can now carry an adapter-provided **action** (`AvailabilityAction`), rendered as a "Start local runner" button — with its consequences spelled out — in the run panel's unavailable banner and the runner settings row; a "Stop local runner" control tears it down. Nothing boots implicitly: not on launch, not on probe, not on Run. On editor quit the runner container and its bundle volume are removed (workload sessions stop with it).

  Persisted `tauri-docker` runner instances migrate in place to the new `local-docker` adapter (`image`/`pullPolicy` carry over; the remote-daemon `dockerHost` option is dropped — point a docker-runner at a remote daemon and add it as an HTTP runner instead).

### Patch Changes

- Updated dependencies [721a241]
  - @telorun/sdk@0.41.0
  - @telorun/analyzer@0.31.0
  - @telorun/templating@0.10.0

## 0.10.3

### Patch Changes

- Updated dependencies [36af5f5]
  - @telorun/analyzer@0.31.0
  - @telorun/ide-support@0.4.36

## 0.10.2

### Patch Changes

- Updated dependencies [5dd71ee]
  - @telorun/analyzer@0.30.1
  - @telorun/ide-support@0.4.35

## 0.10.1

### Patch Changes

- Updated dependencies [2d9323c]
- Updated dependencies [4e5d861]
  - @telorun/analyzer@0.30.0
  - @telorun/ide-support@0.4.34

## 0.10.0

### Minor Changes

- 897c0b9: Surface session port reachability on the endpoint badge instead of the log stream.

  After a session goes running, the runner (`watchReachability` in
  `@telorun/runner-core`, used by the k8s and docker backends) probes each declared
  tcp port and emits a structured `reachability` `RunEvent` per port — `checking`,
  then `reachable`, or `unreachable` after a 30s timeout (flipping back to
  `reachable` if it recovers). The editor renders this on each endpoint link in the
  debug panel: a spinner while checking, a green icon when reachable, a red icon
  when unreachable — turning the loopback-bind / wrong-port failure (previously an
  opaque downstream 502, or a late log line) into live status on the URL itself.

  The badge reflects reachability from the runner to the workload (pod network for
  k8s, published port / container for docker) — a proxy for the common loopback-bind
  failure, not end-to-end health of the public link, and a startup signal rather
  than continuous monitoring (a port that comes up then dies keeps its green icon).

### Patch Changes

- 897c0b9: Run controls: the top-bar Run button now becomes a Stop button while a run is
  live (one control, same slot) instead of showing a separate Stop or an
  always-present Run that restarts; the run-panel Stop is removed. Also adds an
  inline "Clear" action on the recent-runs dropdown header to clear finished run
  history — a still-live run is kept so it isn't orphaned.
- Updated dependencies [897c0b9]
  - @telorun/debug-ui@0.6.0

## 0.9.0

### Minor Changes

- 506fc90: Surface analyzer diagnostics across the editor: each overview-graph node (and
  Providers & Types strip entry) now shows a severity dot + count with a
  severity-colored border, and side-pane form fields surface the diagnostics whose
  path falls under them. The Source tab carries the module's diagnostic badge, and
  a preview notice sits above the graph canvas noting that visual editing is still
  incomplete.

### Patch Changes

- 506fc90: Publish Tauri desktop binaries (macOS, Windows, Linux) as GitHub Releases on
  each editor release, source the bundle version from package.json, and align the
  dialog plugin's npm package with its Rust crate.

## 0.8.14

### Patch Changes

- ac76b1f: Publish Tauri desktop binaries (macOS, Windows, Linux) as GitHub Releases on
  each editor release, and source the bundle version from package.json.

## 0.8.13

### Patch Changes

- Updated dependencies [ebca26a]
- Updated dependencies [d84a585]
  - @telorun/analyzer@0.29.0
  - @telorun/glob@0.2.0
  - @telorun/ide-support@0.4.33

## 0.8.12

### Patch Changes

- Updated dependencies [a9ac4ba]
- Updated dependencies [a125804]
- Updated dependencies [a125804]
  - @telorun/sdk@0.38.0
  - @telorun/analyzer@0.28.1
  - @telorun/debug-ui@0.5.0
  - @telorun/debug-wire@0.3.0
  - @telorun/templating@0.10.0
  - @telorun/ide-support@0.4.32

## 0.8.11

### Patch Changes

- Updated dependencies [5ea5ff3]
- Updated dependencies [5ea5ff3]
  - @telorun/analyzer@0.28.0
  - @telorun/ide-support@0.4.31

## 0.8.10

### Patch Changes

- Updated dependencies [dded615]
  - @telorun/sdk@0.36.0
  - @telorun/analyzer@0.27.0
  - @telorun/templating@0.10.0
  - @telorun/ide-support@0.4.30

## 0.8.9

### Patch Changes

- Updated dependencies [12f6d6f]
  - @telorun/analyzer@0.26.0
  - @telorun/ide-support@0.4.29

## 0.8.8

### Patch Changes

- Updated dependencies [d7fda97]
  - @telorun/sdk@0.34.0
  - @telorun/analyzer@0.25.0
  - @telorun/templating@0.10.0
  - @telorun/ide-support@0.4.28

## 0.8.7

### Patch Changes

- Updated dependencies [95f168e]
- Updated dependencies [95f168e]
  - @telorun/sdk@0.33.0
  - @telorun/analyzer@0.24.1
  - @telorun/templating@0.10.0

## 0.8.6

### Patch Changes

- Updated dependencies [a8c99ab]
  - @telorun/sdk@0.32.0
  - @telorun/debug-wire@0.2.0
  - @telorun/debug-ui@0.4.0
  - @telorun/analyzer@0.24.1
  - @telorun/templating@0.10.0

## 0.8.5

### Patch Changes

- Updated dependencies [b41012f]
- Updated dependencies [b41012f]
  - @telorun/debug-ui@0.3.0
  - @telorun/sdk@0.31.0
  - @telorun/analyzer@0.24.1
  - @telorun/templating@0.10.0

## 0.8.4

### Patch Changes

- Updated dependencies [b1dd65c]
- Updated dependencies [0c16f41]
  - @telorun/debug-ui@0.2.1
  - @telorun/templating@0.10.0
  - @telorun/analyzer@0.24.1
  - @telorun/ide-support@0.4.27

## 0.8.3

### Patch Changes

- Updated dependencies [aaa760d]
- Updated dependencies [aaa760d]
  - @telorun/analyzer@0.24.0
  - @telorun/templating@0.9.0
  - @telorun/ide-support@0.4.26

## 0.8.2

### Patch Changes

- Updated dependencies [d59e847]
- Updated dependencies [d59e847]
- Updated dependencies [d59e847]
  - @telorun/analyzer@0.23.2
  - @telorun/debug-wire@0.1.0
  - @telorun/debug-ui@0.2.0
  - @telorun/ide-support@0.4.25

## 0.8.1

### Patch Changes

- Updated dependencies [5973024]
  - @telorun/analyzer@0.23.1
  - @telorun/ide-support@0.4.24

## 0.8.0

### Minor Changes

- e6e8d88: Unify the docker and kubernetes runners behind a `/v1/capabilities` discovery
  endpoint. Runners advertise their own editable config schema; the editor
  collapses the docker-api and k8s adapters into a single capability-driven
  http-runner adapter with managed add/edit/remove/switch runners, and preflights
  required variables/secrets before a run.

### Patch Changes

- Updated dependencies [1ddd803]
  - @telorun/sdk@0.26.0
  - @telorun/analyzer@0.23.0
  - @telorun/templating@0.8.0

## 0.7.8

### Patch Changes

- Updated dependencies [c89e79b]
- Updated dependencies [4794671]
  - @telorun/analyzer@0.23.0
  - @telorun/ide-support@0.4.23

## 0.7.7

### Patch Changes

- Updated dependencies [ee8926f]
  - @telorun/templating@0.8.0
  - @telorun/analyzer@0.22.0
  - @telorun/ide-support@0.4.22

## 0.7.6

### Patch Changes

- Updated dependencies [8586b39]
- Updated dependencies [2292a84]
  - @telorun/analyzer@0.21.0
  - @telorun/sdk@0.23.0
  - @telorun/templating@0.7.0
  - @telorun/ide-support@0.4.21

## 0.7.5

### Patch Changes

- Updated dependencies [06cfcbf]
- Updated dependencies [06cfcbf]
- Updated dependencies [06cfcbf]
  - @telorun/analyzer@0.20.0
  - @telorun/templating@0.6.0
  - @telorun/ide-support@0.4.20

## 0.7.4

### Patch Changes

- Updated dependencies [64debb5]
  - @telorun/templating@0.5.0
  - @telorun/sdk@0.21.0
  - @telorun/analyzer@0.19.1
  - @telorun/ide-support@0.4.19

## 0.7.3

### Patch Changes

- Updated dependencies [81ebf47]
- Updated dependencies [ea57e10]
- Updated dependencies [81ebf47]
  - @telorun/analyzer@0.19.0
  - @telorun/ide-support@0.4.18

## 0.7.2

### Patch Changes

- Updated dependencies [5331205]
  - @telorun/sdk@0.19.0
  - @telorun/analyzer@0.18.0
  - @telorun/templating@0.4.1

## 0.7.1

### Patch Changes

- Updated dependencies [d2294de]
  - @telorun/analyzer@0.18.0
  - @telorun/sdk@0.18.0
  - @telorun/ide-support@0.4.17
  - @telorun/templating@0.4.1

## 0.7.0

### Minor Changes

- 125aeec: Add "Open in Telo Editor" support: launching the editor with a `?open=<url>` query parameter fetches a manifest over HTTP (e.g. a GitHub raw URL) and copies it into an in-browser virtual workspace under `/workspace/apps/<slug>/telo.yaml` for local editing. Relative (same-origin) imports cascade — their files are fetched and persisted verbatim, mirroring their layout relative to the root (without escaping the workspace) — while registry imports continue to resolve via the configured registry adapters. Before anything is written, a confirmation dialog previews the application/library name, description, declared imports, and the exact list of files to be created (flagging overwrites). A toast confirms the import. `loadWorkspace` now also resolves local imports that point at non-`telo.yaml` files copied in by a cascade.
- 3dc20d0: Add a Kubernetes runner. Extract backend-neutral `@telorun/runner-core` from docker-runner (shared `/v1` contract, routes, registry, SSE, ring buffers) behind a `RunnerBackend` seam; docker-runner becomes a thin backend over it with no behaviour change. Add `@telorun/k8s-runner`, a `KubernetesBackend` that runs Telo apps as sandboxed Pods (attach-based PTY, hard-ceiling limit clamping, tokenized bundle delivery, per-session ingress, orphan reaping) plus a Helm chart (RBAC, quota, NetworkPolicy) and a CI image job. Add a k8s editor `RunAdapter` via a shared `createHttpRunnerAdapter` factory. Rename the docker image `telorun/telo-runner` → `telorun/docker-runner`.
- e9c73ed: Add a raw file explorer and unified open-editors tabs. The left sidebar now shows the full workspace file tree (create/rename/delete/drag-move, with selection driving where new files land and top-level folders expanded by default), backed by a new `rename` workspace-adapter primitive across the Tauri, File System Access, and localStorage backends. The center pane is now a VSCode-style tab strip: module tabs host the structured views while non-telo files open in a Monaco editor (binary files show a placeholder). Open tabs, the active tab, and expanded folders persist across reloads, and structural file ops re-scan the workspace so the Applications/Libraries view stays in sync. Imports, Definitions, Resources, and Kinds moved from the sidebar/Inventory into dedicated module-view tabs (Imports keeps add/remove and the version-upgrade dropdown); the Inventory view and the redundant file-path/module-path labels were removed.

## 0.6.0

### Minor Changes

- 10868cd: Add "Open in Telo Editor" support: launching the editor with a `?open=<url>` query parameter fetches a single manifest over HTTP (e.g. a GitHub raw URL), copies it into an in-browser virtual workspace under `/workspace/apps/<slug>/telo.yaml`, and opens it for local editing. If a module with the same slug already exists, the user is prompted to confirm an overwrite via an alert dialog. A toast confirms a successful load.

### Patch Changes

- 69a0a8d: Align the telo-editor's static-analysis projection with the CLI's import boundary. Extract `flattenForAnalyzer`'s local/foreign forwarding rule into a shared `selectModuleManifestsForAnalysis` helper so the editor and the CLI cannot drift, and have the editor apply it per closure: the closure root stays fully local while imported modules forward only their definitions/abstracts/imports plus `exports.resources` instances (flagged `forwardedExport`). The editor now also anchors a closure at every workspace-local module (not just Applications), so a library imported by an app is validated in its own scope instead of the consumer's. Fixes cross-module `!ref Alias.export` (e.g. a flat `targets` invoke step) reporting spurious `SCHEMA_VIOLATION` / `UNDEFINED_KIND` in the editor while passing `telo check`.
- Updated dependencies [69a0a8d]
  - @telorun/analyzer@0.17.0
  - @telorun/ide-support@0.4.16

## 0.5.4

### Patch Changes

- Updated dependencies [0505e9b]
  - @telorun/ide-support@0.4.15

## 0.5.3

### Patch Changes

- Updated dependencies [c1432a6]
  - @telorun/analyzer@0.16.1
  - @telorun/ide-support@0.4.14

## 0.5.2

### Patch Changes

- Updated dependencies [0cd36a1]
  - @telorun/analyzer@0.16.0
  - @telorun/sdk@0.17.0
  - @telorun/ide-support@0.4.13
  - @telorun/templating@0.4.1

## 0.5.1

### Patch Changes

- Updated dependencies [55b4ec5]
- Updated dependencies [adc248b]
  - @telorun/analyzer@0.15.0
  - @telorun/sdk@0.16.0
  - @telorun/templating@0.4.1
  - @telorun/ide-support@0.4.12

## 0.5.0

### Minor Changes

- d187abd: Add the module overview graph as the `Telo.Application` topology canvas. Opening
  an Application now lands on a node-and-edge graph of its resources: nodes are
  partitioned by capability (Application / Service / Invocable / Runnable / Mount),
  ref relationships render as labelled edges, and ambient Provider / Type sources
  render as a collapsible side strip with "uses" chips on the resources that
  reference them. Layout is deterministic via `@dagrejs/dagre`; rendering via
  `@xyflow/react`.

  The module root is exposed through a synthesized kind + resource adapter, so
  selection, lookup, and the PickCanvas topology dispatch route it through the same
  path as every other resource. Opening a module default-selects its overview
  graph; the detail panel shows a read-only root summary (targets / variables /
  secrets). The graph replaces the sidebar's resource list — the sidebar's
  resources section is removed and the create-resource action moves onto the canvas
  as a panel button.

  `Telo.Library` modules get the exact same overview canvas (shared adapter,
  topology dispatch, renderer, and model). A Library has no `targets`, so it gets
  no target edges, no drag-to-wire, and no Targets section in the detail body;
  everything else — resource nodes, Provider/Type strip, ref edges, create
  button — is identical.

  Edges and chips are derived from the analyzer's `buildOverviewGraph` /
  `visitManifest`, so no resource kind is hardcoded in the editor. Refs nested
  inside step bodies (e.g. `Run.Sequence` `steps[].invoke`) are surfaced via the
  visitor's `discoverNestedRefs` value-tree scan, so resources used only from
  inside a sequence no longer render detached.

  Sequence-like nodes render their internal topology: a node whose kind schema
  declares an `x-telo-topology-role: steps` field shows its steps as sub-rows, each
  with its own source handle. Discovery recurses through branch / case / loop
  bodies and flattens them into a depth-indented row list, so the invokes inside a
  `while/do` loop appear individually instead of collapsed onto the loop. Each edge
  anchors to the deepest step its ref `fromPath` falls under — so a multi-step
  `Run.Sequence` shows one edge per `steps[].invoke` instead of bundling onto the
  node's outer handle. Step discovery is annotation-driven (shared with the
  Sequence canvas's variant helpers), so no kind name is hardcoded. A post-layout
  pass aligns each node's vertical center with the handle it is wired from — a step
  row for a per-step invoke edge, otherwise the source node — sweeping ranks
  left-to-right so a downstream ref target follows its already-aligned source
  (dagre has no per-handle ordering). Edges run roughly horizontal instead of
  crossing.

  The overview canvas's pan/zoom is remembered per module: the viewport is keyed by
  module filePath in editor state and restored when navigating back to an app/lib
  (fitting only on first view), instead of being shared across all modules.

  The selected node is highlighted on the overview canvas, and pressing Delete /
  Backspace on a selected non-root node removes that resource (new
  `removeResourceViaAst` AST op). The module root is never deletable, and the key
  handler is ignored while a text input is focused.

  Targets are editable directly on the graph: dragging an edge from the
  Application node to a Runnable / Service adds a target, deleting a target edge
  removes one. Endpoint validity is enforced against the kernel rule (targets must
  be `Telo.Runnable` or `Telo.Service`). Targets are read and written as `!ref
<name>` sentinels — the canonical reference form; the graph normalizes the
  sentinel shape when matching edges. Writes go through a new manifest-root
  `setApplicationTargets` AST op — distinct from the resource AST path because the
  Application root lives on the document root, not in `manifest.resources`.

### Patch Changes

- a6a1b96: feat(editor): edit variables/secrets on the app/library node detail panel

  Selecting the application/library node now renders an editable variables/secrets
  form (reusing the schema form) instead of a read-only summary. The form branches
  on the module kind: Application entries are host env bindings (`env` + `type`),
  while Library entries are plain JSON-Schema declarations (no `env`). Each entry's
  fields render inline in a horizontal row via a `flat` prop on the schema-form
  components (an editor layout choice, not a schema annotation), so `type`/`env`
  are visible without expanding a per-entry accordion.

  The module root is written through the generic `setResourceFields` (resolved via
  an owner-doc fallback), retiring the bespoke `setApplicationTargets`;
  `diffFields` now treats tagged `!ref`/`!cel` sentinels as opaque leaves so
  reference arrays like `targets` round-trip without losing their tags.

- Updated dependencies [ae0bf77]
- Updated dependencies [222b3d6]
  - @telorun/sdk@1.0.0
  - @telorun/analyzer@1.0.0
  - @telorun/templating@1.0.0
  - @telorun/ide-support@0.4.11

## 0.4.0

### Minor Changes

- a41e69a: Rework run handling to support one session per application with per-application
  run history. Starting a second run no longer crashes the editor with a blank
  screen (`RunIo.open() may be called only once`): a per-run terminal buffer now
  owns the single transport open and replays its transcript into the view, so runs
  stay re-viewable across remounts. The Run button gains a chevron dropdown listing
  the active application's recent runs; selecting one opens its output.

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

- 4815295: Isolate each application's static analysis so apps in a workspace no longer
  interfere with one another. Previously the whole workspace was analyzed against
  a single shared registry keyed by module name, so when two apps imported the
  same library at different versions, one version's definitions overwrote the
  other's — producing spurious diagnostics and wrong completions for the losing
  app. Analysis now runs per-application closure with an isolated registry, and
  the source-view completion provider selects the registry of the active module.
  Diagnostics are also now routed to each resource's own source file via the
  analyzer's stamped `filePath`, so two modules that legitimately share a
  `{kind, name}` (resource names are module-scoped) no longer misattribute one
  module's diagnostics to the other.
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

- Updated dependencies [bfe4967]
- Updated dependencies [1c37ee1]
  - @telorun/analyzer@0.13.0
  - @telorun/templating@0.3.1
  - @telorun/ide-support@0.4.10

## 0.3.5

### Patch Changes

- Updated dependencies [6ce1a52]
- Updated dependencies [6ce1a52]
  - @telorun/analyzer@0.12.1
  - @telorun/ide-support@0.4.9

## 0.3.4

### Patch Changes

- Updated dependencies [c0129c0]
  - @telorun/analyzer@1.5.0
  - @telorun/ide-support@0.4.8

## 0.3.3

### Patch Changes

- Updated dependencies [0331069]
  - @telorun/analyzer@1.4.0
  - @telorun/ide-support@0.4.7

## 0.3.2

### Patch Changes

- Updated dependencies [77c1c86]
- Updated dependencies [7889023]
  - @telorun/analyzer@1.3.0
  - @telorun/templating@1.1.0
  - @telorun/ide-support@0.4.6

## 0.3.1

### Patch Changes

- Updated dependencies [f3e5fbc]
- Updated dependencies [f3e5fbc]
  - @telorun/analyzer@1.2.0
  - @telorun/ide-support@0.4.5

## 0.3.0

### Minor Changes

- 39aef08: `Telo.Application` accepts `variables:` / `secrets:` with per-field `env:` mapping; values resolve at `kernel.load()` into the root `variables.X` / `secrets.X` CEL scope before any controller or import initialises. `type:` supports `string | integer | number | boolean | object | array` — object and array values are JSON-decoded from a single env var. Coercion / schema / missing-required failures aggregate into one `ERR_MANIFEST_VALIDATION_FAILED` at load.

  `Telo.Library` variables / secrets remain pure JSON Schema property maps. An `env:` key on a Library entry is now rejected at load time with a `LIBRARY_ENV_KEY_REJECTED` diagnostic that explains importers must supply the value.

  The Telo editor's Deployment tab now renders the Application's declared environment contract above the free-form env vars list, so authors see exactly which env vars the manifest binds. The tab still drives the existing Run feature's env wiring — no manifest mutation.

  `Config.Env` is deprecated in favour of the new Application-level shape. The kind continues to work; the controller logs a deprecation notice at init and the docs page is marked deprecated. Migrating consumers is recommended but not forced.

  Diagnostics that target a missing child property now squiggle just the parent key identifier instead of the whole value block. `buildPositionIndex` additionally records map keys under the `@key:<path>` namespace, and the IDE range resolver prefers that key range when the leaf path isn't indexed.

### Patch Changes

- Updated dependencies [39aef08]
  - @telorun/analyzer@1.1.0
  - @telorun/ide-support@0.4.4

## 0.2.12

### Patch Changes

- Updated dependencies [849f57a]
- Updated dependencies [e411584]
- Updated dependencies [e411584]
- Updated dependencies [be79957]
  - @telorun/sdk@1.0.0
  - @telorun/analyzer@1.0.0
  - @telorun/ide-support@0.4.3
  - @telorun/templating@1.0.0

## 0.2.11

### Patch Changes

- Updated dependencies [0f80fc5]
  - @telorun/analyzer@0.11.0
  - @telorun/ide-support@0.4.2

## 0.2.10

### Patch Changes

- Updated dependencies [58362c4]
  - @telorun/sdk@0.11.1
  - @telorun/analyzer@0.10.1
  - @telorun/templating@0.2.3
  - @telorun/ide-support@0.4.1

## 0.2.9

### Patch Changes

- Updated dependencies [d9df589]
- Updated dependencies [65647e0]
  - @telorun/ide-support@0.4.0
  - @telorun/analyzer@0.10.0

## 0.2.8

### Patch Changes

- Updated dependencies [07c881a]
- Updated dependencies [5c49834]
- Updated dependencies [50ae578]
- Updated dependencies [f1c35bc]
- Updated dependencies [47f7d83]
  - @telorun/analyzer@0.9.0
  - @telorun/ide-support@0.3.0
  - @telorun/sdk@0.10.0
  - @telorun/templating@0.2.2

## 0.2.7

### Patch Changes

- Updated dependencies [30bcfef]
  - @telorun/analyzer@0.8.1
  - @telorun/templating@0.2.1
  - @telorun/ide-support@0.2.7

## 0.2.6

### Patch Changes

- Updated dependencies [88e5cb4]
- Updated dependencies [88e5cb4]
  - @telorun/analyzer@0.8.0
  - @telorun/templating@0.2.0
  - @telorun/ide-support@0.2.6

## 0.2.5

### Patch Changes

- Updated dependencies [019c62a]
  - @telorun/analyzer@0.7.0
  - @telorun/ide-support@0.2.5

## 0.2.4

### Patch Changes

- Updated dependencies [40ae3ea]
- Updated dependencies [0335074]
  - @telorun/analyzer@0.6.1
  - @telorun/ide-support@0.2.4

## 0.2.3

### Patch Changes

- Updated dependencies [b62e535]
  - @telorun/sdk@0.7.0
  - @telorun/analyzer@0.6.0
  - @telorun/ide-support@0.2.3

## 0.2.2

### Patch Changes

- Updated dependencies [dccd3a6]
- Updated dependencies [2e0ad31]
  - @telorun/sdk@0.6.0
  - @telorun/analyzer@0.5.0
  - @telorun/ide-support@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [80c3c03]
- Updated dependencies [f76dd0f]
- Updated dependencies [fc4a562]
  - @telorun/analyzer@0.4.0
  - @telorun/sdk@0.5.0
  - @telorun/ide-support@0.2.1

## 0.2.0

### Minor Changes

- 2900b1c: Added port exposure to the Run feature. The Deployment view has an "Exposed ports" editor next to "Environment variables"; both the in-process Tauri Docker adapter and the remote `@telorun/docker-runner` HTTP service publish the configured ports (`-p port:port/protocol` / Docker API `PortBindings`) when a session starts. The Run view header shows one clickable `host:port` chip per exposed port; the host is resolved from `DOCKER_HOST` (Tauri adapter) or from the runner's base URL (HTTP adapter). `RunStatus.running` now carries an optional `endpoints` array describing where the container is reachable.
- 9391cba: Added per-module undo/redo for source edits. Every persisted edit (from the form views, topology canvas, or Monaco source view) is recorded as a snapshot on a per-module history stack, keyed by the module's owner file path. The top bar has Undo / Redo icon buttons that walk the active module's stack; consecutive edits to the same file within 1s are coalesced into a single entry, each module caps at 20 entries, and the stack is persisted to `localStorage` scoped by workspace root so history survives across sessions. Monaco's built-in in-buffer undo is untouched and runs orthogonally.

### Patch Changes

- Updated dependencies [e35e2ee]
- Updated dependencies [c97da42]
- Updated dependencies [c97da42]
  - @telorun/analyzer@0.3.0
  - @telorun/ide-support@0.2.0

## 0.1.6

### Patch Changes

- Updated dependencies [3c4ac58]
  - @telorun/sdk@0.3.2
  - @telorun/analyzer@0.2.1

## 0.1.5

### Patch Changes

- Updated dependencies [353d7e5]
- Updated dependencies [31d721e]
  - @telorun/sdk@0.3.0
  - @telorun/analyzer@0.2.0

## 0.1.4

### Patch Changes

- Updated dependencies
  - @telorun/analyzer@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies
  - @telorun/analyzer@0.1.3
  - @telorun/sdk@0.2.8

## 0.1.2

### Patch Changes

- Updated dependencies
  - @telorun/analyzer@0.1.2
  - @telorun/sdk@0.2.7

## 0.1.1

### Patch Changes

- Updated dependencies
  - @telorun/analyzer@0.1.1
  - @telorun/sdk@0.2.6
