import {
  defaultCustomTags,
  defaultRegistry,
  walkCelExpressions,
  type TemplatingEngineRegistry,
} from "@telorun/templating";
import type { ResourceManifest } from "@telorun/sdk";
import { PackageURL } from "packageurl-js";
import { parseAllDocuments } from "yaml";
import {
  ArtifactSelectorError,
  selectorFromQualifiers,
  selectorKey,
  type ArtifactSelector,
} from "./artifact-selector.js";
import { readBrowserEntries } from "./module-browser.js";
import { readLibraryCandidates } from "./module-library.js";
import { printedKindOf } from "./kind-spelling.js";

/**
 * One module-relative file a manifest names, and the artifact layer it belongs
 * to.
 *
 * The answer to "why is this file in the payload" for everything but `native:` entries (read by `native-entries.ts`), replacing two
 * derivations that happened to agree: publish used to re-parse the manifest with
 * PURL knowledge hardcoded into the CLI, and any second vocabulary — a tag that
 * embeds a file, say — would have had to be added there by hand. Here the
 * knowledge sits with whoever owns the syntax: a controller candidate is read by
 * this module, and a tagged value is read by the engine that owns its tag, via
 * `TemplatingEngine.fileClaims`. Publish maps role to layer and recognises
 * neither.
 *
 * Deliberately NOT hung off `analyze()`. That pass runs over a flattened,
 * import-inclusive manifest set, so its claims would mix in imported libraries'
 * files — whose paths are relative to *their* module and must never join this
 * artifact — and it would make packaging, today derivable offline from manifest
 * text, a product of resolving the whole import graph. This is per-module by
 * construction and needs nothing but the text.
 *
 * Browser-safe, like the rest of the analyzer: parsing and string work only, no
 * filesystem. Whether a claimed file EXISTS is a separate question, asked by the
 * Node-side caller that has a directory to look in.
 */
interface ClaimBase {
  /** Module-root-relative POSIX path — relative to the directory holding
   *  `telo.yaml`, never to the file the claim was written in. Publish inlines
   *  every `include:` partial into the published `telo.yaml`, so a
   *  per-file-relative path would change meaning in the artifact. */
  readonly path: string;
  /** Where the claim came from, for diagnostics: the PURL, or `!<tag>` and the
   *  path of the value that carried it. */
  readonly origin: string;
}

/**
 * A **discriminated union**, not one shape with optional fields: a controller
 * layer is one per selector and carries sibling patterns, and an assets layer is
 * neither. Optional fields on a single shape put the consumer one `!` away from
 * a crash inside `selectorKey` with no useful message, and let a producer emit a
 * controller claim with no selector that nothing would reject.
 */
export type ModuleFileClaim =
  | (ClaimBase & {
      readonly role: "library";
      readonly selector: ArtifactSelector;
      /** The bare specifier a consumer's bundle imports this entry point by. */
      readonly specifier: string;
      /** The source `path` was built from, as on a controller claim. */
      readonly localPath?: string;
    })
  | (ClaimBase & {
      readonly role: "controller";
      readonly selector: ArtifactSelector;
      /** Extra payload patterns that belong in the same layer as this claim —
       *  `.gitignore`-style globs over the selected files, matched by the
       *  caller, which is the side that knows what was selected. */
      readonly siblings: readonly string[];
      /** The source `path` was built from (`local_path=`), when the candidate
       *  names one. The release path builds the entry point rather than reading
       *  a prebuilt file, so it needs the source — and re-deriving it by parsing
       *  `origin` would put PURL knowledge back into the consumer, which is
       *  exactly what this module exists to hold. */
      readonly localPath?: string;
    })
  | (ClaimBase & {
      readonly role: "browser";
      /** `format: esm` plus the entry's `abi`. */
      readonly selector: ArtifactSelector;
      /** The import-map key the entry is served under. */
      readonly specifier: string;
      /** The source `path` is built from. The files built beside the entry —
       *  shared chunks, a stylesheet — are known only to the build, so the
       *  caller that runs it adds them to this claim's layer. */
      readonly localPath?: string;
      /** Bare specifiers the host supplies; entries declaring the identical
       *  set are one build. */
      readonly external: readonly string[];
      /** The export names the built entry must have. */
      readonly exports: readonly string[];
    })
  | (ClaimBase & {
      readonly role: "assets";
      /** The path may name a directory, claiming every file beneath it — which
       *  it is, and whether anything is there, is asked of the directory by the
       *  Node-side consumer that has one. */
      readonly directory?: boolean;
    });

/** `pkg:telo/local/<format>?path=…` — the bundled-controller delivery mode.
 *  Anything else (`pkg:npm`, `pkg:cargo`) fetches from its own ecosystem and
 *  contributes no layer. */
const BUNDLED_TYPE = "telo";
const BUNDLED_NAMESPACE = "local";

/** Qualifier naming extra files that belong in a controller's layer — what an
 *  entry point loads but the manifest cannot otherwise see (a `.wasm` beside its
 *  glue, a native library opened at runtime). */
const SIBLINGS_QUALIFIER = "siblings";

/** Normalize a `path=` / sibling value to the manifest-relative POSIX form the
 *  file selector returns, so membership is a string comparison. */
function normalizeRelative(value: string): string {
  return value.replace(/^\.\//, "").replace(/\\/g, "/");
}

/** Bundled-controller claims from one document's `controllers:` list. */
function controllerClaims(json: unknown): ModuleFileClaim[] {
  const candidates = (json as { controllers?: unknown } | null)?.controllers;
  if (!Array.isArray(candidates)) return [];
  const claims: ModuleFileClaim[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    let parsed: PackageURL;
    try {
      parsed = PackageURL.fromString(candidate);
    } catch {
      // Not a parseable PURL — claim collection is not the place to reject it;
      // the analyzer's own validation and the controller loader both report it
      // with better context.
      continue;
    }
    if (parsed.type !== BUNDLED_TYPE || parsed.namespace !== BUNDLED_NAMESPACE) continue;
    const entry = parsed.qualifiers?.path;
    if (typeof entry !== "string" || entry === "") continue;
    const localPath = parsed.qualifiers?.local_path;
    claims.push({
      role: "controller",
      path: normalizeRelative(entry),
      selector: selectorFromQualifiers(parsed.name, parsed.qualifiers, `controller "${candidate}"`),
      siblings: String(parsed.qualifiers?.[SIBLINGS_QUALIFIER] ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter((p) => p !== ""),
      ...(typeof localPath === "string" && localPath !== ""
        ? { localPath: normalizeRelative(localPath) }
        : {}),
      origin: candidate,
    });
  }
  return claims;
}

/** The library entry points one document's `library:` block names. Unlike a
 *  controller entry — reached only when this module's own kinds instantiate —
 *  this one is what a *sibling* resolves a bare specifier to, which is why it
 *  gets its own layer rather than riding in the controller layer: a consumer
 *  must reach it without loading this module's controllers. */
function libraryClaims(json: unknown): ModuleFileClaim[] {
  return readLibraryCandidates(json).candidates.map((candidate) => ({
    role: "library",
    path: candidate.path,
    selector: candidate.selector,
    specifier: candidate.specifier,
    ...(candidate.localPath ? { localPath: candidate.localPath } : {}),
    origin: candidate.origin,
  }));
}

/** The browser entries one document's `exports.browser:` block names. */
function browserClaims(json: unknown): ModuleFileClaim[] {
  return readBrowserEntries(json).entries.map((entry) => ({
    role: "browser",
    path: entry.path,
    selector: entry.selector,
    specifier: entry.specifier,
    ...(entry.localPath ? { localPath: entry.localPath } : {}),
    external: entry.external,
    exports: entry.exports,
    origin: entry.origin,
  }));
}

/** Claims contributed by tagged values, asked of the engine that owns each tag.
 *  The walk reaches every tagged scalar in the document, so an engine that
 *  embeds files is discovered wherever its tag was written.
 *
 *  The layer role is assigned HERE, not by the engine: an engine reports what it
 *  embeds, and which layer that belongs in is this module's vocabulary. A file a
 *  tag embeds is read only when the resource holding it is created, so `assets`
 *  — the lazily-fetched layer — is what it is. */
function taggedClaims(json: unknown, registry: TemplatingEngineRegistry): ModuleFileClaim[] {
  const claims: ModuleFileClaim[] = [];
  walkCelExpressions(json, "", (source, path, engineName) => {
    const engine = registry.get(engineName);
    for (const claim of engine?.fileClaims?.(source) ?? []) {
      claims.push({
        role: "assets",
        path: claim.path,
        origin: `!${engineName} at '${path}'`,
        ...(claim.directory ? { directory: true } : {}),
      });
    }
  });
  return claims;
}

/** Identity of a claim for de-duplication: the same file claimed twice by two
 *  resources is one file in one layer. Role and selector are part of it because
 *  a file two controller candidates both claim is genuinely copied into each of
 *  their layers — dropping one would leave a platform's layer short a file it
 *  declared it needs. */
function claimKey(claim: ModuleFileClaim): string {
  const selector = claim.role === "assets" ? "" : selectorKey(claim.selector);
  return `${claim.role}\0${selector}\0${claim.path}`;
}

/**
 * Every module-relative file the manifest names, from every syntax that can name
 * one.
 *
 * `manifestText` is one module's `telo.yaml`. Publish passes the text it is
 * about to ship — i.e. after `include:` partials have been inlined — but the
 * answer does not depend on that: claims are root-relative, so collecting them
 * before or after inlining gives the same set.
 */
export function collectModuleFileClaims(
  manifestText: string,
  registry: TemplatingEngineRegistry = defaultRegistry(),
): ModuleFileClaim[] {
  return collectDocumentFileClaims(
    parseAllDocuments(manifestText, { customTags: defaultCustomTags() }).map(
      (doc) => doc.toJSON() as unknown,
    ),
    registry,
  );
}

/** A claim, with the document that made it when the caller knows which. */
export interface LocatedClaim {
  readonly claim: ModuleFileClaim;
  /** `<kind>/<name>` of the declaring document. */
  readonly where?: string;
}

/**
 * The claims one module's own documents make, out of an analysis set that also
 * holds its dependencies' documents. A document whose candidate selector cannot
 * be read contributes none — `validateModuleArtifact` reports it.
 */
export function moduleDocumentClaims(
  manifests: readonly ResourceManifest[],
  moduleName: string | undefined,
  registry: TemplatingEngineRegistry = defaultRegistry(),
): LocatedClaim[] {
  const out: LocatedClaim[] = [];
  for (const doc of manifests) {
    const metadata = (doc.metadata ?? {}) as Record<string, unknown>;
    const docModule =
      typeof metadata.module === "string"
        ? metadata.module
        : doc.kind === "Telo.Application" || doc.kind === "Telo.Library"
          ? metadata.name
          : undefined;
    if (docModule !== moduleName) continue;
    let claims: ModuleFileClaim[];
    try {
      claims = collectDocumentFileClaims([doc], registry);
    } catch (err) {
      if (err instanceof ArtifactSelectorError) continue;
      throw err;
    }
    const where = `${printedKindOf(doc)}/${typeof metadata.name === "string" ? metadata.name : "(unnamed)"}`;
    for (const claim of claims) out.push({ claim, where });
  }
  return out;
}

/** The same claims, from one module's already-parsed documents — the form the
 *  analysis pass holds. */
export function collectDocumentFileClaims(
  docs: readonly unknown[],
  registry: TemplatingEngineRegistry = defaultRegistry(),
): ModuleFileClaim[] {
  const seen = new Set<string>();
  const claims: ModuleFileClaim[] = [];
  for (const json of docs) {
    for (const claim of [
      ...libraryClaims(json),
      ...browserClaims(json),
      ...controllerClaims(json),
      ...taggedClaims(json, registry),
    ]) {
      const key = claimKey(claim);
      if (seen.has(key)) continue;
      seen.add(key);
      claims.push(claim);
    }
  }
  return claims;
}
