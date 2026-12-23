# Limiting where pages go

> Examples assume this module is imported as `Pw`.

```yaml
kind: Pw.Host
metadata: { name: browser }
engine: chromium
allowedOrigins: [https://shop.example.com, "https://*.cdn.example.com"]
blockedOrigins: [https://ads.cdn.example.com]
```

An origin is a scheme, a host and a port: `https://shop.example.com` covers port 443 and
nothing else. `*.` in front of the host covers every subdomain at any depth, not the domain
itself. A host is a name, an IPv4 address as four decimal numbers, or an IPv6 address in
brackets; a name is ASCII letters, digits, `-` and `_`, an international one written in
its `xn--` form (`https://xn--bcher-kva.example` for `bücher.example`); the port is at most 65535, and nothing follows it. With `allowedOrigins` nothing else is reached; `blockedOrigins` wins over it.

The rules hold for everything a page loads: documents, scripts, images, `fetch`,
WebSockets (as `http` or `https`), frames, and every address a redirect leads to.

- An operation that leads the page itself to a refused origin fails with
  `ERR_PLAYWRIGHT_ORIGIN_REFUSED`, whose `data.origin` names it.
- In `webkit`, a script that sends the page to another site does so only after the operation
  running it has answered. The page still goes nowhere, but no operation reports it.
- Anything else a page asks for there fails as if the network had, and the page goes on.
- `http` and `https` are the only schemes an operation may navigate to, with or without
  rules.

## The way out is the browser's alone

With rules set, every connection of the browser passes through a proxy the host runs on
the loopback address. Any program on the machine can reach that address, so the proxy
serves only the browser: each start makes a new credential, which nothing else is given
and no log holds.

Each session's browser gives that credential before its first page exists, with one request
the proxy answers itself; nothing leaves the machine for it.

## What they are not

- They judge names, not addresses. A name you allow that points into your own network is
  reached; keep the application's network narrow where that matters.
- `Pw.RunCode` runs outside the page and is not bound by them.
- With rules set, the browser connects directly, whatever proxy the machine is set up with.
