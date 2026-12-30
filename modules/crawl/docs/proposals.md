# Proposing a site

`Crawl.ProposeSite` sets a site up from its own pages: it samples the site, asks a **proposer** for a candidate definition, verifies the candidate on real pages, feeds what keeps it from passing back to the proposer, and saves a passing candidate as a **draft** revision for an operator to review and activate. A proposal never activates a site.

```yaml
- name: propose
  invoke: { kind: Crawl.ProposeSite, crawler: !ref crawler }
  inputs:
    actor: { kind: system, id: onboarding }
    proposer: openai
    samples: 4
    maxExcerptLength: 15000
    repairs: 4
    site:
      name: magazine
      seeds: { urls: ["https://magazine.acme.example/"] }
      scope: { hosts: [magazine.acme.example] }
      maxPages: 500
      schedule: { every: 24h }
      links: { filter: noise, inputs: { instructions: Skip tag and author pages. }, maxFilterCalls: 100 }
    instructions: Articles only.
    handlers: [article]
```

It answers `{ name, revision, review, verification }`: the site, the draft revision saved, the site's `review` (`[draft]` at least) and the `Crawl.PreviewSample`s the saved definition was verified on.

## What the caller fixes and what is proposed

Where a site is read through [request bodies](saved-sites.md#request-bodies), the caller writes them at `seeds.requests` and the crawler sets `savedRequestBodies: true`; a proposed `links` then sends a body only to those addresses. A model can still write a write operation, such as a GraphQL mutation, to one of them, so give such a site a read-only credential.

The caller's `site`, a `Crawl.ProposalSite`, holds what an operator decides: `name`, `seeds`, `scope.hosts`, `maxPages`, `politeness`, `schedule`, `credential`, `client`, `render`, `links.filter`, `links.inputs`, `links.maxFilterCalls` and `review`. A proposal answers only the rest — `pageTypes`, `links.selector`, `links.follow`, `scope.include` / `scope.exclude` and `maxDepth` — and whatever else a proposer answers is dropped, so the draft's `name`, `schedule` and `scope.hosts` are always the caller's.

| Input | | |
| --- | --- | --- |
| `actor` | required | Who asks; the draft is saved under this actor. |
| `proposer` | required | A key of the crawler's `proposers`. |
| `site` | required | What the caller fixes, as above. |
| `instructions` | required | What the page types should capture, handed to the proposer. |
| `handlers` | required | The handler keys a proposed page type may name, at least one. |
| `samples` | `5` | Pages the proposer is first shown, 1 to 20. Later calls also show pages the verifications reached, at most 20 in all. |
| `maxExcerptLength` | `20000` | The most code points of `excerpt` per sampled page. |
| `repairs` | `4` | How many times a failing candidate's problems are fed back, 0 to 10. |

`telo check` refuses a literal `proposer`, handler, `credential`, `client`, `render.renderer` or `links.filter` naming no key of a crawler declared in the same manifest (`VALUE_UNKNOWN`). At the call the input is judged against every live catalog: a refusal is `ERR_CRAWL_SITE_INVALID`, its issues at `/site/…`, `/proposer` or `/handlers/<i>`.

## The loop

1. **Sample** — the caller's site is previewed with no page types (a URL its `render` matches is rendered, here and in verification): `samples` pages from its seeds, the first link of every page before the second of any, each with its excerpt (see [Previewing a site](preview.md)).
2. **Propose** — the proposer is called through the crawler's `proposers` slot with `site` (the caller's), `instructions`, `handlers` (each allowed key with the JSON Schema of the `record` it takes, a `Crawl.HandlerRecords`), `samples` and `previous` — null at first, then `{ site, issues }`, the last candidate and why it failed. It answers `{ site, issues }`; its own `issues` are fed back beside the verification's. `previous.site` is always plain JSON, URLs and durations as text, and may not fit `Crawl.SiteDefinition`: `issues` says where.
3. **Verify** — the candidate is previewed from the first samples, so a page its links no longer reach counts as not found: those pages and the ones they keep, the first link of every page before the second of any, up to twice the larger of the first samples and `samples` pages (at most 20). One seed still reaches a list, its articles and their attachments.
4. **Pass or repair** — a candidate passes only when:
   - the definition prepares (each finding is an issue at its pointer), and no verified page has an `error`;
   - every seed is in the candidate's scope (`CRAWL_SEED_OUT_OF_SCOPE` at `/seeds/urls/<i>`, `/seeds/requests/<i>/url` or `/seeds/sitemaps/<i>`);
   - every handler a page type names is one of `handlers` (`CRAWL_PROPOSAL_HANDLER_MISSING` at `/pageTypes/<i>/handler`), and at least one page type names one (`CRAWL_PROPOSAL_HANDLER_MISSING` at `/pageTypes`);
   - each page type naming one matched a verified page (`CRAWL_PAGE_TYPE_UNMATCHED` at `/pageTypes/<i>`);
   - the proposer had been shown every kind of page reached (`CRAWL_PAGE_TYPE_UNSEEN`, below).

   Otherwise the issues go back to the proposer as `previous`, up to `repairs` times.
5. **Save** — a passing candidate is saved as the site's next revision under `actor`, never active, and only while the site's latest revision is still the one it was when the proposal started: a site created or saved meanwhile is `ERR_CRAWL_REVISION_CONFLICT`, a site deleted meanwhile `ERR_CRAWL_SITE_NOT_FOUND`, a site this application declares `ERR_CRAWL_SITE_READ_ONLY`, and nothing is saved.

### Pages the proposer is shown

An API states ids, not links, so the first samples of one hold only its seeds; the proposer sees an article only after its answer has turned an id into an address. Each call keeps the pages of the call before, each as last read (a page that later answers 500 keeps what was read of it), and adds, from what the last verification reached: one page of every page type and of every media type no page type matched that it holds none of, and one failing page of each where it holds no failing one. At most 20 pages are shown.

A verification that reached a page of one of the candidate's page types, or a page other than HTML that none matched, while the proposer had been shown no page of that kind, gives `CRAWL_PAGE_TYPE_UNSEEN` (at `/pageTypes/<i>` or `/pageTypes`), naming one such address:

```
the links reach application/pdf pages no page type matches, such as https://records.acme.example/api/attachments/3, and you had not seen one. It is among the samples now: add a page type for it if the instructions ask for it
```

A page shown before counts under whatever page type now matches it, and HTML pages no page type matches never count. A candidate with no other problem is kept: it is saved when the repairs end without a better one.

### An API that answers bare ids

An API that lists ids does not say what address an id has. Say it in `instructions` ("an article is at /api/articles/<id>"); a wrong guess comes back as that page's error and costs a repair.

### When nothing passes

When no candidate passes, nothing is saved and the call fails with `ERR_CRAWL_PROPOSAL_UNVERIFIED`, `data: { name, repairs, issues, verification }` — the last candidate's issues and verified pages — its message naming the first issue:

```
ERR_CRAWL_PROPOSAL_UNVERIFIED  No proposal for site 'news' passed verification after 4 repairs: /pageTypes/0 CRAWL_PAGE_TYPE_UNMATCHED, page type 'article' matched none of 4 pages. Check that the site holds such pages, or raise samples or repairs.
```

A proposer's own failure is the proposal's failure, under the proposer's code and message, unless an earlier candidate had no problem but `CRAWL_PAGE_TYPE_UNSEEN`: that one is then saved.

## Writing a proposer

A proposer is any operation whose contract fits the `proposers` slot — a model-backed kind, or a `Telo.Sequence`:

```yaml
proposers:
  rules:
    kind: Telo.Sequence
    inputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [site, instructions, handlers, samples, previous]
        properties:
          site: { $ref: "telo:Crawl/SiteDefinition" }
          instructions: { type: string }
          handlers: { $ref: "telo:Crawl/HandlerRecords" }
          samples: { type: array, items: { $ref: "telo:Crawl/PreviewSample" } }
          previous:
            anyOf:
              - type: object
                required: [site, issues]
                properties:
                  site: { type: object, additionalProperties: true }
                  issues: { type: array, items: { $ref: "telo:Crawl/Issue" } }
              - { type: "null" }
    outputType:
      kind: Telo.JsonSchema
      schema:
        type: object
        required: [site, issues]
        properties:
          site: { $ref: "telo:Crawl/SiteDefinition" }
          issues: { type: array, items: { $ref: "telo:Crawl/Issue" } }
    steps: []
    outputs:
      site:
        name: !cel "inputs.site.name"
        seeds: !cel "inputs.site.seeds"
        pageTypes:
          - name: article
            match: { urls: ["/20[0-9][0-9]/"] }
            extract: { kind: Html.Extraction, fields: { title: { selector: h1, type: text } } }
            handler: article
      issues: []
```

Declare the output's `site` as `Crawl.SiteDefinition` when the proposer writes the definition itself, as above: `telo check` then judges its literals. Declare it an open object (`{ type: object, additionalProperties: true }`) when something else wrote it — a model, a service — so what does not fit comes back as a finding instead of failing the call.

A proposer answers one candidate and calls no `crawl` operation; verification and repair are the loop's, so every proposer gets them. It runs while a request's lease is held, so nothing in it may park (`Durable.Sleep` there is `ZONE_REQUIREMENT_UNSATISFIED`). **No credential value reaches it**: a site names its credential by key, and samples hold excerpts, never headers.

## Requests run on workers

A proposal takes minutes with a model, so an application that does not crawl, or a request that must not wait, queues it:

- **`Crawl.StartProposal`** takes what `Crawl.ProposeSite` takes and answers `{ proposal }`, an id `prp_` followed by 22 base-62 characters, after judging the input as `ProposeSite` does (nothing is stored on a refusal). **One proposal per site runs at a time**: while one is pending or running, asking again with equal input answers its id, and other input is `ERR_CRAWL_PROPOSAL_IN_PROGRESS` (`data: { name, proposal }`).
- **`Crawl.GetProposal`** (`{ proposal }`) answers `{ proposal, name, state, actor, createdAt, startedAt, finishedAt, revision, review, verification, failure }`: once completed, the draft `revision`, the site's `review` as it is now and the pages it was verified on; once failed, `failure` (`{ code, displayMessage, data }`). An unknown proposal is `ERR_CRAWL_PROPOSAL_NOT_FOUND`.
- **`Crawl.ListProposals`** (`{ name?, cursor?, limit? }`) lists proposals newest first as `Crawl.ProposalRequest` — every site's, or one site's — answering `{ proposals, total, next? }`, `total` counting every proposal the listing covers, without `review` or `verification`.

Each takes any `Crawl.SiteRegistry`. A `Crawl.Worker` of the crawler claims pending previews and proposals at every pass, at most two of each kind at once per replica, under a lease of 30 s it renews every 10 s and a fencing token. A proposal's draft and its completion are written in one transaction under that token, so a replica that lost the claim saves nothing: **a worker stopped or killed mid-request leaves its claim to lapse, and another worker then runs the request again from the start and completes it once**. A finished request is kept 30 days and then purged by the workers.
