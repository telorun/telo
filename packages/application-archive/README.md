# @telorun/application-archive

The Telo application archive: a deterministic gzipped tar of an application and the modules it needs — and, in the same container, the source archive of a workspace — packed and unpacked as streams under hard bounds. The npm package depends on nothing, imports no Node built-in and runs in a browser: gzip is the web `CompressionStream` / `DecompressionStream`, and SHA-256 is incremental and replaceable (a host with a native one plugs it in through `createHasher`). Filesystem code stays in each consumer, behind a sink.

This README is the specification. `conformance/` holds the vectors both the Node package and its Rust twin run.

## Identity

An archive is identified by the digest of its **content listing**, never of its compressed bytes, so one commit and one telo give one digest whatever zlib produced the gzip.

- The listing is UTF-8 text. The first line is `telo-archive-1` and a newline. Then one line per entry, sorted by the path's UTF-8 bytes: `<mode> <size> <sha256 hex> <path>` and a newline.
- `mode` is `644` or `755` (the owner execute bit), or `link`; for `link`, `size` and the hash are those of the target text.
- The index file is an ordinary entry, so it is covered.
- The digest is `sha256:<hex>` of the listing.

Media types: `application/vnd.telo.application-archive.v1.tar+gzip` for an application archive, `application/vnd.telo.source-archive.v1.tar+gzip` for a source archive and `application/vnd.telo.closure.v1.tar+gzip` for a closure tree.

## Two profiles

| | Application (default) | Source | Tree (`links: true`) |
| --- | --- | --- | --- |
| Holds | `telo-archive.json`, then `app/…` | `telo-source.json`, then `src/…` | any relative paths |
| Entries | regular files | regular files | regular files and links |
| Compressed / unpacked / entries | 100 MiB / 512 MiB / 20 000 | 100 MiB / 512 MiB / 20 000 | 2 GiB / 4 GiB / 200 000 |
| Link text | — | — | 8 MiB |

A caller passes `bounds` to replace any of the four numbers. The distinct directories the entries lie in (after NFC and case folding) are held to the entry bound as well, and the link text — the bytes of every link's path and target — to its own, so what a reader holds is fixed whatever the paths' depth and the links' targets. The index is at most 1 MiB.

## Layout of an application archive

- `telo-archive.json` is the first tar entry. Every other entry follows in path order, and lies below `app/`.
- `app/…` is anchored at the entry's directory, each local module at its path relative to it, the whole pushed down by as many anonymous `_` directories as the deepest `..` of a relative import needs. Relative imports resolve unchanged and no builder directory name leaks.
- An author's symlink is stored as the content it resolves to when that stays inside its module, else refused; that is the builder's job, the archive holds regular files only.

`telo-archive.json`, format 1, serialized one way (member order below, modules sorted by path, two-space indent, a final newline; a reader refuses any other serialization of the same content):

```json
{
  "format": 1,
  "builtBy": "0.150.0",
  "application": { "name": "Hello", "version": "1.0.0" },
  "entry": "app/telo.yaml",
  "modules": [{ "path": "app/telo.yaml", "name": "Hello", "kind": "application" }]
}
```

`application.version` is omitted when absent. The index holds no timestamp, host, absolute path or git fact. `entry` must be a listed `application` module, and every module must be a file of the archive. A string holding half of a surrogate pair, escaped, is refused wherever in the document it stands, a byte order mark before the document too.

## Layout of a source archive

A source archive is a workspace as it is edited — sources, `package.json`, the lockfile, `telo-workspace.yaml` — which `telo deploy build` builds (deploy contract generation 2). An application archive is what is built, portable, and its digest is what ships; a source archive is what is built from.

- `telo-source.json` is the first tar entry. Every other entry follows in path order, and lies below `src/`, the workspace's root.
- No path has a segment `node_modules`, `.telo` or `.git` (refused `path-excluded`). Leaving out every sensitive env file is the packer's caller's: which files are sensitive is the workspace marker's `env.files`, which this package does not read.
- Regular files only.

`telo-source.json`, format 1, serialized one way (two-space indent, a final newline; a reader refuses any other serialization):

```json
{
  "format": 1,
  "entry": "src/apps/hello/telo.yaml"
}
```

`entry` is the application's manifest, a file of the archive below `src/`. The index holds nothing else — no packer version, timestamp or host — so one workspace and one entry give one digest whoever packs them.

**The two indexed kinds refuse each other**: an application archive reader whose first entry is `telo-source.json`, and a source archive reader whose first entry is `telo-archive.json`, refuse as `archive-kind-mismatch`.

## Paths

The builder and every reader refuse: an empty path, an absolute path, an empty, `.` or `..` segment, a backslash, a control character (C0, DEL, C1) or NUL, text that is not well-formed Unicode or not NFC, a path over 1024 UTF-8 bytes, a segment over 255, a duplicate, two paths equal after NFC and case folding (`toUpperCase().toLowerCase()`, then NFC), and a file path that is also a directory of another.

A link target is relative text: not empty, not absolute, no backslash or control character, no empty or `.` segment, at most 1024 bytes. Every link is confined: its target, resolved from the link's directory, never climbs above the tree, and never walks through another link (so no consumer that follows links can leave the tree).

## Tar framing

ustar, written deterministically: mode `644` / `755` (links `644`), uid and gid 0, mtime 0, empty user and group names. A path ustar cannot hold (the `name` / `prefix` split of at most 100 + 155 bytes) travels in a pax header carrying `path` only; a link target over 100 bytes in `linkpath`. The archive ends with two zero blocks and nothing after them, no blocking pad.

## The reader

`unpackArchive` is written once and is hostile-safe:

- It counts compressed bytes as they arrive, file content as each header declares it, entries, distinct directories and the links' text, and stops at the bound with `archive_too_large`. A gzip bomb is a stream that never gets past the bound.
- It refuses every tar type but regular files (and links with `links: true`), every pax key but `path` (and `linkpath` with links), every header that is not well-formed ustar, an entry out of path order, a nonzero pad, a link with content, an index that is missing, not first or not canonical, trailing data after the end marker, and gzip that is not gzip, is cut short, reaches back before its first byte or carries bytes after its member.
- Text is read byte for byte: a path led by a byte order mark keeps it.
- A source that fails (a network error) is reported as it failed, never as a malformed archive.
- It hands every entry to the sink as it arrives, **before the whole is known good**. A sink therefore writes only below a fresh directory, with exclusive create and without following links, and makes the directory visible in `commit()`, which runs only after the digest matched and every link was confined. `abort(error)` discards it.
- Memory holds the entries' and directories' paths, the links' text, the index and one chunk, whatever the sizes.

Errors are `ArchiveError`, carrying `code` — `archive_malformed`, `archive_digest_mismatch` or `archive_too_large` — and `reason`, a stable kebab-case word for the rule broken (the vectors pin both).

`unpackSource` is the same reader held to the source layout, answering `{ digest, index, entries, unpackedBytes, compressedBytes }` with the source index.

## The builder

`packArchive` takes the entries' metadata up front (path, size, executable bit, or a link) with a function opening each file's bytes, validates everything the reader would, and returns the gzip stream and a promise of `{ digest, entries, unpackedBytes, compressedBytes }`, settled when the stream has been read to its end. A file whose bytes are not its declared size stops the build. It rejects an input it cannot hold before writing a byte.

`packSource({ index, files })` builds a source archive by the same rules, refusing a path outside `src/`, one in an excluded directory, a link and an `entry` that is not one of its files.

## Use

```ts
import { packArchive, unpackArchive } from "@telorun/application-archive";

const { stream, result } = packArchive({ index, files });
await upload(stream);
const { digest } = await result;

await unpackArchive({ source: download(), sink, expectedDigest: digest });

const source = packSource({ index: { format: 1, entry: "src/apps/hello/telo.yaml" }, files });
```

On Node, `createHasher` takes a `node:crypto` hash for speed; every vector passes with both.

## Rust

The crate `telorun-application-archive` is the twin: the same rules, bounds, codes and reasons, held to the same `conformance/vectors.json`. Its two halves do no I/O, so an asynchronous caller awaits between any two steps:

- `ArchiveReader::next_event(&mut input)` takes compressed bytes and answers `File`, `Data`, `FileEnd`, `Link` or `NeedInput`; `finish()` answers the index and the counts once the digest is the expected one. Nothing it handed over may be kept before that.
- `ArchiveBuilder::step(&mut out)` makes one entry and names the file whose bytes it wants next; `write(chunk, &mut out)` takes them; the caller drains `out` whenever it likes.
- `unpack_archive` and `pack_archive` drive them over `std::io` and an `ArchiveSink`, with the commit and abort rules above.
- `ArchiveReader::new_source` and `unpack_source` read a source archive; the result's `source` holds its index. The crate builds no source archive.

- `Gzip` and `Gunzip` are the gzip halves, public for any format carried as one gzip member: `Gzip::write`, `flush` (everything written so far comes out) and `finish`; `Gunzip::read` answers a range of its one window, read with `inflated`, and `finished` once the member's trailer was verified. Each holds one 32 KiB window.

The hasher is a type parameter (`Sha256Hasher`; `Sha2Sha256` by default). The reader keeps a 16-byte hash per file and directory in place of its path, the links' text (at most 8 MiB), the index (at most 1 MiB) and one 32 KiB window; a test holds a 256 MiB file to under 1 MiB of heap, a closure of 200 000 entries to under 12 MiB, one whose every entry has a directory of its own to under 16 MiB, and one of 200 000 links holding all the text admitted to under 24 MiB.
