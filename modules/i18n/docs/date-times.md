# Dates and times

Code that shows instants writes them with the module's own writer, imported as
`@telorun/i18n`:

```ts
import { compileDateTimeFormat } from "@telorun/i18n";

const write = compileDateTimeFormat("dateTime", "en-GB", "Europe/Warsaw");
write(Date.UTC(2026, 2, 14, 13, 30)); // "14 Mar 2026, 14:30"
```

`compileDateTimeFormat(fields, locale, timeZone)` compiles once and answers a
function from an instant — milliseconds since 1970 UTC — to its text. `null` and
`undefined` write nothing.

## Fields

`DateTimeFields` is a closed list.

| Value | `en` | `en-GB` |
| --- | --- | --- |
| `year` | `2026` | `2026` |
| `month` | `Mar` | `Mar` |
| `monthDay` | `Mar 14` | `14 Mar` |
| `time` | `2:30 PM` | `14:30` |
| `timeWithSeconds` | `2:30:15 PM` | `14:30:15` |
| `date` | `Mar 14, 2026` | `14 Mar 2026` |
| `dateTime` | `Mar 14, 2026, 2:30 PM` | `14 Mar 2026, 14:30` |
| `dateTimeWithSeconds` | `Mar 14, 2026, 2:30:15 PM` | `14 Mar 2026, 14:30:15` |

`month` is the month's name standing alone, which some languages spell unlike the
month inside a date.

## Language

- **Languages** are those of the [number writer](number-formats.md): German,
  English, Spanish, French, Hindi, Italian, Japanese, Korean, Dutch, Polish,
  Portuguese, Russian, Turkish, Ukrainian and Chinese, with their regional
  variants. A tag naming only a region that writes another script reads that
  script's data: `zh-TW` is written in Traditional Chinese.
- **Any other language** is written in ISO digits: `2026-03-14`, `03-14`, `14:30`,
  `2026-03-14 14:30`, and `03` for a month alone.
- **12 or 24 hours** follows the tag's region (`en` and `en-US` write 12 hours,
  `en-GB`, `de` and `ja` 24). A tag without a region takes the one the language is
  likely spoken in. A `-u-` extension changes nothing.
- **Calendar** is Gregorian in every language.
- **Characters** are CLDR's own, its no-break spaces included: the space before
  `PM` in `en` is U+202F.

The text comes from CLDR 48.2 data carried by the module, not from the host, so it
does not differ between machines or browsers. A host's own `Intl` may differ: it
may drop the leading zero of an hour (`0:30` where CLDR writes `00:30`), write an
ordinary space before `PM`, or keep the day periods of Traditional Chinese
(`清晨`, `凌晨`) as plain before and after noon.

## Time zones

`timeZone` is a zone name, such as `Europe/Warsaw` or `UTC`, written as IANA lists
it. The zone's rules are the host's. Where clocks are set back, the two instants
reading the same wall clock are written alike.

A calendar date with no time (`2026-03-14`) is a day, not an instant: write it from
its UTC midnight with the zone `UTC`, so no viewer sees the day before.

## What is refused

A `RangeError` is thrown:

- when compiling, for a set of fields not in the list or a time zone not listed;
- when writing, for an instant that is not finite or whose year in the zone is not
  from 1 to 9999.

A value that is not a number throws a `TypeError`.
