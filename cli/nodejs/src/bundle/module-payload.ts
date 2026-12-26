/**
 * Building a module's published payload — the one computation both gates run.
 *
 * `telo publish` pushes it and `telo release` digests it, and they have to be
 * the same bytes or the ledger's number and the registry's number are answers to
 * different questions. So there is one builder, and the publish command consumes
 * it rather than carrying its own copy of the transform.
 *
 * ## What makes the bytes a pure function of the commit
 *
 * Three inputs used to leak in, and each is closed here:
 *
 * 1. **Pins were discovered, not authored.** Publish fetched each remote
 *    dependency's published `telo.yaml` to derive its hash, best-effort — so one
 *    commit produced different manifest bytes depending on network reachability.
 *    An author's pin is now the input: `telo install` / `telo upgrade` write it,
 *    and an unpinned remote import is refused here rather than resolved.
 * 2. **Re-serialization was conditional** on at least one pin having been
 *    written, so the same manifest serialized two ways depending on its own
 *    content. It is unconditional now.
 * 3. **A sibling's pin came from the registry.** An in-repo sibling is on disk,
 *    so its published manifest is *derived* — recursively, through this same
 *    builder — which is what lets a whole release batch be planned offline, with
 *    post-bump versions the registry has never seen.
 * 4. **The derived manifest was not the published one.** The `layers:` index was
 *    injected during the push, so what this builder returned was a document no
 *    registry ever holds — and a sibling pin, being a hash of it, named bytes
 *    that do not exist. The index is written here now, which is what makes
 *    `publishedManifest()` true to its name and requires layer framing to be a
 *    pure function of the files it covers.
 *
 * The publish destination stays an input, because canonicalization writes it
 * into the manifest. It is not derivable, so the ledger records which base its
 * digests were taken against. Inside a release workspace a sibling's destination
 * is an input too — the workspace ASSIGNS it (`AssignedDestinations`) — since a
 * module at another depth or under another base than its importer publishes
 * where its own entry says, not where the importer's path would put it.
 */

import {
  collectModuleFileClaims,
  DEFAULT_MANIFEST_FILENAME,
  sha256Base64Url,
  splitIntegrity,
  stagedModuleFiles,
  type ArtifactLayer,
  type ModuleSource,
  type NativeDirectory,
} from "@telorun/analyzer";
import {
  buildControllerBundle,
  computeLayerIntegrity,
  defaultTransportRegistry,
  injectLayerIndex,
  isPayloadLink,
  listPayloadFiles,
  readOwnerManifest,
  readPayloadFile,
  readPayloadFiles,
  serializeManifestDocs,
  type LayerEntry,
  type PayloadFile,
  type PayloadLayer,
  type SiblingLibrary,
} from "@telorun/kernel";
import { defaultCustomTags } from "@telorun/templating";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseAllDocuments } from "yaml";
import { findModuleDoc, importSourceRefs } from "../commands/manifest-imports.js";
import { assertSidecarNamesFree, buildBrowserClaims } from "./browser-entries.js";
import { assertNoticeNamesFree, noticesPathOf } from "./bundle-notices.js";
import { assertLayerEntries, isPinned, pinnedLayerBlob, type BuiltLayer } from "./built-layers.js";
import { expandAndInlineIncludes, readAssetPatterns, readFilesPatterns } from "./manifest-text.js";
import { PublishFailure } from "../publish-failure.js";
import {
  assertNotNestedElsewhere,
  isInside,
  nestedArtifactPath,
  ownedNestedDirectories,
  rootScopeOf,
  type RootScope,
} from "./nested-libraries.js";
import { expandDirectoryClaims } from "./module-path-claims.js";
import {
  assembleModuleRecord,
  assertRecordPathFree,
  billOfMaterialsLayer,
  recordSubjectOf,
  type BundleProduct,
  type ModuleBillOfMaterials,
} from "./module-bill-of-materials.js";
import { partitionLayers, type Partition } from "./partition-layers.js";
import { assertWithinModule, MODULE_LICENSE_FILE, selectFiles } from "./select-files.js";
import { assertNamedFiles, readNativeFiles, readSources, stagedEntriesOf } from "./staged-files.js";

/** A library shipped inside the root's artifact: its published manifest, which
 *  rides in the root's manifest layer at `path`, and its own layers. */
export interface NestedModulePayload {
  /** Manifest path relative to the artifact root, `/`-separated. */
  readonly path: string;
  readonly manifest: string;
  readonly layers: BuiltLayer[];
  readonly partition: Partition;
  readonly billOfMaterials: ModuleBillOfMaterials;
}

export interface ModulePayload {
  /** The `telo.yaml` that ships, byte for byte: canonicalized, pinned, includes
   *  inlined, `layers:` index written. A dependent's import pin is a hash of
   *  exactly this. */
  readonly manifest: string;
  readonly layers: BuiltLayer[];
  readonly partition: Partition;
  /** The record the payload's `sbom` layer holds, and the bundle inputs it
   *  could attribute to no package. */
  readonly billOfMaterials: ModuleBillOfMaterials;
  /**
   * Absolute paths of every file the controller builds read — the module's own
   * sources, the shared libraries they inline, their dependency tree. The
   * release edge graph is built from these; nothing else can see what a bundle
   * actually contains.
   */
  readonly buildInputs: readonly string[];
  /**
   * Real, absolute paths of the `package.json` files whose version the `sbom`
   * records of this artifact hold, nested libraries' included. They are inputs
   * the payload is derived from: moving one's version moves the payload.
   */
  readonly recordedVersionFiles: readonly string[];
  /**
   * In-repo siblings this module imports relatively: the sibling's absolute
   * manifest path (the release edge), the ref the import canonicalized to and
   * the pin derived from the sibling's locally built manifest — which publish
   * checks against what the registry serves at that ref before pushing.
   */
  readonly relativeImports: readonly {
    readonly alias: string;
    readonly manifestPath: string;
    readonly ref: string;
    readonly integrity: string;
  }[];
  /**
   * Libraries inside the root's directory that ship in this artifact, nested
   * ones included, sorted by path. Empty on a nested library's own payload: the
   * root carries the whole set, and its `relativeImports`, `authoredPins` and
   * `buildInputs` cover them too.
   */
  readonly nested: readonly NestedModulePayload[];
  /**
   * Remote imports carrying an author-written pin, already split into the ref
   * and the hash it claims.
   *
   * Split HERE because this is the only place both spellings are in hand: a
   * scalar-form pin carries its hash as a `#sha256-…` fragment on the source,
   * and the object form carries it as an `integrity:` sibling. A consumer handed
   * only the ref can recover the first by re-splitting and the second not at all
   * — which is exactly how the verification below came to be a silent no-op for
   * every pin in this repo.
   *
   * Publish verifies these against the registry — fetch, compare, hard-fail on
   * mismatch. A sibling-derived pin is deliberately not here: it was computed
   * from local bytes the registry has not seen yet, and the batch pushes
   * dependencies first precisely so it does not have to have.
   */
  readonly authoredPins: readonly {
    readonly alias: string;
    /** The ref with no integrity fragment — what the origin is asked for. */
    readonly ref: string;
    /** The hash the author committed. */
    readonly integrity: string;
  }[];
}

export interface PayloadBuilderOptions {
  /** Where the controller build cache lives. */
  readonly cacheRoot: string;
  /**
   * Where the entry of a file a `sources:` entry stages comes from.
   *
   * `pins` (the default, every release command): the pin, whether or not the
   * file is staged, so every layer's `integrity` is what publish derives from
   * the bytes and a cold tree digests exactly as a staged one. A layer holding a
   * pinned file takes a stand-in `blob`, which only the `manifest` ledger digest
   * sees.
   *
   * `disk` (publish): the staged bytes, each verified against its pin, so every
   * `blob` is real and every sibling pin names the text the registry serves.
   */
  readonly stagedFiles?: "pins" | "disk";
  /**
   * Where the release workspace publishes each of its modules. Given, an import
   * leaving the root is written as its target's assigned destination, and one
   * naming a manifest the workspace does not release is refused. Absent (a
   * publish outside any release workspace), the sibling's destination is derived
   * from the root's by the import's path.
   */
  readonly assigned?: AssignedDestinations;
}

/** The release workspace's answer to where a module publishes, by its manifest. */
export interface AssignedDestinations {
  /** The destination assigned to the module whose `telo.yaml` is `manifestPath`,
   *  or `undefined` when the workspace releases no module there. */
  destinationOf(manifestPath: string): string | undefined;
}

/**
 * One module's payload, memoized across a batch.
 *
 * Memoized because a release digests every module in a workspace and the
 * standard library's import graph is dense — `modules/sql`'s published manifest
 * is needed by five dependents to derive their pins, and re-deriving it per
 * dependent would rebuild its controller each time. One memo, not two: a
 * module's published manifest carries its `layers:` index, so producing the
 * text and producing the payload are the same computation.
 */
export class ModulePayloadBuilder {
  private readonly payloads = new Map<string, Promise<ModulePayload>>();
  /** Manifest paths whose payload is in flight, so an import cycle is reported
   *  rather than deadlocking on a memo entry that is awaiting itself. */
  private readonly deriving = new Set<string>();

  /**
   * Where each manifest publishes.
   *
   * A ROOT's destination is an input — which repo a module publishes to is a
   * policy no graph can answer, so the caller states it (the release derives it
   * as `<base>/<directory name>`, the rule the OCI mirror has always used).
   *
   * A SIBLING leaving the root is its ASSIGNED destination inside a release
   * workspace (`PayloadBuilderOptions.assigned`) — the same answer the release
   * plan and the publisher read, so the ref an artifact carries is where its
   * dependency is pushed whatever the two modules' depths and bases. Outside
   * one, and for a library nested inside the root, it is *derived*: the
   * parent's destination with the sibling's addressed path, relative to the
   * parent's, applied — a `telo.yaml` is addressed by its directory, any other
   * manifest by its name without the extension — never the import source as
   * written, which would keep `telo.yaml` as a segment.
   *
   * When a module is reached both ways and the two answers differ,
   * `claimDestination` refuses rather than picking one, because the manifest can
   * only carry a single ref. It refuses two manifests claiming one address too
   * (`example/app.yaml` beside `example/app/telo.yaml`), since one would
   * overwrite the other.
   */
  private readonly destinations = new Map<string, string>();
  private readonly destinationOwners = new Map<string, string>();

  constructor(private readonly options: PayloadBuilderOptions) {}

  async payload(manifestPath: string, destination: string): Promise<ModulePayload> {
    const key = path.resolve(manifestPath);
    this.claimDestination(key, destination);
    // The cycle check precedes the memo lookup, and has to: a memo entry for a
    // manifest still being derived is exactly the cyclic case, and awaiting it
    // would hang rather than report.
    this.assertNotDeriving(key);
    const existing = this.payloads.get(key);
    if (existing) return existing;
    this.deriving.add(key);
    const work = this.buildRoot(key).finally(() => this.deriving.delete(key));
    this.payloads.set(key, work);
    return work;
  }

  /**
   * The in-repo siblings this module imports relatively, and the ref each import
   * canonicalizes to — from the manifest text alone.
   *
   * **It claims no destination and builds no payload**, which is what the two
   * callers need and what this used to only claim. It delegated to
   * `transformManifest`, which CLAIMS each sibling's derived destination and
   * hashes it — and hashing a sibling builds that sibling's payload, controller
   * bundles and all. So asking who imports whom built most of the workspace, and
   * a destination disagreement was refused by `claimDestination` from inside
   * this call, before any check that could explain it in terms of the workspace
   * file could run.
   *
   * Publish ORDER needs only this — a dependency must be pushed before its
   * dependents, because canonicalization writes the sibling's ref into the
   * manifest and publish then hard-fails when it does not resolve.
   *
   * The traversal is the same `importSourceRefs` / `resolveSiblingManifest` pair
   * `transformManifest` walks; what it omits is the pin, which answers a
   * different question.
   */
  async relativeImportsOf(
    manifestPath: string,
    destination: string,
  ): Promise<readonly { manifestPath: string; ref: string | undefined }[]> {
    const key = path.resolve(manifestPath);
    const manifestDir = path.dirname(key);
    const docs = parseAllDocuments(fs.readFileSync(key, "utf8"), {
      customTags: defaultCustomTags(),
    });
    const moduleDoc = findModuleDoc(docs);
    if (!moduleDoc) return [];

    // Resolved from the destination passed in rather than through
    // `transportFor`, which reads a CLAIMED one — claiming is exactly what this
    // must not do.
    const transport = defaultTransportRegistry().forRef(destination);
    if (!transport) throw new Error(`no transport owns publish destination '${destination}'`);

    // The root's own imports and those of the libraries shipping inside it. An
    // import inside the root is listed too, because `telo release` refuses a
    // workspace module among them.
    const imports: { manifestPath: string; ref: string | undefined }[] = [];
    const assigned = this.options.assigned;
    const collect = (importerDoc: typeof moduleDoc, dir: string): void => {
      for (const entry of importSourceRefs(importerDoc)) {
        const source = entry.source;
        if (!source.startsWith(".") && !source.startsWith("/")) continue;
        const siblingManifest = resolveSiblingManifest(dir, source);
        if (imports.some((known) => known.manifestPath === siblingManifest)) continue;
        const leavesRoot = siblingManifest === key || !isInside(manifestDir, siblingManifest);
        imports.push({
          manifestPath: siblingManifest,
          // The destination the import resolves to, unversioned: the question here
          // is WHERE a sibling publishes, and the version is the pin's business.
          // Undefined where the workspace releases no module at the target.
          ref:
            assigned && leavesRoot
              ? assigned.destinationOf(siblingManifest)
              : transport.source.resolveRelative(destination, siblingAddressPath(key, siblingManifest)),
        });
      }
    };
    collect(moduleDoc, manifestDir);
    for (const nested of rootScopeOf(key).nested) {
      const nestedDoc = findModuleDoc(
        parseAllDocuments(fs.readFileSync(nested, "utf8"), { customTags: defaultCustomTags() }),
      );
      if (nestedDoc) collect(nestedDoc, path.dirname(nested));
    }
    return imports;
  }

  /**
   * The published `telo.yaml` text — byte for byte what the transport pushes,
   * which is what a dependent hashes to derive its pin.
   *
   * It builds the module's layers, because the `layers:` index is inside that
   * text and each entry's `blob` covers framed bytes. Deriving the manifest
   * alone was cheaper and wrong: the number it produced was of a document that
   * is never published.
   */
  async publishedManifest(manifestPath: string): Promise<string> {
    const key = path.resolve(manifestPath);
    return (await this.payload(key, this.destinationOf(key))).manifest;
  }

  private assertNotDeriving(manifestPath: string): void {
    if (!this.deriving.has(manifestPath)) return;
    throw new Error(
      `Import cycle through '${manifestPath}': a module's published manifest embeds a hash of ` +
        `its dependency's, so a cycle has no fixed point.`,
    );
  }

  private claimDestination(manifestPath: string, destination: string): void {
    const existing = this.destinations.get(manifestPath);
    if (existing && existing !== destination) {
      throw new Error(
        `'${manifestPath}' is being published to both '${existing}' and '${destination}'. ` +
          `A module's destination is part of its published bytes — canonicalization writes it ` +
          `into every relative import — so it cannot be two things in one batch.`,
      );
    }
    const owner = this.destinationOwners.get(destination);
    if (owner && owner !== manifestPath) {
      throw new Error(
        `'${owner}' and '${manifestPath}' are both being published to '${destination}'. ` +
          `A ${DEFAULT_MANIFEST_FILENAME} is addressed by its directory and any other manifest by ` +
          `its name without the extension, so rename or move one of them.`,
      );
    }
    this.destinations.set(manifestPath, destination);
    this.destinationOwners.set(destination, manifestPath);
  }

  private destinationOf(manifestPath: string): string {
    const destination = this.destinations.get(manifestPath);
    if (!destination) {
      throw new Error(`no publish destination is known for '${manifestPath}'.`);
    }
    return destination;
  }

  /** The transport that owns where this manifest publishes. It decides both the
   *  ref a sibling import canonicalizes to and the framing a layer's `blob`
   *  digest covers, so both halves of the published manifest come from one. */
  private transportFor(manifestPath: string) {
    const destination = this.destinationOf(manifestPath);
    const transport = defaultTransportRegistry().forRef(destination);
    if (!transport) {
      throw new Error(`no transport owns publish destination '${destination}'`);
    }
    return transport;
  }

  /**
   * Canonicalize, pin and inline — every rewrite that stands between the
   * author's `telo.yaml` and the published one.
   */
  private async transformManifest(manifestPath: string, build: RootBuild): Promise<{
    text: string;
    /** Imports leaving the root: separate artifacts. */
    relativeImports: ModulePayload["relativeImports"][number][];
    /** Every relative import, nested ones too: the libraries whose specifiers
     *  this module's bundles must not inline. */
    siblings: { manifestPath: string }[];
    authoredPins: { alias: string; ref: string; integrity: string }[];
    sources: ModuleSource[];
  }> {
    const manifestDir = path.dirname(manifestPath);
    const original = fs.readFileSync(manifestPath, "utf8");
    const docs = parseAllDocuments(original, { customTags: defaultCustomTags() });
    const moduleDoc = findModuleDoc(docs);
    const relativeImports: ModulePayload["relativeImports"][number][] = [];
    const siblings: { manifestPath: string }[] = [];
    const authoredPins: { alias: string; ref: string; integrity: string }[] = [];
    const sources = readSources(moduleDoc?.toJSON(), manifestDir);

    if (moduleDoc) {
      const destination = this.destinationOf(manifestPath);
      const transport = this.transportFor(manifestPath);

      for (const entry of importSourceRefs(moduleDoc)) {
        const source = entry.source;
        if (!source.startsWith(".") && !source.startsWith("/")) {
          // A remote import. Its pin is authored state — the deliberate
          // statement "I am not affected until I choose to be" — so publishing
          // reads it and never invents one. Refusing an unpinned ref is what
          // keeps the bytes a function of the commit; it used to be resolved
          // over the network, or silently shipped unpinned when that failed.
          const { base, integrity } = splitIntegrity(source);
          const declared = integrity ?? entry.integrity;
          if (declared) {
            authoredPins.push({ alias: entry.alias, ref: base, integrity: declared });
            continue;
          }
          throw new PublishFailure(
            "import_unpinned",
            `import '${entry.alias}' points at '${source}' with no integrity pin. ` +
              `A pin is written when the dependency is added or moved — run ` +
              `\`telo install\` or \`telo upgrade\` in ${path.basename(manifestDir)} — so that ` +
              `what this artifact embeds is decided by its author rather than by whatever the ` +
              `registry happened to serve at publish time.`,
            { alias: entry.alias, ref: base },
          );
        }

        const siblingManifest = resolveSiblingManifest(manifestDir, source);
        siblings.push({ manifestPath: siblingManifest });

        // Inside the root's directory: the library ships in this artifact. The
        // import stays relative, pinned to the library's own published manifest.
        if (siblingManifest !== build.scope.manifestPath && isInside(build.scope.dir, siblingManifest)) {
          this.claimDestination(
            siblingManifest,
            transport.source.resolveRelative(
              destination,
              siblingAddressPath(manifestPath, siblingManifest),
            ),
          );
          const nested = await this.nestedPayload(siblingManifest, build);
          const hash = `sha256-${await sha256Base64Url(new TextEncoder().encode(nested.manifest))}`;
          moduleDoc.setIn(entry.path, `${source}#${hash}`);
          continue;
        }

        assertNotNestedElsewhere(manifestPath, siblingManifest, entry.alias, build.scope.dir);
        const version = readSiblingVersion(siblingManifest, source);
        const { ref, siblingDestination } = this.siblingRef(
          manifestPath,
          siblingManifest,
          entry.alias,
          source,
          version,
        );
        this.claimDestination(siblingManifest, siblingDestination);
        // The sibling's pin comes from the sibling's own published bytes, in
        // topological order — never from the registry, which has not seen the
        // post-bump version this batch is planning.
        const hash = await this.siblingHash(siblingManifest);
        relativeImports.push({ alias: entry.alias, manifestPath: siblingManifest, ref, integrity: hash });
        moduleDoc.setIn(entry.path, `${ref}#${hash}`);
      }
    }

    // `sources:` is authoring input no consumer reads. Removed here, in the text
    // every dependent's pin hashes, so an upstream URL that moved with unchanged
    // bytes changes no published manifest.
    moduleDoc?.delete("sources");

    // Unconditional. Whether a manifest was rewritten is a property of its own
    // content, and letting it decide the serializer meant one commit produced two
    // different byte sequences for the same document.
    const canonical = serializeManifestDocs(docs);
    return {
      text: expandAndInlineIncludes(canonical, manifestDir),
      relativeImports,
      siblings,
      authoredPins,
      sources,
    };
  }

  /**
   * The versioned ref an import leaving the root is written as, and the
   * destination its target publishes to.
   *
   * Inside a release workspace the target's assigned destination, written with
   * the transport owning it; outside one, the importer's destination with the
   * import's addressed path applied, which `sibling_not_published` then holds
   * to what the registry serves.
   */
  private siblingRef(
    manifestPath: string,
    siblingManifest: string,
    alias: string,
    source: string,
    version: string,
  ): { ref: string; siblingDestination: string } {
    const assigned = this.options.assigned;
    if (!assigned) {
      const destination = this.destinationOf(manifestPath);
      const transport = this.transportFor(manifestPath);
      const addressPath = siblingAddressPath(manifestPath, siblingManifest);
      return {
        ref: transport.canonicalizeSiblingRef(destination, addressPath, version),
        siblingDestination: transport.source.resolveRelative(destination, addressPath),
      };
    }
    const siblingDestination = assigned.destinationOf(siblingManifest);
    if (!siblingDestination) {
      const target = path.relative(path.dirname(manifestPath), siblingManifest).split(path.sep).join("/");
      throw new Error(
        `import '${alias}' (${source}) names '${target}', which lies outside the module and is ` +
          `not a module the release workspace releases, so the published artifact could name ` +
          `no artifact for it. Import a module the workspace releases, or move the library ` +
          `inside the module importing it.`,
      );
    }
    const transport = defaultTransportRegistry().forRef(siblingDestination);
    if (!transport) {
      throw new Error(`no transport owns publish destination '${siblingDestination}'`);
    }
    return { ref: transport.withVersion(siblingDestination, version), siblingDestination };
  }

  private async siblingHash(siblingManifest: string): Promise<string> {
    const published = await this.publishedManifest(siblingManifest);
    return `sha256-${await sha256Base64Url(new TextEncoder().encode(published))}`;
  }

  /** A root's payload: its own, plus every library shipping inside it. */
  private async buildRoot(manifestPath: string): Promise<ModulePayload> {
    const build: RootBuild = {
      scope: rootScopeOf(manifestPath),
      modules: new Map(),
      deriving: new Set(),
    };
    const root = await this.buildModule(manifestPath, build);
    const nested = await Promise.all(
      [...build.modules].map(async ([nestedManifest, work]) => ({
        manifestPath: nestedManifest,
        payload: await work,
      })),
    );
    nested.sort((a, b) => a.manifestPath.localeCompare(b.manifestPath));

    const relativeImports = [...root.relativeImports];
    const authoredPins = [...root.authoredPins];
    const buildInputs = new Set(root.buildInputs);
    const recordedVersionFiles = new Set(root.recordedVersionFiles);
    for (const { payload } of nested) {
      for (const file of payload.recordedVersionFiles) recordedVersionFiles.add(file);
      for (const entry of payload.relativeImports) {
        if (!relativeImports.some((known) => known.manifestPath === entry.manifestPath)) {
          relativeImports.push(entry);
        }
      }
      for (const pin of payload.authoredPins) {
        if (!authoredPins.some((known) => known.ref === pin.ref && known.integrity === pin.integrity)) {
          authoredPins.push(pin);
        }
      }
      for (const input of payload.buildInputs) buildInputs.add(input);
    }
    return {
      ...root,
      relativeImports,
      authoredPins,
      buildInputs: [...buildInputs],
      recordedVersionFiles: [...recordedVersionFiles].sort(),
      nested: nested
        .map(({ manifestPath: nestedManifest, payload }) => ({
          path: nestedArtifactPath(build.scope, nestedManifest),
          manifest: payload.manifest,
          layers: payload.layers,
          partition: payload.partition,
          billOfMaterials: payload.billOfMaterials,
        }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    };
  }

  /** A library inside the root, built once per root. */
  private nestedPayload(manifestPath: string, build: RootBuild): Promise<ModulePayload> {
    if (build.deriving.has(manifestPath)) {
      throw new Error(
        `Import cycle through '${manifestPath}': a module's published manifest embeds a hash of ` +
          `its dependency's, so a cycle has no fixed point.`,
      );
    }
    const existing = build.modules.get(manifestPath);
    if (existing) return existing;
    build.deriving.add(manifestPath);
    const work = this.buildModule(manifestPath, build).finally(() =>
      build.deriving.delete(manifestPath),
    );
    build.modules.set(manifestPath, work);
    return work;
  }

  /**
   * One module's stored record, derived from the module on disk by the builders
   * `telo publish` runs — the same producers over the same partition, through
   * the same build cache — without canonicalizing, pinning or framing anything.
   * `root` is the manifest of the artifact the module ships in, when it is a
   * library nested inside another; its own manifest otherwise.
   */
  async derivedBillOfMaterials(manifestPath: string, root?: string): Promise<ModuleBillOfMaterials> {
    const key = path.resolve(manifestPath);
    const manifestDir = path.dirname(key);
    const docs = parseAllDocuments(fs.readFileSync(key, "utf8"), { customTags: defaultCustomTags() });
    const moduleDoc = findModuleDoc(docs);
    const sources = readSources(moduleDoc?.toJSON(), manifestDir);
    const siblings: { manifestPath: string }[] = [];
    if (moduleDoc) {
      for (const entry of importSourceRefs(moduleDoc)) {
        if (!entry.source.startsWith(".") && !entry.source.startsWith("/")) continue;
        siblings.push({ manifestPath: resolveSiblingManifest(manifestDir, entry.source) });
      }
    }
    moduleDoc?.delete("sources");
    const manifest = expandAndInlineIncludes(serializeManifestDocs(docs), manifestDir);
    const build: RootBuild = {
      scope: rootScopeOf(path.resolve(root ?? key)),
      modules: new Map(),
      deriving: new Set(),
    };
    return (await this.buildContents(key, manifest, sources, siblings, build, true)).billOfMaterials;
  }

  /**
   * What a module's payload is made of, before anything is read or framed: the
   * claims, the partition, every built file and the record its producers
   * reported. Publishing and derivation share it, so they agree by construction.
   */
  private async buildContents(
    manifestPath: string,
    manifest: string,
    sources: ModuleSource[],
    siblings: readonly { manifestPath: string }[],
    build: RootBuild,
    fromPins: boolean,
  ): Promise<{
    partition: Partition;
    built: Map<string, Uint8Array>;
    buildInputs: Set<string>;
    staged: ReturnType<typeof stagedEntriesOf>;
    billOfMaterials: ModuleBillOfMaterials;
  }> {
    const manifestDir = path.dirname(manifestPath);
    const isRoot = manifestPath === build.scope.manifestPath;

    const native = readNativeFiles(manifest, manifestDir);
    const assetPatterns = readAssetPatterns(manifest);
    const claims = expandDirectoryClaims(
      manifestDir,
      collectModuleFileClaims(manifest),
      fromPins ? stagedModuleFiles(native, { patterns: assetPatterns, sources }) : [],
    );
    const staged = stagedEntriesOf(sources);
    await assertNamedFiles(manifestDir, native, claims, assetPatterns, sources, staged, fromPins);
    // A notice and a staged file ship because their source names them, as if
    // `files:` selected them; each is claimed, so the partition places it.
    const notices = sources.flatMap((source) => source.notices);
    // The module's own license ships the same way, so an artifact carries the
    // text its `metadata.license` names.
    // A library nested as a file shares its directory with another module, whose
    // license it is, so it ships none of its own.
    const sharesDirectory = !isRoot && path.basename(manifestPath) !== DEFAULT_MANIFEST_FILENAME;
    const license =
      !sharesDirectory && fs.existsSync(path.join(manifestDir, MODULE_LICENSE_FILE))
        ? [MODULE_LICENSE_FILE]
        : [];
    // A nested library's directory belongs to it: this module's patterns leave
    // it out, so nothing ships twice.
    const nestedDirs = ownedNestedDirectories(build.scope, manifestDir).map((dir) =>
      path.relative(manifestDir, dir).split(path.sep).join("/") + "/",
    );
    const selected = [
      ...new Set([
        ...selectFiles(manifestDir, readFilesPatterns(manifest), { links: true }).filter(
          (rel) => !nestedDirs.some((dir) => rel.startsWith(dir)),
        ),
        ...license,
        ...notices,
        ...staged.keys(),
      ]),
    ].sort();
    const declared = [
      ...selected,
      ...claims.map((claim) => claim.path),
      ...native.map((entry) => entry.path),
    ];
    assertSidecarNamesFree(claims, declared);
    assertNoticeNamesFree(claims, declared);
    assertRecordPathFree(declared);
    const browser = await buildBrowserClaims(manifestDir, claims, this.options.cacheRoot);
    const built = new Map<string, Uint8Array>(browser.files);
    const buildInputs = new Set<string>(browser.inputs);

    // Every code entry point is BUILT, not read: `path=` names a gitignored
    // artifact that may not exist at all on a fresh clone, and reading a stale
    // one would digest and ship bytes other than the source the manifest says
    // they came from. A library entry point is built exactly like a controller
    // one — it is the same bundle, differing only in who imports it.
    //
    // This runs BEFORE the payload guard, because the guard's job is to reject a
    // file that will not be there when the artifact is read — and an entry point
    // this loop just produced WILL be there. Checking first was a latent break:
    // on a checkout with no `.mjs` files, publish refused before the builder ran
    // and told the author to run a build step this design removed.
    const externals = siblingLibrariesOf(siblings);
    const bundles: BundleProduct[] = [...browser.bundles];
    const beside = new Map<string, readonly string[]>(browser.beside);
    for (const claim of claims) {
      if (claim.role !== "controller" && claim.role !== "library") continue;
      if (!claim.localPath) continue;
      // One build per entry point, even when several candidates name it: a
      // module's kinds are selected out of one bundle by PURL fragment, and
      // building it once per fragment would be the same bytes N times.
      if (built.has(claim.path)) continue;
      const entry = path.resolve(manifestDir, claim.localPath);
      if (!fs.existsSync(entry)) {
        throw new Error(
          `${claim.role} source '${claim.localPath}' does not exist (from ${claim.origin}).`,
        );
      }
      const bundle = await buildControllerBundle(
        entry,
        this.options.cacheRoot,
        externals.filter((library) => library.format === claim.selector.format),
        { portable: true },
      );
      built.set(claim.path, fs.readFileSync(bundle.path));
      if (bundle.notices) {
        built.set(noticesPathOf(claim.path), fs.readFileSync(bundle.notices));
        beside.set(claim.path, [noticesPathOf(claim.path)]);
      }
      bundles.push({ path: claim.path, contributors: bundle.contributors });
      for (const input of bundle.inputs) buildInputs.add(input);
    }

    // Last, since only the builds know which files they put beside an entry.
    const partition = partitionLayers(claims, selected, assetPatterns, native, beside);

    const billOfMaterials = await assembleModuleRecord({
      subject: recordSubjectOf(findModuleDoc(
        parseAllDocuments(manifest, { customTags: defaultCustomTags() }),
      )?.toJSON()),
      partition,
      claims,
      native,
      sources,
      bundles,
      publishRoot: build.scope.dir,
    });
    return { partition, built, buildInputs, staged, billOfMaterials };
  }

  private async buildModule(manifestPath: string, build: RootBuild): Promise<ModulePayload> {
    const manifestDir = path.dirname(manifestPath);
    const { text: manifest, relativeImports, siblings, authoredPins, sources } =
      await this.transformManifest(manifestPath, build);
    const fromPins = (this.options.stagedFiles ?? "pins") === "pins";
    const { partition, built, buildInputs, staged, billOfMaterials } = await this.buildContents(
      manifestPath,
      manifest,
      sources,
      siblings,
      build,
      fromPins,
    );

    // Built entry points exist once built; staged files, when read from their
    // pins, need not be on disk at all.
    assertWithinModule(
      manifestDir,
      partition.layers.flatMap((layer) => layer.files),
      new Set([...built.keys(), ...(fromPins ? staged.keys() : [])]),
    );

    // Read as the kind each file is on disk: a link ships as a link, a file with
    // an execute bit as executable, and both are in the layer's integrity. A
    // staged file read from its pin contributes exactly that line.
    const layers: BuiltLayer[] = [];
    for (const layer of partition.layers) {
      const files: LayerEntry[] = [];
      for (const rel of layer.files) {
        const content = built.get(rel);
        const stagedEntry = staged.get(rel)?.entry;
        const directory = layer.directories?.find((candidate) => candidate.path === rel);
        if (directory) {
          if (fromPins && stagedEntry?.kind === "directory") {
            files.push({ name: rel, directorySha256: stagedEntry.pin!.sha256 });
          } else {
            files.push(...(await directoryFiles(manifestDir, directory)));
          }
          continue;
        }
        if (content) {
          files.push({ name: rel, content });
        } else if (fromPins && stagedEntry?.kind === "link") {
          files.push({ name: rel, link: stagedEntry.target });
        } else if (fromPins && stagedEntry?.kind === "file") {
          // `assertNamedFiles` refused an unpinned one.
          files.push({ name: rel, sha256: stagedEntry.pin!.sha256, executable: stagedEntry.pin!.executable });
        } else if (stagedEntry?.kind === "file") {
          // `assertNamedFiles` verified the bytes against the pin, and the pin is
          // what declares the execute bit — a Windows checkout has none to read.
          const file = await readPayloadFile(manifestDir, rel);
          if (isPayloadLink(file)) throw new Error(`'${rel}' is staged as a file, but is a link on disk.`);
          files.push(stagedEntry.pin!.executable ? { name: rel, content: file.content, executable: true } : { name: rel, content: file.content });
        } else {
          files.push(await readPayloadFile(manifestDir, rel));
        }
      }
      layers.push({
        role: layer.role,
        ...(layer.selector ? { selector: layer.selector } : {}),
        files,
        ...(layer.directories ? { directories: layer.directories } : {}),
      });
    }
    // The record describes the layers above, so it is the last of them.
    layers.push(billOfMaterialsLayer(billOfMaterials.text));
    assertLayerEntries(manifestDir, layers);

    // The `layers:` index is part of the published manifest, so it is written
    // HERE and not by the transport at push time.
    //
    // A dependent's pin is a hash of this module's published `telo.yaml`, and
    // that hash is taken from what this builder returns. While the index was
    // injected during the push, the builder's manifest was never the published
    // one — so every sibling pin in the standard library named bytes that do
    // not exist at any registry, and each of those dependents failed to resolve
    // its dependency at load. Nothing caught it: the payload-drift gate compares
    // layer digests, which injection does not move, and the ledger's manifest
    // digest was taken pre-injection on both sides.
    //
    // The transport still owns the framing a `blob` digest covers, so the index
    // comes from it; publish re-frames the same layers and hard-fails if a
    // digest moved. A layer holding a pinned entry has no bytes to frame and
    // takes the stand-in `blob`; publish reads the staged bytes instead, so a
    // stand-in never reaches a registry.
    const transport = this.transportFor(manifestPath);
    const index: ArtifactLayer[] = [];
    for (const layer of layers) {
      if (!layer.files.some(isPinned)) {
        index.push(...(await transport.layerIndex([layer as PayloadLayer])));
        continue;
      }
      index.push({
        role: layer.role,
        ...(layer.selector ? { selector: layer.selector } : {}),
        blob: await pinnedLayerBlob(layer),
        integrity: await computeLayerIntegrity(layer),
      });
    }

    return {
      manifest: index.length > 0 ? injectLayerIndex(manifest, index) : manifest,
      layers,
      partition,
      billOfMaterials,
      buildInputs: [...buildInputs],
      recordedVersionFiles: billOfMaterials.versionInputs,
      relativeImports,
      nested: [],
      authoredPins,
    };
  }
}

/** A native directory's files as they ship: every one of them, a file of a
 *  directory that keeps no execute bit as a plain one. */
async function directoryFiles(manifestDir: string, directory: NativeDirectory): Promise<PayloadFile[]> {
  const names = await listPayloadFiles(path.join(manifestDir, directory.path));
  const files = await readPayloadFiles(manifestDir, names.map((name) => `${directory.path}/${name}`));
  return files.map((file) => (isPayloadLink(file) || directory.executeBits ? file : { name: file.name, content: file.content }));
}

/** What one root's build shares between the libraries shipping inside it. */
interface RootBuild {
  readonly scope: RootScope;
  /** Each nested library's payload, built once per root. */
  readonly modules: Map<string, Promise<ModulePayload>>;
  /** Nested manifests in flight, so a cycle is reported rather than awaited. */
  readonly deriving: Set<string>;
}

/**
 * The module-owned libraries this module's bundles must not inline, read off the
 * in-repo siblings it imports.
 *
 * Scoped to **relative** imports deliberately, which is the plan's own boundary:
 * a workspace sibling is on disk, so its declared specifier is part of this
 * commit and the bytes stay a pure function of it. A remote dependency's
 * manifest is not, and fetching one to decide whether a specifier is external
 * would make the published bundle depend on network state — the exact leak the
 * pin rules closed. A remote library is therefore inlined at publish, as it
 * always has been.
 */
function siblingLibrariesOf(
  relativeImports: readonly { manifestPath: string }[],
): Array<SiblingLibrary & { format: string }> {
  const out: Array<SiblingLibrary & { format: string }> = [];
  for (const entry of relativeImports) {
    if (!fs.existsSync(entry.manifestPath)) continue;
    const owner = readOwnerManifest(fs.readFileSync(entry.manifestPath, "utf8"));
    const siblingDir = path.dirname(entry.manifestPath);
    for (const candidate of owner.library) {
      out.push({
        specifier: candidate.specifier,
        ...(candidate.localPath
          ? { sourceDir: path.dirname(path.resolve(siblingDir, candidate.localPath)) }
          : {}),
        format: candidate.selector.format,
      });
    }
  }
  return out;
}

/** A relative `imports:` source resolved to the sibling's `telo.yaml`. Exported
 *  for `telo changed`, which walks the same relative-import edges to find what
 *  a manifest depends on without building anything they resolve to. */
export function resolveSiblingManifest(manifestDir: string, source: string): string {
  const resolved = path.resolve(manifestDir, source);
  try {
    if (fs.statSync(resolved).isDirectory()) {
      return path.join(resolved, DEFAULT_MANIFEST_FILENAME);
    }
  } catch {
    throw new Error(`import source '${source}' does not resolve to a file or directory on disk.`);
  }
  return resolved;
}

/** The on-disk path a manifest's published address stands for: a `telo.yaml`
 *  is its directory's index, so it stands for the directory; any other manifest
 *  stands for its own name without the extension (`example/app.yaml` →
 *  `example/app`). */
function addressedPath(manifestPath: string): string {
  if (path.basename(manifestPath) === DEFAULT_MANIFEST_FILENAME) return path.dirname(manifestPath);
  return path.join(path.dirname(manifestPath), path.parse(manifestPath).name);
}

/** A sibling import respelled as the sibling's addressed path relative to the
 *  importer's, `/`-separated — what a transport resolves against the importer's
 *  destination, which it treats as a directory. Respelling it is what lets a
 *  relative import inside `example/app.yaml`, published at `…/example/app`,
 *  resolve as it does on disk. */
function siblingAddressPath(manifestPath: string, siblingManifest: string): string {
  const relative = path.relative(addressedPath(manifestPath), addressedPath(siblingManifest));
  if (relative === "") {
    throw new Error(
      `'${manifestPath}' and its import '${siblingManifest}' would both publish to one address. ` +
        `A ${DEFAULT_MANIFEST_FILENAME} is addressed by its directory and any other manifest by ` +
        `its name without the extension, so rename or move one of them.`,
    );
  }
  return `./${relative.split(path.sep).join("/")}`;
}

function readSiblingVersion(siblingManifest: string, source: string): string {
  const first = parseAllDocuments(fs.readFileSync(siblingManifest, "utf8"), {
    customTags: defaultCustomTags(),
  })[0]?.toJSON() as { metadata?: { version?: unknown } } | undefined;
  const version = first?.metadata?.version;
  if (typeof version !== "string") {
    throw new Error(
      `import source '${source}' (resolved: '${siblingManifest}') has no metadata.version, ` +
        `which is what a canonicalized ref names it by.`,
    );
  }
  return version;
}
