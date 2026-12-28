# Writer vectors

## Numbers

`number-format.json` is the language-neutral contract of the writer behind `I18n.NumberFormat`: every implementation runs every row and must give the recorded text. To fix a row itself, change the row and say so in review.

| Set | Each row |
| --- | --- |
| `rows` | `format`, `lang`, `value` → `text` |
| `refused` | `format`, which compiling refuses |

A `value` is typed, as in the message core's vectors: `{ "int": "…" }`, `{ "uint": "…" }` (decimal text), `{ "double": "…" }` (`"NaN"`, `"Infinity"` and `"-Infinity"` included), or `null` for no value. A `format`'s `suffix` is the text already in the reader's language.

## Dates and times

`date-time-format.json` is the contract of the writer of dates and times behind `compileDateTimeFormat`, read the same way. An instant is milliseconds since 1970 UTC, and `zone` a listed IANA time zone.

| Set | Each row |
| --- | --- |
| `rows` | `fields`, `lang`, `zone`, `instant` (`null` for no value) → `text` |
| `refused` | `fields`, `lang`, `zone`, which compiling refuses |
| `refusedInstants` | `instant` (`"NaN"` and `"Infinity"` included), `zone`, which writing refuses |

A no-break space in a `text` is written as its escape, so a row shows it.
