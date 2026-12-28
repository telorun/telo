---
slug: /cel
description: Every CEL function available in a Telo manifest expression — strings, math, formatting, collections, JSON, encoding, hashing, time and UUIDs — generated from the runtime registry.
---

# CEL Functions

Functions available in Telo CEL expressions (`!cel "..."` tags and the `${{ }}`
holes of `!interpolate`). This page is generated from the runtime registry, so it
matches what the kernel actually provides. Locally, `telo cel functions`
prints the same list and `telo cel eval "<expr>"` evaluates an expression.

`non-deterministic` functions re-evaluate per call (in an `x-telo-eval:
compile` field they bake once at load, which `telo check` warns about).
`deprecated` functions still work and warn `DEPRECATED_FUNCTION`; the current
instant is read as the `clock.now` value instead of called.
`library <name> <n>` marks a function of a versioned library, the version it joined at: an
evaluator outside the kernel (the browser renderer of a page) supplies a function only when it
names that library at that version or later, and a function with no library is always available.
`host` functions need the kernel's host handlers (Node `crypto` / `Buffer`).

## Call form

**A signature's shape is how you must call it.** `upper(string): string` is a
global function — `upper(name)`; `string.startsWith(string): bool` is a method
on its receiver — `name.startsWith('x')`. Writing one as the other does not
type-check, and no cast repairs it. Some names exist in both forms (`trim`,
`split`, `size`, `join`), some in only one.

Telo's own functions below are global. CEL's built-ins are mostly methods and
are listed after them, followed by the macros.

> CEL has no assignment or statements. Reuse a subexpression with the
> `cel.bind(name, init, expr)` macro, and use `default(value, fallback)` /
> optional access (`x.?field.orValue(d)`) where you'd reach for `??`.

## Collections

| Signature | Description |
| --- | --- |
| `compact(dyn): dyn` | Drop entries whose value is null or the empty string, from a map or a list. |
| `distinct(list): list` | Remove duplicate elements, preserving order. |
| `enumerate(list): list` | Pair each element with its zero-based position as {index, value}. |
| `flatten(list): list` | Flatten one level of nested lists. |
| `join(list, string): string` | Join list elements into a string with a separator. |
| `keys(map): list` | List a map's keys. |
| `merge(map, map): map` | Combine two maps, with the right-hand map winning on a shared key. Use it to add to a map rather than replace it — `merge(defaults, overrides)`. |
| `mergePatch(map, map): map` | Apply a JSON merge patch (RFC 7396) to a map: a nested map is merged member by member, a null member removes the key, and any other value, a list included, replaces it. |
| `range(int): list<int>` | Integers [0, n-1] (empty for n <= 0); materializes indices for an unknown-length list. |
| `reverse(list): list` | Reverse a list (copy; never mutates the input). |
| `slice(dyn, int, int): dyn` | Take the half-open range [start, end) of a string, bytes or list. |
| `sort(list): list` | Sort a list numerically (numbers) or lexicographically; copy. |
| `values(map): list` | List a map's values. |

## Encoding

| Signature | Description |
| --- | --- |
| `base64Decode(string): string` | Decode a base64 string to UTF-8. _(host, library base64 1)_ |
| `base64Encode(string): string` | Encode a UTF-8 string as base64. _(host, library base64 1)_ |
| `bytesFromBase64(string): bytes` | Decode a base64 string to raw bytes. |
| `bytesToBase64(bytes): string` | Encode raw bytes as a base64 string. |
| `urlDecode(string): string` | Decode a percent-encoded URI component. |
| `urlEncode(string): string` | Percent-encode a URI component. |

## Formatting

| Signature | Description |
| --- | --- |
| `fixed(dyn, int): string` | Fixed-decimal string with the given number of places (0–10). |
| `format(dyn, string): string` | Format a number with a d3-format specifier (`.2f`, `,.2f`, `.1%`, `.2s`). |
| `formatDuration(dyn, int): string` | Render a minute count against a declared day length: `formatDuration(510, 480)` is `1d 30m`. The day length is an argument because it is a policy, not arithmetic. The result is a rendering for a reader, not a duration literal — its `d` is the declared day, so it must not be fed back into a field that parses a duration. |

## Hashing

| Signature | Description |
| --- | --- |
| `hmac(string, string, string): string` | HMAC of message under key for an algorithm (e.g. 'sha256'), hex. _(host, library hashing 1)_ |
| `md5(string): string` | MD5 hash, hex-encoded. _(host, library hashing 1)_ |
| `sha1(string): string` | SHA-1 hash, hex-encoded. _(host, library hashing 1)_ |
| `sha256(string): string` | SHA-256 hash, hex-encoded. _(host, library hashing 1)_ |
| `sha512(string): string` | SHA-512 hash, hex-encoded. _(host, library hashing 1)_ |

## JSON

| Signature | Description |
| --- | --- |
| `json(dyn): string` | Serialize any value to a JSON string. _(host, library json 1)_ |
| `parseJson(string): dyn` | Parse a JSON string into a value (numbers come back as doubles). |
| `plainSchema(map): map` | The plain JSON form of a schema, at every depth: each type the host holds as a richer value stands as the schema of the JSON its values are written in. _(host, library plainSchema 1)_ |

## Math

| Signature | Description |
| --- | --- |
| `abs(dyn): double` | Absolute value. |
| `avg(list): dyn` | Arithmetic mean of a list's numeric elements; null for an empty list. |
| `ceil(dyn): double` | Round up to an integer. |
| `floor(dyn): double` | Round down to an integer. |
| `max(list): dyn` | Largest element (by numeric value); null for an empty list. |
| `min(list): dyn` | Smallest element (by numeric value); null for an empty list. |
| `round(dyn, int?): double` | Round to the nearest integer, or to the given number of decimal places (0–10). The two-argument form shares the formatter's rounding rule, so a rounded value and the cell rendered beside it agree at the boundary. An integer past 2^53 is refused rather than rounded to a neighbour. |
| `sum(list): double` | Sum of a list's numeric elements; 0 for an empty list. |

## Null handling

| Signature | Description |
| --- | --- |
| `coalesce(list): dyn` | First non-null element of a list, or null. |
| `default(dyn, dyn): dyn` | Return the value, or the fallback when it is null. |

## Strings

| Signature | Description |
| --- | --- |
| `lower(string): string` | Lowercase a string. |
| `normalize(string, string): string` | Unicode-normalize a string to NFC, NFD, NFKC or NFKD. |
| `regexExtract(string, string, string?): string` | First whole match of a regex (RE2 syntax), or '' when there is none. |
| `regexExtractAll(string, string, string?): list<string>` | Every whole match of a regex (RE2 syntax), in order. |
| `regexGroups(string, string, string?): list<string>` | Capture groups of the first regex match (RE2 syntax); empty list when there is no match. |
| `regexReplace(string, string, string, string?): string` | Replace every regex match (RE2 syntax) with a replacement ($1 backrefs); flags like 'i', 'm', 's'. |
| `replace(string, string, string): string` | Replace all occurrences of a substring. |
| `split(string, string): list` | Split a string on a separator into a list. |
| `string.joinPath(string): string` | Join a relative path onto a path with the host's separator (`\` on Windows). On a host path it yields a host path; an absolute argument is refused. _(host, library filePath 1)_ |
| `trim(string): string` | Strip leading/trailing whitespace. |
| `trimPrefix(string, string): string` | Strip a leading prefix if present. |
| `trimSuffix(string, string): string` | Strip a trailing suffix if present. |
| `upper(string): string` | Uppercase a string. |

## Time

| Signature | Description |
| --- | --- |
| `addMonths(timestamp, int, string?): timestamp` | Shift an instant by whole months in an IANA zone, clamping the day of month (Jan 31 + 1 month is Feb 28). |
| `dateIn(timestamp, string?): string` | Calendar date (`YYYY-MM-DD`) of an instant, in an IANA zone (UTC by default). |
| `isoIn(timestamp, string?): string` | ISO-8601 rendering of an instant, in an IANA zone (UTC by default). |
| `now(): timestamp` | Current instant as a native timestamp, for comparison and duration arithmetic. _(non-deterministic, deprecated, library clock 1)_ **Deprecated:** the current instant is a value rather than a call. Write `now()` → `clock.now`. |
| `nowIso(string?): string` | Current time as ISO-8601; UTC by default, or in the given IANA timezone. _(non-deterministic, deprecated, library clock 1)_ **Deprecated:** the current instant is a value rather than a call, and without a zone it renders the instant in UTC. Write `nowIso()` → `isoIn(clock.now, "UTC")`, `nowIso(string)` → `isoIn(clock.now, _0)`. |
| `nowMillis(): int` | Current time as epoch milliseconds (absolute; timezone-independent). _(non-deterministic, deprecated, library clock 1)_ **Deprecated:** the current instant is a value rather than a call. Write `nowMillis()` → `int(clock.now) * 1000 + clock.now.getMilliseconds()`. |
| `nowSeconds(): int` | Current time as epoch seconds (absolute; timezone-independent). _(non-deterministic, deprecated, library clock 1)_ **Deprecated:** the current instant is a value rather than a call. Write `nowSeconds()` → `int(clock.now)`. |
| `startOfMonth(timestamp, string?): timestamp` | Midnight on the 1st of the instant's month, in an IANA zone (UTC by default). |
| `today(string?): string` | Current calendar date (YYYY-MM-DD); UTC by default, or in the given IANA timezone. _(non-deterministic, deprecated, library clock 1)_ **Deprecated:** the current instant is a value rather than a call, and without a zone it answers the date in UTC. Write `today()` → `dateIn(clock.now, "UTC")`, `today(string)` → `dateIn(clock.now, _0)`. |

## UUID

| Signature | Description |
| --- | --- |
| `uuidValidate(string): bool` | True if the string is a valid UUID. |
| `uuidVersion(string): int` | The version number of a UUID. |
| `uuidv1(): string` | Time-based UUID (v1). _(non-deterministic, library random 1)_ |
| `uuidv3(string, string): string` | Name-based UUID (v3, MD5) under a namespace UUID. |
| `uuidv4(): string` | Random UUID (v4). _(non-deterministic, library random 1)_ |
| `uuidv5(string, string): string` | Name-based UUID (v5, SHA-1) under a namespace UUID. |
| `uuidv6(): string` | Time-ordered UUID (v6). _(non-deterministic, library random 1)_ |
| `uuidv7(): string` | Time-ordered UUID (v7). _(non-deterministic, library random 1)_ |

## CEL built-ins

Provided by CEL itself, grouped by what they are called on.

### Global functions

- `!(bool): bool`
- `!=(bool, bool): bool`
- `!=(bytes, bytes): bool`
- `!=(double, double): bool`
- `!=(google.protobuf.Duration, google.protobuf.Duration): bool`
- `!=(google.protobuf.Timestamp, google.protobuf.Timestamp): bool`
- `!=(int, int): bool`
- `!=(list<A>, list<A>): bool`
- `!=(map<K, V>, map<K, V>): bool`
- `!=(null, null): bool`
- `!=(optional<A>, optional<A>): bool`
- `!=(string, string): bool`
- `!=(type, type): bool`
- `!=(uint, uint): bool`
- `%(int, int): int`
- `%(uint, uint): uint`
- `*(double, double): double`
- `*(int, int): int`
- `*(uint, uint): uint`
- `+(bytes, bytes): bytes`
- `+(double, double): double`
- `+(google.protobuf.Duration, google.protobuf.Duration): google.protobuf.Duration`
- `+(google.protobuf.Duration, google.protobuf.Timestamp): google.protobuf.Timestamp`
- `+(google.protobuf.Timestamp, google.protobuf.Duration): google.protobuf.Timestamp`
- `+(int, int): int`
- `+(list<A>, list<A>): list<A>`
- `+(string, string): string`
- `+(uint, uint): uint`
- `-(double): double`
- `-(double, double): double`
- `-(google.protobuf.Duration, google.protobuf.Duration): google.protobuf.Duration`
- `-(google.protobuf.Timestamp, google.protobuf.Duration): google.protobuf.Timestamp`
- `-(google.protobuf.Timestamp, google.protobuf.Timestamp): google.protobuf.Duration`
- `-(int): int`
- `-(int, int): int`
- `-(uint, uint): uint`
- `/(double, double): double`
- `/(int, int): int`
- `/(uint, uint): uint`
- `<(bool, bool): bool`
- `<(bytes, bytes): bool`
- `<(double, double): bool`
- `<(double, int): bool`
- `<(double, uint): bool`
- `<(google.protobuf.Duration, google.protobuf.Duration): bool`
- `<(google.protobuf.Timestamp, google.protobuf.Timestamp): bool`
- `<(int, double): bool`
- `<(int, int): bool`
- `<(int, uint): bool`
- `<(string, string): bool`
- `<(uint, double): bool`
- `<(uint, int): bool`
- `<(uint, uint): bool`
- `<=(bool, bool): bool`
- `<=(bytes, bytes): bool`
- `<=(double, double): bool`
- `<=(double, int): bool`
- `<=(double, uint): bool`
- `<=(google.protobuf.Duration, google.protobuf.Duration): bool`
- `<=(google.protobuf.Timestamp, google.protobuf.Timestamp): bool`
- `<=(int, double): bool`
- `<=(int, int): bool`
- `<=(int, uint): bool`
- `<=(string, string): bool`
- `<=(uint, double): bool`
- `<=(uint, int): bool`
- `<=(uint, uint): bool`
- `==(bool, bool): bool`
- `==(bytes, bytes): bool`
- `==(double, double): bool`
- `==(google.protobuf.Duration, google.protobuf.Duration): bool`
- `==(google.protobuf.Timestamp, google.protobuf.Timestamp): bool`
- `==(int, int): bool`
- `==(list<A>, list<A>): bool`
- `==(map<K, V>, map<K, V>): bool`
- `==(null, null): bool`
- `==(optional<A>, optional<A>): bool`
- `==(string, string): bool`
- `==(type, type): bool`
- `==(uint, uint): bool`
- `>(bool, bool): bool`
- `>(bytes, bytes): bool`
- `>(double, double): bool`
- `>(double, int): bool`
- `>(double, uint): bool`
- `>(google.protobuf.Duration, google.protobuf.Duration): bool`
- `>(google.protobuf.Timestamp, google.protobuf.Timestamp): bool`
- `>(int, double): bool`
- `>(int, int): bool`
- `>(int, uint): bool`
- `>(string, string): bool`
- `>(uint, double): bool`
- `>(uint, int): bool`
- `>(uint, uint): bool`
- `>=(bool, bool): bool`
- `>=(bytes, bytes): bool`
- `>=(double, double): bool`
- `>=(double, int): bool`
- `>=(double, uint): bool`
- `>=(google.protobuf.Duration, google.protobuf.Duration): bool`
- `>=(google.protobuf.Timestamp, google.protobuf.Timestamp): bool`
- `>=(int, double): bool`
- `>=(int, int): bool`
- `>=(int, uint): bool`
- `>=(string, string): bool`
- `>=(uint, double): bool`
- `>=(uint, int): bool`
- `>=(uint, uint): bool`
- `bool(bool): bool`
- `bool(string): bool`
- `bytes(bytes): bytes`
- `bytes(string): bytes`
- `double(double): double`
- `double(int): double`
- `double(string): double`
- `double(uint): double`
- `duration(google.protobuf.Duration): google.protobuf.Duration`
- `duration(string): google.protobuf.Duration`
- `dyn(A): dyn`
- `in(A, list<A>): bool`
- `in(K, map<K, V>): bool`
- `int(double): int`
- `int(google.protobuf.Duration): int`
- `int(google.protobuf.Timestamp): int`
- `int(int): int`
- `int(string): int`
- `int(uint): int`
- `matches(string, string): bool`
- `size(bytes): int`
- `size(list<A>): int`
- `size(map<K, V>): int`
- `size(string): int`
- `string(bool): string`
- `string(bytes): string`
- `string(double): string`
- `string(google.protobuf.Duration): string`
- `string(google.protobuf.Timestamp): string`
- `string(int): string`
- `string(string): string`
- `string(uint): string`
- `timestamp(google.protobuf.Timestamp): google.protobuf.Timestamp`
- `timestamp(int): google.protobuf.Timestamp`
- `timestamp(string): google.protobuf.Timestamp`
- `type(bool): type`
- `type(bytes): type`
- `type(double): type`
- `type(google.protobuf.Duration): type`
- `type(google.protobuf.Timestamp): type`
- `type(int): type`
- `type(list<A>): type`
- `type(map<K, V>): type`
- `type(null): type`
- `type(optional<A>): type`
- `type(string): type`
- `type(type): type`
- `type(uint): type`
- `uint(double): uint`
- `uint(int): uint`
- `uint(string): uint`
- `uint(uint): uint`

### On `bytes`

- `bytes.at(int): int`
- `bytes.base64(): string`
- `bytes.hex(): string`
- `bytes.json(): dyn`
- `bytes.size(): int`
- `bytes.string(): string`

### On `google.protobuf.Duration`

- `google.protobuf.Duration.getHours(): int`
- `google.protobuf.Duration.getMilliseconds(): int`
- `google.protobuf.Duration.getMinutes(): int`
- `google.protobuf.Duration.getSeconds(): int`

### On `google.protobuf.Timestamp`

- `google.protobuf.Timestamp.getDate(): int`
- `google.protobuf.Timestamp.getDate(string): int`
- `google.protobuf.Timestamp.getDayOfMonth(): int`
- `google.protobuf.Timestamp.getDayOfMonth(string): int`
- `google.protobuf.Timestamp.getDayOfWeek(): int`
- `google.protobuf.Timestamp.getDayOfWeek(string): int`
- `google.protobuf.Timestamp.getDayOfYear(): int`
- `google.protobuf.Timestamp.getDayOfYear(string): int`
- `google.protobuf.Timestamp.getFullYear(): int`
- `google.protobuf.Timestamp.getFullYear(string): int`
- `google.protobuf.Timestamp.getHours(): int`
- `google.protobuf.Timestamp.getHours(string): int`
- `google.protobuf.Timestamp.getMilliseconds(): int`
- `google.protobuf.Timestamp.getMilliseconds(string): int`
- `google.protobuf.Timestamp.getMinutes(): int`
- `google.protobuf.Timestamp.getMinutes(string): int`
- `google.protobuf.Timestamp.getMonth(): int`
- `google.protobuf.Timestamp.getMonth(string): int`
- `google.protobuf.Timestamp.getSeconds(): int`
- `google.protobuf.Timestamp.getSeconds(string): int`

### On `list<A>`

- `list<A>.size(): int`

### On `list<string>`

- `list<string>.join(): string`
- `list<string>.join(string): string`

### On `map<K, V>`

- `map<K, V>.size(): int`

### On `optional<A>`

- `optional<A>.hasValue(): bool`
- `optional<A>.or(optional<A>): optional<A>`
- `optional<A>.orValue(A): A`
- `optional<A>.value(): A`

### On `string`

- `string.contains(string): bool`
- `string.endsWith(string): bool`
- `string.indexOf(string): int`
- `string.indexOf(string, int): int`
- `string.lastIndexOf(string): int`
- `string.lastIndexOf(string, int): int`
- `string.lowerAscii(): string`
- `string.matches(string): bool`
- `string.size(): int`
- `string.split(string): list<string>`
- `string.split(string, int): list<string>`
- `string.startsWith(string): bool`
- `string.substring(int): string`
- `string.substring(int, int): string`
- `string.trim(): string`
- `string.upperAscii(): string`

## Macros

Written like calls and expanded by CEL itself: a macro can name a variable
for an expression to read, or ask a question of its argument's shape.

| Signature | Description |
| --- | --- |
| `cel.bind(name, value, body): T` | A name for one value, in scope in the body alone: the body's answer. |
| `has(e.f): bool` | Whether a member is present, without reading it: true when `e` holds `f`. |
| `list<T>.all(e, predicate): bool`<br />`map<K, V>.all(k, predicate): bool` | Whether the predicate holds for every element of a list, or every key of a map. |
| `list<T>.all(i, e, predicate): bool`<br />`map<K, V>.all(k, v, predicate): bool` | Whether the predicate holds for every index and element of a list, or every key and value of a map. |
| `list<T>.exists(e, predicate): bool`<br />`map<K, V>.exists(k, predicate): bool` | Whether the predicate holds for at least one element of a list, or one key of a map. |
| `list<T>.exists(i, e, predicate): bool`<br />`map<K, V>.exists(k, v, predicate): bool` | Whether the predicate holds for at least one index and element of a list, or key and value of a map. |
| `list<T>.existsOne(i, e, predicate): bool`<br />`map<K, V>.existsOne(k, v, predicate): bool` | Whether the predicate holds for exactly one index and element of a list, or key and value of a map. |
| `list<T>.exists_one(e, predicate): bool`<br />`map<K, V>.exists_one(k, predicate): bool` | Whether the predicate holds for exactly one element of a list, or one key of a map. |
| `list<T>.exists_one(i, e, predicate): bool`<br />`map<K, V>.exists_one(k, v, predicate): bool` | The same as existsOne, under the one-variable macro's spelling. |
| `list<T>.filter(e, predicate): list<T>`<br />`map<K, V>.filter(k, predicate): list<K>` | The elements of a list, or the keys of a map, for which the predicate holds, in order. |
| `list<T>.map(e, filter, transform): list<U>`<br />`map<K, V>.map(k, filter, transform): list<U>` | A list of the transform of each element, or key, the filter keeps, in order. |
| `list<T>.map(e, transform): list<U>`<br />`map<K, V>.map(k, transform): list<U>` | A list of the transform of each element of a list, or each key of a map, in order. |
| `list<T>.transformList(i, e, filter, transform): list<U>`<br />`map<K, V>.transformList(k, v, filter, transform): list<U>` | A list of the transform of each index and element, or key and value, the filter keeps, in order. |
| `list<T>.transformList(i, e, transform): list<U>`<br />`map<K, V>.transformList(k, v, transform): list<U>` | A list of the transform of each index and element of a list, or each key and value of a map, in order. |
| `list<T>.transformMap(i, e, filter, transform): map<int, U>`<br />`map<K, V>.transformMap(k, v, filter, transform): map<K, U>` | A map from each index, or key, the filter keeps to the transform of it and its element or value. |
| `list<T>.transformMap(i, e, transform): map<int, U>`<br />`map<K, V>.transformMap(k, v, transform): map<K, U>` | A map from each index of a list, or key of a map, to the transform of it and its element or value. |
| `list<T>.transformMapEntry(i, e, filter, transform): map<K2, V2>`<br />`map<K, V>.transformMapEntry(k, v, filter, transform): map<K2, V2>` | A map built from the entries the transform answers for each index and element, or key and value, the filter keeps; a key answered twice is an error. |
| `list<T>.transformMapEntry(i, e, transform): map<K2, V2>`<br />`map<K, V>.transformMapEntry(k, v, transform): map<K2, V2>` | A map built from the entries of the map the transform answers for each index and element, or key and value; a key answered twice is an error. |
| `optional<T>.optFlatMap(v, transform): optional<U>` | The optional the transform answers for the value an optional holds; empty when it holds none. |
| `optional<T>.optMap(v, transform): optional<U>` | The transform of the value an optional holds, as an optional; empty when it holds none. |
