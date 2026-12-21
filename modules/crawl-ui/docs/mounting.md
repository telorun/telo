# Mounting

```yaml
kind: CrawlUi.Api
metadata: { name: crawlApi }
crawler: !ref crawler          # a Crawl.Crawler, or a Crawl.RemoteCrawler over the crawler application's store
---
kind: Http.Server
# … mounts: [{ path: /api/crawl, mount: !ref crawlApi, authentication: … }]
```

Declare the mount at the top level and mount it by `!ref`. The mount path is the
screens' `basePath`.

`crawler` takes any `Crawl.SiteRegistry`, so the screens run in an application
that only manages sites: a `Crawl.RemoteCrawler` with the crawler application's
`name`, over the same site store. Saving, previewing and proposing are judged
against what the crawler application's running builds offer, so until one has
run against the store those routes answer 503 with a message saying to start it.

## Who acts

A change is recorded as made by the request's principal (`{ kind: user, id:
<subject> }` for a person, `system` for a service), and by `{ kind: system, id:
ui }` for an anonymous caller. A mount entry's `authentication:` signs callers
in. A mount without one serves every caller anonymously, and on a server where
another mount declares `authentication:` it is refused (`MOUNT_IMPLICITLY_PUBLIC`);
write `authentication: { anonymous: allow }` for a page nobody signs in to — on a
trial only.

## Who may write

`crawl-ui` declares no permissions of its own. A mount entry's `authorization:`
decides: its policy is asked for every request, with the action written as the
mount wants it (`request.method + ' ' + request.path`, say), and a refusal is a
403 problem whose `detail` the screens show where the press was made. A caller
without write permission still sees the controls.

```yaml
kind: Authz.CelPolicy
metadata: { name: access }
rules:
  - when: !cel "principal != null && action.startsWith('GET ')"
  - when: !cel "principal != null && principal.subject == 'ada'"
---
kind: Http.Server
metadata: { name: server }
listen: { port: !cel "ports.http" }
mounts:
  - path: /api/crawl
    mount: !ref crawlApi
    authentication:
      verifiers: [{ verifier: !ref basic, from: { kind: Http.FromBasic } }]
    authorization:
      policy: !ref access
      inputs: { action: !cel "request.method + ' ' + request.path" }
```

## Languages

Every failure a route answers, and every failure message inside a run, is the
crawl's display message in the request's language (`Accept-Language`, matched
against the application's own `lang:` and the catalogs its `translations:`
lists), formatted with the failure's values. An application translates one with
a `Telo.TextTranslations` entry whose `text` is the message as the crawl writes
it.
