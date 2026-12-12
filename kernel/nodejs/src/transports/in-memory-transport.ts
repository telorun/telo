import {
  ManifestSourceFailure,
  selectorKey,
  sha256Base64Url,
  splitIntegrity,
  verifyIntegrity,
  type ArtifactLayer,
  type ArtifactSelector,
  type ManifestCacheCoords,
  type ManifestSource,
} from "@telorun/analyzer";
import { blobDigest } from "@telorun/oci-client";
import { posix } from "node:path";

import { computeFilesIntegrity, type PayloadFile } from "../bundle/files-integrity.js";
import { readOwnerManifest } from "../bundle/module-manifest.js";
import { makeTarGz } from "../bundle/tar.js";
import type { PayloadLayer, PublishBundle, PublishOptions, PublishResult, Transport } from "./transport.js";

export const IN_MEMORY_SCHEME = "memory-registry://";

interface PublishedModule {
  manifest: string;
  blobs: ReadonlyMap<string, PayloadFile[]>;
}

/**
 * A module registry held in this process's memory, so a published module can be read without a network.
 * A module published to
 * `memory-registry://<repo>` is read at `memory-registry://<repo>@<version>`
 * (its `metadata.version`), and each payload layer is addressed by the digest an
 * OCI registry gives the same files, so the `layers:` index it answers is the one
 * a published module carries. A module shipping nested modules is refused.
 */
export class InMemoryTransport implements Transport {
  private readonly modules = new Map<string, PublishedModule>();

  readonly source: ManifestSource = {
    supports: (url) => this.supports(url),
    read: async (url) => {
      const { base, integrity } = splitIntegrity(url);
      const published = this.modules.get(base);
      if (!published) throw new ManifestSourceFailure("not-found", base);
      if (integrity) await verifyIntegrity(new TextEncoder().encode(published.manifest), integrity, base);
      return { text: published.manifest, source: base };
    },
    resolveRelative: (base, relative) => this.resolveRelative(base, relative),
  };

  supports(ref: string): boolean {
    return splitIntegrity(ref).base.startsWith(IN_MEMORY_SCHEME);
  }

  /** Nothing to cache: the store is already in this process. */
  cacheCoords(): ManifestCacheCoords | null {
    return null;
  }

  async listVersions(ref: string): Promise<string[] | null> {
    const repo = repositoryOf(splitIntegrity(ref).base);
    const versions = [...this.modules.keys()]
      .filter((key) => repositoryOf(key) === repo)
      .map((key) => versionOf(key)!);
    return versions.length > 0 ? versions : null;
  }

  refVersion(ref: string): string | null {
    return versionOf(splitIntegrity(ref).base);
  }

  withVersion(ref: string, version: string): string {
    return `${IN_MEMORY_SCHEME}${repositoryOf(splitIntegrity(ref).base)}@${version}`;
  }

  async fetchLayer(ref: string, blob: string): Promise<PayloadFile[]> {
    const { base } = splitIntegrity(ref);
    const published = this.modules.get(base);
    if (!published) throw new Error(`Cannot fetch layer ${blob} of ${ref}: nothing is published there.`);
    const files = published.blobs.get(blob);
    if (!files) throw new Error(`Cannot fetch layer ${blob} of ${ref}: the module published there has no such layer.`);
    return files.map((file) => ({ ...file }));
  }

  async digest(ref: string): Promise<string | null> {
    const published = this.modules.get(splitIntegrity(ref).base);
    return published ? manifestDigest(published.manifest) : null;
  }

  async manifestHash(ref: string): Promise<string> {
    const published = this.modules.get(splitIntegrity(ref).base);
    if (!published) throw new Error(`Cannot hash '${ref}': nothing is published there.`);
    return manifestDigest(published.manifest);
  }

  async layerIndex(layers: readonly PayloadLayer[]): Promise<ArtifactLayer[]> {
    const index: ArtifactLayer[] = [];
    for (const layer of layers) {
      if (layer.files.length === 0) continue;
      index.push({
        role: layer.role,
        ...(layer.selector ? { selector: layer.selector } : {}),
        blob: blobDigest(await makeTarGz(layer.files)),
        integrity: await computeFilesIntegrity(layer.files),
      });
    }
    return index;
  }

  /** This store writes no annotations. */
  checkAuthoredAnnotations(annotations: Readonly<Record<string, string>>): void {
    const keys = Object.keys(annotations);
    if (keys.length > 0) throw new Error(`The in-memory registry writes no annotations; remove ${keys.join(", ")}.`);
  }

  publishedAnnotations(manifest: string, annotations: Readonly<Record<string, string>>): Record<string, string> {
    this.checkAuthoredAnnotations(annotations);
    return {};
  }

  async publish(destination: string, bundle: PublishBundle, opts?: PublishOptions): Promise<PublishResult> {
    this.checkAuthoredAnnotations(opts?.annotations ?? {});
    if ((bundle.nested ?? []).length > 0) {
      throw new Error(`The in-memory registry does not ship nested modules; '${destination}' was given ${bundle.nested!.length}.`);
    }
    const { version, layers: declaredLayers = [] } = readOwnerManifest(bundle.manifest);
    if (!version) throw new Error("Publishing to the in-memory registry requires metadata.version.");
    const repo = repositoryOf(destination);
    if (!repo || versionOf(destination) !== null) {
      throw new Error(`Publish destination '${destination}' must name a repository: ${IN_MEMORY_SCHEME}<repo>.`);
    }
    // The manifest already carries the index; each layer is checked against it, never written into it.
    const declared = new Map(declaredLayers.map((layer) => [layerKey(layer.role, layer.selector), layer]));
    const blobs = new Map<string, PayloadFile[]>();
    for (const [layer, indexed] of zip(bundle.layers.filter((each) => each.files.length > 0), await this.layerIndex(bundle.layers))) {
      const key = layerKey(layer.role, layer.selector);
      const claim = declared.get(key);
      if (!claim) throw new Error(`Layer '${key}' is published but the manifest's 'layers:' index does not name it.`);
      if (claim.blob !== indexed.blob) {
        throw new Error(`Layer '${key}' frames to ${indexed.blob}, but the manifest's 'layers:' index claims ${claim.blob}.`);
      }
      blobs.set(indexed.blob, layer.files.map((file) => ({ ...file })));
    }
    const url = `${IN_MEMORY_SCHEME}${repo}@${version}`;
    this.modules.set(url, { manifest: bundle.manifest, blobs });
    return { label: `${repo}@${version}`, url, digest: await manifestDigest(bundle.manifest) };
  }

  canonicalizeSiblingRef(destination: string, relativeSource: string, version: string): string {
    return `${this.resolveRelative(destination, relativeSource)}@${version}`;
  }

  /** A relative import names a sibling repository, as an OCI repository's does. */
  private resolveRelative(base: string, relative: string): string {
    const repo = repositoryOf(splitIntegrity(base).base);
    const joined = posix.normalize(posix.join(repo, relative));
    if (joined === "." || joined.startsWith("..")) {
      throw new Error(`Relative import '${relative}' escapes the in-memory registry from '${base}'.`);
    }
    return `${IN_MEMORY_SCHEME}${joined}`;
  }
}

function repositoryOf(ref: string): string {
  const rest = ref.startsWith(IN_MEMORY_SCHEME) ? ref.slice(IN_MEMORY_SCHEME.length) : ref;
  const at = rest.lastIndexOf("@");
  return (at < 0 ? rest : rest.slice(0, at)).replace(/\/+$/, "");
}

function versionOf(ref: string): string | null {
  const at = ref.lastIndexOf("@");
  return at < 0 ? null : ref.slice(at + 1);
}

function layerKey(role: string, selector?: ArtifactSelector): string {
  return selector ? `${role}/${selectorKey(selector)}` : role;
}

async function manifestDigest(manifest: string): Promise<string> {
  return `sha256-${await sha256Base64Url(new TextEncoder().encode(manifest))}`;
}

function zip<A, B>(left: readonly A[], right: readonly B[]): [A, B][] {
  return left.map((each, index) => [each, right[index]!]);
}
