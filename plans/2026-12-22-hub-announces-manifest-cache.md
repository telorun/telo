---
status: draft
priority: medium
depends-on: []
packages: [apps/hub, apps/studio, packages/language-host, packages/ide-support, analyzer/nodejs, docs]
refinement: not-started
---

# The hub announces where its manifests are published

## Problem

A browser editor needs two addresses of one deployment: the hub API (`hubUrl`, default `https://telo.sh`) and the hub's static manifest cache (`manifestCacheUrl`, default `https://manifests.telo.sh`), the public bucket a browser reads `oci://` imports from because it cannot speak the OCI protocol. The hub is the only party that writes that bucket and knows what is in it, yet every client is told its address separately.

- **A self-hosted hub needs two settings in every user's Studio.** A user who sets `hubUrl` to their own hub and forgets `manifestCacheUrl` gets version lists from their hub and manifests from the public bucket: imports of their private modules fail to resolve, or resolve to another deployment's content under the same ref.
- **The pairing is hardcoded in a core package.** The analyzer carries `https://manifests.telo.sh` as a constant and uses it as the default of its manifest-cache source and URL helper. A caller that forgets to pass a base silently reads the public bucket.
- **Studio already has this bug.** The `manifestCacheUrl` setting is honored by the editor's manifest sources and the version-compatibility check, but the editor loader and the engine's remote reader each also build a manifest-cache source with the default as their fallback.
- **The hub's write address cannot be handed to clients.** The hub writes through `MANIFEST_BUCKET_ENDPOINT`, often an internal address (`http://storage:9000` in the compose file). Nothing carries the address a browser should read.

## Constraints

None.

## Surface

**Added**

- `GET /.well-known/telo-hub` on the hub: anonymous, `Access-Control-Allow-Origin: *`, `Cache-Control: public, max-age=300`; answers a JSON document with members `protocol` (always `telo-hub`) and `manifestCache` (the absolute base URL of the manifest cache, always ending in `/`).
- Hub env var `MANIFEST_BUCKET_PUBLIC_URL`, hub variable `bucketPublicUrl`, hub chart value `bucket.publicUrl`: the address a browser reads the manifest cache from; required.
- Hub boot refusal `ERR_MANIFEST_VALIDATION_FAILED` naming `bucketPublicUrl` when it is missing or is not `https://`, or `http://` on `localhost`, `*.localhost`, `127.0.0.0/8` or `[::1]`.
- Studio `localStorage` key `telo-studio:hub-discovery:v1:<hub address>`: the last discovery document a hub answered.
- Studio refusal on an `oci://` read when the hub has announced no manifest cache and none is stored: "the hub at `<hub>` has not said where its manifest cache is: <reason>".
- Hub client read in `@telorun/language-host`: the discovery document, validated and normalized, with the reason when it is refused.

**Changed**

- `docker-compose.yml` and every hub integration and e2e environment set `MANIFEST_BUCKET_PUBLIC_URL`.
- The analyzer's manifest-cache source and cache-URL helper take the base as a required argument.
- `@telorun/ide-support`'s per-version manifest-cache URL takes the base as a required argument.
- Studio's version-compatibility check reads "not known" instead of "incompatible" when no base is known.

**Removed**

- Studio setting `manifestCacheUrl` (the field leaves the Settings window; a stored value is dropped on load).
- The analyzer's exported constant `MANIFEST_CACHE_BASE_URL`, and the default base of its manifest-cache source and URL helper.

## Vocabulary

None.

## Impact

- **Performance:** None. One anonymous request per hub address per page load, off the init path, answered from a stored copy when the hub is slow.
- **Complexity:** One route, one hub setting and one Studio resolver, replacing a setting, a core-package constant and three stray defaults; the hub client gains one read.

## Solution

**The hub names its cache.** The hub serves one discovery document at `/.well-known/telo-hub`, beside no other discovery: it is the pattern the control plane already uses at `/.well-known/telo-deploy`, and the one Cargo (`config.json` with `dl` and `api`), OIDC and Matrix converge on for "one configured address, the rest learned from it". The document carries `protocol: telo-hub` and `manifestCache`; it grows only by added members and clients ignore members they do not know. Its value is the operator's `MANIFEST_BUCKET_PUBLIC_URL`, with a trailing `/` added when missing. The setting is separate from `MANIFEST_BUCKET_ENDPOINT`, which stays the address the hub writes to, and it is required: a hub that cannot say where its public cache is serves a cache no client can find, and the operator, not an editor user, is the one who can fix that, so the hub refuses to boot. The same address rule (https anywhere; http only on loopback and `localhost` names) is applied by the hub when it loads the variable and by the client when it reads the document.

**Studio asks the hub it is configured with.** The one setting is `hubUrl`. Once per page load per hub address, and again when `hubUrl` changes, Studio reads the discovery document (5 s bound, no credential) through the hub client in `@telorun/language-host` — the one reader of the hub's answers, so a later browser host gets it free. A successful answer is stored under the new `localStorage` key, shared by every workspace as the engine catalog is. While the read is in flight, `oci://` reads wait for it; when it fails or times out and a stored answer exists, the stored base is used, so manifest reads keep working through a hub outage, which is why the bucket is bound directly to its own domain. A hub that answers no document (an older hub) or one that fails the address rule, with nothing stored, leaves no base: every `oci://` read fails naming the hub and the reason, and the compatibility check says "not known".

**One resolver feeds every reader.** A single Studio module holds the resolved base; the editor's manifest sources, the editor loader, the engine's remote reader (which forgets its remembered misses when the base changes), the version-compatibility check and `canvas-image` all take it from there. The analyzer stays free of configuration and of any deployment: its manifest-cache source and the cache-URL helpers take the base as a required argument, `MANIFEST_CACHE_BASE_URL` is gone, and so is ide-support's default. Studio passes the resolved base in.

**Scope.** Only clients that read the bucket consume the document, which today is Studio alone: the CLI resolves origin-direct and never reads the bucket, and VS Code reads through the kernel's transports with pins verified and uses the hub only for version lists and ref search, so `telo.hubUrl` stays its one setting.

**Release order.** The hub route ships and deploys before the Studio that requires it; the public hub sets `MANIFEST_BUCKET_PUBLIC_URL` to `https://manifests.telo.sh`.

**Docs and bookkeeping.** The hub README documents the route, the env table row and the chart value; `docs/build/studio.md` drops the setting; `apps/hub/CLAUDE.md`, `apps/studio/CLAUDE.md` and `analyzer/nodejs/CLAUDE.md` state the new rule. Fragments: `apps/hub` and `apps/studio` and `packages/language-host` an `Added` each; `analyzer` and `packages/ide-support` an `Added` each stating that the base is now a required argument and the constant is removed, run through `telo release add`.

## Decisions

- **A well-known document, not a member on an existing route or a header.** A member on `/refs` or `/modules` ties bootstrap to a route with another purpose and cache lifetime; a header needs CORS exposure that every proxy in front of the hub must keep. `telo-deploy` already set the precedent.
- **`manifestCache` on the wire, `bucket.publicUrl` for the operator.** "Manifest cache" is the one word Telo already uses for this concept; "public URL" is what tells the read address apart from the write `endpoint` the operator already sets.
- **Required on the hub, refused at boot.** Announcing nothing makes clients fall back to a default belonging to another deployment; announcing `null` moves the error to editor users who cannot fix it; deriving it from the endpoint announces an internal address.
- **No override and no built-in default on the client.** Any second source lets the cache a client reads come from a different deployment than the hub it asks for versions, which is the bug being removed. An override is also a second setting every self-hoster's users would again be told to write.
- **Last-known-good beats a hardcoded pair.** A stored copy keeps reads independent of the hub's uptime without a core package carrying one deployment's address.
- **The analyzer takes the base as a required argument.** A deployment address in a core package becomes a silent default at every call site that forgets the base, which is how the stray defaults came about.
- **The CLI and VS Code do not consume it.** Neither reads the bucket; a fetch and a stored value there would have no reader.

Verify:

- `curl -i <hub>/.well-known/telo-hub` from another origin returns the exact document with `Access-Control-Allow-Origin: *` and `Cache-Control: public, max-age=300`; a hub e2e test pins it with `Assert.Equals`.
- Booting the hub with `MANIFEST_BUCKET_PUBLIC_URL` unset, or set to `http://storage:9000`, exits with `ERR_MANIFEST_VALIDATION_FAILED` naming `bucketPublicUrl`; set to `https://manifests.acme.dev`, the document answers `https://manifests.acme.dev/`.
- A Studio test against a mock hub announcing `http://cache.test/`: the editor's manifest sources, the editor loader, the engine's remote reader and the compatibility check all fetch under that base.
- The same test with the mock hub then made unreachable and the page reloaded: reads continue from the stored base; with nothing stored and a 404 discovery, an `oci://` import's error names the hub.
- `grep -r manifests.telo.sh` finds no hit in the analyzer, ide-support or Studio sources; the setting `manifestCacheUrl` is absent from Studio and a stored one is dropped on load.
- Neither the CLI nor VS Code makes a request to `/.well-known/telo-hub`.
- The hub client's tests run under both of the package's environments (Node and jsdom).

## Complete example after the change

A user of a self-hosted hub sets one Studio setting, `hubUrl` to `https://hub.acme.dev`. The hub is deployed with `bucket.publicUrl` set to `https://manifests.acme.dev`, and answers:

```json
{ "protocol": "telo-hub", "manifestCache": "https://manifests.acme.dev/" }
```

Every `oci://` import in the user's workspace then resolves under `https://manifests.acme.dev/`, with no second setting; if `hub.acme.dev` is down on the next page load, the stored copy of that document keeps the imports resolving.
