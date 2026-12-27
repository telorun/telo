# Outbound HTTP proxy

> Examples assume this module is imported under the alias `Http`.

`proxy` on an `Http.Client` sends every request made through that client by way
of an HTTP proxy — redirects, retries and streamed calls included. It belongs to
the client alone, so one application can hold a direct client beside several
proxied ones. `OpenAI.Client` and `Anthropic.Client` take the same field.

```yaml
kind: Http.Client
metadata: { name: outbound }
proxy:
  url: http://proxy.acme.internal:3128
  username: acme
  password: !cel "secrets.proxyPassword"
  noProxy: ["*.acme.internal", 10.0.0.0/8, "localhost:8080"]
```

| Field | Meaning |
| --- | --- |
| `url` | The proxy's `http` or `https` address. No user, password, path or query: `telo check` refuses them. |
| `username`, `password` | Basic authentication, the only scheme. `password` needs `username` and is redacted in logs. |
| `noProxy` | Hosts reached directly. |
| `tls` | TLS towards an `https` proxy, in the same shape as the client's [`tls`](tls.md). Refused beside an `http` address. |

No `proxy`, or `proxy: null`, is a direct connection. `HTTPS_PROXY`, `HTTP_PROXY`
and `NO_PROXY` are never read by themselves; bind them to variables:

```yaml
kind: Telo.Application
metadata: { name: Fetcher }
imports: { Http: oci://ghcr.io/telorun/http-client@<version> }
variables:
  proxyUrl: { env: HTTPS_PROXY, type: string }
  noProxy: { env: NO_PROXY, type: string, default: localhost }
---
kind: Http.Client
metadata: { name: outbound }
proxy:
  url: !cel "variables.proxyUrl"
  noProxy: !cel "variables.noProxy.split(',')"
```

An address is written in its usual form (`127.0.0.1`, not `127.1`) and a port is 1 to
65535; any other entry is `SCHEMA_VIOLATION`. A leading-dot `.acme.internal` or a bare `*`, common in `NO_PROXY`, is refused:
write `*.acme.internal`, or leave `proxy` out.

## Which requests go through it

- An `https` request is tunnelled with `CONNECT`. The client's `tls` applies to
  the server at the far end, and the proxy sees the host and port only: none of
  the client's `headers` or `credential` reaches it.
- An `http` request is forwarded. The proxy reads it whole, as any forward proxy
  does — its headers and credential included — so use `https` for anything
  carrying a secret.
- The proxy's own credentials are sent to the proxy and never to the server.

## `noProxy`

| Entry | Matches |
| --- | --- |
| `intra.acme.internal` | That host, on any port, compared without case. |
| `intra.acme.internal:8080` | That host on that port. |
| `*.acme.internal` | Every subdomain at any depth, not `acme.internal` itself. |
| `10.1.2.3`, `::1`, `[::1]:8080` | That address, an IPv6 one optionally bracketed with a port. |
| `10.0.0.0/8`, `fd00::/8` | An address in the range. |

An entry is compared with the host written in the URL — no name is resolved, so a
range matches only URLs that name an address — and is judged again on every
redirect. With an [`egress`](egress.md#behind-a-proxy) list, a host reached directly is
judged by the addresses it resolves to and a proxied one by its name.

## Failures

A proxy that cannot be reached or that refuses the request raises
`ERR_HTTP_PROXY_FAILED` on the `Http.Request`, with `data`:

| Member | Value |
| --- | --- |
| `url` | The URL being requested, any user and password redacted. |
| `proxy` | The proxy's `host:port`. |
| `reason` | `unreachable`, `tls` or `refused`. |
| `status` | The proxy's answer when it refused, else null. |
| `cause` | The portable network reason (`connection-refused`, `tls`, …), null when the proxy answered. |
| `resource` | The client's name. |
| `setting` | `proxy.username` for a 407, `proxy.noProxy` for a 403, `proxy.tls` for a TLS failure, else `proxy.url`. |

A request that is [safe to repeat](../README.md#which-requests-a-retry-repeats) is
retried under its `retry` when the proxy was not reached, or answered 429 or a 5xx;
any other request is not retried after a proxy failure. A 407, a 403 and every other refusal end the request on the
first attempt. A forwarded `http` response carries the server's status or the
proxy's indistinguishably, so there only a 407 is the proxy's; every other status
is the response, judged by `success` and `retryOn`. A request that outlasts its
`timeout` stays `ERR_NETWORK_TIMEOUT`.
