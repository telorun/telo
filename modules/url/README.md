# Url

Normalize URLs so one page has one spelling. A crawler dedupes links on it, a cache keys on it, and two addresses are compared by it. `Url.Normalize` is a CEL function kind, so a normalization is one expression wherever an expression is allowed.

Normalization is declared policy: which query parameters identify a page is a property of the site (`?id=7` does, `?utm_source=x` does not), so the policy is configuration on an instance and no list is built in.

## Why use this

- **Callable from any CEL expression** — `Url.normalize(link)` takes a `Telo.Url` or its text and returns a `Telo.Url`, so `string(Url.normalize(link))` is the key and `.host` is typed.
- **Standard rules first** — WHATWG parsing, then RFC 3986 §6.2.2: scheme and host lower-cased, a default port dropped, dot segments removed, percent-encoding of unreserved characters undone and the hex digits of every other escape upper-cased.
- **Per-site parameter policy** — `query.keep` and `query.remove` are RE2 patterns on parameter names, checked by `telo check`.
- **Deterministic** — the same URL and policy always give the same result, so a call is allowed wherever a deterministic function is required.

## Kinds and instances

| Name | What it is |
| --- | --- |
| `Url.Normalize` | A function kind: configure `removeFragment`, `sortQuery` and `query`, call with one `url`. |
| `Url.normalize` | A ready-made instance: fragment removed, query sorted, every parameter kept. |

## Example

Dedupe links on the normalized text, ignoring tracking parameters:

```yaml
kind: Telo.Application
metadata: { name: Links, version: 1.0.0 }
imports:
  Url: oci://ghcr.io/telorun/url@<version>
  Assert: oci://ghcr.io/telorun/assert@<version>
targets:
  - !ref check
---
kind: Url.Normalize
metadata: { name: pageKey }
query: { remove: ["^utm_", "^fbclid$"] }
---
kind: Telo.Sequence
metadata: { name: check }
steps:
  - name: key
    invoke: { kind: Assert.Equals }
    inputs:
      actual: !cel "string(Self.pageKey('HTTP://Acme.example:80/a/./b/../c?utm_source=x&b=2&a=1#top'))"
      expected: http://acme.example/a/c?a=1&b=2
```

## Documentation

- [Normalization](./docs/normalization.md) — every rule, the policy keys and the failure.
