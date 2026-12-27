# @telorun/egress-policy

Which addresses a program may connect to, and connections that are refused at the moment they open when they lead anywhere else. It is what keeps a URL a stranger supplied from reaching a cloud metadata endpoint, the loopback interface or a private network, whatever name it hides behind. `telorun-egress-policy` (`packages/egress-policy/rust`) is its Rust twin.

This README is the normative spec, and `conformance/` holds the vectors both implementations meet. The package knows addresses, names and connections only: which environment variable or setting asks for a policy, and what a refusal is reported as, are the caller's.

```ts
import { DestinationList, egressDenialOf, guardedFetch, PUBLIC_DESTINATIONS } from "@telorun/egress-policy";

const publicFetch = guardedFetch(PUBLIC_DESTINATIONS);
const partnerFetch = guardedFetch(DestinationList.of(["public", "*.acme.internal", "10.20.0.0/16"]));

try {
  await publicFetch(url);
} catch (err) {
  const denial = egressDenialOf(err); // { host, address }, or undefined for any other failure
}
```

## Public addresses

`isPublicAddress(address)` holds for every address except:

| Family | Not public |
| --- | --- |
| IPv4 | `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`, and `168.63.129.16`, Azure's host endpoint |
| IPv6 | everything outside `2000::/3`; inside it `2001::/23`, `2001:db8::/32`, `3fff::/20` |

- An IPv6 address **carrying an IPv4 one** — in `::ffff:0:0/96` in any spelling, `64:ff9b::/96` or `2002::/16` — is judged by the address it carries, here and against a destination list.
- A zone id (`fe80::1%eth0`) is removed before judging.
- An address that cannot be read is not public, and no list admits it.

## Hosts

- **A host written as an address** is that address. `literalAddress(host)` reads it, brackets optional, in every form a resolver takes: `127.0.0.1`, `2130706433`, `0x7f.1`, `0177.0.0.1`.
- **`localhost` and every name beneath it** are `127.0.0.1` and `::1` with no resolver asked, the rule of `kernel/specs/localhost-names.md`; `localhostAddresses(host)` answers it, and its vectors are run here too.
- Any other host is a name, and what it resolves to is judged.

## Destination lists

`DestinationList.of(entries)` takes at least one entry. A host is admitted when an entry admits its name, or when **every** address it resolves to is admitted by some entry.

| Entry | Admits |
| --- | --- |
| `public` | every public address |
| `db.acme.internal` | that name on any port, whatever it resolves to, compared without case |
| `db.acme.internal:5432` | that name on that port |
| `*.acme.internal` | every name beneath it at any depth, never `acme.internal` itself |
| `10.0.0.5`, `::1` | a host whose address it is, written so or resolved |
| `10.0.0.5:8080`, `[::1]:8080` | the same on that port |
| `10.0.0.0/8`, `fd00::/8` | a host whose addresses are in the range |

A trailing dot on a host or an entry changes nothing. An entry in one of the blocks that carry IPv4 addresses is the IPv4 address or range it carries, so `::/0` admits no `::ffff:127.0.0.1`. A host that is itself called `public` is written with its port. Anything else — another port than 1 to 65535, a scheme, a path, a zone id, a bare `*`, a name whose last label is a number — is a `DestinationEntryError` naming the entry.

`PUBLIC_DESTINATIONS` is the list of `public` alone. `refusedAddress({ host, port }, addresses)` answers the first address that keeps the host from being connected to.

**A destination another host resolves**, one reached through a proxy, is judged as written by `judgeWritten({ host, port })`:

| Verdict | When |
| --- | --- |
| `admitted` | an entry admits the name, or the address it is written as |
| `refused`, with `address` | it is written as an address, or is a localhost name, that no entry admits |
| `unresolved` | any other name: nothing here says where it leads, and the caller decides |

## Guarded connections

Each opens a connection only once the destination is judged. The name is resolved **once**, every address it has is judged, and only those addresses are dialled, so a resolver that answers differently a moment later leads nowhere else. One refused address refuses the connection. A redirect opens a connection of its own, so each hop is judged with nothing to configure.

| | For |
| --- | --- |
| `guardedFetch(list, options?)` | requests. It is `fetch`, with a connection pool of its own; make one per list and keep it |
| `guardedConnector(list, options?)`, from `@telorun/egress-policy/connector` | an undici `Agent` or `Pool` you configure yourself: it is their `connect` |
| `connectGuarded({ host, port }, list, options?)` | a plain TCP socket |

The first two take the TLS settings undici's connector takes (`ca`, `cert`, `key`, `servername`, …) and a `timeout` over resolving, connecting and the handshake. TLS and the `Host` header are held to the name asked for, never to the address dialled. All three take `resolve`, a resolver used in place of the operating system's; `connectGuarded` also takes `signal` and `localAddress`.

Nothing is installed process-wide, so a request made with the global `fetch` is not judged. A list never changes: a caller whose policy can change picks the fetch for each call. A connection made through a proxy is a connection to the proxy, so the destination behind it is the caller's to judge, with `judgeWritten`.

**A refusal is an `EgressDeniedError`** carrying `host` and the refused `address`. `connectGuarded` rejects with it; under `fetch` it is in the cause chain, where `egressDenialOf(err)` finds it. A name that cannot be resolved keeps the resolver's own error.

All of it behaves alike on Node.js and Bun. Bun's own `fetch`, and the `undici` it answers an import of that package with, ignore a custom connector, so `guardedFetch` sends through undici's own code on both. **Under Bun, unbundled code that builds its own `Agent` imports it from `undici/index.js`**, or its connector is never called.

## The Rust crate

`telorun-egress-policy` judges and connects to nothing: `is_public_address`, `read_address`, `literal_address`, `localhost_addresses`, and a `DestinationList` whose `judge(host, port, addresses)` answers `Ok` or an `EgressDeniedError` and whose `judge_written` is `judgeWritten`. An HTTP client judges the addresses it resolved before it connects to them.
