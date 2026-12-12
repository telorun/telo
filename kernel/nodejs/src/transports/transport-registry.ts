import type { ManifestCacheCoords, ManifestSource } from "@telorun/analyzer";

import type { PayloadFile } from "../bundle/files-integrity.js";
import { HttpTransport } from "./http-transport.js";
import { OciTransport } from "./oci/oci-transport.js";
import type {
  CachedModuleView,
  PublishBundle,
  PublishOptions,
  PublishResult,
  Transport,
} from "./transport.js";

/** Dispatches ref-scheme-specific operations to the transport that owns a ref.
 *  The loader, cache source, `upgrade`, and `publish` consult this instead of
 *  branching on ref shape. `HttpTransport` is always last so it is the fallback
 *  for plain `https` refs, and a scheme-owning transport (OCI, later S3) claims
 *  its refs via `supports()` before the fallback is reached. */
export class TransportRegistry {
  constructor(private readonly transports: Transport[]) {}

  /** The transport that owns `ref`, or `undefined` if none does. */
  forRef(ref: string): Transport | undefined {
    return this.transports.find((t) => t.supports(ref));
  }

  /** The resolution `ManifestSource`s of every registered transport, in order —
   *  the browser-safe subset the loader appends to its source chain. */
  sources(): ManifestSource[] {
    return this.transports.map((t) => t.source);
  }

  /** Manifest-cache coordinates for `ref`, from its owning transport; `null`
   *  when no transport owns it or the ref is not cacheable. */
  cacheCoords(ref: string): ManifestCacheCoords | null {
    return this.forRef(ref)?.cacheCoords(ref) ?? null;
  }

  /** A relative import inside the module `ref` names, resolved by its owning
   *  transport; `undefined` when no transport owns `ref` or the owner resolves
   *  relative imports as paths. */
  resolveRelativeImport(
    ref: string,
    relative: string,
    cached?: CachedModuleView,
  ): Promise<string> | undefined {
    return this.forRef(ref)?.resolveRelativeImport?.(ref, relative, cached);
  }

  /** A nested module's directory inside its artifact, from its owning
   *  transport; `undefined` for any other module. */
  nestedModuleDirectory(ref: string, source: string): string | undefined {
    return this.forRef(ref)?.nestedModuleDirectory?.(ref, source);
  }

  /** The digest this process's last read of the moving `ref` reached, from its
   *  owning transport; `undefined` when none is known. */
  servedDigest(ref: string): string | undefined {
    return this.forRef(ref)?.servedDigest?.(ref);
  }

  /** Published versions for `ref` via its owning transport; `null` when the
   *  module is unpublished. Throws when no transport owns the ref. */
  listVersions(ref: string): Promise<string[] | null> {
    return this.require(ref).listVersions(ref);
  }

  /** One payload layer of `ref`, addressed by the `blob` digest its pinned index
   *  entry carries. Throws when no transport owns the ref. */
  fetchLayer(ref: string, blobDigest: string): Promise<PayloadFile[]> {
    return this.require(ref).fetchLayer(ref, blobDigest);
  }

  /** Cheap content-identity digest for `ref` via its owning transport; `null`
   *  when the version does not exist. Throws when no transport owns the ref. */
  digest(ref: string): Promise<string | null> {
    return this.require(ref).digest(ref);
  }

  /** Refuse author annotations the transport owning `destination` cannot
   *  write. Throws when no transport owns the destination. */
  checkAuthoredAnnotations(
    destination: string,
    annotations: Readonly<Record<string, string>>,
  ): void {
    this.require(destination).checkAuthoredAnnotations(annotations);
  }

  /** The complete annotation set publishing `manifest` to `destination` writes.
   *  Throws when no transport owns the destination. */
  publishedAnnotations(
    destination: string,
    manifest: string,
    annotations: Readonly<Record<string, string>>,
  ): Record<string, string> {
    return this.require(destination).publishedAnnotations(manifest, annotations);
  }

  /** Publish `bundle` to `destination` via the transport its scheme selects.
   *  Throws when no transport owns the destination. */
  publish(
    destination: string,
    bundle: PublishBundle,
    opts?: PublishOptions,
  ): Promise<PublishResult> {
    return this.require(destination).publish(destination, bundle, opts);
  }

  private require(ref: string): Transport {
    const transport = this.forRef(ref);
    if (!transport) {
      throw new Error(`no transport owns ref '${ref}'`);
    }
    return transport;
  }
}

/** The default transport set. Scheme-owning transports come first; the
 *  `HttpTransport` is last, the fallback for plain `https` refs. OCI (and later
 *  S3) claim their `oci://` / `s3://` refs before the fallback is reached. */
export function defaultTransports(): Transport[] {
  return [new OciTransport(), new HttpTransport()];
}

let defaultRegistry: TransportRegistry | undefined;

/** A `TransportRegistry` seeded with {@link defaultTransports}, memoized. The
 *  default transports hold no per-call state, so one shared instance is safe —
 *  and avoids re-instantiating the whole set on hot paths like
 *  `cachePathForCanonical`. It is also what gives `OciTransport`'s per-instance
 *  read-client pool a process-wide lifetime here, so the bearer-token cache
 *  survives across operations without the pool having to be global. */
export function defaultTransportRegistry(): TransportRegistry {
  return (defaultRegistry ??= new TransportRegistry(defaultTransports()));
}
