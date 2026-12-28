# I want a screen that turns a timesheet into a monthly report, in two languages

## What you'll see

A report console declared in one manifest, with no hand-written frontend, served in English or Polish by the browser's language. A sign-in gate offers **Connect Google**; once connected, a form picks a timesheet and an upload folder from a searchable Drive listing, a period with presets, the sheet's projects, columns and output options. The answer is drawn as a heading with a plural count, notices and danger boxes, and a list of files whose rows offer **Draft e-mail** and **Upload**. A second page lists a sheet's projects as a table with a confirmed **Remind** on every row. The backend is a set of stub routes over fixture data, so it needs no Google account and no timesheet service.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/report-console/telo.yaml
```

The page opens; set `PORT` to change it and set the browser's language to Polish to see it translated. **Connect Google** goes to a consent stand-in that grants at once; `/api/auth/consent?outcome=denied` and `?outcome=expired` answer as a refused or lapsed consent would.

## Try this

1. Open the console signed out and see the banner with **Connect Google**; connect, and the report form replaces it. A refused or lapsed consent comes back as `?signin=denied` or `failure: expired` and draws its own notice. [The routes test](tests/answers-every-route.yaml) walks the sign-in; [the screen test](tests/serves-the-console.yaml) reads the gate's conditions.
2. Call any route under `/api` without a session: it answers `401 { code: UNAUTHORIZED }`. [Routes test](tests/answers-every-route.yaml).
3. Pick a timesheet from the Drive listing, search it as you type, and see the sheet's projects offered. [Routes test](tests/answers-every-route.yaml) for the listing and projects; [screen test](tests/serves-the-console.yaml) for the pickers and the form's conditions.
4. Generate a report: a billing report adds amount and currency columns, an hours report does not, and an empty one draws its empty state. [Screen test](tests/serves-the-console.yaml) reads the answer's nodes; [routes test](tests/answers-every-route.yaml) calls generate.
5. Ask for a closed sheet (409), an unknown one (404), a period that ends before it starts (400), or no columns: each is refused with a coded problem the screen draws as `HTTP <status> · <code>`. [Routes test](tests/answers-every-route.yaml).
6. Draft an e-mail, upload the report to a folder, and remind a project: each row action answers. [Routes test](tests/answers-every-route.yaml).
7. Switch the browser to Polish and read every text translated, plural headings included. [Screen test](tests/serves-the-console.yaml) reads the application document in both languages.

## How it works

```
Http.Server (:8140)
├── /api/auth  → authApi     (sign-in check, connect, consent, sign out)
├── /api       → consoleApi  (guarded: 401 without a session)
└── /          → UiReact.App
                 ├── /          Reports: sign-in gate → account, report form, answer
                 └── /projects  Projects: a listing of one sheet's projects
```

Follow one report. The **sign-in gate** is a `Ui.QueryView` over `/api/auth` that draws the banner or the console by `data.authorized`; the Projects page draws the same named query, so there is one read for both. It reads again when the window regains focus and whenever a request inside it answers 401, so an ended session swaps the form for the banner while the form keeps what was entered. The `Ui.Form`'s `onSubmit` runs a `Ui.Mutation` posting to `/api/generate`:

- the timesheet and upload folder are pickers over the Drive listing, each choice linked to its file and remembered in the browser (`state`), labelled again from the Drive when the page opens;
- the period is a date range with presets, starting at last month; the API refuses one that ends before it starts;
- the projects are the chosen sheet's: changing the sheet reads them again and keeps only the chosen ones it still has; none chosen means all;
- the button stays disabled, saying why, until a column is chosen, and a new sheet, period, project choice or columns clear the last answer.

The route answers from fixture functions in `stub-api.yaml`, a `Telo.Value` per route. The **answer** is node trees over `result`: a heading with a plural count, a notice of skipped projects, empty states, danger boxes shown only when they hold something, the merged file and chart when produced, and the files list. Amount and currency columns appear on a billing report only. **Upload** sends the folder chosen at the press and the period the report was generated for, one press at a time; a refusal is drawn from the problem's status and code.

The Drive and the projects are each a `DataModel.Collection`, the record shape and the filters its list route accepts, read through one `Ui.CollectionSource` naming its URL, which both pickers and the projects listing share. The projects page is a `Ui.Listing` over `/api/projects`, filtered by the page address's `sheet`.

Every text is written in English (`lang: en`). `polish.yaml` holds one `Telo.TextTranslations` with the Polish for each, including plural headings in Polish's four forms; what the renderer draws on its own is `Ui.polishTranslations`. The application lists both under `translations:`, and the server negotiates each request's language from `Accept-Language`. `console.css` restyles the table header over the renderer's part names. A real backend replaces `stub-api.yaml` and nothing else.

| Method | Path | Answers |
| --- | --- | --- |
| `GET` | `/api/auth` | `{ authorized, failure? }` from the session cookie |
| `POST` | `/api/auth/connect` | `{ url }`, the consent address |
| `GET` | `/api/auth/consent?outcome=` | 302 to `/`, setting the session; `denied` / `expired` redirect to `/?signin=<outcome>` |
| `POST` | `/api/auth/signout` | 200, clearing the session |
| `GET` | `/api/auth/user` | `{ email }` |
| `GET` | `/api/drive/files` | a page of files: `kind`, `name.contains`, `id.in`, `limit`, `cursor` |
| `GET` | `/api/projects` | a page of projects: `spreadsheetId`, `id.in`, `limit`, `cursor` |
| `POST` | `/api/generate` | the report; 404 for an unknown sheet, 409 for a closed one, 400 for a reversed period |
| `POST` | `/api/draft` | 201 `{ url }`, the draft |
| `POST` | `/api/upload` | 201 `{ link, target }`; 404 for an unknown folder |
| `POST` | `/api/projects/remind` | `{ sentTo }` |

Every route under `/api` but the sign-in ones answers `401 { code: UNAUTHORIZED, message }` without a session.

## Change it

- Replace `stub-api.yaml` with routes calling a real timesheet service; the screen does not change.
- Add a third language by writing another `Telo.TextTranslations` and listing it under `translations:`.
- Swap `UiReact.defaultTheme` for the Radix theme, as `tests/radix-theme.yaml` does, and see nothing the screen sends or checks differ.
- Add a column option to the form and see the answer follow it.
