# Egress

The list of destinations an outbound client may connect to, as one shape every
client shares. A URL a stranger supplied can name a cloud metadata endpoint, the
loopback interface or a private service; a client given such a list refuses the
connection instead.

## Why use this

- **One grammar for every client.** Any kind that opens outbound connections types
  its field with `Egress.Destinations`, so an allowlist written for one client is
  valid for another.
- **Checked before it runs.** An entry that names no destination (a URL, a bare `*`,
  a port out of range) is a `SCHEMA_VIOLATION` at `telo check`.

## Contents

| Name | Is |
| --- | --- |
| `Egress.Destinations` | A non-empty list of destination entries. |

The module declares the shape only. The kind holding the list enforces it, as
`Http.Client` does with its `egress` field.

## Entries

| Entry | Admits |
| --- | --- |
| `public` | Every address on the public internet. |
| `api.acme.example` | That host on any port, whatever it resolves to, compared without case. |
| `api.acme.example:8443` | That host on that port. |
| `*.acme.internal` | Every name beneath it at any depth, not `acme.internal` itself. |
| `10.0.0.5`, `::1` | A host whose address it is, written so or resolved. |
| `10.0.0.5:8080`, `[::1]:8080` | The same on that port. |
| `10.0.0.0/8`, `fd00::/8` | A host whose addresses are in the range. |

A host is admitted when an entry names it, or when **every** address it resolves to
is admitted by some entry. `localhost` and every name beneath it are `127.0.0.1` and
`::1`. An address is written in its usual form: `2130706433` and `127.1` are refused
as entries, though a URL naming a host that way is still judged by the address it is.

## Example

A field of a kind of your own:

```yaml
kind: Telo.Library
metadata: { name: Feeds, version: 1.0.0 }
imports:
  Egress: oci://ghcr.io/telorun/egress@<version>
exports: { kinds: [Reader] }
---
kind: Telo.Definition
metadata: { name: Reader, description: Reads feeds from addresses users supply. }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./nodejs/feeds.mjs&local_path=./nodejs/src/index.ts#ReaderController]
schema:
  type: object
  additionalProperties: false
  properties:
    egress:
      title: Egress
      $ref: "telo://Egress/Destinations"
      description: Where feeds may be read from. Omitted, any address is allowed.
```
