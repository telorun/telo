# Limiting where pages go

> Examples assume this module is imported as `Pw`.

```yaml
kind: Pw.Host
metadata: { name: browser }
engine: chromium
allowedOrigins: [https://shop.example.com, "https://*.cdn.example.com"]
blockedOrigins: [https://ads.cdn.example.com]
egress: [public]
```

`allowedOrigins` and `blockedOrigins` judge the address a page writes; `egress` judges the
one the browser is connected to. Each may be set alone; set together, the origin is judged
first and both must admit.

## Origins

An origin is a scheme, a host and a port: `https://shop.example.com` covers port 443 and
nothing else. `*.` in front of the host covers every subdomain at any depth, not the domain
itself. A host is a name, an IPv4 address as four decimal numbers, or an IPv6 address in
brackets; a name is ASCII letters, digits, `-` and `_`, an international one written in
its `xn--` form (`https://xn--bcher-kva.example` for `bücher.example`); the port is at most 65535, and nothing follows it. With `allowedOrigins` nothing else is reached; `blockedOrigins` wins over it.

The rules hold for everything a page loads: documents, scripts, images, `fetch`,
WebSockets (as `http` or `https`), frames, and every address a redirect leads to.

- An operation that leads the page itself to a refused origin fails with
  `ERR_PLAYWRIGHT_ORIGIN_REFUSED`, whose `data.origin` names it.
- Anything else a page asks for there fails as if the network had, and the page goes on.
- `http` and `https` are the only schemes an operation may navigate to, with or without
  rules.

## Addresses

A name says nothing about where it leads: one a stranger registered can point at
`169.254.169.254`, at `localhost` or into your private network, and an origin you allow can
too. `egress` lists the only destinations the browser may connect to. Omitted, any is.

```yaml
kind: Pw.Host
metadata: { name: browser }
engine: chromium
egress: [public, "*.acme.internal"]
```

The entries are those of `Egress.Destinations`, with the meaning they have on
`Http.Client`:

| Entry | Admits |
|---|---|
| `public` | every address on the public internet |
| `shop.acme.example`, `shop.acme.example:8443` | that host, on any port or on that one, whatever it resolves to |
| `*.acme.internal` | every name beneath it at any depth, not `acme.internal` itself |
| `10.0.0.5`, `::1`, `10.0.0.5:8080`, `[::1]:8080` | a host whose address it is, written so or resolved |
| `10.0.0.0/8`, `fd00::/8` | a host whose addresses are in the range |

- Every connection is judged as it opens: the page's, a frame's, a script's, an image's, a
  WebSocket's and a redirect's. The name is resolved once, **every** address it has must be
  admitted, and only those are dialled, so a name that resolves differently a moment later
  leads nowhere else.
- An operation that leads the page itself to a refused destination fails with
  `ERR_PLAYWRIGHT_EGRESS_DENIED`, whose `data` is `{ url, host }`. No `retry:` repeats it.
- Anything else a page asks for there fails as if the network had, and the page goes on.
- The address that was refused is in no failure, which may reach whoever chose the page. It
  is in a `warn` record of the host, as `network.peer.address`. A short list also refuses,
  and records, what the browser asks its vendor for by itself.
- **An application that also fetches through an `Http.Client` sets `egress` there too.** A
  host's list binds its browser alone.

## The way out is the browser's alone

With `allowedOrigins`, `blockedOrigins` or `egress` set, every connection of the browser passes through a proxy the host runs on
the loopback address. Any program on the machine can reach that address, so the proxy
serves only the browser: each start makes a new credential, which nothing else is given
and no log holds.

Each session's browser gives that credential before its first page exists, with one request
the proxy answers itself; nothing leaves the machine for it.

WebRTC, which would reach its peers beside the proxy, is kept from doing so in Chromium and
turned off in Firefox.

## What they do not bind

- **`Pw.RunCode`** runs your own code in the application's process: what the script itself
  connects to is judged by nothing.
- **The browser's download** ([browsers.md](browsers.md)), which happens before there is a
  page.

With any of the three set, the browser connects directly, whatever proxy the machine is set
up with.
