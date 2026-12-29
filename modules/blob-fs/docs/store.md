# `BlobFs.Store`

> Examples assume this module is imported under the alias `BlobFs`. The `blob` operations are re-exported, so they are written `BlobFs.Put` and so on, with no import of `blob`.

A `Blob.Store` that keeps its blobs as files under a root directory. The layout and the protocol below are the contract between the processes sharing a root, precise enough for a writer in another language.

```yaml
kind: BlobFs.Store
metadata: { name: attachments }
root: !cel "variables.blobRoot"
```

| Field | Type | Required | Purpose |
| --- | --- | --- | --- |
| `root` | `Telo.HostPath` (`entry: directory`) | yes | The directory blobs are kept under. Evaluated once, when the store is created. |

`root` is an absolute path on the host. It comes from a variable declared `x-telo-type: Telo.HostPath`, whose value — relative or not — resolves against the working directory; a relative literal is refused (`HOST_PATH_RELATIVE`). It names a directory: a `!module-path` naming a file, or a variable declared `entry: file`, is refused by `telo check` (`HOST_PATH_ENTRY_MISMATCH`), and an existing file reached any other way when the store is created (`ERR_HOST_PATH_ENTRY_MISMATCH`). The directory is created by the first put; a store whose root does not exist yet reads as empty.

Every process given the same `root` shares one store. Give the directory to this store alone: files it did not write there are not blobs, and it refuses to read one as a blob.

**Every process on one root runs one generation of this module.** Upgrade all of them together: a process of a release from before [versions](#blobs-from-before-versions) does not see blobs written since, and fails every put on a root this release has written.

## Layout

```
<root>/
  <h[0..2]>/<h[2..4]>/<h[4..64]>.<version>              a version: the blob's header and content
  <h[0..2]>/<h[2..4]>/<h[4..64]>.<version>.abandoned    empty: a sweep has ruled this version out
  <h[0..2]>/<h[2..4]>/<h[4..64]>.head/                  the blob's head
    states/<state>/                                     one directory per state
    states/<state>/committed                            empty: this state is known to have been current
    states/<state>/next/<state>                         empty, and named for the state that replaced this one
    states/<state>/<random>/<state>                     a claim to replace this state
    <random>/<state>/committed                          a claim to be the blob's first state
  <h[0..2]>/<h[2..4]>/<h[4..64]>                        a blob from before versions
  .trash/<random>/                                      dead directories being emptied
  .tmp                                                  an empty plain file
```

`h` is the SHA-256 of the key's UTF-8 bytes, written as 64 lower-case hex characters: the first two characters name a directory, the next two a directory inside it, and the remaining sixty start the name of everything the blob owns — its **base path**, written `<base>` below. The key `docs/a.txt` hashes to `6b7bef38…`, so its base path is `<root>/6b/7b/ef38…`.

A key therefore never becomes a path. `a` and `a/b` are two unrelated names, `Report` and `report` stay apart even on a filesystem that ignores case, and a 512-character key needs a name no longer than any other.

`<version>` and `<random>` are 32 lower-case hex characters (128 random bits), new each time. **A blob's entity-tag is its version in double quotes**, so storing identical content again gives a new one.

**A blob is a chain of states**, each what the blob was from one commit to the next. `<state>` is `<what>.<random>`, a name never used twice, and `<what>` is one of:

- a `<version>`;
- `v1-<32 hex>`, the file at the base path: [a blob from before versions](#blobs-from-before-versions);
- `none`: there is no blob.

A directory that is missing `states` is no head yet, whatever else is in it. Names of any other form are ignored.

## File format

A blob file is a header line followed by the content:

```
{"v":1,"key":"docs/a.txt","contentType":"text/plain"}
<content bytes>
```

- The header is one line of UTF-8 JSON, ending in a single newline byte (`0x0A`). It is at most 4,096 bytes, newline included.
- Its members are, in this order: `v`, the format version, the number `1`; `key`, the blob's key; `contentType`, its media type. It has no others.
- The content starts at the byte after the newline and runs to the end of the file, unmodified.
- **A blob's size is the file's length minus the header's length.** It is not written in the header.

The key is in the header so that a file can be told from the blob of another key: reading a file whose `key` is not the one asked for fails with an error naming both, rather than returning another blob's content. A file with no newline in its first 4,096 bytes, a header that is not JSON, or a `v` other than `1` fails the same way. At a base path, a plain put replaces the first two: see [blobs from before versions](#blobs-from-before-versions).

## The rule everything follows

**Nothing that is the blob, or can still become it, is moved or removed by name, except by a delete.** A process can stand still between any two calls, and on Windows inside a rename or a removal, after it has opened a name and before it acts on what it opened. So content is written where it is read and never moves, a name that was given up is never used again, and a state leaves whole.

**A claim is moved or removed only by its writer, or with the state or head it lies in.** On Windows a writer may have it open inside its rename; while it lies there, what holds it cannot be moved, and out of there it could still become the blob.

**The commit is one rename onto a name that only one directory can take.** A writer makes a directory of its own, the **claim**, with one entry in it, and renames it to `next` in the state it replaces. A filesystem refuses to rename a directory onto one that holds something, so of any number of claims on one state exactly one becomes `next`. Comparing the current state and replacing it are therefore one step: there is no lock to take, and none to leave behind. No clock decides which blob is current; the 24 hours only decide when [leftovers](#what-is-swept) go.

## How the current state is found

1. List `<base>.head/states`. When it is missing, the blob has no head.
2. For each state: when `next` is missing **and then** `committed` is there, that state is current. In this order: a state still there after the look was not retired at the look.
3. When there is none, take a state that has a `next` and follow the names. The one with no `next`, whose directory is there when looked for afterwards, is current: its writer has not created `committed` yet, or never will.
4. When a directory on the way is missing or empty, try another state to start from, then list again. Only when one listing stays the same for about four seconds is the blob damaged, and the call fails.

## How a put is committed

1. **Prepare the root.** Create `<root>/.trash/`. If `<root>/.tmp` is not a plain file, rename the directory there into `.trash/`, remove it, and create the empty file, failing if something is there already — in which case look again.
2. **Write.** Create `<base>.<version>` under a fresh version, failing if it exists. Write the header and then the content to it, chunk by chunk as the source delivers it, and flush it to stable storage. A conditional put whose tag is not the blob's is refused before this.
3. **Find** the current state, `<T>`. A conditional put is `preconditionFailed` unless the `<what>` of `<T>` is its tag without the quotes. The tag is compared, never used in a path, and `none` equals no tag.
4. **Claim**, under fresh names on every attempt.
   - **Replacing `<T>`:** create the directory `states/<new>`, then the directory `states/<T>/<random>` and in it the empty file `<new>`, where `<new>` is `<version>.<random>`.
   - **With no head:** create `<base>.head` if it is missing, then in it `<random>/<new>/committed`. The first state travels whole inside its claim.

   A parent that is missing means going back to step 3.
5. **Check** that `<base>.<version>.abandoned` is missing, **and then** that `<base>.<version>` is there. Otherwise a [sweep](#what-is-swept) has taken this put for dead: it fails, and nothing is stored.
6. **Commit.** Rename the claim to `states/<T>/next`, or to `<base>.head/states`.
7. **Settle.** None of this decides anything any more, so what fails is logged and left behind.
   - Create `committed` in the new state.
   - Retire every state that can be.
   - Remove the content of `<T>`, unless the new state names the same version.

**A state is retired** once it holds `next` and the state named there is `committed` or gone. It is renamed into `.trash/`, never emptied in place, and then emptied there with `next` last; a whole head is emptied with `states` last. So a rename that had found the directory before it was moved still meets a `next` that holds something, or finds its claim gone.

**After losing** to another commit, a put removes its claim and its unused state directory and goes back to step 3. A plain put then replaces what the other one left. A conditional put is refused there, unless the current state still names its version, as it does after a sweep: then it tries again. A put that ends `preconditionFailed` removes its content last.

So a reader opens the previous version or the new one, never a part of either, and a reader that already has the previous one open finishes reading it. A process stopped between any two steps has either committed or not, and the next put needs nothing cleaned up first.

The source is `Blob.Put`'s to release, never the store's. When it fails, the content file is removed and the head is never touched: the previous blob is byte for byte what it was, and the failure is raised as it arrived. That is also how a put over its size limit ends — the limit is `Blob.Put`'s, which fails the source on the chunk that crosses it; the store itself measures nothing.

### When the rename fails

`ENOTEMPTY`, `EEXIST` and `ENOENT` normally mean that another commit came first, but **no code alone ever means it**. For these and any other error, look in this order and stop at the first match:

| # | What is found | Meaning |
| --- | --- | --- |
| 1 | `next` (or `states`) names the new state, or that state holds `committed` | It took place. |
| 2 | `next` (or `states`) names another state | Lost. |
| 3 | The claim is still at its own name | It did not happen, since only its writer moves a claim: try again when the code is one of those below, otherwise fail with it. |
| 4 | `<T>` is gone, and the new state's directory is still there without `committed` | Lost. `<T>` is retired only once the state after it is `committed` or gone, so that was another. |
| 5 | `<T>` and the new state's directory are both gone | Lost: a failed rename changed nothing. After `EIO`, which says nothing of the kind, or a code only a network filesystem answers (`ESTALE`, `ETIMEDOUT`), the put fails saying that its outcome is not known. |

Anything the table does not name also fails as an outcome that is not known, and the content of such a put is left to the sweep.

Some systems refuse a call for a moment only: **Windows** with `EPERM`, `EACCES` or `EBUSY` while another process has the entry, or something beneath it, open; **macOS** with `EINVAL` under contention. A commit refused so is tried again for about four seconds, and so is every other call: one that needs an entry which is gone by then has met `ENOENT`, and a look-up that is refused found a name that is neither there nor gone. Any other error, a full disk or a missing permission, is raised at once.

### What this asks of the filesystem

| The protocol needs | Linux | macOS (APFS) | Windows (NTFS, ReFS) |
| --- | --- | --- | --- |
| Renaming a directory onto one that holds something fails | documented (POSIX) | documented | documented: any existing directory is refused |
| Of two such renames to one free name, one wins | documented (POSIX: `rename` is atomic) | inferred from POSIX | inferred: a name is one directory entry, and an existing directory is refused |
| A rename that failed changed nothing | documented (POSIX, except `EIO`) | documented by POSIX only | not stated; the look at the claim settles it |
| Creating a directory, or a file exclusively, succeeds for one caller | documented | documented | documented for files |
| A directory with something open beneath it cannot be renamed | not needed | not needed | needed, documented: a delete cannot move a head while a writer has its claim open |
| Every local process sees changes of names in their order | assumed | assumed | assumed |

No hard links are needed, so a FAT or exFAT volume works too.

## How a blob is deleted

1. While there is a file at the base path and the blob is still that file — it has no head, or its current state names `v1-…` — commit a state `none`, as a put commits its own. Then remove that file.
2. Rename `<base>.head` into `.trash/`. When there is none, or another delete took it first, the delete is done.
3. Remove the content the current state of the moved head names, then empty the directory.

The two directories above the base path are left in place. A put that fails leaves them too, empty when no other blob lies there. Claims of other writers go with the head, and those writers find the state again. On Windows a delete waits for a claim that a writer has open, for up to about four seconds, and then fails.

The order of step 1 is part of the contract. A deleter that dies once the file is gone leaves a state that says so, so a conditional put paused since before the delete is refused.

A delete that overlaps a sweep or a commit can leave the content file unreachable on disk until a later put [sweeps](#what-is-swept) that first-level directory once the file has not been modified for 24 hours.

## How a blob is read

1. [Find the current state](#how-the-current-state-is-found). `none` is an absent blob.
2. Open the content it names: `<base>.<version>`, or the file at the base path for `v1-…`. If that file is gone, find the state again and start over. If it is the same state, one that names `v1-…` is an absent blob, and any other is a damaged one: the read fails.
3. With no head, open the file at the base path instead. If that is gone too, look for `states` once more, and answer `absent` only when it is still missing.

`Blob.Head` and `Blob.Get` read the header and the length and close the file again; neither leaves a file open. **The file is opened when the content is first read**, and that first read opens the version the call answered the `etag` of: it fails, naming the key, when that version was replaced or deleted. From then on the file stays open until the content has been read to its end or released, so a blob replaced or deleted meanwhile is still read whole.

## Blobs from before versions

Releases before this layout kept a blob as one file at its base path, in the same [file format](#file-format). Such a blob is read in place, and nothing has to be converted.

- **Its entity-tag is `"v1-<32 hex>"`**: the first 32 lower-case hex digits of the SHA-256 of its header line, newline included, followed by its content length in decimal ASCII. No content is read, and every copy or mount of the root answers the same tag. It identifies the content because no process rewrites such a file any more.
- **A plain put creates the first state over it** and then removes the file.
- **A conditional put gives it a state first**: it commits `v1-<32 hex>.<random>` as the first state, finds it as the current one, checks that the file is still there, and then replaces that state as any other. The file is removed as the content of the state replaced.
- **A current state of that form with no file at the base path is an absent blob.** A writer that stood still while a delete ran may make one; it cannot bring the blob back.
- **A file at the base path with no header line, or one that is not JSON, is no blob.** A read of it fails, and so does a conditional put. A plain put treats the key as holding nothing: it creates the first state, logs the file at `warn`, and leaves it to be [swept](#what-is-swept).

`<root>/.tmp` was the directory those releases staged their writes in. It is a plain file now, so one still running fails its puts instead of storing blobs this layout does not look at.

## What is swept

A process killed in the middle of a put leaves files nothing names. After its first successful put, and then at most once an hour for each directory, a store removes:

- everything in `.trash/`, at any age: it is dead;
- from the first-level directory of the blob just written (`<root>/<h[0..2]>/`, one of 256), what has not been modified for 24 hours: content files that are not the blob, and a file at a base path once the blob's current state is no longer that file;
- there too, an `.abandoned` file whose content is gone, at any age.

So leftovers disappear as blobs are written, and no put walks the whole root.

The current state is found first, for every blob that has content files. The version it names is the blob and is passed over, however old. Every other version is judged by its age, whether it lies there alone or not. When the state cannot be found, that is logged and nothing of the blob is removed.

For the content files of one blob that are old enough and not current, in this order:

1. Create `<base>.<version>.abandoned` for each.
2. Find the current state again. A version it names is the blob: leave its content alone.
3. **Renew** the blob: commit a new state with the same `<what>` over the current one. With no head, commit `v1-…` when the file at the base path is a blob, and `none` only when there is no file there. When there is a file that cannot be read as a blob, stop: log it, remove nothing of this key, and leave it to a plain put, a delete or a repair. When another commit comes first, go back to 2.
4. For each version, remove its unused state directories with the call that refuses a directory with something in it (`rmdir`), then its content, **and then** its `.abandoned` file. Leave every claim in `<base>.head` where it is: `states` is there by now, so none can be placed.

The order is part of the contract, and it is what takes a paused writer its chance. A put claims a state and then looks for the mark. When it saw none, it had claimed its state before the mark was made; the sweep found the current state after making the mark, so that is the state claimed or a later one, and the renewal ends it. Any later attempt sees the mark, or sees the content gone. **So content that is swept can never become the blob.** One renewal covers every version marked, and no entity-tag changes.

A file being written is modified with every chunk, so only a put that has written nothing for a day is taken for dead. If it resumes, it fails and nothing is stored. The blob that was there is readable throughout.

Ages are compared on the filesystem's own clock, read off the file the put just wrote.

**What stays.** A first put that died, once swept, leaves a head holding one state `none`, and a process killed before its own commit can leave an empty state directory, an empty claim, or a claim to be the first state. None of them holds content. The next put to the key clears the state `none`; the others stay until the key is deleted, which clears them all.

## Limits

- **`root` must be one filesystem.** A commit renames a directory, and what it replaced is renamed into `.trash/`; neither works across filesystems. A directory baked into a container image and written through its overlay is not one: mount a volume.
- **One host.** That exactly one of two conditional puts wins rests on only one directory being able to take a given name, and on every process seeing names change in order. Local filesystems keep both; a network filesystem mounted by several machines answers look-ups from a cache and repeats calls, so replicas on several hosts use an object store — `S3.Bucket`, in the `aws/s3` connector, implements the same contract.
- **No listing.** The layout holds hashes, and the key is inside each file. A listing of keys would be a scan of every file's header, in hash order rather than key order.
- **Nothing is removed on its own** except what is [swept](#what-is-swept): a blob stays until it is deleted.
- **A failed sweep or a file that cannot be removed is logged** at `warn` and does not fail the call, whose outcome is already decided; the file is left to a later sweep.
