# @telorun/fs

`fs` — local filesystem access for a running Telo app. Read, write, edit,
list, create, move, copy, and remove files and directories on the host the kernel runs on,
via Node `fs/promises`. Reads are buffered (small files); UTF-8 text by default,
with a base64 escape hatch for binary, a raw-bytes path for writing what another
resource produced, and a byte-stream path for saving an upload without holding
it in memory.

## Kinds

All are `Telo.Operation` — invoke them from a `Telo.Sequence` or wrap them as
`Ai.Tools` for an agent.

- **[`Fs.File`](docs/file.md)** — read a file. `{ path, encoding?, maxBytes? }` →
  `{ content, size, sha256 }`. `sha256` is the digest of the file's bytes;
  `maxBytes` refuses a larger file with `ERR_FILE_TOO_LARGE` before reading it.
- **[`Fs.FileWrite`](docs/file-write.md)** — write a file whole. `{ path, content,
  encoding?, createParents?, maxBytes? }` → `{ bytesWritten }`. `content` is text,
  bytes or a stream of bytes; a stream is staged beside the target and renamed
  over it, so no reader sees part of it. `maxBytes` refuses larger content with
  `ERR_FILE_TOO_LARGE` and leaves the file as it was.
- **`Fs.FileEdit`** — edit a file in place by exact string replacement.
  `{ path, oldString, newString, replaceAll? }` → `{ replacements }`. Fails when
  `oldString` is absent, or matches more than once without `replaceAll` — never
  a silent no-op. Byte-level, so comments and `!cel` tags survive.
- **[`Fs.DirectoryListing`](docs/directory-listing.md)** — list a directory.
  `{ path?, recursive?, exclude?, limit?, cursor? }`
  → `{ entries: [{ name, path, type, size }], nextCursor? }`, sorted by `path`
  (the whole path, by Unicode code point);
  each `path` is relative to `cwd` so it can be fed straight back as an input.
  `exclude` omits entries by base name at any depth (an excluded directory is
  neither listed nor descended) — a recursive listing of a real tree needs it to
  stay readable, e.g. `node_modules`, `.git`, `.telo`. `limit` returns one page
  and `nextCursor` — absent on the last — continues it as the next call's
  `cursor`.

  **Every emitted `path` is separated with `/`, on every host.** A path that
  reaches a manifest stops being a host path: an author compares it in CEL
  (`f.path == 'a/b.txt'`) and that manifest runs everywhere, so a Windows
  `a\b.txt` would make the same expression match on one platform and miss on
  another. This matches how the rest of Telo names paths a manifest can see —
  module refs, `include:` globs, `!include-text`. Inputs are the loose side and
  accept either separator.
- **`Fs.DirectoryCreation`** — create a directory. `{ path, createParents? }` →
  `{ created }`. With `createParents` it's idempotent (`created: false` when it
  already existed); without, an existing path or missing parent is an error.
- **`Fs.FileRemoval`** — remove a file, or a tree with `recursive`.
  `{ path, recursive? }` → `{ removed }`.
- **[`Fs.TreeSnapshot`](docs/tree-snapshot.md)** — content-hash files and
  directory trees. `{ paths?, exclude? }` →
  `{ files: [{ path, hash, size }], missing }`, `hash` the sha256 hex of the
  file's bytes. Each of `paths` is a file or a directory root; one at which
  nothing exists is listed in `missing` rather than failing the call. A content
  hash is a reliable change detector where `DirectoryListing`'s `size` is not
  (equal size ≠ equal content), so two snapshots diff to an exact change set.
  `exclude` skips entries by base name at any depth (e.g. `node_modules`,
  `.git`, `dist`).
- **`Fs.TreeSync`** — apply an **explicit** change set.
  `{ write?: [{ path, content, encoding? }], delete?: [path] }` →
  `{ written, deleted }`. Writes each file (creating parents), then removes each
  deleted path — but never implicitly deletes a file absent from the set, so one
  call serves both a full seed (all files, empty `delete`) and a partial delta
  (only what changed) without disturbing untouched files.

- **[`Fs.Move`](docs/move-and-copy.md)** — rename a file or directory in one
  `rename(2)`, creating the destination's missing parents.
  `{ path, destination }` → `{ moved, destination }`. Refuses an existing
  destination (`ERR_PATH_EXISTS`), a destination inside the source
  (`ERR_MOVE_INTO_ITSELF`), an absent source (`ERR_PATH_NOT_FOUND`) and a rename
  across filesystems (`ERR_MOVE_CROSS_DEVICE`), changing nothing.
- **[`Fs.Copy`](docs/move-and-copy.md)** — copy a file, or a directory with
  everything beneath it, all or nothing. `{ path, destination }` →
  `{ copied, destination, files }`. Built beside the destination and renamed into
  place, so a failure part-way leaves no destination. Refuses an existing
  destination (`ERR_PATH_EXISTS`), a destination inside the source
  (`ERR_COPY_INTO_ITSELF`), an absent source (`ERR_PATH_NOT_FOUND`) and a symbolic
  link or special file in the source (`ERR_COPY_UNSUPPORTED_ENTRY`).

`TreeSnapshot` + `TreeSync` compose into two-way tree sync: snapshot both sides,
diff the hashes, and push exactly the differing files as a `TreeSync` write/delete
set.

## `cwd`

Each resource carries an optional `cwd` — the base directory invoke `path`s
resolve against; omitted, the working directory. An absolute invoke `path` is
used as-is. `DirectoryListing`'s `path` is optional: omitting it and passing an
empty string both mean `cwd` itself — an empty string is a spelling of the
default, not an error. `TreeSnapshot` with no `paths` snapshots `cwd`. It is **not** a
security boundary: nothing confines paths to `cwd`. Real isolation comes from
where the kernel runs (the runner sandbox), not this field.

`cwd` is a `Telo.HostPath` declaring `entry: directory`, so it is absolute and
names a directory — a file there is refused (`HOST_PATH_ENTRY_MISMATCH` at check,
`ERR_HOST_PATH_ENTRY_MISMATCH` when the resource is created). A directory that ships with the
module is `cwd: !module-path ./fixtures`; a directory on the host comes from a
variable declared `x-telo-type: Telo.HostPath`, whose value — relative or not —
resolves against the working directory:

```yaml
variables:
  workspace:
    env: WORKSPACE_DIR
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: workspace
---
kind: Fs.File
metadata: { name: ReadFile }
cwd: !cel "variables.workspace"
```

A relative literal (`cwd: ./workspace`) is refused (`HOST_PATH_RELATIVE`), as is
one read from a variable declared a plain string (`HOST_PATH_UNTYPED_SOURCE`).

## Text vs. binary

Content is UTF-8 text by default. Pass `encoding: base64` to read or write
binary: `Fs.File` returns the bytes base64-encoded, and `Fs.FileWrite` decodes a
base64 `content` to bytes before writing.

`Fs.FileWrite` and `Fs.TreeSync` also accept **raw bytes** as `content` — what a
byte-producing resource hands over (`Ai.Image`, `Image.Blank`, `Image.Overlay`, a
decoder). They are written as they are, so `encoding` does not apply to them, and no
base64 round trip sits between producing bytes and saving them. The byte branch is
declared `x-telo-type: Telo.Bytes`: bytes arrive from a producing resource or from a
file embedded with `!include-bytes`. A string at `content` is always text, so
`encoding: base64` remains the way to spell binary out by hand.

```yaml
  - name: Save
    inputs:
      path: ./poster.png
      content: !cel "steps.Generate.result.images[0].data"
    invoke: !ref SaveImage
```

`Fs.FileWrite` alone also accepts a **stream of bytes** — a streamed request body,
a download — and writes it as it arrives, staged in a sibling file and renamed
over the target once it ends. What that changes about the file on disk is in
[docs/file-write.md](docs/file-write.md).

## Errors

Errors are surfaced, never swallowed. A missing file (`ENOENT`), a permission
failure (`EACCES`), and the like raise an actionable error naming the offending
path and code; an `Fs.FileEdit` with an absent or ambiguous `oldString` fails
rather than silently doing nothing. `Fs.File` raises the catchable code
`ERR_FILE_TOO_LARGE` for a file over the call's `maxBytes`, and `Fs.FileWrite`
raises it for content over its own. A path
`Fs.TreeSnapshot` was asked for and did not find is not an error — it is
reported in `missing`.

## What is logged

Writes log at `debug` with the path and byte count. **Removals log at `info`**,
because a deletion is the one operation that leaves nothing behind to inspect
afterwards: `Fs.FileRemoval` logs the path it removed, and `Fs.TreeSync` logs a
single record with the number of paths it deleted (each path individually at
`debug`, since a routine delta legitimately carries hundreds and one `info` each
would make it the loudest thing in the log).

That account matters most for `Fs.TreeSync`, whose delete is recursive and
`force: true` — a mistyped path takes a whole tree, and a path that never existed
reports success either way.

File **contents are never logged** — only where they went and how many bytes.

## Example

```yaml
imports:
  Fs: oci://ghcr.io/telorun/fs@0.1.0

variables:
  workspace: { env: WORKSPACE_DIR, type: string, x-telo-type: { name: Telo.HostPath, entry: directory }, default: workspace }
---
kind: Fs.File
metadata: { name: ReadFile }
cwd: !cel "variables.workspace"
---
kind: Fs.FileEdit
metadata: { name: EditFile }
cwd: !cel "variables.workspace"
# invoked from a Telo.Sequence (or wrapped as an Ai.Tools tool):
#   - name: Read
#     invoke: !ref ReadFile
#     inputs: { path: telo.yaml }                                    # → { content, size, sha256 }
#   - name: Edit
#     invoke: !ref EditFile
#     inputs: { path: telo.yaml, oldString: "version: 1", newString: "version: 2" }  # → { replacements }
```
