# @telorun/service-address

The one spelling of a service's address, so that an address a person wrote, one a file holds and one a service states about itself compare as text. A control plane's address and a hub's are spelled by this rule. `telorun-service-address` (`packages/service-address/rust`) is its Rust twin.

This README is the normative spec, and `conformance/` holds the vectors both implementations meet. The package reads addresses only: it opens no connection, and what a refusal is reported as is the caller's.

```ts
import { InvalidAddressError, normalizeAddress, sameAddress } from "@telorun/service-address";

normalizeAddress("HTTPS://Console.Acme.Example:443/team/"); // "https://console.acme.example/team"
sameAddress("https://acme.example", "https://acme.example/"); // true
normalizeAddress("http://acme.example"); // throws InvalidAddressError
```

## The rule

An address is `https://host[:port][/path]`, `http` only where the host is the machine itself (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`).

Text is parsed as the WHATWG URL Standard parses it, and its one spelling is the parsed origin followed by the parsed path without its trailing slash: the host is lowercase and in its ASCII form, a default port is dropped and dot segments are resolved. A path is compared exactly, its case included.

Text is refused when it:

- is not a URL;
- carries a user name or a password;
- has a scheme other than `https` or `http`;
- is `http` on a host that is not the machine itself;
- holds a `?` or a `#`, even with nothing after it;
- has a host ending in a dot;
- has a path holding an empty segment, or an encoded segment separator (`%2f`, `%5c`).

One trailing slash is dropped, not refused.

## The package

| Node.js | Rust | Answers |
| --- | --- | --- |
| `normalizeAddress(text)` | `normalize_address(text)` | the one spelling, else throws or returns `InvalidAddressError` |
| `sameAddress(left, right)` | `same_address(left, right)` | whether two texts spell one address; text that is no address equals nothing |
| `InvalidAddressError` | `InvalidAddressError` | code `address_invalid`; the message says why and quotes no part of the text, which may carry a credential |

The Node.js package has no dependencies and runs in a browser. The crate depends on the `url` crate alone and does no I/O.
