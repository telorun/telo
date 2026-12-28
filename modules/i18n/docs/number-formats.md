# Number formats

`I18n.NumberFormat` is a shape for the question "how is this number written?" —
a kind that shows numbers holds it wherever an author chooses, and every renderer
writes the same text from it in the viewer's language.

```yaml
format: { unit: EUR, decimals: 0 }
```

## Keys

Every key is optional, and no other key is accepted.

| Key | Value |
| --- | --- |
| `unit` | `percent`, `bytes`, `duration`, or an ISO 4217 code of a currency in use today (`EUR`, `JPY`). Anything else is refused by `telo check`. |
| `decimals` | The number of fraction digits written, from 0 to 20. |
| `compact` | `true` shortens a large number, as in `1.2M`. |
| `suffix` | A text written right after the number, translated like any other. Its leading space is yours to write: `" orders"`. |

## What is written

| Unit | The number is | Without `decimals` | Example (`en`) |
| --- | --- | --- | --- |
| none | a number | up to 3 fraction digits | `1,234.568` |
| `percent` | a ratio, 1 being 100 % | no fraction digit | `0.1234` → `12%` |
| a currency | an amount of it | the currency's own digits (2 for `EUR`, 0 for `JPY`) | `€1,234.50` |
| `bytes` | bytes, in steps of 1000 | up to 1 fraction digit | `1536000` → `1.5 MB` |
| `duration` | seconds | up to 1 fraction digit | `5400` → `1.5 hr` |

- **Rounding** is half-to-even on the number's decimal digits: `2.5` is `2` and `3.5` is `4`.
- **`compact`** keeps at least two significant digits (`1.2K`, `12K`, `123K`) unless
  `decimals` says otherwise, and uses the language's own short forms (`1,2 tys.` in
  Polish, `123万` in Japanese). A language shortens from where it does: German writes
  `1234` whole. It changes nothing for `bytes` and `duration`, which are already
  written in the unit that fits.
- **`duration`** takes the largest unit the value reaches, from nanoseconds to days.
- **No value** (`null`) writes nothing, without the suffix. `NaN` and the infinities
  are written as the language names them (`NaN`, `∞`, `-∞`), without unit or suffix.
- **Languages.** Currency, percent, unit and short forms are those of German, English,
  Spanish, French, Hindi, Italian, Japanese, Korean, Dutch, Polish, Portuguese,
  Russian, Turkish, Ukrainian and Chinese, with their regional variants. Any other
  language keeps its own digits, separators and plural rules and takes the rest from
  CLDR's root (`€ 1 234,50`, `1.2M`).

The text comes from CLDR 48.2 data carried by the module, not from the host, so it
does not differ between machines or browsers.

## In a kind of your own

```yaml
kind: Telo.Definition
metadata: { name: Figure }
schema:
  type: object
  properties:
    format: { $ref: "telo://I18n/NumberFormat" }
```

The module declaring the kind imports `I18n`.

## In code

A controller or browser entry writes numbers with the module's own writer,
imported as `@telorun/i18n`:

```ts
import { compileNumberFormat } from "@telorun/i18n";

const write = compileNumberFormat({ unit: "EUR", decimals: 0 }, "pl");
write(1234567); // "1 234 567 €"
```

`compileNumberFormat(format, locale)` compiles a format once and answers a
function from a value (`number`, an integer of any 64-bit representation, `null`
or `undefined`) to its text. `suffix` is taken already translated. It throws a
`RangeError` for a unit or a `decimals` the shape refuses. A locale naming only a
region that writes another script reads that script's data: `zh-TW` is written in
Traditional Chinese.
