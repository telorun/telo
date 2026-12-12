---
description: "v1.0 spec: registry and source mirrors — how a Telo runtime reads TELO_OCI_MIRRORS and TELO_SOURCE_MIRROR, which places a pull asks and in what order, and what a mirror may never decide"
---

# Telo Registry and Source Mirrors (v1.0)

## 0. Status and scope

This is a **runtime conformance specification**: every Telo runtime that fetches
over the network reads the two settings below one way. The vectors are
`kernel/registry-mirror-conformance/vectors.json`, and a runtime that answers one
of them differently is wrong. The key words **MUST**, **MUST NOT**, **SHOULD** and
**MAY** are to be interpreted as described in RFC 2119.

Two settings redirect what a runtime downloads to a place its operator controls:

| Setting | Redirects |
| --- | --- |
| `TELO_OCI_MIRRORS` | every read of an `oci://` module: manifests, blobs, tags and digests |
| `TELO_SOURCE_MIRROR` | every download a `sources:` block stages |

**A mirror is trusted with availability alone.** An import's pin, a layer's digest
and a source entry's pin decide what is run, exactly as without a mirror. A
module's identity is its `oci://` ref: a mirror MUST NOT appear in a canonical
source, a cache key or a lockable record, and appears in failure text only.

**Both are the process's.** A runtime MUST read them from the environment the
process was started with. A value an env file supplies, or an application's
binding of the same name, MUST NOT change them. An unset or empty value is no
mirror. Neither is hidden from a started application or a child process.

## 1. `TELO_OCI_MIRRORS`

```
list     = [ entry *( whitespace entry ) ]      ; space, tab, CR or LF, one or more
entry    = registry "=" mirror *( "," mirror ) [ ",direct" ]
registry = "*" / host [ ":" port ]
mirror   = [ "http://" / "https://" ] host [ ":" port ] [ "/" prefix ] [ "/" ]
```

- `host` is dot-separated labels of letters, digits, `-` and `_`, or a bracketed
  IPv6 address; `port` is 1 to 65535. Hosts compare, and are sent, in lower case.
- `prefix` is `/`-separated repository path components (lower-case letters,
  digits, `.`, `_`, `-`, starting and ending with a letter or digit). A single
  trailing `/` is dropped.
- Without a scheme a mirror is asked over HTTPS. The registry itself is asked over HTTPS, except
  a loopback registry (`kernel/specs/localhost-names.md`), which is asked over plain HTTP.
- An entry names at least one mirror, a registry is named once, and `direct` is
  last. A registry that must be exempt from `*` is its own mirror
  (`registry.example=registry.example`).

Anything else MUST be refused with `ERR_OCI_MIRRORS_INVALID`, when the runtime
loads an application and before anything is read. The refusal names the entry by
its position and MUST NOT quote the value, which may hold a password; an entry
holding `@` is refused as a credential.

## 2. The places a pull asks

The entry of a pull is the one naming the registry of the `oci://` ref exactly,
port included, else the one naming `*`. The places are that entry's mirrors in the
order written, then — with `direct` — the registry itself. A registry no entry
matches is asked itself.

- A pull asks one place at a time, and the **next place is asked after a `404` or
  a `410`, and after nothing else**: not after another status, not after a
  connection that failed, not after altered bytes. Each request walks the list by
  itself, so a manifest and its blobs may come from different places.
- **Without `direct` nothing but the mirrors is asked**, and a module none of them
  has does not exist.
- **Only reads go through mirrors.** A publish pushes to the registry its
  destination names, and reads what is already published there from that registry.

### 2.1 Requests

A mirror is asked for `<scheme>://<host>/v2/<prefix>/<repository>/…`, with
`ns=<registry>` (percent-encoded, in lower case) on **every** request, a further
page of tags included. A registry that understands `ns` uses it to tell apart the
registries it mirrors; one that does not ignores it, and the prefix serves the
same purpose. A further page of tags is asked of the mirror that answered the
first one, whatever host its `Link` header spells. The registry itself is asked
without `ns`.

A mirror's challenge is answered with the credentials of the **mirror's own
host**, and the credentials of the registry it mirrors MUST NOT be sent to it. A
mirror's redirect (blob storage, usually) and its token service are its own and
are followed; a redirect from an `https://` mirror MUST NOT lead to plain HTTP
off this machine. `TELO_EGRESS` applies to a mirror as to any registry.

## 3. Failures

A failure of a pull that went through mirrors names what was asked, in order, and
altered bytes are refused naming the mirror that served them. Which failure it is
— missing, refused, unreachable — is that of the last place asked.

## 4. `TELO_SOURCE_MIRROR`

An `http://` or `https://` base URL with a host, an optional port and an optional
path of letters, digits and `/ . _ ~ % -`; no credential, query or fragment.
Anything else MUST be refused with `ERR_SOURCE_MIRROR_INVALID`, when the runtime
loads an application and before anything is read, without quoting the value.

A `sources:` download of `<url>` becomes `GET <base>?url=<url>`, where `<url>` is
the resolved upstream URL with every byte of its UTF-8 text outside
`A-Z a-z 0-9 - . _ ~` percent-encoded. `<base>` is used as it is written.

- The upstream MUST NOT be asked: any answer that is not a success, and a mirror that
  cannot be reached, is the download's failure.
- A redirect MAY stay on the mirror's own scheme, host and port. Any other is
  refused.
- The entry's pin is checked as ever, and a refusal names the mirror.

## 5. Runtimes

| | Node | Rust |
| --- | --- | --- |
| `TELO_OCI_MIRRORS` | yes | yes |
| `TELO_SOURCE_MIRROR` | yes | yes |
| credentials for a mirror | Docker configuration | Docker configuration |
| credentials for a registry asked directly | Docker configuration | none (anonymous pulls) |

The Rust runtime lists no tags and reads no library nested in an artifact, so §2.1's
tags do not arise there.
