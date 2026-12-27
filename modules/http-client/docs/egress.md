# Where a client may connect

> Examples assume this module is imported under the alias `Http`.

A URL a user supplied can name anything the application can reach: a cloud
metadata endpoint (`169.254.169.254`), a service on `localhost`, a database on a
private network. A name that looks harmless can resolve to such an address, and a
harmless server can redirect to one. `egress` lists the only destinations a client
may connect to, and every connection is judged as it opens.

```yaml
kind: Http.Client
metadata: { name: reader }
egress: [public]
---
kind: Http.Request
metadata: { name: fetchPage }
client: !ref reader
throwOnHttpError: true
```

With no `egress` a client may connect anywhere. There is no application-wide
setting: a client that fetches users' URLs lists `public`, and one that calls a
private service of yours is another client.

## Entries

The list takes at least one entry, the grammar of `Egress.Destinations`:

| Entry | Admits |
| --- | --- |
| `public` | Every address on the public internet. |
| `api.acme.example`, `api.acme.example:8443` | That host, on any port or on that one, whatever it resolves to. |
| `*.acme.internal` | Every name beneath it at any depth, not `acme.internal` itself. |
| `10.0.0.5`, `::1`, `10.0.0.5:8080`, `[::1]:8080` | A host whose address it is, written so or resolved. |
| `10.0.0.0/8`, `fd00::/8` | A host whose addresses are in the range. |

A host is admitted when an entry names it, or when **every** address it resolves to
is admitted. An entry of another form is `SCHEMA_VIOLATION`.

- The name is resolved once and only the addresses judged are dialled, so a name
  that resolves differently a moment later leads nowhere else.
- An address is judged however it is written: `http://2130706433/` and
  `http://[::ffff:7f00:1]/` are `127.0.0.1`. `localhost` is `127.0.0.1` and `::1`.
- Every redirect is judged like the first request.
- `baseUrl` gets no pass: list its host. A literal `baseUrl` on `localhost` or a
  loopback, private or link-local address that no entry can admit is
  `HTTP_EGRESS_BASE_URL_REFUSED` at `telo check`. What a name resolves to is known
  only at the connection, so a list holding any address or range is not judged there.

## Behind a proxy

With a [`proxy`](proxy.md), the proxy's own address is never judged. A destination
in `noProxy` is reached directly and judged as above. Any other is judged by the
host its URL writes, since only the proxy resolves it:

| The URL's host | Verdict |
| --- | --- |
| a name an entry names | admitted |
| an address, or `localhost` | by the entries, as above |
| any other name | admitted only when the list holds `public` |

In the last case the proxy is what decides where the name leads: configure it to
refuse private addresses.

## A refusal

`ERR_HTTP_EGRESS_DENIED`, with `data` `{ url, host }`, and nothing is sent to the
destination. The address that was refused is not in the failure, which may reach
whoever supplied the URL, and neither is what the client's credential added to the
URL, such as an `Http.QueryKey`'s key: when the refused URL is one such a client was
redirected to, `url` is its origin alone. The address
is in a `warn` record of the client, as `network.peer.address`.

No `retry` repeats it, since the same call is refused again: not the request's or its
client's, not a step's, and not one around a sequence the refusal fails. A queue
consumer dead-letters the message on that delivery.
