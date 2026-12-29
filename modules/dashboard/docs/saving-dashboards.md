# Dashboards users save

Give a catalog a `store` and its users can save dashboards of their own. A saved dashboard is a YAML document in the grammar of a declared one, kept with every version it had.

```yaml
kind: Dashboards.Catalog
metadata: { name: catalog }
dashboards: [!ref overview]
datasets: { sales: !ref sales }
store: { kind: DashboardSqlite.Store, connection: !ref db, schema: !ref appSchema, dashboards: !ref dashboardsTable, versions: !ref versionsTable }
---
kind: Dashboards.SaveDashboard
metadata: { name: save }
catalog: !ref catalog
```

The store comes from [`dashboard-sqlite`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-sqlite/) or [`dashboard-postgres`](https://hub.telo.run/module/oci/ghcr.io/telorun/dashboard-postgres/), or is your own: [what a store implements](store-contract.md).

## Operations

Each takes the `catalog` and is called with the `principal` asking, null when nobody is signed in.

| Operation | Inputs | Answers |
| --- | --- | --- |
| `SaveDashboard` | `dashboard`, `document`, `expectedVersion` (none to create) | `{ dashboard, version, changed }` |
| `RestoreVersion` | `dashboard`, `version`, `expectedVersion` | `{ dashboard, version, changed }` |
| `RemoveDashboard` | `dashboard`, `expectedVersion` | `{ dashboard, version }` |
| `GetDashboard` | `dashboard`, `version` (the current one when omitted) | the document, its version, owner, tags and `issues` |
| `ListDashboards` | `limit`, `cursor`, `locale` | `{ dashboards, next }`, by name |
| `ListVersions` | `dashboard`, `limit`, `cursor` | `{ versions, next }`, newest first |

A page holds up to `limit` entries, 50 unless given and 200 at most. One call to `ListDashboards` judges at most 500 dashboards, so a page may hold fewer than its limit, even none, while `next` is not null. A `cursor` says nothing of the dashboards hidden from its caller, and goes on where it was given although dashboards were added or removed since.

A listed `title` is one string in the language `locale` names, such as `de`, or as written where nothing translates it. Without `locale` it is in the application's own. A listing for a reader passes theirs: `locale: !cel "request.lang"`.

## The document

What a manifest references, a saved document names by its key in the catalog: a dataset, composite, mark, chart or map. Anything else at such a place is refused, a dataset or mark of its own included.

```yaml
kind: Dashboards.Dashboard
name: north
title: North
cells:
  - columns: 12
    panel:
      kind: Dashboards.ChartPanel
      name: orders
      query: { dataset: sales, measures: [orders] }
      chart: { kind: Visualization.Stat, value: !cel "row.orders" }
```

- `name` is the `dashboard` it is saved under, and is fixed: to rename one, save a copy and remove the first.
- `name` and `tags` are written out, never computed, since permission is judged by them.
- A panel's `to` is a `Ui.Navigate` to an address, and a period control may hold a `Ui.DateRangePresets` without `state`. It can name no page.

A refused save is `ERR_DASHBOARD_INVALID`. Its `issues` are the errors `telo check` reports for the same mistakes in a manifest, each `{ pointer, code, rule?, message }` with the pointer into the document.

No issue names an entry its reader may not use. Where a part of the document needs one, all it says is that, as `DASHBOARD_FORBIDDEN` at the slot naming it, and a key the catalog lacks is answered with those they may use. A caller can find out that a key exists by naming it, so a key is not a place for a secret.

## How large one may be

| `limit` | At most | Counted |
| --- | --- | --- |
| `bytes` | 262,144, which is 256 KiB | the text as UTF-8, and then its keys, texts and expressions, an alias counted again at each place it stands |
| `values` | 30,000 | every item of a list and member of a mapping, however deep, an expression being one and an alias counted again at each place it stands |
| `expressions` | 5,000 | every `!cel`, and every hole of an `!interpolate` text, an alias counted again at each place it stands |
| `panels` | 200 | panels written, however deep, that of a repeat once |
| `parts` | 1,000 | everything written with a `kind`: panels, charts, marks, scales, controls |
| `queries` | 300 | what it asks its datasets: one for each `ChartPanel` and each of its overlays, each `RepeatPanel` and each `ChoiceControl` |

A document past one is refused before anything else about it is asked, by a save, a restore and a preview alike: `ERR_DASHBOARD_LIMIT_EXCEEDED`, with `{ limit, maximum, actual? }` in `data`. The text is measured first, then the rest in that order. The bounds are fixed, and what the application declares is not held to them. `bytes`, `values` and `expressions` are what telo allows any document an application stores. How much of a dashboard is drawn at once has [bounds of its own](drawing-a-dashboard.md).

A dashboard already stored past a bound can be listed and removed, and `GetDashboard` answers its text with one issue, `DASHBOARD_LIMIT_EXCEEDED`, so that it can be shortened and saved. It is not drawn, and that version cannot be restored.

## Versions

- A save names the version it replaces. Over any other it is `ERR_DASHBOARD_VERSION_CONFLICT`, with the current version in `data`, so two people never overwrite each other.
- A document equal to the current one changes nothing and answers `changed: false`, whatever `expectedVersion` says. A save whose answer was lost can be sent again.
- A new dashboard whose name is taken is that conflict too, whoever sends it and whoever may edit the other.
- A restore is a new version with an old text. It is checked against the catalog as it is now.
- A number is never used twice for one name. Removing a dashboard removes its versions, and one created later under its name goes on counting, so an old link never opens it.

## Who may

Without a `policy`, everyone may view and use, a signed-in caller may save, and only the owner may edit or remove. The owner is who created the dashboard, known by `kind`, `issuer` and `id` together. Where nobody is signed in, the owner is null, and null is nobody's match.

A `policy` is an `Auth.Policy`, such as `Authz.CelPolicy`, and decides everything:

| Action | Resource |
| --- | --- |
| `dashboards.view` | `{ type: dashboards, name, owner, tags, declared }` |
| `dashboards.edit` | the same; asked of the dashboard as it is and as it would be saved |
| `dashboards.use` | `{ type, key }`, an entry of the catalog and the map it stands in: `datasets`, `composites`, `marks`, `charts` or `shapes`; asked for each one a document names |

A rule that reads `name` or `key` tests `action` or `type` first, since a resource without the member fails the rule.

```yaml
policy:
  kind: Authz.CelPolicy
  rules:
    - { when: !cel "action != 'dashboards.edit'" }
    - { when: !cel "principal != null && resource.owner != null && resource.owner.id == principal.subject" }
```

An application without sign-in that wants saving allows it with a policy. A denial is `ERR_DASHBOARD_FORBIDDEN`. A policy that fails neither allows nor denies: whatever it threw, the call is `ERR_DASHBOARD_POLICY_UNAVAILABLE`, a listing as a whole, and nothing is changed. Its own failure is the cause and stands in the log.

## Declared dashboards

They stand in the same listing with `declared: true` and no version. Changing one is `ERR_DASHBOARD_READ_ONLY`, as is saving into a catalog with no `store`. `GetDashboard` answers the document a copy is saved from: change its `name` and save it. What the catalog has no key for keeps its `!ref`, and a computed name or tag its `!cel`; a save refuses both at their place.

A declared name hides a saved dashboard of that name, which is there again once the declaration is gone.

## When a catalog changes

A saved dashboard that no longer fits, for instance after a measure was renamed, is still read: `issues` of `GetDashboard` says what is wrong. When it is drawn, each failing panel shows its errors and the rest is drawn. An error outside every panel, such as a filter on a dimension that is gone, refuses the whole dashboard, since its figures would be wrong without the filter.

## Codes

| Code | When |
| --- | --- |
| `ERR_DASHBOARD_INVALID` | the document has errors |
| `ERR_DASHBOARD_LIMIT_EXCEEDED` | the document is larger than a dashboard may be |
| `ERR_DASHBOARD_VERSION_CONFLICT` | the dashboard is not at `expectedVersion`, or a new one's name is taken |
| `ERR_DASHBOARD_FORBIDDEN` | the policy denies it, or the caller is not the owner |
| `ERR_DASHBOARD_READ_ONLY` | the dashboard is declared, or the catalog has no `store` |
| `ERR_DASHBOARD_NOT_FOUND` | no such dashboard or version |
| `ERR_DASHBOARD_CURSOR_INVALID` | a `cursor` this listing did not give |
| `ERR_DASHBOARD_STORE_UNAVAILABLE` | the store failed; the failure is the cause and stands in the log |
| `ERR_DASHBOARD_POLICY_UNAVAILABLE` | the policy failed; the same |
