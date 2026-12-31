# I want to see every screen node, in every theme and language

## What you'll see

A tour of the declarative UI, page by page, with no hand-written frontend: every node type and text form, conditions, data readers with loading and failure states, tables, layouts (cards, a board, a calendar, a timeline, a tree), a grid of twelve columns, filter bars, forms, actions, custom components, a generated admin screen, related records and document review. Each section carries a **Show source** strip with the YAML that builds it, and a muted line saying what it shows.

The same pages are served four times: under the built-in look, under a Radix theme, under a theme of the example's own with a bundled typeface, and with a sidebar navigation. The header's **Language** menu switches between English and fourteen translations, and **Theme** moves between the four mounts. The data is a small studio's team, projects, tasks, posts and documents in SQLite, with real sessions behind a sign-in gate.

## Run it

```sh
git clone --depth 1 --branch stable https://github.com/telorun/telo && cd telo
npm install --prefix examples/ui-gallery/components/nodejs
telo run ./examples/ui-gallery
```

The app opens its page itself, at the public address its optional `site` need is given (by `telo run --share`, for one), else at the local one. `PORT` overrides the port and `DB_FILE` the database file (`./showcase.db` in the working directory by default); a fresh file is created and seeded on the first start, and a seeded row edited by hand is restored on the next. Choose a language from the header's Language menu, or set the browser's language to one of them.

## Try this

1. Open every page of the four mounts and read their application and page documents in English, in Polish and with the brand cookie. [The test](tests/serves-the-showcase.yaml).
2. Switch the brand (`/api/brand?set=acme`) or the language, and use the project, record, tag and session routes against the real database; under `/radix`, `/brand` and `/sidebar` the same routes answer, the guard still says 401 and there is no brand switch. [The test](tests/answers-every-route.yaml).
3. Page the tasks by cursor, sort and filter them with every operator the filter bars send, and create, read, replace and delete one. [The test](tests/tables-and-filters.yaml).
4. Fill in the forms and press the actions: the server's refusals land on a field, option sources page and search, row actions answer. [The test](tests/forms-and-actions.yaml).
5. Open the layouts page: cards, board, calendar, timeline and tree each read the collection they describe, and a board card or timeline bar moves; a grid places its cells by the columns each takes, and figures stand in cards. [The test](tests/layouts.yaml).
6. Search posts and filter them by status and author. [The test](tests/searches-posts.yaml).
7. Open the related-records page and see an author shown by name behind a foreign key, with counts in the facets. [The test](tests/related-records.yaml).
8. Review a document: the inbox, the reader, the decision buttons and the comparison. [The test](tests/review-screens.yaml).
9. Press a task's priority cell, use the custom components and pause a project (401 without a session, 403 for a non-manager, 409 on a second pause, in English and Polish). [The test](tests/components-crud-themes.yaml).
10. Read the YAML a **Show source** strip shows: each page file is served under `source/` with its YAML, and a path out of the directory serves nothing. [The test](tests/source-snippets.yaml).
11. Check the `/brand` theme against the renderer's contract: every part but a grid's cell styled, every token given a value and read. [The test](tests/brand-theme.yaml).
12. Read the control-size page: every sized element at each of the five steps from `xs` to `xl`, the sidebar mount included. [The test](tests/sizes.yaml).
13. Tick, pick and slide values in the tasks table and on the board: each control sends a one-member `PATCH`, and the task keeps everything else. [The test](tests/inline-fields.yaml).

## How it works

One application that tours the declarative UI, page by page. The screens are
declared, not programmed: the only browser code is four small components the
Components and Themes pages place and the one that shows each section's YAML. Each page covers one area, and every
demonstration carries a muted line saying what it shows. The data is a small
studio — its team, people, projects, tasks, the requests and bookings its
forms send, comments on tasks, the authors of its blog with their posts, its
reporting lines, the documents it reviews and its workers' commands — in
SQLite, served by `crud` and routes of its own, with real sessions behind a
sign-in gate. Every text is written in
English and translated into fourteen languages: German, Spanish, French,
Italian, Dutch, Polish, Portuguese, Turkish, Russian, Ukrainian, Hindi,
Japanese, Korean and Chinese (Simplified).

### Four mounts of one design

| Mount | Theme |
| --- | --- |
| `/` | the built-in look, the example's own `showcase.css`, and a brand chosen per request: with the cookie `showcase-brand=acme` (set by `/api/brand?set=acme`, cleared by `?set=none`) the Acme tokens apply, without it the theme's own |
| `/radix` | `UiReactRadix.theme` |
| `/brand` | the example's own theme from `brand/` — Radix's controls, `brand.css` and token values of its own — under a brand of one token set that serves the bundled Inter typeface |
| `/sidebar` | the built-in look and `showcase.css`, its navigation in an aside of the page layout instead of the header, and its pages at full width beside it (`defaults: { elements: { page: { width: full } } }`) instead of the theme's centred column |

All four place the same pages. Each page's content is one `Ui.View`, and
each page one `Ui.Page` placing it, declared once in its `pages/*.yaml`; every
application lists the pages by reference, so the four page bodies are
identical. Three pages of `/` are pages of its own (`rootOverview`,
`rootConditions`, `rootThemes` in `telo.yaml`), carrying nodes beside the view,
because a view is resolved once at start and reads neither the request nor the
page's own query: the overview's nodes evaluated per request, the conditions
page's own `query`, and on the themes page the links to the other two mounts
and the brand switch — a link resolves under the mount it is drawn in, so only
the root application reaches the others.

Every application draws one navigation tree (the `navigation` of the `Ui.Navbar` its page layout places), naming
its pages by reference: Overview, a **Building blocks** group holding
Conditions, Data, Tables, Layouts, Filters and an **Input** group inside it (Forms,
Actions), then Components, CRUD, Related records and Themes. Every entry and group carries an
icon, declared once in `telo.yaml` and shared by the four applications: a
Lucide glyph (`UiLucide.Icon`), and for Overview the example's own mark
(`Ui.FileIcon` over `icons/mark.svg`) — each drawn in the colour of its entry's
text, so the current one takes the theme's current colour. Above `compactBelow` it is a menu
bar whose groups open as a dropdown and a submenu; below it, a menu button
first in the header opens the tree in a drawer from the start edge.

`/sidebar` draws the same tree in the layout's `aside`, a `Ui.NavigationColumn`:
a column beside the page whose groups open in place, several at once, and a
toggle collapsing it to a rail of each entry's icon, whose groups open beside
it. Which groups are open and whether it is folded are kept in local storage,
so a reload finds it as it was left. Below `compactBelow` the aside becomes a
drawer from the start edge, opened by the toggle at the header's edge. Its
navbar holds the mark and the two menus and an empty navigation.

Every application draws the same header around its title and navigation
(the layout's `Ui.Navbar`, its `start` and `end`), on one row while the window is wider than
`compactBelow`: the example's mark before the title, and after the navigation
two `Ui.Menu`s. **Language** offers every language the showcase speaks,
each named in its own language, each `/api/lang?set=<tag>` under the mount: it
sets the cookie `showcase-lang` when the value is a well-formed language tag
(or clears it for any other value) and goes back to the page it was pressed on —
the `Referer`'s path and query when the `Referer` is of the request's own
origin, the mount's home otherwise.
**Theme** offers the four mounts' home pages — another mount's through
`/api/mount?to=<mount>`, since an app-relative link resolves under the mount it
is drawn in and a link is not evaluated per request: the route redirects to an
absolute address built from the request's `Host` and `X-Forwarded-Proto` (the
function `Self.origin`: the first scheme a proxy chain lists, read as `http`
unless it is `http` or `https`) — and on the root application the brand
switch, each of its two items delivered only while it changes something. The
language in effect is the server's to choose: its `preferredLanguages` names the
`showcase-lang` cookie first, and the negotiation then tries `Accept-Language`
and lands on English, skipping a tag the showcase does not speak. Each
language item's `style` marks the language the server negotiated
(`request.lang`) `strong` — the current choice;
the current mount is marked the same way. The language
names are written in their own language and left untranslated. The language
and brand cookies last a year. None of the example's cookies is `Secure`,
because it is served over plain http locally; a deployment behind TLS adds it.

The pages' request paths are app-relative too: a query, a listing, a form, an
option source, a mutation and the task desk component read and write `/api/tasks`
under the mount they are drawn in. So
the server serves the API — the guarded `/api/private` routes, the six
collections and the other routes — under `/`, `/radix`, `/brand` and `/sidebar` alike,
every guarded mount behind the one session check, and the files under each
mount the same way — the language switch, `/api/lang`, included. Only the
brand switch, `/api/brand`, is the root's alone.

### Source snippets

Each section of a page carries a **Show source** strip that opens the YAML that
builds it, with a **Copy** button. The text is not copied into the manifest: the
snippet component reads the page file from `source/`, which the server serves
from `pages/` under every mount, and cuts out the resource the file anchors
exactly as it is written there. Each snippet is a whole resource declaration:
a page file writes the section in place, where the page draws it, with the
anchor on it (`- &name`, the snippet beginning at its `kind:`), and places a
`Components.sourceSnippet` naming the file and the anchor beside it. A section
of several elements, or one drawing a query's answer, is a `Ui.View` holding
them.

### Files

| File | Holds |
| --- | --- |
| `telo.yaml` | the application, the four `UiReact.App` mounts with their page layout (a navbar, and an aside on `/sidebar`), the navigation's icons, the root's own overview, conditions and themes pages, the logo view they share, the `Callout` composite kind, the session check, the three collections, the server serving the API under each mount, the Inter family the brand serves |
| `data.yaml` | the SQLite connection, schema, tables with their seed rows (the posts' and the reporting lines' with foreign keys), the projects, tasks, people, authors, posts, employees and milestones `Crud.Collection`s, the sources and endpoints the browser reads them from, with the posts' relation to their author; the review tables, the `reviews` and `commands` `DataModel.Collection`s and the inbox's source |
| `api.yaml` | the routes `crud` does not give and the shapes they share with the pages: record reads, the task board, the tag route, the forms' writes and lists, every write of the actions page, the session, the language and brand switches, the request origin and redirect target rules (`origin`, `sameOriginTarget`), and the review routes under `/api/review` |
| `translations/` | one `Telo.TextTranslations` per language for the example's own texts, listed in the application's `translations:` block after ui's shipped `Ui.*Translations`, each file named by its language tag (`pl.yaml`, `ja.yaml`, …); `en.yaml` covers the one text crud writes with no `lang` |
| `pages/*.yaml` | one view per page and the `Ui.Page` placing it, with the resources only that page uses (the tables page's task pages, the filters page's task listing, the forms page's team and project option sources and the requests' source, the actions page's assign, set-status and team-links mutations, the related-records page's post pages, the layouts page's person pages); `pages/review.yaml` holds the four review pages with their trees written in the pages themselves, every application listing the same four |
| `showcase.css` | the `/` and `/sidebar` applications' stylesheet |
| `components/` | a library of the example's own: five browser components written in TSX (`nodejs/src/components.tsx`, with the stylesheet they import) against the `ui_react-1` host, built by the kernel and published as `Ui.ComponentExport`s — `taskDesk`, `priorityMeter`, `tokenSheet`, `typefaceSamples` and `sourceSnippet`. Its `nodejs/package.json` exists only to type-check the sources |
| `brand/` | a library of the example's own exporting the `/brand` theme: `brand.css`, which styles every part of the styling contract but a grid's cell, the token values, and Radix's controls |
| `files/` | the handbook and the image served under each mount |
| `icons/` | the example's own mark as a glyph, the Overview entry's icon |
| `fonts/` | Inter 4.1, under the SIL Open Font License (below) |

### Pages

| Path | Shows |
| --- | --- |
| `/` Overview | every node type and style, links of each address form, images and SVG; values presented by their schema, a list, texts with plurals and values over the team record; style rules on the projects table, one word told apart by context in two column headers and in two nodes' own texts; an inline view and the example's own composite kind; tabs whose chosen tab is in the page's address; on `/`, nodes evaluated per request |
| `/conditions` | `when` against `visible`, a placement's condition around a composite's own, the CEL a condition can say (comparisons, membership, `has`, list macros, string functions, arithmetic) over a project's summary, missing against null, query parameters set by links, today's date from `clock.now` and `locale.timeZone`, and a button enabled by two rules over its form's values, each with its own reason in a tooltip |
| `/data` | a query node whose parameter follows the address, with loading and failure trees and a nested query; queries that fail three ways; a query read again on focus; a sign-in gate over real sessions |
| `/tables` | listings drawn as tables: columns derived from the model and written by hand, sorting, style rules on rows and cells, members nested behind references, the pager, a filter from the page address and a fixed one with a computed column that writes its own header, tasks edited where they are shown (a select, a slider, a date and a checkbox in the cells, each sent as a one-member `PATCH`), and create, edit and delete opening on every kind of surface — dialogs of each size, drawers from each edge, popovers, in line, panels and a page of its own — each opening the same task pages (`/tasks/new`, `/tasks/{id}`) as a destination, with addresses and compact replacements, and each page carrying its form's `afterSubmit` and `unsaved` |
| `/layouts` | records drawn in other ways than a table: posts as cards, a list on a narrow screen, loading more at the end; posts on a board by status whose cards move by drag or menu and whose column create buttons open the new-post page with the column's status in its address (`/records/posts/new?status=review`); posts on a calendar by publication day; milestones on a timeline in a lane per status, a bar moved to another start or lane by drag or menu through a `PATCH` of its collection; the reporting lines as a tree, and the tasks on a board whose cards carry their own slider and checkbox; a grid of twelve columns whose cells take two thirds, one third, a half each or the whole row |
| `/filters` | nine filter bars over the tasks: every placement (above, aside at either edge, folded open and closed, an overlay in a dialog, a drawer and a popover), every value of `show`, `controls`, `apply` and `summary`, every control a filter is entered with, presets, pinned filters and defaults, and state kept in the address, in local storage, in session storage and in both; the every-control bar's due dates are a date range, with shortcuts to pick from and pin, arrows, week numbers and a calendar |
| `/forms` | a form deriving a control for every type of property, with a write-only one never kept and its values kept in the address and local storage; the same record with every input control chosen by hand, kept in session storage; a booking form choosing from the projects and the team — a select list and options side by side with hints and More, pickers in a dialog, a drawer and a popover with search and links, a source narrowed by another field and a default labelled by `in` — with a date range, groups, a group and a field shown on a condition; live validation, and the server's refusals landing on a field; lists of what each form wrote |
| `/actions` | a bare button; an estimate with grouped fields kept in the address, its answer drawn as sentences, a date and a list; a failure tree of a form's own, and an answer its output model refuses; successes moving to a page by a fixed address and by the answer, to an https address, loading a served file, and going nowhere for an address the rule refuses; a move reading a query and a table again; comments sent one after another, enabled by the form and clearing their answer; a manager-only action refused with 401 and 403, and one whose route never answers; row actions — plain, confirmed, prompting, enabled per row, and a plain confirmation whose inputs come from the row and the table's query — on tables of tasks and a list of comments |
| `/components` | a component of the example's own using every field of the host — where the page is, a panel kept in the address, `navigate` and an anchor from `href`, an https address refused, `fetch` reading counts and adding a task, `notifyChanged` reloading the table below, `onChanged` counting every change, a toast in a layer of its own — and a component drawing a table's priority cell; their stylesheet in the `telo.component` layer |
| `/crud` | a `CrudUi.Admin` over the tasks collection: a filter bar folded above the listing showing chosen filters as chips, its due date a date range and the rest derived by `*`, and sharing its state key with a bar on `/filters`, create opening the new-task page in a drawer whose form starts again for the next record, edit opening the task's page in an addressed panel asking before unsaved input is dropped |
| `/records` | posts naming their author by key, the author shown by name: a table with a bar offering every author and a new-post page picking one; cards, a list on a narrow screen loading more at the end, with filters offering only the authors and statuses present, with counts; the authors' generated screen; and cards whose press opens the post in an addressed end drawer, beside a link to its full page `/records/{id}` and a menu item opening the same page in a dialog |
| `/records/posts/new`, `/records/posts/{id}`, `/records/employees/new`, `/records/employees/{id}`, `/tasks/new`, `/tasks/create`, `/tasks/{id}`, `/tasks/{id}/quick` | the pages that write a post, a person and a task — each a `Ui.Form` over its collection's write shape, the edit pages starting from a `query` node's record and sending only what changed; opened over the listings in a surface or reached by their own address; not in the navigation |
| `/records/{id}` | one post by the ID in its address, read from `/api/posts/{id}`: the page a card's press opens in a drawer and a menu item opens in a dialog; not in the navigation |
| `/search`, `/search-beside`, `/search-releases` | three bars over the posts that turn typed text into filters: one drawn as a search box with presets, typed tokens (`status:draft,review`, `publishedOn:lastMonth`, `publishedOn:2026-11-01/..`), a date range picked from the shortcuts or its calendar, and an author picked by name; one beside the table, with the search pinned and only the chosen filters shown as chips, folding into a collapsible bar on a phone; and one opening with a search already typed, applied by a button. The first two keep their state under one key, so one address opens either. Not in the navigation |
| `/reviews` | the documents under review in a listing read again every thirty seconds, behind a filter bar whose "Waiting a day or more" preset is relative to now (`{ unit: day, offset: -1 }`, kept in the address as `now-1day`); a review past its product's deadline drawn `danger`; each title a link to the document's page |
| `/reviews/{id}` | one document by the ID in its address (`params.id`), read again every thirty seconds: its latest revision's time relative to now, a link to the comparison and one to its worker — drawn as text for a document no worker writes; Approve, Request changes and Reject buttons bound to the revision on screen, their prompts asking only for what the binding leaves (`author`, and `note`), the name entered once for every prompt (`state` key `reviewer` in local storage); its Markdown with a Comment control and count on each item the server names; the timeline |
| `/reviews/{id}/compare` | two revisions compared line by line: the revisions to compare from and to, the pair compared drawn `strong`, and the diff's lines styled `success`, `danger` and `muted` |
| `/workers/{name}` | the commands of the worker the address names, under a listing whose `basePath` is filled from `params.name`, read again every five seconds keeping the pages loaded; not in the navigation |
| `/themes` | what the four mounts are; every design token as the mount's theme and brand give it, read live with a sample; the body and heading typefaces in each face, with the faces the application serves — Inter's four on `/brand`; on `/`, links to the other two mounts and the brand switch |

### Related records

A post's `authorId` holds an author's key. The `posts` collection says so once,
under `relations`, and the posts table's foreign key on `author_id` agrees —
`telo check` refuses a relation that contradicts its foreign key. The `authors`
collection says it is shown by `name` and searched by name, and the posts source
adds the e-mail as a hint, reading the authors through `authorsEndpoint`, the one
authors URL the authors screen also reads. From those declarations every listing of posts
shows the author's name in any layout, every filter field over `authorId`
offers the authors — all of them, or with `values: present` only those with
posts, each with its count from the collection's facet request — and the post
form page picks the author from a list. The reporting lines relate the employees to
themselves (`managerId`), which the tree on `/layouts` reads as its `parent`: the roots
with `managerId.absent=true`, a person's reports with `managerId=<id>`.

### Document review

The review pages are the screens of a review application, and their backend is
the router at `/api/review`. Only the inbox is in the navigation: a page whose
path has a variable (`/reviews/{id}`, `/workers/{name}`) is reached by a link
whose `pathParams` fill it, and its tree reads the variable as `params`. The
two lists speak the collection contract through `Crud.Reader`, each over one
fixed SELECT rather than a table: the inbox's joins every review to its latest
revision and its product, computing `revisedAt` and `overdue`, and a worker's
commands are held to that worker by the route's `scope`, so a client filter on
`worker` is a 400. Every filter, sort, page and facet is the reader's, bound
as a value; neither SELECT holds a clause built from the request.

A revision is stored whole with the SHA-256 of its text, and its items with the
line each starts on: which blocks are items is the server's grammar, so the
Markdown node parses none, and a `## <ID>` heading inside a fenced block is no
item. A decision restates the revision and hash it was made on and is refused
with `409 ERR_REVISION_SUPERSEDED` once another revision has replaced it; the
decisions route requires `note` for `request_changes` with `if` / `then` in its
body schema, answering a 400 on that field. The comparison is
`TextDiff.lineDiff` over two stored revisions. A document no worker writes
answers its `worker` as an empty string, which leaves the link's address
unresolved, so it is drawn as text.

### Routes

| Method | Path | Answers |
| --- | --- | --- |
| `GET` | `/api/projects` | the projects collection (`Crud.Api`): paged, sorted, filtered by what the collection declares, `code.in` included |
| `GET` `POST` `PATCH` `PUT` `DELETE` | `/api/projects/{id}` | one project; a refused body is the 400 validation problem |
| `GET` | `/api/tasks` | the tasks collection (`Crud.Api`): paged, sorted by title, status, priority, estimate or due date, and filtered by every operator — `contains`, equality, `gt` / `lt`, `gte` / `lte`, and `in` over status, label and assignee |
| `GET` `POST` `PATCH` `PUT` `DELETE` | `/api/tasks/{id}` | one task; a refused body is the 400 validation problem |
| `GET` | `/api/people` | the people collection (`Crud.Api`): searched by `name.contains`, narrowed by `role` and `active`, chosen values labelled by `email.in` |
| `GET` `POST` `PATCH` `PUT` `DELETE` | `/api/people/{id}` | one person |
| `GET` | `/api/authors` | the authors collection (`Crud.Api`): searched by `name.contains`, labelled by `id.in` |
| `GET` `POST` `PATCH` `PUT` `DELETE` | `/api/authors/{id}` | one author; deleting one leaves their posts with no author |
| `GET` | `/api/posts` | the posts collection (`Crud.Api`): filtered by `title.contains`, `authorId`, `status` and a range of `publishedOn`; `facet=authorId` or `facet=status` answers the values present under the other filters, with counts |
| `GET` `POST` `PATCH` `PUT` `DELETE` | `/api/posts/{id}` | one post; an `authorId` naming no author is refused by the foreign key |
| `GET` | `/api/employees` | the reporting lines (`Crud.Api`): `managerId.absent=true` the people reporting to nobody, `managerId=<id>` someone's reports |
| `GET` `POST` `PATCH` `PUT` `DELETE` | `/api/employees/{id}` | one person of the reporting lines |
| `GET` | `/api/task-board` | every task with its assignee and project nested in it, paged under the collection contract with an offset cursor; no filter or sort |
| `GET` | `/api/team` | the team record and its projects under way, each as the projects collection reads it |
| `GET` | `/api/project-summary?code=` | one project's lead, member count, tags, note and codename; 404 for an unknown code |
| `GET` | `/api/project-people?code=` | the people on one project; 404 for an unknown code |
| `POST` | `/api/tags` | tags TEL-42: 201 with the tag count, 409 for a tag it has, 400 for one the pattern refuses |
| `GET` | `/api/clock` | the server's time |
| `GET` | `/api/session` | whether the cookie names an open session |
| `POST` | `/api/session/signin` | opens a session for an active member: an http-only cookie; 400 on the field for an unknown e-mail, 403 for a former member |
| `POST` | `/api/session/signout` | deletes the session and clears the cookie |
| `GET` | `/api/private/account` | the session's person; 401 with no body without a session |
| `POST` | `/api/private/ping` | 200 with a session, 401 without |
| `POST` | `/api/private/pause` | pauses a project for a manager; 401 with no body without a session, 403 with no body for anyone else, 404 for an unknown project, 409 for one not running — worded in the request's language (`request.lang`, through `I18n.translate`), with `Content-Language` |
| `GET` | `/api/brand?set=acme\|none` | sets or clears the brand cookie and goes to `/themes` |
| `GET` `POST` | `/api/requests` | the five latest requests; a request stored, 400 on `title` for a title another request has |
| `GET` `POST` | `/api/bookings` | the five latest bookings; a booking stored, 400 on `period.from` / `period.to` for a reversed period or one past a year, 404 for an unknown project |
| `POST` | `/api/unblock` | unblocks every task of TEL-42 |
| `POST` | `/api/estimate` | a project's open hours by label, in weeks at a pace and the date they end; 404 for an unknown project |
| `POST` | `/api/assign` | gives a task to a member: 400 on `assigneeEmail` for nobody or a stranger, 404 for an unknown task, 409 for a former member |
| `POST` | `/api/task-status` | moves a task to a status; 404 for an unknown task, 409 when it is already there |
| `POST` | `/api/post-status` | moves a post to a status, as the posts board does; 404 for an unknown post |
| `GET` | `/api/task-counts?code=` | how one project's tasks stand, TEL-42 by default |
| `POST` | `/api/project-page` | the page listing a project's tasks; 404 for an unknown project |
| `POST` | `/api/homepage` | the team's homepage |
| `POST` | `/api/team-links` | the team's handbook and mirror addresses |
| `POST` | `/api/loop` | 307 back to itself, so a browser gives up and the caller gets no answer |
| `GET` `POST` | `/api/comments` | the ten latest comments, pinned first; a comment added, 404 for an unknown task |
| `POST` | `/api/comments/pin`, `/api/comments/delete` | pins or deletes a comment; 404 for an unknown one |
| `POST` | `/api/comments/edit` | rewrites a comment; 400 on `body` when the new text is left out |
| `GET` | `/api/review/reviews` | the inbox (`Crud.Reader` over a SELECT): filtered by `product`, `repo`, `state.in` and `revisedAt.lte`, sorted by `revisedAt`, paged by cursor with a total; `facet=product` or `facet=repo` answers the values present with counts; an undeclared filter is a 400 problem whose issues point into `/query` |
| `GET` | `/api/review/reviews/{id}` | one document: its latest revision with its body, hash and items (`{ id, line, count }`, `count` the comments on the item in that revision), and its timeline; 404 for an unknown one |
| `GET` | `/api/review/reviews/{id}/compare?base=&target=` | two revisions compared line by line (`{ base, target, comparable, lines, revisions }`), from the revision last decided on to the latest when not chosen; 404 for an unknown document or revision |
| `POST` | `/api/review/reviews/{id}/decisions` | approves, requests changes on or rejects the revision named by `revision` and `hash`: 201; 400 on `note` for a change request without one; 409 `ERR_REVISION_SUPERSEDED` when another revision has replaced it |
| `POST` | `/api/review/reviews/{id}/comments` | a comment on a revision, on one of its items or the whole text: 201 with the item's new count; 404 for an unknown revision or item |
| `GET` | `/api/review/workers/{name}/commands` | a worker's commands (`Crud.Reader`, scoped by the route): sorted by `seq`, filtered by `state.in`; an unknown worker answers an empty page, a `worker` filter a 400 |

### Tests

Each test that runs the application gives it a database file of its own under
`./.telo` (`UI_SHOWCASE_TEST_DIR` overrides the directory).

| Test | Port | Asserts |
| --- | --- | --- |
| `tests/serves-the-showcase.yaml` | 8151 | the application documents of all four mounts — `/sidebar`'s aside with every default filled — in English and Polish and with the brand cookie, the derived theme's tokens and the brand's Inter faces, and every page document — the overview's nodes, conditions, readers, the tables' columns and every surface spec, every filter bar's policy and fields, every form's fields, option sources, groups and state, every form's and button's call — its mutation, `inputs`, answer trees, `onSuccess` and row actions, the components with their module and stylesheet served, the admin screen's bar, forms and surfaces, the related-records page's title and navigation entry, and the themes page with the root's links and brand badge — `/radix`, `/brand` and `/sidebar` placing the same views |
| `tests/answers-every-route.yaml` | 8152 | the project, record, tag, session and brand routes against the real database: paging, sorting, `in`, a create / read / replace / delete round trip, the 400 validation problem, a 401, the session and the brand switch; and under `/radix`, `/brand` and `/sidebar`, a reader's route, a collection listing, a mutation's route, the guard's 401 and no brand switch |
| `tests/searches-posts.yaml` | 8158 | the three search pages' bars, their search and placement, and the requests they send: a search joined to a status filter, the authors present under a search, and the refusal of a search over the authors |
| `tests/tables-and-filters.yaml` | 8153 | the routes the tables and filter bars call: the tasks a page at a time by cursor, sorted both ways, every filter operator the bars send with `in` repeated, a refused sort and filter, a create / read / replace / delete round trip with refused bodies, and the task board's nested rows and cursor |
| `tests/forms-and-actions.yaml` | 8154 | the routes the forms and actions call: both forms' writes with the server's refusals, the option sources paged, narrowed by a field, searched and labelling by `in`, every write's success, 400 validation problem and other problems, the answer the days action refuses, and each row action's route |
| `tests/brand-theme.yaml` | none — it starts no application | the `/brand` theme meets the renderer's contract (`UiReactConformance.CheckTheme`): every part but a grid's cell styled, no reserved property set, every token given a value and read, every scene drawn with its controls |
| `tests/related-records.yaml` | 8157 | the related-records page: the author relation behind the table's column, the bar's field and the form's picker, the present values and the cards with a compact list — and the routes they call: the facet request with counts, the batched label lookup, and a post the foreign key refuses |
| `tests/layouts.yaml` | 8155 | the layouts page: each layout's collection and read plan — cards with a compact list, the board's columns, create address and move, the calendar's span, the timeline's span, lanes and move, the tree's parent, the grid's cells and their spans, the cards — and the routes they call: a timeline lane's period, the tree's roots and children, a board move and a milestone moved to new dates and another status |
| `tests/inline-fields.yaml` | none — it starts no fixed port | the tasks table and the board as a renderer receives them, a control per `field` and per entry of `fields`, and what a control sends: a one-member merge patch that leaves the rest of the task as it was, and a refused date answered 400 at `/body/dueOn` |
| `tests/review-screens.yaml` | 8159 | the review pages as a renderer receives them — the inbox listing's reload, row style, link and relative preset, the document reader's address and reload, the decision buttons' bindings, prompts and shared state, the Markdown's annotations, the comparison's styles and the worker listing's templated `basePath` — and the routes they call: the inbox filtered, paged by cursor and faceted with an undeclared filter refused, a worker's commands scoped by the route, a document with its items and timeline, comparisons chosen and by default, a decision on a replaced revision, a change request without a note, an approval, and comments |
| `tests/components-crud-themes.yaml` | 8156 | the routes the last pages added: the handbook and mirror addresses, the route that never answers, and pausing a project — 401 without a session, 403 with no body for a member who is no manager, the pause, a 404, and a 409 in English and in Polish with `Content-Language` |

The application itself defaults to port 8150.

```sh
pnpm run telo ./examples/test-suite.yaml --include 'ui-gallery/tests/*.yaml'
```

### Out of scope

- Check-time refusals — every `UI_*`, `CEL_*`, `SCHEMA_*` and `ERR_*` code
  listed as a refusal or a failure. An application that runs cannot contain
  them.
- A control set of the example's own. Controls are shown by reusing
  `UiReactRadix.controls`.

### Coverage

Every line of the UI capability checklist, and the page that shows it — or
why it is not shown.

| Line | Capability | Where |
| --- | --- | --- |
| A1 | `title` | every mount |
| A2 | ui's own texts, keyed | every mount: the fourteen `Ui.*Translations` ui ships are listed in the application's `translations:` block. Overriding one key with a `Ui.Translations` of the application's own is not shown |
| A3 | `theme`: the default, Radix's, one of the example's own | `/`, `/radix`, `/brand`. The example's own theme is declared in `brand/` and named by `!ref`, not written inline at the application, so `tests/brand-theme.yaml` checks the very theme the mount draws with |
| A4 | `tokens` as one `Ui.DesignTokens`, inline | `/brand` (the Inter typeface) |
| A5 | `tokens` as a `{ tokens, when }` list over a cookie | `/`, switched on its Themes page |
| A6 | `stylesheets` | `/`, `/sidebar` (`showcase.css`) |
| A7 | `compactBelow` | every mount |
| A8, A9 | `translations:` on the application, the request language negotiated by the server (`preferredLanguages`, `Accept-Language`), `Content-Language`, `Vary` | every mount |
| A10 | eleven pages, one nav link each | every mount; the path refusals are out of scope |
| A11 | `pages[].query` | `/conditions` on `/` |
| A12 | `when` and text per request | Overview and Themes on `/` |
| A13 | mounts at `/radix`, `/brand` and `/sidebar`; files and the API served under each mount, where each application's `source` paths are read; `fetch` paths from the origin | `telo.yaml`, `/components` |
| A14 | `font.*` tokens with faces served as `@font-face` | `/brand`, shown on `/themes`; `ERR_UI_FONT_FORMAT_UNKNOWN` is out of scope |
| A15 | a guard answering 401; 401 and 403 drawn as `ERR_UI_UNAUTHORIZED` / `ERR_UI_FORBIDDEN`, anything else as `ERR_UI_REQUEST_FAILED` | `/data`, `/actions` |
| B16–B21 | box, stack, columns, text styles, badge, links of each address form, image, SVG | Overview |
| B22 | values presented as uri, uri-reference, mailto, date, date-time, boolean, enum label, refused address | Overview |
| B23 | a `list` with default and written headers and a column `visible` | Overview, `/actions` |
| B24 | composites by `!ref` (each page's view) and inline | every page |
| B25, B26 | `style` lists, `when`, `visible`, both on one node | Overview, `/conditions` |
| B27 | style rules: `rowStyle`, column `style` with `default` | Overview, `/tables` |
| B28 | a placement's `visible` around a composite's own | `/conditions` |
| B29, B30 | the address rule | Overview, `/actions` (the mirror) |
| C31 | `{$name}` placeholders | every page |
| C32 | one word told apart by context | Overview (two column headers, a badge and a link), `/actions` (verbs) |
| C33, C34 | plural selection, `Ui.BoundText` over data | Overview, `/data`, `/actions` |
| C35 | texts that take no values: action labels, column headers, group labels, preset labels | `/actions`, `/tables`, `/forms`, `/filters`; the refusal is out of scope |
| C36 | an `enabled` reason and `confirm` | `/conditions`, `/actions` |
| C37 | schema titles and enum labels, `x-telo-text-context` | Overview (`plan`), every model drawn |
| C38, C39 | the renderer's own texts, translated, plurals included | `telo.yaml` (ui's shipped translations), every mount |
| C40 | check codes | out of scope |
| D41–D43 | conditions as CEL, a missing member against null | `/conditions`; the codes are out of scope |
| D44 | hidden content stays mounted and reads nothing | `/data` (the sign-in gate), `/forms` (a field and a group shown on a condition) |
| D45 | roots `data`, `error`, `query`, `values`, `result`, `input`, `row` | `/conditions`, `/data`, `/forms`, `/actions` |
| D46 | query parameters: a string, a list, a pattern | `/conditions`, `/data`, `/actions` |
| D47 | `Ui.Enablement` as one rule or a list of rules, each with its own message, on a form's `onSubmit` and on row actions | `/conditions`, `/actions` |
| E48–E50 | `Ui.View`, a view providing no node, the `Callout` composite kind, nodes carrying their assets | Overview, `/conditions`, `/components`, `/themes` |
| F51–F55 | queries: `queryParams` from `query`, `loading`, `failure`, `reloadOn` focus and unauthorized, an invalidation by a mutation, 404 / 401 / refused answers, a sign-in gate, nesting | `/data`, `/actions` |
| G56–G60 | the collection contract: declared query with every operator, paging, sorting, `in`, the 400 validation problem, item routes; a `Crud.Collection` at every `collection` slot | `/api/projects`, `/api/tasks`, `/api/people`, `/api/task-board` |
| G61 | labelling chosen values by `in` | `/forms` |
| H62–H64, H66–H70 | tables: derived and written columns, headers, presentation by type, sorting, members behind references, `rowStyle` and cell style rules, `pageSize` and the pager, `filters` from `query` and fixed, `create` / `edit` / `delete` | Overview, `/tables`, `/filters`, `/crud` |
| H65 | columns, a component as a `cell` | `/tables`, `/components` |
| H71 | a listing's `query`, read by `filters` and by a row action; `rowActions` | `/tables`, `/actions` |
| H72 | every listing over a `basePath` reloading after a write | `/tables`, `/layouts`, `/components`, `/crud`, `/records` |
| I73–I78, I81–I84 | every surface kind with every key, written on the destination that opens a page; compact replacements; `afterSubmit` and `unsaved` on the form of the opened page; surface attributes | `/tables`, `/crud` |
| I79 | surfaces written inline in the destination that opens a page | `/tables`. A surface kind of the example's own is not shown: it is an extension, and none of the pages needs one; the refusals are out of scope |
| I80 | addressed surfaces, opened cold from a link | `/tables`, `/crud`. A row with an empty key is not shown: every key here is a database id |
| J85–J93, J95 | forms: derived fields and controls, hints and defaults, what is sent, live validation, a 400 problem's issues on a field, fields and groups shown on a condition, groups, kept state, write-only properties | `/forms` |
| J94 | form rules | out of scope |
| K96–K102 | every field kind and control, option sources | `/forms`, `/actions` |
| K103 | a field kind of your own | not shown: it is an extension, and the design gives it no page |
| L104–L113 | mutations run from forms and buttons: fields, groups, state; bare `Ui.Button`s; `result` and `failure` trees; an answer the output model refuses; `navigate` to a page by a fixed address and by the answer, to a served file, to https, and nowhere for an invalid one; `invalidates`; `clearAnswerOn`; 400, 401, 403, 404, 409 and no answer; one shape for the route and the action | `/conditions`, `/data`, `/actions` |
| L114 | check codes | out of scope |
| M115–M121 | row actions on a table and a list: a mutation by `!ref` and inline, inputs from the row, the table's `query` and fixed, `confirm`, a `Ui.Prompt` (`prompt.<x>` bound in `inputs`) and a plain confirmation, `enabled` per row, answers in place of the button | `/actions` |
| M122 | check codes | out of scope |
| N123–N136 | filter bars: derived and listed fields, every control, two bounds under one label, presets, pinned filters, defaults, every `show` / `controls` / `apply` / `summary` value, every placement, state in the address, local and session storage and both, one key shared by bars on two pages | `/filters`, `/crud`. Storage the browser refuses cannot be arranged by a page |
| N137 | filter rules | out of scope |
| O138–O141 | a library's browser entry and `Ui.ComponentExport`s, `Ui.Component` on a page and in a cell, every field of `useHost()`, anchors, a layer of a component's own, the `telo.component` stylesheet | `/components`, `/themes`; the error codes are out of scope |
| O142 | the streaming chat and upload recipes | not shown: the design gives them no page; the desk on `/components` uses the same `fetch` and `notifyChanged` |
| P143 | every design token | `/themes`, `/brand` |
| P144 | `UiReact.Theme` with `tokens`, `stylesheets` and `controls` | `brand/` (the `/brand` theme) |
| P145 | a control set of your own | out of scope |
| P146 | `UiReact.defaultTheme` | `/` |
| P147 | Radix's theme, and its controls reused by a theme of the example's own | `/radix`, `/brand` |
| P148 | the cascade layers | `/components` (`telo.component`), `/` (`showcase.css`, unlayered) |
| P149, P150 | the styling contract and `UiReactConformance.CheckTheme` | `brand/brand.css`, `tests/brand-theme.yaml` |
| Q151–Q153 | fourteen translations with plurals, the application's `translations:` block, `preferredLanguages` | `translations/`, `telo.yaml`, every mount |
| Q152, Q154 | `I18n.translate` in an API route, answering in the caller's language | `/api/private/pause` (from `/actions`) |
| R155, R156 | `Crud.Collection`, `Crud.Api` | `data.yaml`, `/api/projects`, `/api/tasks`, `/api/people`, `/api/authors`, `/api/posts`, `/api/employees`; the rules are out of scope |
| R157 | `CrudUi.Admin` with a filter policy and `create` / `edit` presses opening pages | `/crud`, and over the authors on `/records`; its expansion, written by hand, on `/tables` and `/filters` |
| S158, S159 | the shell, the application and page documents | every mount |
| S160 | the event stream | every mount |
| S161 | the `_telo` address and storage keys | `/tables` (surfaces), `/filters` (bars), `/forms` and `/actions` (kept values) |
| S162 | `notifyChanged` local to the document | `/components` |
| S163 | same-origin credentials, icon buttons with tooltips | every table |

### Inter

The faces in `fonts/` are Inter 4.1 by Rasmus Andersson
(<https://rsms.me/inter/>), licensed under the SIL Open Font License 1.1
(`fonts/OFL.txt`) — not under the MIT license of the rest of this example.

## Change it

- Add a page: a `Ui.View` and a `Ui.Page` in `pages/`, listed in each application's router in `telo.yaml`; it appears under all four mounts.
- Add a fifteenth language by writing another `Telo.TextTranslations` file in `translations/` and listing it.
- Change a token in the `/brand` mount's token set and watch every part restyle.
- Edit `showcase.css` and see the `/` and `/sidebar` mounts follow.
