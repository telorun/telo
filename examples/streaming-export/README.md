# I want to import a file of rows and download them back as a stream

`streaming-export` takes a CSV of accounts as a multipart upload, stores the rows in SQLite, and serves them back as a stream in the format the caller asks for: NDJSON or server-sent events. The wire format is a routing decision, not a handler decision.

## What you'll see

An import form above a list of the stored rows, re-read every 5 seconds, with a link that downloads them as NDJSON. The form is a dropzone for up to five CSV files of `name,plan` lines, each at most 1 MiB; drop files on it or anywhere on the window, or press it to choose them. A file that is not CSV, is too large, or would be a sixth is refused in the browser, before anything is sent. Rows you import appear in the list. `/docs` is the API reference.

## Run it

```sh
telo run https://raw.githubusercontent.com/telorun/telo/stable/examples/streaming-export/telo.yaml
```

Nothing else is needed. The rows live in a SQLite file in the app's durable directory (under `.telo/state` in the workspace). `PORT` changes the port. To export from a terminal:

```sh
curl -s localhost:8080/api/export -H 'accept: application/x-ndjson'
curl -s localhost:8080/api/export -H 'accept: text/event-stream'
curl -s -o /dev/null -w '%{http_code}\n' localhost:8080/api/export -H 'accept: image/png'   # 406
```

## Try this

1. Import two CSV files of three accounts, posted as two `files` parts. The route answers with how many rows it stored, the rows are listed by `GET /api/accounts`, which is what the page reads, and the page is served. [Test](tests/imports-a-csv.yaml)
2. Ask for the rows as NDJSON, then as server-sent events, then as an image. The first two stream with their own content type and the third is answered 406, so the handler never runs. [Test](tests/exports-in-the-requested-format.yaml)
3. Send a body that is not valid multipart. The route answers 400 with a `code` and a `detail`, the problem shape a page reads. [Test](tests/refuses-a-malformed-upload.yaml)

## How it works

**Import.** `POST /api/import` declares its body as a stream of bytes, which is what a multipart body is: parsing it as text would corrupt any binary part, and the decoder is an ordinary `Multipart.Decoder` resource rather than a parser configured on the server. The `importAccounts` sequence decodes the upload, joins the text of every `files` part and splits it into lines, and inserts one row per line, updating the plan of a name it already holds. Splitting in CEL keeps the parsing visible in the manifest; a real CSV, with quoting and embedded separators, wants a codec rather than an expression. A malformed upload or one over the limit is answered with the problem shape (`code`, `detail`), so a page can show it. The decoder is a named top-level document rather than inline at the route: an inline declaration whose kind comes from an imported module is created where that import alias is not in reach, and fails at dispatch.

**Export.** `GET /api/export` runs `exportRows`, which reads the rows and hands them back as a stream. Nothing in it names a wire format. The route lists an encoder per media type and `Accept` picks one. With no `Accept` the first declared key wins, and with no match the server answers 406 before the handler runs. `mode: stream` pipes the handler's stream through the encoder straight to the socket, so the response is written as it is produced rather than assembled in memory. The SSE format writes frames, so its encoder, `RowEvents`, is a small kind of its own that wraps each row in a frame.

**The import form.** A `Ui.Form` with a `Ui.FileField` over the `files` list sends `multipart/form-data` with one `files` part per file, since the model's property is a list of byte streams. The browser checks the media type, the size and the count; the route enforces its own limits, so `maxBodyBytes` on the route and `maxPartBytes` on the decoder are set at least as high as the field's, by hand.

**The page.** The rows come from `GET /api/accounts`, a plain JSON read of the same table that a `Ui.Query` re-reads every 5 seconds, so it is correct with any number of copies of the app. The download is a `link` node to `/api/export`.

## Change it

- Add a third format under `content:` on the export route, for example another encoder, and ask for it with `Accept`.
- Replace the CEL line splitting with a CSV codec so quoted values with commas import correctly.
- Add a column to the import and carry it through the table and both exports.
- Move to PostgreSQL: import `postgres` instead of `sqlite` and replace the connection and schema kinds.
