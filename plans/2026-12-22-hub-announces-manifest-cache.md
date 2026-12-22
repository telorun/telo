---
status: draft
priority: medium
depends-on: []
packages: [apps/hub, packages/language-host, packages/ide-support, analyzer/nodejs, docs]
refinement: ready
---

# The hub announces where its manifests are published

## Problem

A browser editor needs two addresses of one deployment: the hub API (`hubUrl`, default `https://telo.sh`) and the hub's static manifest cache (`manifestCacheUrl`, default `https://manifests.telo.sh`), the public bucket a browser reads `oci://` imports from because it cannot speak the OCI protocol. The hub is the only party that writes that bucket and knows what is in it, yet every client is told its address separately.

- **A self-hosted hub needs two settings in every user's Studio.** A user who sets `hubUrl` to their own hub and forgets `manifestCacheUrl` gets version lists from their hub and manifests from the public bucket: imports of their private modules fail to resolve.
- **The pairing is hardcoded in a core package.** The analyzer carries `https://manifests.telo.sh` as a constant and uses it as the default of its manifest-cache source and URL helper. A caller that forgets to pass a base silently reads the public bucket.
- **The hub's write address cannot be handed to clients.** The hub writes through `MANIFEST_BUCKET_ENDPOINT`, often an internal address (`http://storage:9000` in the compose file). Nothing carries the addresses a browser should read.

## Constraints

None.

## Surface

**Added**

- `GET <hubUrl>/.well-known/telo-hub` on the hub: anonymous, `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=300`; answers a JSON document with one member, `manifestCaches` — an ordered array of absolute base URLs, each ending in `/`, possibly empty.
- Hub env var `MANIFEST_CACHES`, hub variable `manifestCaches`, hub chart value `manifestCaches` (top level, beside `seedRefs`): a JSON array of absolute `http(s)` URLs, default `[]`.
- `discover()` on the hub client in `@telorun/language-host`, returning `HubDiscovery` (the validated `manifestCaches`) or a refusal carrying its reason.

**Changed**

- `docker-compose.yml` and the hub e2e environment that exercises the route set `MANIFEST_CACHES` to a loopback address the browser can reach; the hub chart gains the `manifestCaches` value in `values.yaml` and `values.schema.json` (array of strings matching `^https?://`, as `seedRefs` is declared), rendered to `MANIFEST_CACHES` as `seedRefs` is; the public hub's deployment sets `["https://manifests.telo.sh"]`.
- The analyzer's `ManifestCacheSource` takes the ordered, non-empty list of bases as its required constructor argument, falls through to the next only when a cache answers 404 or 410, and its combined not-found error carries each cache's status as structured fields.
- The analyzer's `manifestCacheUrl` and `@telorun/ide-support`'s `moduleManifestCacheUrl` take the base as a required argument.

**Removed**

- The analyzer's exported constant `MANIFEST_CACHE_BASE_URL`, and the default base of `ManifestCacheSource` and `manifestCacheUrl`.

## Vocabulary

None.

## Impact

- **Performance:** None.
- **Complexity:** One route, one hub list setting and an ordered not-found fallthrough in the analyzer's manifest-cache source; this replaces a core-package constant.

## Solution

The platform half — Studio's resolver, its stored discovery document, the one manifest-cache reader, the refusals and the removed `manifestCacheUrl` setting — is `plans/2026-12-22-hub-announces-manifest-cache.md` in telorun/platform.

**The hub names its caches.** The hub serves one discovery document at `<hubUrl>/.well-known/telo-hub`, relative to the hub address like every other hub route: the OIDC pattern (discovery appended to the issuer) and Cargo's `config.json` at the index root converge on "one configured address, the rest learned from it". It differs on purpose from the control plane's `telo-deploy`, which uses the origin-root inserted form because only that one names an OAuth resource; a hub behind a path prefix (`https://acme.dev/hub`) needs no route outside its prefix. The document has one member, `manifestCaches`; it grows only by added members and clients ignore members they do not know. Its entries are the operator's `MANIFEST_CACHES`, a trailing `/` added when missing; the member is always present and `[]` means "none". `MANIFEST_BUCKET_ENDPOINT` stays the address the hub writes to. The setting is optional: a hub serving only the CLI or MCP has no browser-readable cache and must still boot. The variable is declared as an array of strings matching `^https?://`, the only hub-side check, so a malformed entry (`storage:9000`, `ftp://…`) stops the boot through the kernel's variable validation as `ERR_MANIFEST_VALIDATION_FAILED` naming `manifestCaches`. The route's `max-age=300` is the hub's declared freshness: `discover()` honors the HTTP cache, so an operator's edit reaches a user on the first page load after five minutes.

**An ordered list, because a private cache holds only what the hub tracks.** A self-hosted hub's cache has its own modules, not the public standard library; every starter's pinned `oci://ghcr.io/telorun/...` import would 404 there. The operator opts the public cache in by listing it after their own. Readers move to the next cache only on a 404 or 410 and never on a transport failure or 5xx, so an outage of the first cache is not silently masked; the default is the empty list, so a private hub's module paths never reach a public cache unless its operator says so (Go's `GOPROXY` list is the precedent). Pinned refs stay hash-verified, so a substituted source is safe.

**The hub client reads the document.** `discover()` lives in `@telorun/language-host` beside `listVersions` and `searchRefs`, the one reader of the hub's answers, so a later browser host gets it free. A malformed document (`manifestCaches` missing, not an array, or an entry that is not an absolute `http:` / `https:` URL) is refused whole, naming the entry.

**The analyzer stays free of configuration and of any deployment:** `ManifestCacheSource` takes the ordered list as a required argument, `MANIFEST_CACHE_BASE_URL` is gone, and so is the default of `manifestCacheUrl` and `moduleManifestCacheUrl`.

**Scope.** Only clients that read the bucket consume the document, which today is Studio alone: the CLI resolves origin-direct and never reads the bucket, and VS Code reads through the kernel's transports with pins verified and uses the hub only for version lists and ref search, so `telo.hubUrl` stays its one setting.

**Release order.** The hub route ships and deploys before the Studio that requires it; the public hub sets `MANIFEST_CACHES` to `["https://manifests.telo.sh"]`.

**Docs and bookkeeping.** The hub README documents the route, the env table row and the chart value, and states that each entry must be reachable from users' browsers, over https when Studio is served over https; `apps/hub/CLAUDE.md` and `analyzer/nodejs/CLAUDE.md` state the new rule; any hub guide naming the setting is updated. Fragments, each of kind `Added` (`Changed` and `Removed` are refused under `maxBump: minor`): `apps/hub`, `packages/language-host`, `analyzer` and `packages/ide-support`; the last two state that the base is now a required argument and the constant is removed; all run through `telo release add`.

## Decisions

- **A well-known document under the hub address, not a member on an existing route, a header, or the origin-root inserted form.** A member on `/refs` or `/modules` ties bootstrap to a route with another purpose and cache lifetime; a header needs CORS exposure that every proxy in front of the hub must keep; the inserted form puts one route outside the hub's own path space, costing every prefixed deployment an ingress rule.
- **`manifestCaches` on the wire and for the operator.** "Manifest cache" is the one word Telo already uses for this concept; the plural says it is a list. The env var, variable and chart value carry the same name because the list may name caches that are not this hub's own bucket.
- **An ordered list with not-found fallthrough, not one address.** One address leaves a self-hosted hub's Studio unable to resolve any public module the hub does not track; seeding every public module in use is the other cost, and the bucket is static, so a pull-through cache or registering on a miss (a write on a read path, needing a live hub) is not available.
- **The setting is optional, with only a declared-schema check on the hub and no address rule on the client.** A hub with no browser editor must boot; "announce nothing" is the empty list, one spelling. A client copy of the browser's mixed-content rule is stricter than the browser where it is wrong (a plain-http deployment), and skipping a failing entry would send a private hub's paths to a public cache the operator listed second.
- **No discriminator member in the document.** The path names the protocol and a validated `manifestCaches` rejects unrelated JSON.
- **The route's `max-age=300` stands and `discover()` honors the HTTP cache.** Freshness belongs to the owner of the data; revalidating on every page load needs ETags on the hub and a policy every future client copies, for a list that changes at deploys.
- **The analyzer takes the list as a required argument.** A deployment address in a core package becomes a silent default at every call site that forgets the base, which is how the stray defaults came about.
- **The CLI and VS Code do not consume it.** Neither reads the bucket; a fetch and a stored value there would have no reader.

## Verify

- `curl -i <hub>/.well-known/telo-hub` from another origin returns the exact document with `Access-Control-Allow-Origin: *` and `Cache-Control: public, max-age=300`; a hub e2e test pins it with `Assert.Equals` (exactly one member).
- Booting the hub with `MANIFEST_CACHES` unset serves `{"manifestCaches":[]}`; set to `["https://manifests.acme.dev"]` it serves `{"manifestCaches":["https://manifests.acme.dev/"]}`; set to `["storage:9000"]` or `["ftp://acme.dev"]` it refuses to boot with `ERR_MANIFEST_VALIDATION_FAILED` naming `manifestCaches`.
- The analyzer's not-found error carries each cache's status as structured fields; `new ManifestCacheSource([])` throws.
- `grep -r manifests.telo.sh` finds no hit in the analyzer or ide-support sources.
- Neither the CLI nor VS Code makes a request to `/.well-known/telo-hub`.
- The hub client's tests run under both of the package's environments (Node and jsdom).

## Examples

**Wire — a self-hosted hub that lists its own cache, then the public one.**

```
$ curl -i https://hub.acme.dev/.well-known/telo-hub
HTTP/1.1 200 OK
Access-Control-Allow-Origin: *
Cache-Control: public, max-age=300
Content-Type: application/json

{ "manifestCaches": ["https://manifests.acme.dev/", "https://manifests.telo.sh/"] }
```

A hub that serves only the CLI answers `{ "manifestCaches": [] }`. An older hub answers 404.

**Configuration — Before and After.**

Before, a self-hoster told every user two settings in Studio:

```
hubUrl:           https://hub.acme.dev
manifestCacheUrl: https://manifests.acme.dev
```

After, the operator sets the list once on the hub, and each user sets one setting:

```yaml
# docker-compose.yml, hub service
environment:
  MANIFEST_BUCKET_ENDPOINT: http://storage:9000
  MANIFEST_CACHES: '["https://manifests.acme.dev","https://manifests.telo.sh"]'
```

```yaml
# hub chart values
manifestCaches:
  - https://manifests.acme.dev
  - https://manifests.telo.sh
```

```
hubUrl: https://hub.acme.dev
```

**Programmatic surface — Before and After** (analyzer and `@telorun/ide-support`).

```
Before: new ManifestCacheSource()                       // reads manifests.telo.sh
        manifestCacheUrl(ref)                           // under manifests.telo.sh
        moduleManifestCacheUrl(ref, version)            // ide-support, under manifests.telo.sh
After:  new ManifestCacheSource(["https://manifests.acme.dev/", "https://manifests.telo.sh/"])
        manifestCacheUrl(ref, "https://manifests.acme.dev/")
        moduleManifestCacheUrl(ref, version, "https://manifests.acme.dev/")
        new ManifestCacheSource([])                     // throws: a manifest cache source needs at least one base
```

**Refused case.**

```
$ MANIFEST_CACHES='["storage:9000"]' <start the hub>
# the boot stops with ERR_MANIFEST_VALIDATION_FAILED, the kernel's aggregate variable
# error, naming the variable `manifestCaches` and its first entry (the exact wording
# is the kernel's, captured from this run into the hub e2e assertion)
```
