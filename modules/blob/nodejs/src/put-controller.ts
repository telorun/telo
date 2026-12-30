import {
  ERR_INPUT_INVALID,
  InvokeError,
  isCancellationError,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { createHash } from "node:crypto";
import type { BlobContent, BlobStore } from "./blob-store-contract.js";
import { HeldSource } from "./held-source.js";
import { satisfies, singleStrongTag } from "./if-match.js";
import { MeasuredSource } from "./measured-source.js";
import {
  BoundOperation,
  boundInput,
  reducedContentType,
  type OperationResource,
} from "./operation-binding.js";

interface PutInputs {
  key: string;
  content: unknown;
  contentType: string;
  maxBytes?: unknown;
  ifMatch?: unknown;
}

interface PutOutputs {
  key: string;
  size: number;
  sha256: string;
  contentType: string;
  etag: string;
}

/**
 * Blob.Put — store bytes or a byte stream under a key, replacing atomically and,
 * given `ifMatch`, only while the blob there satisfies it.
 *
 * The bound, the count, the digest, the chunk check and every precondition
 * decision are made here, once for every store: the store is handed a measured
 * source and at most one strong tag, and a refusal reaches it as an ordinary
 * failure of that source, after which it stores nothing.
 *
 * The source is this operation's to release, never the store's: on any exit
 * where it has not ended — the store refused or failing before its first pull or
 * after it, a refusal — it is released here, once.
 */
class BlobPut implements ResourceInstance<PutInputs, PutOutputs> {
  constructor(private readonly bound: BoundOperation) {}

  async invoke(inputs: PutInputs, ctx?: InvokeContext): Promise<PutOutputs> {
    const { key, contentType } = inputs;
    const maxBytes = boundInput(inputs.maxBytes);
    const held = new HeldSource(this.sourceOf(inputs.content));
    try {
      const store = this.bound.store;
      const ifMatch = this.preconditionOf(inputs);
      // Bytes held whole are refused up front, with the store never called.
      if (inputs.content instanceof Uint8Array && maxBytes !== undefined) {
        if (inputs.content.byteLength > maxBytes) throw this.tooLarge(key, maxBytes);
      }
      const source = new MeasuredSource(held, maxBytes, {
        notBytes: (value) =>
          this.inputInvalid(
            "content",
            `is a stream that yielded ${value === null ? "null" : typeof value} — expected bytes`,
          ),
        tooLarge: (bound) => this.tooLarge(key, bound),
      });
      const blob: IncomingBlob = { key, contentType, source };
      const etag =
        ifMatch === undefined
          ? await this.put(store, blob, ctx)
          : await this.putWhile(ifMatch, store, blob, ctx);
      return { key, size: source.size, sha256: source.sha256, contentType, etag };
    } finally {
      await this.release(held, key);
    }
  }

  private async put(store: BlobStore, blob: IncomingBlob, ctx?: InvokeContext): Promise<string> {
    const { key, source, contentType } = blob;
    const outcome = await store.put(key, source, { contentType }, ctx);
    if (outcome.status === "stored") return outcome.etag;
    throw new Error(
      `${this.bound.describe}: the store refused a precondition for '${key}' that no put named.`,
    );
  }

  /** Stores the blob while the one under its key satisfies `ifMatch`. A store
   *  compares one strong tag; `*`, a list and a tag no blob can have are settled
   *  against the blob's tag now, and the put then holds that very tag, so a
   *  write between the two is refused as any other. */
  private async putWhile(
    ifMatch: string,
    store: BlobStore,
    blob: IncomingBlob,
    ctx?: InvokeContext,
  ): Promise<string> {
    const { key, source, contentType } = blob;
    let tag = singleStrongTag(ifMatch);
    if (tag === undefined) {
      const now = await store.head(key, ctx);
      if (now.status === "found" && satisfies(ifMatch, now.etag)) tag = now.etag;
    }
    if (tag !== undefined) {
      const outcome = await store.put(key, source, { contentType, ifMatch: tag }, ctx);
      if (outcome.status === "stored") return outcome.etag;
    }
    const repeated = await this.repeatedTag(store, blob, ctx);
    if (repeated !== undefined) return repeated;
    throw new InvokeError(
      "ERR_BLOB_PRECONDITION_FAILED",
      `${this.bound.describe}: the blob under '${key}' does not satisfy the If-Match value ${ifMatch}; nothing was stored.`,
      { key },
    );
  }

  /** The stored blob's entity-tag when it already is exactly the blob sent — a
   *  repeat of a put whose answer was lost — and nothing otherwise. */
  private async repeatedTag(
    store: BlobStore,
    blob: IncomingBlob,
    ctx?: InvokeContext,
  ): Promise<string | undefined> {
    const { key, source, contentType } = blob;
    if ((await store.head(key, ctx)).status === "absent") return undefined;
    await source.finish();
    for (;;) {
      const found = await store.get(key, ctx);
      if (found.status === "absent" || found.size !== source.size) return undefined;
      if (reducedContentType(found.contentType) !== contentType) return undefined;
      let sha256: string;
      try {
        sha256 = await digestOf(found);
      } catch (err) {
        if (isCancellationError(err)) throw err;
        // Replaced or deleted before it was read: what is there now decides.
        const now = await store.head(key, ctx);
        if (now.status === "found" && now.etag === found.etag) throw err;
        continue;
      }
      return sha256 === source.sha256 ? found.etag : undefined;
    }
  }

  /** The precondition of the call. The input contract refuses an empty or null
   *  one; whatever else is written there never reads as none. */
  private preconditionOf(inputs: PutInputs): string | undefined {
    if (!("ifMatch" in inputs)) return undefined;
    if (typeof inputs.ifMatch === "string" && inputs.ifMatch !== "") return inputs.ifMatch;
    throw this.inputInvalid("ifMatch", "must be a non-empty If-Match value");
  }

  /** Runs while a failure may be on its way out, so a release that fails is
   *  reported in the log rather than raised over it. */
  private async release(held: HeldSource, key: string): Promise<void> {
    try {
      await held.release();
    } catch (err) {
      this.bound.log.warn("Source not released", { "blob.key": key }, { error: err });
    }
  }

  private sourceOf(content: unknown): AsyncIterable<unknown> {
    if (content instanceof Uint8Array) return once(content);
    if (isAsyncIterable(content)) return content;
    // A stream is a live value the input contract never inspects, so with a
    // stream branch declared the contract admits any value here; the refusal
    // it would have made is made here, under its code.
    throw this.inputInvalid("content", "must be bytes or a stream of bytes");
  }

  private inputInvalid(path: string, problem: string): InvokeError {
    const message = `${this.bound.describe}: '${path}' ${problem}.`;
    return new InvokeError(ERR_INPUT_INVALID, message, { issues: [{ path, message }] });
  }

  private tooLarge(key: string, maxBytes: number): InvokeError {
    return new InvokeError(
      "ERR_BLOB_TOO_LARGE",
      `${this.bound.describe}: the content for '${key}' is over the ${maxBytes} bytes 'maxBytes' allows; nothing was stored.`,
      { key, maxBytes },
    );
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

/** What a call sends: the key, the media type and the content, measured as read. */
interface IncomingBlob {
  key: string;
  contentType: string;
  source: MeasuredSource;
}

async function digestOf(found: BlobContent): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of found.content) hash.update(chunk);
  return hash.digest("hex");
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function"
  );
}

async function* once(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}

export async function create(resource: OperationResource, ctx: ResourceContext): Promise<BlobPut> {
  return new BlobPut(new BoundOperation("Blob.Put", resource, ctx));
}
