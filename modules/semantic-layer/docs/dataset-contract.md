# The dataset contract

Normative for every `SemanticLayer.Dataset`: what a backend implements, and what whoever reads a dataset may rely on. A backend is a kind extending it whose instance has the four methods below. It is recognised by those methods alone, never by its class. The types and functions named here are exported by `@telorun/semantic-layer`, the module's `exports.code`.

## Who does what

A dataset answers records grouped and added up, and nothing else. `askDataset` does the rest, once for every backend, and is the only way a dataset is read:

- adds the caller's `restriction` to the question;
- refuses a question past the dataset's `limits`, and spans one time limit over every statement it takes;
- refuses a `limit` or a grain an expression answered that fits no question, and reads one that is null as left out. `computedQuestion(question)` is that reading, for whoever types the rows of the question asked;
- serves and keeps answers in the `cache`, waiting for a silent store at most a tenth of the time limit and for a write not at all, but not while the call stands in an open `atomic` region, whose writes only it may see. A backend has nothing to tell about it;
- computes where each minute, day or month begins, in the caller's time zone, and reads the days of the `restriction` in the application's;
- decides a filter whose bound lies outside the years 1 to 9999, and one on text with a NUL character, before the dataset is read;
- reads the compared period and pairs its rows;
- works out `RatioMeasure` and `CumulativeMeasure` from the measures under them;
- orders and cuts rows by whatever the dataset did not compute.

So a backend never sees a principal in a read, a time zone or a grain, and no two backends can disagree about a day.

## Asking: `askDataset`

```ts
const { rows, previous, domains, timeZone } = await askDataset(dataset, question, caller, ctx, invokeCtx);
```

| Argument | Holds |
| --- | --- |
| `dataset` | an instance `isDataset` recognises, resolved from a slot typed `SemanticLayer.Dataset` |
| `question` | `SemanticLayer.QueryDefinition` without its `dataset`, every expression in it evaluated |
| `caller` | `principal`, null for an anonymous one, and optionally `filters`, `timeZone` (`UTC`) and `weekStart` (`monday`) |
| `ctx` | the asking resource's own context, for its clock, its log, the application's time zone and the regions open around the call |
| `invokeCtx` | the call the question is asked in; its cancellation ends the reads |

`rows` holds one object per group with the names asked for. `previous`, present with a `comparison`, holds the compared row beside each of `rows`, or null. `timeZone` is the zone the days of the rows begin in, for whoever writes them.

`domains`, present where the question asks for a time, holds the period asked for along each one, so that a chart spans an hour of which only ten minutes have records:

```json
{ "orderedAt": { "min": "2026-01-01T00:00:00Z", "max": "2026-02-01T00:00:00Z" } }
```

- It is the range the filters put on the dimension, the question's and the caller's together. The `restriction` is no part of it.
- `max` is the first instant past the period, for a `date` the day after its last. An end no filter sets is null, and so are both of a period of nothing.
- With a grain, each end moves outwards to its bucket's, so no bucket is cut.

The call throws `ERR_SEMANTIC_LAYER_LIMIT_EXCEEDED`, `ERR_SEMANTIC_LAYER_TIMEOUT`, and `ERR_INPUT_INVALID` for a name or a value the dataset cannot hold.

## Declaring: `declareDataset`

```ts
const declared = declareDataset(resource, ctx, source);
```

A backend's controller calls it in `create()`. It types every field from `model`, evaluates each `field`, resolves the measures, applies the defaults of `limits` and refuses what no rule could see: a time dimension that holds no time, a measure resting on one it cannot rest on. `source` is plain data telling where the records are and how they are read, as far as the declaration says it. Under a `cache.name` it is what keeps the answers of two releases apart, so whatever changes the rows belongs in it. `writtenDeclaration(value, ctx)` turns a field into such data: an expression as its text, and a reference as what its resource declares.

It answers `settings` and `restriction` for the two methods of those names, `init` for the instance's own `init()`, which also waits for the answers still being written to the cache as the dataset ends, and `dimensionFields` and `measures`, which say what the source calls each field. A measure is read through its instance's `measure()`; `isAggregateMeasure` recognises the counts, sums and averages, and a backend with measures of its own kind answers `{ computed: "source", empty, additive }` and what else it needs.

## Methods

### `settings()`

The declaration as a reader needs it: `name`, `timeDimension`, `dimensions`, `measures`, `limits` with the duration in milliseconds, and `cache`. Each dimension and measure has a `type`: `text`, `integer`, `number`, `boolean`, `date` or `instant`. A measure says how it is `computed`:

| `computed` | Fields | |
| --- | --- | --- |
| `source` | `empty` | the dataset computes it; `empty`, 0 for a count and null otherwise, is what a group with no records has |
| `ratio` | `numerator`, `denominator` | worked out by the reader |
| `cumulative` | `measure`, `over` | worked out by the reader; `measure` is always a `source` one |

`cache.identity` tells one dataset's answers from another's. It is random for each running dataset unless the author wrote `cache.name`, and then that name with a digest of the declaration, so replicas share answers and a changed definition does not mix with the old one. `cache.keep(key, answer)` writes one and returns at once.

### `restriction(principal)`

The filters the declaration's `restriction` answers for `principal`, null for an anonymous caller, as they are written. A failure to evaluate it rejects the question; it never means no filters. A day in one is a day in the application's `timeZone`, whichever zone the call names.

### `read(request, ctx)`

Groups the records that pass every filter by `dimensions` and answers one row per group, holding one property for each name asked for.

- **Values.** An instant is a number, its milliseconds since 1970 UTC, and a day that of its midnight UTC, in filters, buckets and answers alike. A record kept finer than that is the millisecond it lies in: one of `12:00:00.123456` equals `12:00:00.123` and is not after it. Every bound lies in the years 1 to 9999; only the end of a last bucket may be where year 9999 ends.
- **Buckets.** A dimension with `buckets` is grouped by the bucket each record falls in, and answered as that bucket's start. The list is ascending; a bucket includes its start and excludes the next, and the last instant only ends the last bucket. A record outside them is left out, and a bucket without records gives no row.
- **Measures.** Only `source` ones are named. None gives the distinct dimension values; no dimensions gives one row over everything, with each measure's `empty` where no record passes.
- **Filters.** All hold. A record lacking the dimension passes `absent` and no other. `contains` compares text as written, case included. `passesFilter` is this comparison, for a backend filtering in memory, beside `compareValues` and `rowOrder`. `filteredPeriod` is the period the filters leave a time, for a backend reading one stretch of it; a `gte` of the first instant of year 1 is how "every record holding a time" is written, and leaves the start open.
- **Order and limit.** `sort` first to last, then every other dimension asked for, ascending, in the order asked. Text compares by code point, `false` comes before `true`, a missing value comes after every other in both directions, and `limit` applies after it. The same comparison decides `gt`, `gte`, `lt`, `lte`, and a smallest or largest text. `compareValues` and `rowOrder` are that comparison for a backend grouping in memory.
- **Smallest and largest times** compare as instants, never as text.
- **Whole numbers** are exact whatever their size, a `bigint` past 2^53.
- **Bounds.** A read that would pass `maxRows` answers `exceeded: "rows"`, one still running after `timeoutMs` `exceeded: "duration"`, and one its source refuses as too large by a limit of the source's own `exceeded: "source"`, with the source's error as `cause`. Each has no rows. A read past its time must have stopped where it runs, not only be waited for no longer, and a backend that cannot promise that refuses its declaration. A source's other failures are thrown as they arrive.
- **Failures.** A source that cannot be reached is thrown as it arrives, and so is a record whose value is not of its field's type: leaving it out would make a total short. A cancelled `ctx` ends the read.

### `range(request, ctx)`

The first and last instant of a time dimension among the records that pass `filters`, with no `range` where none does. It answers an open end of a period.

## Where buckets begin

- A day, week, month, quarter or year starts at the earliest instant whose local date is that day or later. Where a clock change skips midnight, that is the first instant of the new day; where midnight comes twice, the first.
- A minute or an hour starts at every instant whose wall clock reads a whole one, so a repeated hour is two buckets and a skipped one none.
- Boundaries strictly ascend. A day a zone never had gives none.
- A dimension typed `date` has no zone: its days, weeks and months are those of the calendar.

The zones are those of the runtime, so every backend uses the same ones whatever its database knows.

## The compared period

1. **Period.** Both ends of the range the filters put on the dimension move back by the offset. An inclusive end is first read as the exclusive one after it. On a day a shorter month lacks, a start becomes its last day and an end the month's end. A list of times moves value by value, as a start does, and nothing between them counts; two that land on one time count once. Where an end is open, every row's counterpart is null. The `restriction` holds for both periods and gives neither of them an end.
2. **Buckets.** Each bucket's start moves back and the compared bucket begins there. It ends where the next one begins or the period ends, and one of a week or less is never wider than its grain. Where two starts meet, the first keeps the place and the other has nothing. Beside a list only the buckets holding a listed time have a counterpart. A `date` that is asked for and has no grain is cut by day, within `limits.timeBuckets`; an instant asked for needs a grain, and is refused without one.
3. **Running totals.** A compared cumulative measure counts everything from the start of the compared period, the days between two buckets included.

A group only the compared period has gives a row at the bucket it stands beside, with 0 for a count and null for anything else.
