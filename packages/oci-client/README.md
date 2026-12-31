# @telorun/oci-client

The OCI registry client Telo's tools share: the registry challenge and token flow, Docker credentials, the `TELO_EGRESS` guard, manifests and tags, pushes, and blobs streamed against their digest. Its one dependency is `@telorun/egress-policy`, which judges the connections the guard refuses. `telorun-oci-client` (`packages/oci-client/rust`) is its Rust twin, narrowed to the read half, with a blocking and an asynchronous driver.

It knows one registry API and no Telo vocabulary beyond the `TELO_EGRESS` policy: which layer holds a module's manifest, what a pin covers and which places a pull asks are the caller's.

## Reading

```ts
import { OciClient } from "@telorun/oci-client";

const client = new OciClient("registry.example", "acme/tool");
const { manifest, digest } = await client.pullManifestDigested("1.0.0");
const { stream, size } = await client.openBlob(manifest.layers[0].digest);
```

- `openBlob` streams a blob and **fails instead of ending** when its bytes are not the digest's. Nothing is buffered, so a reader holds bytes before they are verified and acts on them only once the stream has ended. A stream that is not read to its end is cancelled by its holder. `pullBlob` is the same blob whole.
- A manifest asked by digest is held to it. Both refusals are an `OciDigestMismatchError`, carrying what was expected and received.
- `pullManifestBytes` answers a manifest or an index exactly as served, with its media type, for whoever copies it elsewhere: parsed and written again it would have another digest.
- `listTags` follows pagination, each further page asked of the endpoint whatever host its `Link` header spells, so an authorization never leaves the host it was obtained for; `findTags` is the same with `null` for a repository that does not exist. `headManifest` answers a reference's digest, or `null`.
- A reply that is not 2xx is an error `registryReplyOf` reads (`status`, and what was being `read`). A registry nothing could reach is an `OciUnreachableError`.

`pushBlob`, `pushEmptyConfig` and `pushManifest` write.

## Endpoints

A client asks one endpoint. Without one it is the registry itself: over plain HTTP when it names this machine, over HTTPS otherwise. A **loopback registry** is `localhost`, any name under `.localhost`, an address of `127.0.0.0/8` and `[::1]`, with an optional port, in any letter case and with an optional trailing dot (the rule of `kernel/specs/localhost-names.md`); its `http://<host>[:<port>]` is the endpoint of every request, the token service it names included. No setting makes another registry plain HTTP, and `oci://10.0.0.1:5000/…` is asked over HTTPS. A module's identity stays its `oci://` ref as written, so no scheme appears in a pin or a cache key. `endpoint: { origin, prefix, namespace }` is a mirror, which keeps the scheme its origin names: requests go to `<origin>/v2/<prefix>/<repository>/…` with `ns=<namespace>` on every one, further pages of tags included.

**Redirects** are followed by the client, one hop at a time, each without the authorization sent before it. A hop may lead to HTTPS, or to plain HTTP on a loopback host or from a mirror its operator named over plain HTTP; any other plain HTTP hop is refused, and more than ten hops fail the request. Each hop is a request of its own, so an egress policy judges it as it connects; under `TELO_EGRESS=public-only` a loopback registry is refused, as any private address is.

`vectors.json` holds the scheme and redirect rows the Node package (`tests/endpoint-vectors.test.ts`) and the Rust crate (`oci_endpoint.rs`) both answer.

## In-memory registry

`@telorun/oci-client/in-memory-registry` exports `startInMemoryRegistry({ bearer?, tokenStatus?, denyStatus? })`, an OCI distribution registry holding its content in memory on `127.0.0.1` at a port of its choosing, reached as any loopback registry is. It answers `host` (`127.0.0.1:<port>`, what an `oci://` ref names), `requests` (each request's method and path, query included, in order) and `close()` (later connections are refused); `bearer: true` challenges every `/v2/` request for a token answered at `/token`; with it, `tokenStatus` is what the token service answers instead of a token. `denyStatus` (`401` or `403`) answers every `/v2/` request with that status, after the token under `bearer`. Tests of anything that reads or writes a registry use it rather than a fake of their own. `tests/registry-contract.ts` is its contract: it runs against this registry and, as `pnpm --filter @telorun/oci-client test:integration`, against CNCF distribution (`registry:2`) started in a container.

## Credentials

A `401` is answered from the credentials of the endpoint's **own** host, so a mirror is never sent the credentials of the registry it mirrors: with a token for a bearer challenge, directly for a basic one. The default is the Docker configuration — `credHelpers`, then `credsStore`, then `auths` in the `config.json` under `DOCKER_CONFIG` (default `~/.docker`) — and `credentials` replaces it. A token service answering `429` or `5xx` is what the request failed with — its status is the reported reply, so the failure reads as temporary; any other refusal of its leaves the registry's `401`.

## Seams

| Option | Default |
| --- | --- |
| `endpoint` | the registry itself |
| `credentials` | `dockerCredentials(() => process.env)` |
| `request` | `fetchRequest(egressFetch(() => process.env))` |

Both environment readers ask their environment per call, so a host whose `process.env` is guarded hands over the real one.

`egressFetch(env)` is a `fetch` following `TELO_EGRESS`. With `public-only` every connection — to the registry, its token service, each redirect hop — is judged on the address it opens to, and one that is not public (`packages/egress-policy/README.md`) is refused before it opens, whatever its name resolved to earlier. Such a connection is direct: `HTTP_PROXY` and `HTTPS_PROXY` are not used, since a proxy would connect to an address nothing here has judged. With anything else it is the global `fetch`. The refusal is an `EgressDeniedError` naming the variable, never an `OciUnreachableError`.

`request` replaces it, its egress policy included: a client that asks an address its user chose sends with a `request` of its own, and `fetchRequest(guardedFetch(list))` holds one to another list of destinations. `fetchRequest(fetch)` turns any `fetch` into a `request`.

## The Rust crate

`telorun-oci-client` is the read half: manifests (their layers, or the bytes as served with their media type), what a registry says of a manifest or a blob to a `HEAD`, tags, and blobs streamed against their digest. It pushes nothing.

**One client, two drivers.** What is asked, and what an answer means — the challenge, the token, the redirects, which scheme a hop may use, whose credentials are sent, the digests — is one state machine that does no I/O, and both drivers run one set of scenarios.

| | `OciClient` | `AsyncOciClient` |
| --- | --- | --- |
| Cargo feature | `blocking`, the default | `tokio` |
| Over | ureq | an `HttpClient` of `telorun-http-transport`, which brings TLS and the connections |
| Egress policy | `TELO_EGRESS`, judged on the address connected to | the `HttpClient`'s, judged on the address connected to; `egress_policy()` is `TELO_EGRESS` as one |
| Credentials | asked in place | asked on a blocking thread |
| A request's deadlines | 30 s to connect, 10 min in all | 30 s to connect, 60 s idle, 10 min in all; `with_deadlines` replaces them |
| A blob | `OciBlob`, a `Read` | `AsyncOciBlob::chunk`, pieces of at most 64 KiB |
| Cancelling | none | dropping the call or the blob ends its connection |
| Bounds | a raw manifest 4 MiB, tags 100 000 | those, and every manifest 4 MiB, a token's answer 1 MiB |

A program that wants the asynchronous one alone takes it with `default-features = false`, which leaves out ureq and its crypto provider.

A blob of 1 GiB takes under 1 MiB of heap through either; a test holds both to it.

**Localhost names.** `localhost` and every name beneath it (`registry.localhost`) resolve to `127.0.0.1` and `::1` without a resolver call, as `kernel/specs/localhost-names.md` states: in `OciClient`'s requests and through `localhost_agent(config)` — a ureq agent resolving by `LocalhostResolver` — in any other blocking client a caller builds. `localhost_addresses(host)`, from `telorun-egress-policy`, is the rule itself; `AsyncOciClient` gets it from `telorun-http-transport`. The Node package needs none of its own: the Node runtime answers these names in the process's lookup.

**Egress.** Both judge the address of every connection, each redirect hop's included. `EgressAgent::new(config)` is what `OciClient` sends with, for any other blocking client: a ureq agent whose requests follow `TELO_EGRESS` as `egressFetch` does, its refusal read off the error by `EgressRefusal::of`. Which addresses are public is `telorun-egress-policy`'s to say.
