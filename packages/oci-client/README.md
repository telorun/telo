# @telorun/oci-client

The OCI registry client Telo's tools share: the registry challenge and token flow, Docker credentials, the `TELO_EGRESS` guard, manifests and tags, pushes, and blobs streamed against their digest. It depends on nothing. `telorun-oci-client` (`packages/oci-client/rust`) is its Rust twin, narrowed to the read half, with a blocking and an asynchronous driver.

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

A client asks one endpoint. Without one it is the registry itself, over HTTPS. `endpoint: { origin, prefix, namespace }` is a mirror: requests go to `<origin>/v2/<prefix>/<repository>/…` with `ns=<namespace>` on every one, further pages of tags included.

## Credentials

A `401` is answered from the credentials of the endpoint's **own** host, so a mirror is never sent the credentials of the registry it mirrors: with a token for a bearer challenge, directly for a basic one. The default is the Docker configuration — `credHelpers`, then `credsStore`, then `auths` in the `config.json` under `DOCKER_CONFIG` (default `~/.docker`) — and `credentials` replaces it.

## Seams

| Option | Default |
| --- | --- |
| `endpoint` | the registry itself |
| `credentials` | `dockerCredentials(() => process.env)` |
| `egress` | `egressGuard(() => process.env)`: with `TELO_EGRESS=public-only`, a host that is or resolves to a private, loopback, link-local or carrier-grade-NAT address is refused |
| `request` | global `fetch` |

Both environment readers ask their environment per call, so a host whose `process.env` is guarded hands over the real one.

## The Rust crate

`telorun-oci-client` is the read half: manifests (their layers, or the bytes as served with their media type), what a registry says of a manifest or a blob to a `HEAD`, tags, and blobs streamed against their digest. It pushes nothing.

**One client, two drivers.** What is asked, and what an answer means — the challenge, the token, the redirects, which scheme a hop may use, whose credentials are sent, the digests — is one state machine that does no I/O, and both drivers run one set of scenarios.

| | `OciClient` | `AsyncOciClient` |
| --- | --- | --- |
| Cargo feature | `blocking`, the default | `tokio` |
| Over | ureq | an `HttpClient` of `telorun-http-transport`, which brings TLS and the connections |
| Egress policy | `TELO_EGRESS`, checked before every request | the `HttpClient`'s, judged on the address connected to; `egress_policy()` is `TELO_EGRESS` as one |
| Credentials | asked in place | asked on a blocking thread |
| A request's deadlines | 30 s to connect, 10 min in all | 30 s to connect, 60 s idle, 10 min in all; `with_deadlines` replaces them |
| A blob | `OciBlob`, a `Read` | `AsyncOciBlob::chunk`, pieces of at most 64 KiB |
| Cancelling | none | dropping the call or the blob ends its connection |
| Bounds | a raw manifest 4 MiB, tags 100 000 | those, and every manifest 4 MiB, a token's answer 1 MiB |

A program that wants the asynchronous one alone takes it with `default-features = false`, which leaves out ureq and its crypto provider.

A blob of 1 GiB takes under 1 MiB of heap through either; a test holds both to it.

**Localhost names.** `localhost` and every name beneath it (`registry.localhost`) resolve to `127.0.0.1` and `::1` without a resolver call, as `kernel/specs/localhost-names.md` states: in the egress guard, in `OciClient`'s requests, and through `localhost_agent(config)` — a ureq agent resolving by `LocalhostResolver` — in any other blocking client a caller builds. `localhost_addresses(host)` is the rule itself; `AsyncOciClient` gets it from `telorun-http-transport`. The Node package needs none of its own: the Node runtime answers these names in the process's lookup.

The crate differs from Node in three stated ways: a loopback registry (`localhost`, `*.localhost`, `127.0.0.0/8` and `::1`, a trailing dot and case ignored) is spoken to over plain HTTP, the egress policy is checked at every redirect hop rather than the first, and a redirect may lead to plain HTTP only on a loopback host or from a mirror named over plain HTTP.
