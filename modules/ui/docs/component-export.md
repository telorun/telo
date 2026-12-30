# Ui.ComponentExport

Publishes one browser component a module ships. It is declared in the library
that ships the code — a browser entry belongs to a `Telo.Library` — and exported
as an instance for applications to place.

| Field | | |
| --- | --- | --- |
| `entry` | required | the `specifier` of one of the declaring library's `exports.browser` entries |
| `export` | required | the name the component is exported under |
| `props` | required | the properties it accepts: a `Telo.JsonSchema`, `!ref` or inline |

```yaml
kind: Telo.Library
metadata: { name: Badges, version: 1.0.0 }
imports:
  Ui: oci://ghcr.io/telorun/ui
exports:
  resources: [statusPill]
  browser:
    - specifier: "@acme/badges"
      path: ./browser/badges.js
      source: ./browser/src/badges.tsx
      abi: ui_react-1
      external: [react, react/jsx-runtime]
      exports: [StatusPill]
---
kind: Ui.ComponentExport
metadata: { name: statusPill }
entry: "@acme/badges"
export: StatusPill
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    properties:
      done: { type: boolean }
```

An `entry` the library does not declare is `BROWSER_ENTRY_UNKNOWN`; an
`export` that entry does not list is `BROWSER_EXPORT_UNKNOWN`.

## An address as a property

A property whose own schema is a `$ref` to `telo://Ui/RequestTarget` (`Ui` being
the library's own alias for this module) is an address of the application:

```yaml
kind: Ui.ComponentExport
metadata: { name: editor }
entry: "@acme/desk"
export: Editor
props:
  kind: Telo.JsonSchema
  schema:
    type: object
    additionalProperties: false
    required: [url]
    properties:
      url: { $ref: "telo://Ui/RequestTarget" }
      licenseKey: { type: string }
```

Wherever the export is placed — a [`Ui.Component`](component.md) or a
[`Ui.ComponentLayout`](listing-layouts.md#uicomponentlayout) — the author writes
a path, or a `path` with `pathParams` and `queryParams`, and `telo check` holds
the path's variables to its parameters. The component receives one string: the
address resolved, each path parameter percent-encoded, relative to the
application. While the address does not resolve — a parameter holds nothing —
the component is not given the property at all.

Only the property itself is resolved. An address inside another shape — an
object's member, a list's item, a branch of a union — is received as it was
written, and so is one behind a shape of the library's own that is a `$ref` to
the request target.

## Sharing a component that reads a record

A library exports the `Ui.ComponentExport`, never a named `Ui.Component` reading
`row`: only the place a component is drawn in knows the record. The importer maps
it, typed by its own model:

```yaml
- kind: Ui.ComponentColumn
  cell: { kind: Ui.Component, component: !ref Desk.meter, props: { status: !cel "row.state" } }
```

## How the component surface grows

A component module is published on its own and pins the `ui` it was written
against, so what it relies on only ever gains things:

- the fields of `Ui.ComponentExport` and `Ui.Component`: a new one is optional;
- the roots a `props` value reads: a place may bind one more, and one bound
  today stays bound, with its meaning;
- what a property declared `Ui.RequestTarget` is delivered as: the
  application-relative text above, or nothing.

A change that would break one of these is a new kind beside these two.

## Its files

The component's files reach the application as `assets` on the composite that
places it — the built entry, its chunks and its stylesheet, each under the
entry's digest. There is no registry and nothing to configure on the
application. How entries are declared and built:
[Browser entries](https://telo.run/docs/extend/browser-entries).
