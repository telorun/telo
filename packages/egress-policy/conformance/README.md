# Egress policy conformance vectors

`egress-policy.json` is the executable form of the package README. Every implementation
(`@telorun/egress-policy` in Node, `telorun-egress-policy` in Rust) loads it and must agree with each row.

- `addresses` — whether `address` is public. `range` names what the row is an edge of. A text that is
  no address is not public.
- `hosts` — the address `host` is written as, in the form a URL spells it, or `null` for a name.
- `destinations` — the list of `entries` judging `host:port`, which resolves to `addresses`: `refused` is the
  first address not admitted, or `null` when the host is admitted.
- `written` — the verdict of the list on `host:port` before any name is resolved.
- `refusedEntries` — texts that are no entry.

A resolver that can only answer addresses skips the one `destinations` row whose address is unreadable.
