---
description: "v1.0 spec: localhost names — every Telo runtime answers localhost and every name beneath it with the loopback addresses itself, without asking a resolver"
---

# Telo Localhost Names (v1.0)

## 0. Status and scope

This is a **runtime conformance specification**: every Telo runtime resolves the names below one way, on every operating system. The vectors are `kernel/localhost-resolution-conformance/vectors.json`, and a runtime that answers one of them differently is wrong. The key words **MUST**, **MUST NOT**, **SHOULD** and **MAY** are to be interpreted as described in RFC 2119.

RFC 6761 §6.3 reserves `localhost.` and every name beneath it for the loopback interface and asks name resolution libraries to answer them without a query. Browsers do; operating system resolvers differ — one answers `app.localhost`, another answers only `localhost`, a third answers nothing. A Telo runtime answers these names itself, so an application reached at `http://app.localhost:7700` in a browser is reached at the same address by another application's HTTP client, database driver or WebSocket client.

## 1. The rule

A host name is a **localhost name** when, after removing one trailing `.` and comparing ASCII letters case-insensitively, it is `localhost` or it ends with `.localhost` with at least one character before that suffix.

A localhost name resolves to `127.0.0.1` and `::1`, in that order of preference. A runtime **MUST NOT** ask a resolver — the operating system's, DNS, or a hosts file — for a localhost name. A lookup asking for one address family answers that family's address alone; a lookup asking for IPv6 first answers `::1` first.

Every other name, an IP literal included, resolves as it would without this rule.

## 2. Where it applies

The rule applies to every name resolution a runtime makes for a connection, and to every resolution it makes on a controller's behalf:

- **The Node runtime** answers localhost names in the process's one lookup, installed when a kernel is constructed and before anything is loaded. Every connection made in the process through Node's resolver — its own fetches, and every controller's HTTP, `fetch`, TCP, TLS, database and WebSocket clients — resolves by the rule. A binding resolves by it too: a server listening on `localhost` listens on `127.0.0.1`.
- **The Rust runtime** answers localhost names for its registry pulls, mirror requests, `sources:` downloads and egress checks.
- A client library that resolves names for a runtime — Telo's HTTP transport and OCI client — answers them by the rule.

A controller that resolves names through a resolver of its own, outside the runtime's lookup, is outside the rule.

An egress policy judges the addresses a localhost name resolves to: under `TELO_EGRESS=public-only` a localhost name is refused as loopback, without a resolver call.

## 3. Conformance

A runtime conforms when it answers every row of `kernel/localhost-resolution-conformance/vectors.json` with the row's addresses, in order, or — for a row whose `addresses` is `null` — leaves the name to its resolver.
