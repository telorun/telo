import { getRefIdentity, type InvokeContext, type ResourceContext } from "@telorun/sdk";

/** The contract generation the operations read: what `abi()` must answer. */
export const BLOB_STORE_ABI = "blob_store-1";

/**
 * The `Blob.Store` contract, generation `blob_store-1` (normative:
 * `docs/store-contract.md`).
 *
 * A store stores. It knows no bound and computes nothing: counting, hashing,
 * the byte limit, reading an `If-Match` value and every error code are the
 * operation kinds', decided once for every backend. A failure — a lost
 * connection, a full disk — is thrown as it arrives.
 *
 * Every method but `abi` takes the calling invocation's context last, so a
 * remote call can be cancelled with it; a local store may ignore it.
 */
export interface BlobStore {
  /** The contract generation this store implements: {@link BLOB_STORE_ABI}. */
  abi(): string;
  /** Store `content` under `key`, replacing what is there in one atomic step.
   *  Nothing is stored unless the whole source was read; a source failure is
   *  rethrown as it was raised, with nothing staged left behind. The source is
   *  not the store's to release: the operation that made the call releases it.
   *  Given `ifMatch`, the blob is replaced only while its entity-tag is that
   *  one, compared and replaced as one step against every other write. */
  put(
    key: string,
    content: AsyncIterable<Uint8Array>,
    options: BlobPutOptions,
    ctx?: InvokeContext,
  ): Promise<BlobStored | BlobPreconditionFailed>;
  /** The blob under `key`, its content read only as it is iterated. Leaves
   *  nothing open: the content opens the read at its first pull. */
  get(key: string, ctx?: InvokeContext): Promise<BlobContent | BlobAbsent>;
  /** The entity-tag, size and media type of the blob under `key`. */
  head(key: string, ctx?: InvokeContext): Promise<BlobFound | BlobAbsent>;
  /** Remove the blob under `key`. A key holding nothing is not a failure. */
  delete(key: string, ctx?: InvokeContext): Promise<void>;
}

export interface BlobPutOptions {
  /** Lower-case `type/subtype`, no parameters. */
  contentType: string;
  /** One strong entity-tag, quotes included — never `*`, a list or a weak tag.
   *  A key holding no blob fails it. */
  ifMatch?: string;
}

export interface BlobStored {
  status: "stored";
  /** The stored blob's strong, quoted entity-tag. */
  etag: string;
}

/** Nothing was stored: the blob is absent or has another entity-tag. */
export interface BlobPreconditionFailed {
  status: "preconditionFailed";
}

export interface BlobFound {
  status: "found";
  /** The blob's strong, quoted entity-tag: other content, another tag. */
  etag: string;
  size: number;
  /** What the medium records, verbatim. */
  contentType: string;
}

export interface BlobContent extends BlobFound {
  /** Single-use. The first pull delivers the blob with the reported `etag`, or
   *  fails. `return()` is safe before the first pull, where there is nothing to
   *  release, and releases what the read holds after it. */
  content: AsyncIterable<Uint8Array>;
}

export interface BlobAbsent {
  status: "absent";
}

const METHODS = ["put", "get", "head", "delete"] as const;

/** A store is recognised by its methods and nothing else — never by its class,
 *  and never by having imported this file: a backend may live in another
 *  module, another repository, or another bundle. */
function hasStoreMethods(value: unknown): value is Omit<BlobStore, "abi"> & { abi?: unknown } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return METHODS.every((method) => typeof candidate[method] === "function");
}

function answeredAbi(store: { abi?: unknown }): string | undefined {
  const answer: unknown = typeof store.abi === "function" ? store.abi() : undefined;
  return typeof answer === "string" ? answer : undefined;
}

/** Whether `value` is a store of the generation this module reads. */
export function isBlobStore(value: unknown): value is BlobStore {
  return hasStoreMethods(value) && answeredAbi(value) === BLOB_STORE_ABI;
}

/**
 * The one reader of a blob store at a reference slot. A value without the four
 * methods is the reference's refusal. A store of no generation, or another one,
 * would ignore a member it must honour, so it is refused here — before any call
 * reaches it — as a plain error: a declared code would make every route catch
 * an upgrade mistake.
 */
export function resolveBlobStore(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
): BlobStore {
  const store = ctx.resolveRef(value, hasStoreMethods, describe, "Blob.Store");
  const abi = answeredAbi(store);
  if (abi === BLOB_STORE_ABI) return store as BlobStore;
  const name = getRefIdentity(store)?.name;
  const subject = name === undefined ? `${describe()}: the referenced blob store` : `Blob store '${name}'`;
  throw new Error(
    abi === undefined
      ? `${subject} is of no contract generation (it has no abi()), and this blob module needs '${BLOB_STORE_ABI}'. Upgrade the module that declares the store.`
      : `${subject} is of contract generation '${abi}', and this blob module needs '${BLOB_STORE_ABI}'. Use releases of the two modules that share one.`,
  );
}
