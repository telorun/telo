# Registry and source mirror vectors

What a kernel reads `TELO_OCI_MIRRORS` and `TELO_SOURCE_MIRROR` as, frozen as data: every kernel reads `vectors.json` and answers each row identically. The rules are `kernel/specs/registry-mirrors.md`.

## Format

- `mirrors.places` — `{ id, value, registry, places }`: the places a pull from `registry` asks, in order, for a `TELO_OCI_MIRRORS` of `value` (`null` unset). Each place is `{ address, mirror, url }`: how failure text names it, whether it is a mirror or the registry itself, and the request for the manifest `1.0.0` of the repository `acme/tool`.
- `mirrors.refusals` — `{ id, value, message }`: the sentence a malformed value is refused with, under `ERR_OCI_MIRRORS_INVALID`.
- `mirrors.fallback` — `{ id, value, registry, answers, asked, servedBy | failedAt }`: `answers` is what each place answers, in order — an HTTP status, `"unreachable"` (no reply), or `"altered"` (bytes that are not the digest's) — `asked` the addresses a pull asked before it ended, and `servedBy` / `failedAt` the one it ended at.
- `sources.requests` — `{ id, value, url, request }`: the request a `sources:` download of `url` makes for a `TELO_SOURCE_MIRROR` of `value`; `null` asks `url` itself.
- `sources.refusals` — `{ id, value, message }`: the sentence a malformed value is refused with, under `ERR_SOURCE_MIRROR_INVALID`.

## Runners

- `kernel/nodejs/tests/registry-mirrors.test.ts`
- `kernel/rust/tests/registry_mirrors.rs`
