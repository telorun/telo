# API routes

`CrawlUi.Api` serves these routes below the path it is mounted at. Every answer
is JSON; every failure is `application/problem+json` whose `detail` is the
crawl's message for it, in the request's language.

## Sites

| Route | Answers |
| --- | --- |
| `GET /sites?limit&cursor&name.in` | `200 { rows, total, next }`: the sites by name, each with whether it is enabled or declared, its revisions, why it needs review, the run in progress, the last finished run with its failure messages, and that run's figures flattened (`crawled`, `linksFollowed`, `filterCalls`, `filterCacheHits`, `failurePages`) |
| `GET /sites/{name}?revision` | `200` the site: its state, a revision's `definition`, else `unreadableDefinition` (the latest without `revision`), the run in progress and the last run with their counts and failures, `review` and `issues`; `ETag: "<latest revision>"` |
| `POST /sites` | `201` the site as read, with its `ETag`; the body is the site's definition |
| `PATCH /sites/{name}` | `200` the site as read, with its new `ETag`; the body is a JSON Merge Patch (`application/merge-patch+json`) of the definition, typed `CrawlUi.SitePatchEntry` |
| `DELETE /sites/{name}` | `204` |
| `POST /sites/{name}/activate` `{ revision }` | `204`; the revision is the one runs use |
| `POST /sites/{name}/enable`, `/disable` | `204` |
| `POST /sites/{name}/runs` | `201 { run }` |
| `GET /sites/{name}/runs/{run}` | `200` the run with its counts and failures, each failure and example with its message |

A paged answer is `{ rows, total, next }`: `limit` is 1–100 (25 when omitted),
`total` counts every row, and `next` — `null` on the last page — is passed back
as `cursor`. A cursor of another list, or of the same list under other filters,
is a 400.

**A definition that cannot be read.** A stored revision that does not fit
`Crawl.SiteDefinition` — saved by another version or application — is answered
with `definition: null` and the stored members in `unreadableDefinition`, with
`issues` saying why. A patch merges over that value: while the unfitting member
is still there it is a 400 `ERR_INPUT_INVALID` at it and nothing is stored, and
a patch replacing it (for a page type's `extract`, the whole `pageTypes`) saves.
A preview of such a revision is the same 400, its pointers under `/site`.

**Writing under the ETag.** `PATCH` and `DELETE` take `If-Match: "<revision>"`,
the latest revision as last read. A patch applies to that revision's
definition and saves expecting it to still be the latest; once the site has
another the write is `412` and nothing is stored. Without `If-Match` a patch
applies to the latest revision, and a write that loses a race with another is
`409`. A patch keeps every member it does not name, replaces those it names and
removes those it sets to `null`; the site's name is its address, so a patch
naming `name` is a 400. The patch is read by its shape — a duration as a
duration (`"1h"` is stored and answered as `3600s`) — and the merged
definition is judged whole: a missing required member is a 400 at its body
pointer.

`CrawlUi.SitePatchEntry` is exported, so an application sending a patch can
type it: every member of a `Crawl.SiteDefinition` but `name`, optional, each
its own patch or `null`.

A save is a new draft revision, judged as the running crawler would judge it;
`POST /sites/{name}/activate` makes it the one runs use. A refused definition is
`400` `ERR_CRAWL_SITE_INVALID` whose `data.issues` holds each problem as
`{ pointer: "/body/…", keyword: invalid, params: { code, message } }`; a body of
the wrong shape is `400` `ERR_INPUT_INVALID` with the shape's issues.

## Runs, revisions and files

Each lists one site's records, named by `site` (required: a request without it
is `400 ERR_INPUT_INVALID`), paged as above:

| Route | Rows |
| --- | --- |
| `GET /runs?site&run.in&limit&cursor` | runs newest first, each with `site`, counts and failure messages; `run.in` answers only those runs |
| `GET /revisions?site&revision.in&limit&cursor` | revisions newest first: `revision`, `savedAt`, `savedBy`, `site`; `revision.in` answers only those revisions |
| `GET /files?site&topLevelType.in&mediaType.in&goneAt.absent&limit&cursor` | the files the site links to, newest first sighting first, each with `site` and `topLevelType` |

The file filters: `topLevelType.in` lists whole top-level types
(`application`, `image`, …); `mediaType.in` exact media types; both together
the exact types whose top level is listed. `goneAt.absent=true` lists only the
files still answering, `false` only those gone; without it both.

## Previews and proposals

Both are queued for the crawler's workers and read back when done.

| Route | Answers |
| --- | --- |
| `POST /previews` `{ site, samples?, urls?, requests?, maxExcerptLength? }` | `202 { preview }` — a definition tried as written |
| `POST /sites/{name}/previews` `{ revision?, samples?, urls?, requests?, maxExcerptLength? }` | `202 { preview }` — a saved revision tried, the latest without `revision` |
| `GET /previews/{preview}` | `200` the preview: `state`, its times, `result` once completed, `failure` with its message |
| `GET /sites/{name}/previews/latest` | `200` the site's newest preview; `404 ERR_CRAWL_PREVIEW_NOT_FOUND` before the first |
| `POST /proposals` `{ proposer, site, instructions, handlers, samples?, maxExcerptLength?, repairs? }` | `202 { proposal }`; the body is a `Crawl.ProposalInput` without `actor` — who asks is the request's principal |
| `POST /sites/{name}/proposals` `{ proposer, instructions }` | `202 { proposal }` — a proposal for a saved site: its latest revision gives the start addresses, hosts, page limit, pacing, schedule, sign-in, client, `render`, link filter and review threshold, and every handler of the crawler is allowed; `404 ERR_CRAWL_REVISION_NOT_FOUND` for a site with no saved revision |
| `GET /proposals?site&proposal.in&limit&cursor` | the proposals, newest first, `site` optional |
| `GET /proposals/{proposal}` | `200` the proposal: `state`, the draft `revision` it saved, `review`, the pages it was verified on, `failure` with its message |

`requests` are requests with a body fetched first, each `{ url, body,
contentType? }`. A crawler whose `savedRequestBodies` is off refuses a body,
here and in a definition, with `CRAWL_REQUEST_BODY_NOT_ALLOWED` at the body
(`/body/requests/0/body` for a preview's, `/body/seeds/requests/0/body` for a
definition's).

## The crawler's keys

`GET /handlers`, `/link-filters`, `/credentials`, `/clients` and `/proposers`
answer `{ rows, total, next: null }` with one `{ key }` row per key every
running build of the crawler offers — a handler with the `record` schema its
input takes — narrowed by `key.in`. Every key is on the one page; `limit` is
accepted and changes nothing.

## Text as JSON

`POST /json/parse { text }` answers `{ value }`, or a 400 whose issue is at
`/body/text`; `POST /json/format { value }` answers `{ text }`.

## Failures

| Status | Codes |
| --- | --- |
| 400 | `ERR_CRAWL_SITE_INVALID`, `ERR_CRAWL_CURSOR_INVALID`, `ERR_INPUT_INVALID` |
| 403 | `ERR_CRAWL_SITE_READ_ONLY` (a site a running application declares), or the mount's policy |
| 404 | `ERR_CRAWL_SITE_NOT_FOUND`, `ERR_CRAWL_REVISION_NOT_FOUND`, `ERR_CRAWL_RUN_NOT_FOUND`, `ERR_CRAWL_PREVIEW_NOT_FOUND`, `ERR_CRAWL_PROPOSAL_NOT_FOUND` |
| 409 | `ERR_CRAWL_REVISION_CONFLICT` without `If-Match`, `ERR_CRAWL_PROPOSAL_IN_PROGRESS`, `ERR_CRAWL_SITE_DISABLED`, `ERR_CRAWL_SITE_NOT_ACTIVE` |
| 412 | `ERR_CRAWL_REVISION_CONFLICT` or `ERR_CRAWL_REVISION_NOT_FOUND` under `If-Match` |
| 503 | `ERR_CRAWL_CATALOG_UNAVAILABLE`, `ERR_CRAWL_STATE_UNAVAILABLE`, `ERR_CRAWL_STORE_UNAVAILABLE` |
