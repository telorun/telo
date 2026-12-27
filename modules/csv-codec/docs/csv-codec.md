# CSV codec

## Writing

`Csv.Encoder` takes a stream of records and answers a stream of bytes. `columns` lists the output in order, each a property name or `{ property, header }`; a record lacking a listed property fails (`ERR_CSV_COLUMN_MISSING`), while `null` is an empty cell. A cell holding a list or a map fails (`ERR_CSV_VALUE_UNENCODABLE`). An empty input still writes the header row. Lines end in CRLF.

| Field | Default | Meaning |
| --- | --- | --- |
| `delimiter` | `,` | One character that is not a quote or a line break. |
| `header` | `true` | Write the header row. |
| `quoting` | `minimal` | `minimal` quotes cells holding the delimiter, a quote or a line break; `all` quotes every cell. |
| `byteOrderMark` | `false` | Start with a UTF-8 byte order mark. |
| `neutralizeFormulas` | `true` | Defuse spreadsheet formulas. |

CEL values are written in their plain encoding: an int64 as its digits, a timestamp as RFC 3339 text, a duration as seconds, bytes as base64url, a URL as its text.

### Formulas

Text, headers included, starting with `=`, `+`, `-`, `@`, `|`, a tab, a carriage return, a line feed or the full-width form of one of those signs is written with a leading `'` and quoted: a name `=HYPERLINK("x")` becomes `"'=HYPERLINK(""x"")"`. A number is written as a number, so `-5` stays `-5`, and text that is wholly a number (`"-5"`, `"+48123"`) is left alone. Set `neutralizeFormulas: false` only when the file is read by a program, never opened in a spreadsheet.

Neutralizing covers the start of each cell as `delimiter` splits them. A spreadsheet set to another list separator splits elsewhere, so `Ann;=1+1` can become a formula there: set `delimiter` to the separator its readers use.

## Reading

`Csv.Decoder` takes bytes (or text) and answers `records`, a stream of records keyed by column name, every value text with no type guessing. Without `columns` the first record names the columns (`ERR_CSV_HEADER_INVALID` for an empty or repeated name); with `columns` the first record is data. A byte order mark is skipped, and blank lines are skipped. A record over `maxRecordBytes` (default 1 MiB) fails with `ERR_CSV_RECORD_TOO_LARGE` as soon as the bytes read show it. Text that is not well-formed fails with `ERR_CSV_MALFORMED`, `error.data` carrying `line` and `reason`.

Reading never strips the `'` the encoder adds, since it may be data.

## Failure

A failure part-way fails the stream when it is drained, never ending it as a well-formed short file. No code is retryable.

## In memory

`Csv.format(rows, columns)` and `Csv.parse(text)` convert small data already in memory with the default dialect. `format` fails with the encoder's codes and `parse` with the decoder's, wrapped by the call as `ERR_FUNCTION_FAILED`. For another dialect or a stream use the kinds.
