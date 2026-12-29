# I want an app to track my todos, with an API and an admin screen

## What you'll see

A todo list in the browser, served from one manifest on one port with no hand-written HTML, JavaScript or CSS. The home page lists todos in a filterable, sortable, paged table; create and edit open in a side drawer, and every todo can be deleted. The filter bar keeps its state in the page address, so a filtered list is a link. A second page, `/status`, is the same screen written out by hand, with **All** / **Open** / **Done** presets and a due-date range folded behind a toggle. The same todos are available as a REST API under `/api/todos`.

## Run it

The SQLite file (`todo.db`) is created in the current working directory, so run from the directory you want it in:

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/todo-app/telo.yaml
```

The page opens; set `PORT` to change it.

## Try this

1. Create a todo (the **Create** button, or `POST /api/todos` with `{ "text": "buy milk" }`) and see it listed, not done, with an id and a creation time. [The test](tests/serves-the-rest-api.yaml) creates one and reads it back.
2. Try to create one with no text, or with `isDone` or `createdAt` set: the request is refused with a 400 naming the field, before the database is touched. [Same test](tests/serves-the-rest-api.yaml).
3. Filter by a due-date range (`dueOn.gte=…&dueOn.lte=…`) or by text (`text.contains=milk`); any other query, such as `sort=id`, is refused. [Same test](tests/serves-the-rest-api.yaml).
4. Mark a todo done, then delete it, and see it gone (a second read is a 404). [Same test](tests/serves-the-rest-api.yaml).
5. Open `/` and `/status` and see the filter bar, the drawer for create and edit, and the presets. [Same test](tests/serves-the-rest-api.yaml) reads both page documents as the browser fetches them.

## How it works

```
Http.Server (:8077)
├── /api/todos → Crud.Api ──► Crud.Collection ──► SQLite.Table
└── /          → UiReact.App
                 ├── /           CrudUi.Admin (filters, listing, delete — derived)
                 ├── /todos/new  Ui.Page + Ui.Form (create)
                 ├── /todos/{id} Ui.Page + Ui.Form (edit)
                 └── /status     Ui.Filters (the same, written out by hand)
```

Follow one request. `POST /api/todos` reaches `Crud.Api`, which derives all five routes from `plural: todos` / `singular: todo` and the `todos` collection: its `NewTodo` shape (the title alone) validates the body, so a malformed create is a 400 before anything touches the database. The row goes into `SQLite.Table` (property `isDone` is column `is_done`), and the table fills `id` and `createdAt`, which no request may set. `SQLite.Schema` creates the table on boot.

The collection is shared. It declares what the list may be filtered by (`text` by `contains`, `isDone` by equality, `dueOn` by a range) and sorted by (`text`, `dueOn`, `createdAt`), so the API refuses every other query and the screen offers exactly those controls. `NewTodo`, `TodoEdit` (adds `isDone` and `dueOn`) and `Todo` (adds the key and `createdAt`) name a todo's shape per operation; the listing's columns and the forms' fields derive from them. Renaming a property is a `telo check` error wherever the manifest still names the old one, rather than a page that silently breaks.

`/` is one `CrudUi.Admin` declaration over a `CrudUi.CollectionSource`, which names the collection and the path the API is mounted at. Its keys say how it behaves: `filters` (a bar that shows only the filters you choose, summarises active ones as chips and keeps them under `todos` in the address and local storage), `create` (opens `/todos/new` in a drawer, a dialog on a narrow screen) and `edit` (opens `/todos/{id}` in a drawer with its own address, sending only what changed). `/status` is what that declaration stands for, written out as a `Ui.Filters` and a `Ui.Listing` over the same source, for what `CrudUi.Admin` has no key for; see the [`CrudUi.Admin` doc](../../modules/crud-ui/docs/admin.md) for the kinds it expands into. A value from a row is an accessor (`!cel "row.text"`), checked against the model and resolved in the browser.

The UI calls the same-origin API, so there is no CORS and no separate deployment. `theme: !ref UiReact.defaultTheme` is the built-in look and `tokens:` the brand over it; every element carries a stable `data-telo-part` attribute for a stylesheet (see the [styling contract](../../modules/ui-react/docs/styling.md)). A `Telo.OpenUrl` boot target opens the page, using the optional `site` need when a public address is supplied. The list route is described in the [list route doc](../../modules/crud/docs/list-route.md).

## Change it

- Add a `priority` property to `Todo` and `TodoEdit`, add its column to the table, and watch the listing and edit form gain it.
- Add a filter for it to the collection and see the bar offer it.
- Swap `UiReact.defaultTheme` for another theme, or change the accent in `tokens:`.
- Mount a `Http.Reference` at `/docs` on a server with `openapi:` to browse the API.
