# CSV Codec

CSV codec — record streams ↔ CSV bytes (RFC 4180, CRLF lines), with spreadsheet formulas defused by default. A file opened in a spreadsheet runs a cell that starts with `=`, `+`, `-`, `@` or `|`; the encoder writes such text with a leading apostrophe, so `=HYPERLINK(...)` in a name arrives as text.

## Why use this

- **Streaming** — the encoder writes one line per record and the decoder emits one record per line as bytes arrive, so an export or import of any size runs in constant memory.
- **Safe by default** — text, headers included, that a spreadsheet would run is neutralized. A number is written as a number (`-5` stays `-5`), and text that is wholly a number (`"-5"`, `"+48123"`) is left alone.
- **Implements `Codec.Encoder` and `Codec.Decoder`** — drops into any consumer that takes one.
- **Honest failures** — a failure part-way fails the stream, never leaving a short file that parses.

## Kinds and functions

| Name | Purpose |
| --- | --- |
| `Csv.Encoder` | Records in, CSV bytes out. `columns` (required), `delimiter`, `header`, `quoting`, `byteOrderMark`, `neutralizeFormulas`. |
| `Csv.Decoder` | CSV bytes in, `records` out, every value text. `delimiter`, `columns`, `maxRecordBytes`. |
| `Csv.format(rows, columns)` | A list of records as CSV text, for data already in memory. |
| `Csv.parse(text)` | CSV text as a list of records keyed by its first record. |

Details: [docs/csv-codec.md](./docs/csv-codec.md).

## Example

```yaml
kind: Telo.Application
metadata: { name: CsvExport, version: 1.0.0 }
imports:
  Csv: oci://ghcr.io/telorun/csv-codec@0.1.0
  Http: oci://ghcr.io/telorun/http-server@0.38.0
  Stream: oci://ghcr.io/telorun/stream@0.16.0
ports:
  http: { env: PORT, protocol: http, default: 3000 }
targets: [ !ref server ]
---
kind: Stream.Of
metadata: { name: people }
items:
  - { name: Ann, age: 31 }
  - { name: "=HYPERLINK(\"http://example.com\")", age: 7 }
---
kind: Csv.Encoder
metadata: { name: out }
columns: [name, { property: age, header: Age }]
---
kind: Http.Api
metadata: { name: api }
routes:
  - request: { path: /people.csv, method: GET }
    handler: !ref people
    returns:
      - status: 200
        mode: stream
        content:
          text/csv:
            encoder: !ref out
---
kind: Http.Server
metadata: { name: server }
listen:
  port: !cel "ports.http"
mounts:
  - path: /
    mount: !ref api
```
