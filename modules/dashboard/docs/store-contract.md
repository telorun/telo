# What a dashboard store implements

A kind extending `Dashboards.Store` keeps the dashboards users save. This page is normative. The TypeScript types are exported by `@telorun/dashboard`, the module's code specifier, beside the guard `isDashboardStore`.

A store is recognised by its six methods, never by a class. Each takes a request and, last, the invocation context, by which a store joins the caller's open transaction and a call can be cancelled.

**A store keeps and answers.** The catalog owns every code, permission, judgement of a document, cursor and instant. A store throws only when it cannot answer; the catalog raises that as `ERR_DASHBOARD_STORE_UNAVAILABLE`. It reads no clock: `at` arrives in milliseconds since the Unix epoch and `savedAt` is answered so.

An **actor** is `{ kind: user | system, issuer, id }`, or null for nobody signed in.

## Methods

| Method | Request | Outcome |
| --- | --- | --- |
| `readDashboard` | `{ name, version? }` | `{ outcome: found, dashboard, version }` or `{ outcome: absent }` |
| `readDocument` | `{ name, version }` | `{ outcome: found, document }` or `{ outcome: absent }` |
| `listDashboards` | `{ after?, limit }` | `{ dashboards, more }` |
| `listVersions` | `{ name, before?, limit }` | `{ versions, more }` |
| `saveVersion` | `{ name, expectedVersion, digest, document, title, tags, actor, at }` | `saved` or `unchanged`, each with `version`, or `conflict` with `current` |
| `removeDashboard` | `{ name, expectedVersion, actor, at }` | `removed` with `version`, `conflict` with `current`, or `absent` |

A `dashboard` is `{ name, version, digest, title, tags, owner }`, its `version` the current one. A `version` is `{ version, digest, savedAt, actor }`.

A `title`, of a dashboard and in `saveVersion`, is the dashboard's text whole: `{ text, context, lang, computed }`. A store keeps it as one JSON value, answers it unchanged and never reads into it. The catalog translates it for each reader, and finds the translation by the text and its `context` together.

- **`readDashboard`** answers the dashboard and one of its versions from one consistent read. The version is the current one unless the request names another, and null where there is none of that number.
- **`readDocument`** answers the text exactly as it was saved.
- **`listDashboards`** answers names in code-point order, whatever the storage's own collation, those after `after`. `more` says that others follow.
- **`listVersions`** answers newest first, those before `before`, and none for a name with no dashboard.
- **`saveVersion`** decides and writes in one atomic change:
  1. the current version has this `digest`: `unchanged`, whatever `expectedVersion` says;
  2. the current version is not `expectedVersion`, null standing for no dashboard: `conflict`, `current` null where there is none;
  3. otherwise the version is written and becomes the current one: `saved`.

  Creating sets the `owner` to the `actor`; a later save leaves it. Of two saves at once over one version, or creating one name, exactly one is `saved`.
- **`removeDashboard`** compares and removes in one atomic change. The versions and everything kept of the dashboard go, but for its name and last number, and when and by whom it was removed.

## Promises

- **A number is never used twice for one name.** The first version ever is 1, and a dashboard created again under a removed one's name goes on from its last number. Links, conflict checks and prepared documents know a version by name and number.
- A removed dashboard is `absent` to every method and in no listing.
- A save or a removal is whole or nothing: a failure between its writes leaves neither.
- What a call answered as written is seen by every later read, on every replica.
