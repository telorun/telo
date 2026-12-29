# Blob FS

`blob-fs` — a blob store on a directory. `BlobFs.Store` implements
[`Blob.Store`](https://hub.telo.run/module/oci/ghcr.io/telorun/blob/), so `Blob.Put`, `Blob.Get`, `Blob.Head` and
`Blob.Delete` keep their content as plain files under one root — on local disk,
or on a volume several processes mount. The operations are re-exported, so an
application imports this module alone and writes `BlobFs.Put`, `BlobFs.Get`,
`BlobFs.Head` and `BlobFs.Delete`.

## Why use this

- **Nothing to run.** A directory is the whole dependency: no service, no
  credentials, and tests run on a clean checkout.
- **Shared by whoever mounts it.** Every process given the same `root` is one
  store; a blob one replica stores, another reads.
- **Whole objects only.** A put writes a file of its own, flushes it to disk and
  is committed by one rename. A reader sees the old blob or the new one, a failed
  or oversized upload leaves nothing behind, and concurrent puts to one key leave
  exactly one of them.
- **No lost updates between processes.** Of two conditional puts carrying one
  entity-tag, exactly one is stored, whichever processes run them. There is no
  lock file and nothing to clean up after a crash.
- **Any valid key.** The file name is derived from a hash of the key, so a key's
  length, depth and letter case never meet a limit of the filesystem.

Several **hosts** need an object store instead: a commit rests on the filesystem
letting only one of two renames take a name, which a network filesystem need not
keep across the machines mounting it. `S3.Bucket`, in the `aws/s3` connector,
implements the same contract.

## Kinds

| Name | What it is |
| --- | --- |
| [`BlobFs.Store`](docs/store.md) | A `Blob.Store` over a directory. One field: `root`. |

## Example

```yaml
kind: Telo.Application
metadata: { name: Attachments, version: 1.0.0 }
imports:
  BlobFs: oci://ghcr.io/telorun/blob-fs@<version>
variables:
  blobRoot:
    env: BLOB_ROOT
    type: string
    x-telo-type: { name: Telo.HostPath, entry: directory }
    default: data/blobs
---
kind: BlobFs.Store
metadata: { name: attachments }
root: !cel "variables.blobRoot"
---
kind: BlobFs.Put
metadata: { name: saveAttachment }
store: !ref attachments
---
kind: BlobFs.Get
metadata: { name: readAttachment }
store: !ref attachments
```

`saveAttachment` and `readAttachment` are then invoked like any other operation —
see [the blob operations](https://hub.telo.run/module/oci/ghcr.io/telorun/blob/).

## Reference

- [`BlobFs.Store`](docs/store.md) — the `root` field, the on-disk layout and file
  format, how a put is committed, blobs written by earlier releases, and what the
  store does not do.
