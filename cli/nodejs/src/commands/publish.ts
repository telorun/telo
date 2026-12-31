import * as fs from "fs";
import { PackageURL } from "packageurl-js";
import * as path from "path";
import { fileURLToPath } from "url";
import { DEFAULT_MANIFEST_FILENAME, DiagnosticSeverity, Loader, PUBLISH_BLOCKING_CODES, TELO_SURFACE_VERSION, analyzeLoadedGraph, declaringVersion, isBuiltinVocabularyRoot, isModuleKind, rangeAccepts, readModuleSources, readRequires, readRestrictions, sourceFailureOf, splitIntegrity, upperBound, type AnalysisDiagnostic, type LoadedGraph } from "@telorun/analyzer";
import { LocalFileSource, defaultTransportRegistry, resolveCacheRoot } from "@telorun/kernel";
import { defaultCustomTags } from "@telorun/templating";
import { parseAllDocuments } from "yaml";
import { fetchManifestHash } from "../manifest-hash.js";
import { readManifestFile } from "../manifest-file.js";
import {
  PublishFailure,
  publishFailureReport,
  type PublishFailureCode,
  type PublishFailureReport,
} from "../publish-failure.js";
import type { Argv } from "yargs";
import { findModuleDoc, importSourceRefs } from "./manifest-imports.js";
import { readOwnerVersion } from "../bundle/manifest-text.js";
import {
  describeVersionSkew,
  isPublished,
  ownedNpmPackages,
  publishPackage,
} from "../release/npm-controller-package.js";
import { pushableLayers, type BuiltLayer } from "../bundle/built-layers.js";
import { builtinVocabularyPayload } from "../bundle/builtin-vocabulary-payload.js";
import { ModulePayloadBuilder, type ModulePayload, type NestedModulePayload } from "../bundle/module-payload.js";
import { describePartition, type Partition } from "../bundle/partition-layers.js";
import { describeUnattributed, type UnattributedInput } from "../bundle/module-bill-of-materials.js";
import { checkPublishedPin, describePinMove, manifestPin } from "../bundle/payload-drift.js";
import { parseAnnotationFlags } from "../publish-annotations.js";
import { CommitHistoryReader } from "../commit-reachability/commit-history.js";
import {
  checkDeclaredRevisions,
  declaredRevisions,
  SOURCE_REVISION_UNREACHABLE,
} from "../commit-reachability/declared-revisions.js";
import { createLogger, formatAnalysisDiagnostics, type Logger } from "../logger.js";
import { outEmit, outErrLine, outLine } from "../output.js";
import type { BumpLevel, ParsedController } from "../publishers/interface.js";
import { getPublisher } from "../publishers/registry.js";
import type { CliRunner } from "../release/floor-measurement.js";
import { workspaceAssignment, type RegistryRungs, type WorkspaceAssignment } from "../release/targets.js";
import type { DiscoveredModule } from "../release/workspace.js";
import { PublishRegistration, type PublishRegistrationContext } from "../hub/publish-registration.js";
import { unreadablePackageHint, type Registration } from "../hub/registration.js";
import { publishedTeloVersions, unpublishedRestrictionBound, verifyFloor } from "../release/verify-requires.js";

// The manifest-text transforms moved to `bundle/manifest-text.ts` so `telo
// release` computes the published bytes the same way this command does. Kept
// exported here because they were part of this module's surface.
export {
  expandAndInlineIncludes,
  readAssetPatterns,
  readFilesPatterns,
} from "../bundle/manifest-text.js";

// ---------------------------------------------------------------------------
// PURL parsing
// ---------------------------------------------------------------------------

function parsePurl(purl: string, manifestDir: string): ParsedController | null {
  let parsed: ReturnType<typeof PackageURL.parseString>;
  try {
    parsed = PackageURL.parseString(purl);
  } catch {
    return null;
  }

  const [type, namespace, name, versionSpec, qualifiers] = parsed;
  const entry = parsed[5] ?? "";

  const localPathRel = (qualifiers as any)?.get("local_path");
  if (!localPathRel) return null;
  if (!type || !name) return null;

  // Reconstruct the package name as it appears in the PURL (e.g. "@telorun/run")
  const packageName = namespace ? `${namespace}/${name}` : name;

  return {
    purl,
    type,
    packageName,
    versionSpec: versionSpec ?? "",
    localPath: path.resolve(manifestDir, localPathRel),
    entry,
  };
}

/** Extract every unique local_path controller from all YAML documents in the file */
function extractControllers(content: string, manifestDir: string): ParsedController[] {
  const seen = new Set<string>();
  const result: ParsedController[] = [];

  for (const m of content.matchAll(/^\s*-\s+(pkg:[^\s]+)/gm)) {
    const purl = m[1].trim();
    if (seen.has(purl)) continue;
    seen.add(purl);
    const parsed = parsePurl(purl, manifestDir);
    if (parsed) result.push(parsed);
  }

  return result;
}

/** Bump the version field in the first YAML document's metadata block */
function bumpModuleVersion(
  content: string,
  level: BumpLevel,
): { content: string; from: string; to: string } | null {
  const match = content.match(/^(\s{2,4}version:\s*)(\d+\.\d+\.\d+)/m);
  if (!match) return null;

  const parts = match[2].split(".").map(Number) as [number, number, number];
  if (level === "major") {
    parts[0]++;
    parts[1] = 0;
    parts[2] = 0;
  } else if (level === "minor") {
    parts[1]++;
    parts[2] = 0;
  } else {
    parts[2]++;
  }

  const newVersion = parts.join(".");
  return {
    content: content.replace(match[0], `${match[1]}${newVersion}`),
    from: match[2],
    to: newVersion,
  };
}

/** Rewrite all PURL version specs for a given packageName to an exact static version */
function rewritePurls(content: string, packageName: string, newVersion: string): string {
  // Escape special regex chars in the package name (handles @scope/name)
  const escapedName = packageName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content.replace(
    new RegExp(`(pkg:[^/]+/${escapedName}@)[^?#]+(\\?[^#]*)?(#[^\\s]*)?`, "g"),
    (_, prefix, qs, frag) => `${prefix}${newVersion}${qs ?? ""}${frag ?? ""}`,
  );
}

// ---------------------------------------------------------------------------
// Import pin verification
//
// Pinning is authoring-time work now: `telo install` / `telo upgrade` write a
// dependency's integrity beside its ref, and the payload builder REFUSES a
// remote import that carries none. What is left for publish is the other half —
// checking that the hash the author committed still describes what the origin
// serves.
//
// It replaced a best-effort fetch-and-pin. That branch decided the published
// bytes from network reachability, and swallowed an unresolvable import into a
// silently unpinned artifact — an importer's Merkle chain quietly missing a link.
// ---------------------------------------------------------------------------

/** Exported under a test-only name because the check is publish-internal but
 *  its regression — a comparison that silently never ran — is only observable
 *  through it. */
export const verifyImportPinsForTest = verifyImportPins;

async function verifyImportPins(payload: ModulePayload, log: Logger): Promise<void> {
  for (const { alias, ref, integrity } of payload.authoredPins) {
    let actual: string;
    try {
      actual = await fetchManifestHash(ref);
    } catch (err) {
      throw new PublishFailure(
        "import_unreachable",
        `import '${alias}' (${ref}) could not be read to verify its pin: ` +
          `${err instanceof Error ? err.message : String(err)}`,
        { alias, ref },
      );
    }
    if (actual !== integrity) {
      throw new PublishFailure(
        "import_pin_mismatch",
        `import '${alias}' is pinned to ${integrity}, but ${ref} now serves ${actual}. ` +
          `A pin is what makes this artifact reproducible, so publishing over the disagreement ` +
          `would embed a claim that is already false. Re-pin with \`telo upgrade\` if the move ` +
          `is intended.`,
        { alias, ref },
      );
    }
    stepOk(log, "pin", `${alias} verified`);
  }
}

/** Exported under a test-only name, as `verifyImportPinsForTest` is. */
export const verifySiblingPinsForTest = verifySiblingPins;

/**
 * Every sibling a relative import canonicalized to is published, and serves the
 * `telo.yaml` its pin was derived from.
 *
 * A sibling's pin is a hash of the manifest built from the working copy, so a
 * sibling republished — or never bumped — with other bytes under the same
 * version would leave this artifact naming bytes the registry does not serve.
 * Asked only before a real push: under `--dry-run`, and while a release is
 * planned, a sibling published earlier in the same batch is not at the registry
 * yet.
 */
async function verifySiblingPins(payload: ModulePayload, log: Logger): Promise<void> {
  // Every unpublished sibling is named, not only the first: the remedy is to
  // publish them, and a reader told one at a time publishes one at a time.
  const unpublished: string[] = [];
  for (const { alias, ref, integrity } of payload.relativeImports) {
    let served: string;
    try {
      served = await fetchManifestHash(ref);
    } catch (err) {
      outErrLine(
        log.err.error("error") +
          `  relative import canonicalized to '${ref}', which does not resolve at its published ` +
          `location — publish the sibling first. Cause: ${err instanceof Error ? err.message : String(err)}`,
      );
      unpublished.push(ref);
      continue;
    }
    if (served !== integrity) {
      throw new PublishFailure(
        "import_pin_mismatch",
        `import '${alias}' is pinned to ${integrity}, the manifest the working copy builds for it, ` +
          `but ${ref} serves ${served}. Its bytes changed under a version already published, so ` +
          `this artifact would name a manifest the registry does not serve — give the sibling a new ` +
          `metadata.version (\`telo release status\` / \`apply\` in a release workspace) and publish ` +
          `it first.`,
        { alias, ref },
      );
    }
    stepOk(log, "pin", `${alias} verified`);
  }
  if (unpublished.length > 0) {
    throw new PublishFailure(
      "sibling_not_published",
      `${unpublished.length} imported sibling${unpublished.length !== 1 ? "s do" : " does"} not resolve at ` +
        `${unpublished.length !== 1 ? "their" : "its"} published location — publish ${unpublished.length !== 1 ? "them" : "it"} first`,
      { refs: unpublished },
    );
  }
}

/**
 * The payload builder a publish reads: staged files from disk, and — for a
 * module of a release workspace — siblings at their assigned destinations.
 */
export function publishPayloadBuilder(
  filePath: string,
  assignment: WorkspaceAssignment | null,
): ModulePayloadBuilder {
  return new ModulePayloadBuilder({
    cacheRoot: resolveCacheRoot(filePath) ?? path.join(path.dirname(filePath), ".telo"),
    // The bytes that ship: every staged file verified against its pin and
    // framed, so each `blob` and every sibling pin is the registry's.
    stagedFiles: "disk",
    ...(assignment ? { assigned: assignment.assigned } : {}),
  });
}

/**
 * Refuse a destination the release workspace does not assign to the module.
 *
 * Every import of the module in the workspace is written as its assigned ref,
 * so pushing it anywhere else publishes an artifact nothing names.
 */
function refuseUnassignedDestination(
  assignment: WorkspaceAssignment,
  destination: string,
  log: Logger,
): PublishOutcome | undefined {
  const errors = assignment.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  if (errors.length > 0) {
    for (const error of errors) outErrLine(`${log.err.error(error.code)}  ${error.message}`);
    return refused(
      "publish_failed",
      `the release workspace's publish destinations cannot be resolved: ${errors[0]!.message}`,
    );
  }
  const assigned = assignment.destination!;
  if (destination.replace(/\/+$/, "") === assigned) return undefined;
  const message =
    `${assignment.module.key} publishes to '${assigned}', the destination telo-workspace.yaml ` +
    `assigns it, but '${destination}' was given. Every import of it in the workspace is written ` +
    `as the assigned ref, so an artifact pushed elsewhere is one nothing names — publish to ` +
    `'${assigned}', or change the module's registry in telo-workspace.yaml.`;
  outErrLine(log.err.error("error") + `  ${message}`);
  return refused("destination_mismatch", message, {
    module: assignment.module.key,
    given: destination,
    assigned,
  });
}

/** The cascade rungs a publish has: no `--registry` flag, the variable. */
function publishRegistryRungs(): RegistryRungs {
  return process.env.TELO_OCI_REGISTRY ? { env: process.env.TELO_OCI_REGISTRY } : {};
}


// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const STEP_WIDTH = 9; // "publish  " column width

function step(log: Logger, label: string, status: string) {
  outLine(`    ${label.padEnd(STEP_WIDTH)}${status}`);
}

function stepOk(log: Logger, label: string, detail?: string) {
  step(log, label, log.ok("✓") + (detail ? `  ${detail}` : ""));
}

function stepWarn(log: Logger, label: string, detail: string) {
  step(log, label, log.warn("skipped") + `  ${detail}`);
}

function stepDry(log: Logger, label: string, detail: string) {
  step(log, label, log.dim(`dry-run  ${detail}`));
}

/**
 * Verify the entry module's declared `requires.telo` floor before publishing it.
 *
 * Refusals first, before anything runs: a manifest holding `>=unreleased` (in
 * `requires.telo` or a `restrictions:` entry) names a release that has not
 * happened, and a `requires.telo` with an upper bound is a ceiling the grammar
 * moved to `restrictions:`. Then the published CLI is run at the floor over the
 * measurement copy, failing in opposite directions on purpose:
 *
 *  - **A refuted floor is fatal.** The CLI ran and rejected the manifest, so the
 *    declaration is false and publishing it would put a claim in the registry
 *    that `upgrade` and every consumer's load gate then act on.
 *  - **An unverifiable one warns.** A CLI that could not be installed leaves the
 *    claim unproven, not disproven, and blocking a publish on registry
 *    reachability trades one failure for a worse one.
 *  - **A floor above everything published is fatal**: npm publishes before
 *    modules, so a missing floor means the release is out of order.
 */
export async function verifyDeclaredRequirements(
  filePath: string,
  graph: LoadedGraph,
  log: Logger,
  listPublished: () => Promise<string[] | null> = publishedTeloVersions,
  runner?: CliRunner,
): Promise<boolean> {
  const ownerDoc = graph.entry.owner.manifests.find(
    (m) => m?.kind === "Telo.Application" || m?.kind === "Telo.Library",
  ) as unknown as Record<string, unknown> | undefined;
  if (!ownerDoc) return true;
  const shown = path.relative(process.cwd(), filePath) || filePath;

  const requires = readRequires(ownerDoc);
  const ceiling = requires.issues.find((issue) => issue.ceiling);
  if (ceiling) {
    outErrLine(`${log.err.error("error")}  ${shown}: ${ceiling.message}`);
    return false;
  }
  const waiting = (at: string) =>
    outErrLine(
      `${log.err.error("error")}  ${shown} holds '>=unreleased' at ${at}; publish after \`telo release apply\` has written the line version that carries it.`,
    );
  if (requires.block.telo?.unreleased) {
    waiting("requires.telo");
    return false;
  }
  const restrictions = readRestrictions(ownerDoc).entries;
  const entry = restrictions.find((e) => e.requires.telo?.unreleased);
  if (entry) {
    waiting(`restrictions[${entry.index}].requires.telo`);
    return false;
  }
  const unresolvedCeiling = restrictions.find((e) => e.requires.telo?.unreleasedCeiling);
  if (unresolvedCeiling) {
    outErrLine(
      `${log.err.error("error")}  ${shown} holds '<unreleased' at restrictions[${unresolvedCeiling.index}].requires.telo; ` +
        `publish after \`telo release apply\` has written the line version that carries it.`,
    );
    return false;
  }
  // `metadata.version` names the document being published, so a bounded range admitting it
  // would claim the version it ships.
  const declaring = declaringVersion(ownerDoc);
  const naming = restrictions.find(
    (e) => e.versions && upperBound(e.versions) && declaring !== undefined && rangeAccepts(e.versions, declaring),
  );
  if (naming) {
    outErrLine(
      `${log.err.error("error")}  ${shown}: restrictions[${naming.index}].versions '${naming.versions!.raw}' names the ` +
        `version being published; leave the upper bound off to cover it.`,
    );
    return false;
  }

  // The published list is fetched BEFORE the floor runs, so a floor naming a
  // version that does not exist yet is reported as pending rather than spawning
  // an `npx` that can only ETARGET. Memoized process-wide, so publishing the
  // whole standard library asks once.
  const published = await listPublished();
  const missing = unpublishedRestrictionBound(restrictions, published, TELO_SURFACE_VERSION);
  if (missing) {
    outErrLine(
      `${log.err.error("error")}  ${shown}: restrictions[${missing.index}].requires.telo names ` +
        `${missing.bound}, which is not a published telo version. A bound must name a release ` +
        `that exists — a bound nothing can run is a bound nothing can verify.`,
    );
    return false;
  }
  if (published === null && restrictions.some((e) => e.requires.telo)) {
    stepWarn(log, "requires", "could not reach npm to check the telo bounds of restrictions:");
  }
  const outcome = await verifyFloor(filePath, fs.readFileSync(filePath, "utf8"), {
    currentVersion: TELO_SURFACE_VERSION,
    publishedVersions: published,
    runner,
  });
  switch (outcome.status) {
    case "none":
      // Absent means no requirement — correct when every telo that reads
      // `requires:` accepts the module.
      return true;
    case "failed":
      outErrLine(
        `${log.err.error("error")}  requires.telo '${outcome.floor}' is not true: telo ` +
          `${outcome.reading}. Raise the floor to a version that accepts the manifest, or stop ` +
          `using the syntax that version cannot read.`,
      );
      return false;
    case "pending":
      outErrLine(
        `${log.err.error("error")}  requires.telo '${outcome.floor}' needs a telo release that is ` +
          `not published, and no ${outcome.floor.slice(2)}-rc.N candidate CLI of that surface is ` +
          `either — the latest is ${outcome.latestPublished}. Publish the CLI release or a ` +
          `candidate that carries it first, or lower the floor to a version that exists.`,
      );
      return false;
    case "unavailable":
      stepWarn(log, "requires", `could not verify telo ${outcome.floor} (${outcome.reason})`);
      return true;
    case "passed":
      stepOk(log, "requires", `telo ${outcome.floor} verified at ${outcome.checkedWith}`);
      return true;
  }
}

/**
 * Every revision a `sources:` block in the artifact declares — the root's and each
 * library nested inside its directory — checked against its repository's
 * history, since the record makes each one what OSV is asked about. Resolves with
 * the refusals, empty when every revision is reachable.
 */
export async function verifyDeclaredRevisions(
  filePath: string,
  graph: LoadedGraph,
  reader: CommitHistoryReader = new CommitHistoryReader(),
): Promise<AnalysisDiagnostic[]> {
  const root = path.dirname(path.resolve(filePath));
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const module of graph.modules.values()) {
    const source = module.owner.source;
    const local = source.startsWith("file:") ? fileURLToPath(source) : path.isAbsolute(source) ? source : undefined;
    if (!local) continue;
    const relative = path.relative(root, local);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    const doc = module.owner.manifests.find((m) => m && isModuleKind(String(m.kind))) as
      | { kind: string; metadata?: { name?: unknown } }
      | undefined;
    if (!doc) continue;
    const findings = await checkDeclaredRevisions(declaredRevisions(readModuleSources(doc).sources), reader);
    for (const finding of findings) {
      diagnostics.push({
        severity: DiagnosticSeverity.Error,
        code: finding.code,
        source: "telo-publish",
        message: finding.message,
        data: { resource: { kind: doc.kind, name: String(doc.metadata?.name) }, filePath: source, path: finding.path },
      });
    }
  }
  return diagnostics;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

// ---------------------------------------------------------------------------
// Main per-manifest publish
// ---------------------------------------------------------------------------

/** What one manifest's publish produced: whether it succeeded, and the complete
 *  annotation set it pushed (or would push, under `--dry-run`) once that set was
 *  known. */
type PublishOutcome =
  | {
      ok: true;
      annotations: Record<string, string>;
      /** The module's `metadata.version`, when it declares one. */
      version?: string;
      /** The pin of the published `telo.yaml`: what an import of it verifies. */
      integrity: string;
      /** The pushed artifact's content digest. Absent under `--dry-run`. */
      digest?: string;
      /** This version was already published with exactly these bytes. */
      identical: boolean;
      /** The release workspace module that was pushed, and where to. */
      released?: { module: DiscoveredModule; ref: string };
    }
  | { ok: false; error: PublishFailureReport };

function refused(
  code: PublishFailureCode,
  message: string,
  details?: Record<string, unknown>,
): PublishOutcome {
  return { ok: false, error: { code, message, ...(details ? { details } : {}) } };
}

async function publishOne(
  filePath: string,
  destination: string,
  bump: BumpLevel | undefined,
  dryRun: boolean,
  skipControllers: boolean,
  authoredAnnotations: Readonly<Record<string, string>>,
  log: Logger,
  revisions?: CommitHistoryReader,
): Promise<PublishOutcome> {
  // A directory argument resolves to its telo.yaml — standard Telo path
  // resolution, matching `run` / `check` (LocalFileSource stats a dir → telo.yaml).
  try {
    if (fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, DEFAULT_MANIFEST_FILENAME);
    }
  } catch {
    outErrLine(log.err.error("error") + `  Cannot read file: ${filePath}`);
    return refused("module_not_found", `Cannot read file: ${filePath}`);
  }

  let content: string;
  try {
    content = readManifestFile(filePath);
  } catch (err) {
    const failure = sourceFailureOf(err);
    const message = failure?.textProblem ? failure.message : `Cannot read file: ${filePath}`;
    outErrLine(log.err.error("error") + `  ${message}`);
    return refused(failure?.textProblem ? "manifest_invalid" : "module_not_found", message);
  }

  // The built-in vocabulary of a telo release is published as the release
  // rendered it: read by its own reader, never analyzed, built or rewritten.
  if (isBuiltinVocabularyRoot(parseAllDocuments(content, { customTags: defaultCustomTags() })[0]?.toJSON())) {
    if (bump) {
      outErrLine(log.err.error("error") + "  --bump does not apply: an archive's version is its release's.");
      return refused("manifest_invalid", "--bump does not apply: a built-in vocabulary archive's version is its release's");
    }
    outLine(`\n  ${log.dim("manifest")}`);
    let payload;
    try {
      payload = await builtinVocabularyPayload(filePath, destination);
    } catch (err) {
      outErrLine(log.err.error("error") + `  ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, error: publishFailureReport(err) };
    }
    stepOk(log, "check", `built-in vocabulary of telo ${payload.version}`);
    return pushManifest(destination, payload.manifest, payload.layers, payload.partition, {
      dryRun,
      authoredAnnotations,
      log,
      beforePush: async () => undefined,
    });
  }

  // A module of a release workspace publishes where the workspace assigns it,
  // decided before anything is built or pushed.
  let assignment: WorkspaceAssignment | null;
  try {
    assignment = workspaceAssignment(filePath, publishRegistryRungs());
  } catch (err) {
    outErrLine(log.err.error("error") + `  ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, error: publishFailureReport(err) };
  }
  if (assignment) {
    const refusal = refuseUnassignedDestination(assignment, destination, log);
    if (refusal) return refusal;
  }

  const manifestDir = path.dirname(filePath);
  const controllers = extractControllers(content, manifestDir);

  // Deduplicate by resolved localPath so each package is processed once
  const byLocalPath = new Map<string, ParsedController>();
  for (const c of controllers) {
    if (!byLocalPath.has(c.localPath)) byLocalPath.set(c.localPath, c);
  }

  const uniqueControllers = skipControllers ? [] : Array.from(byLocalPath.values());

  // --- Controller packages ---
  for (const ctrl of uniqueControllers) {
    const publisher = getPublisher(ctrl.type);

    outLine(`\n  ${log.dim(ctrl.packageName)}`);

    if (!publisher) {
      step(log, "publish", log.warn("skipped") + `  no publisher for type "${ctrl.type}"`);
      continue;
    }

    if (!fs.existsSync(ctrl.localPath)) {
      step(log, "publish", log.error("error") + `  local_path not found: ${ctrl.localPath}`);
      return refused("publish_failed", `controller local_path not found: ${ctrl.localPath}`);
    }

    // Bump
    if (bump) {
      if (dryRun) {
        const current = await publisher.readVersion(ctrl.localPath);
        stepDry(log, "bump", `${current} → ? (${bump})`);
      } else {
        const before = await publisher.readVersion(ctrl.localPath);
        const after = await publisher.bumpVersion(ctrl.localPath, bump);
        stepOk(log, "bump", `${before} → ${after}`);
      }
    }

    const version = await publisher.readVersion(ctrl.localPath);

    // Build
    if (dryRun) {
      stepDry(log, "build", `${ctrl.packageName}@${version}`);
    } else {
      try {
        await publisher.build(ctrl.localPath);
        stepOk(log, "build");
      } catch (err) {
        step(log, "build", log.error("error"));
        outErrLine(
          (err instanceof Error ? err.message : String(err))
            .split("\n")
            .map((l) => `      ${l}`)
            .join("\n"),
        );
        return refused(
          "publish_failed",
          `building ${ctrl.packageName} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Publish to code registry
    if (dryRun) {
      stepDry(log, "publish", `${ctrl.packageName}@${version} → ${ctrl.type}`);
    } else {
      const published = await publisher.publish(ctrl.localPath, version);
      if (!published) {
        stepWarn(log, "publish", `${version} already exists on ${ctrl.type}`);
      } else {
        stepOk(log, "publish", `${ctrl.packageName}@${version}`);
      }
    }

    // Rewrite PURLs
    if (dryRun) {
      stepDry(log, "purl", `→ @${version}`);
    } else {
      const oldSpec = ctrl.versionSpec;
      content = rewritePurls(content, ctrl.packageName, version);
      stepOk(log, "purl", `@${oldSpec} → @${version}`);
    }
  }

  // Bump the module's own metadata.version when --bump is set
  let bumpedVersion: { from: string; to: string } | null = null;
  if (bump) {
    const bumped = bumpModuleVersion(content, bump);
    if (bumped) {
      content = bumped.content;
      bumpedVersion = { from: bumped.from, to: bumped.to };
    }
  }

  // Write updated telo.yaml back to disk
  const dirty = uniqueControllers.length > 0 || bump != null;
  if (!dryRun && dirty) {
    fs.writeFileSync(filePath, content, "utf-8");
  }

  // --- Manifest ---
  outLine(`\n  ${log.dim("manifest")}`);

  if (bumpedVersion) {
    if (dryRun) {
      stepDry(log, "version", `${bumpedVersion.from} → ${bumpedVersion.to}`);
    } else {
      stepOk(log, "version", `${bumpedVersion.from} → ${bumpedVersion.to}`);
    }
  }

  // Static analysis pre-flight: validate the manifest (with includes) before publishing.
  // This catches schema errors, bad references, CEL issues, and system-kind violations
  // in partial files — all before the artifact reaches the registry.
  const localFileSource = new LocalFileSource();
  // Same source chain as `telo check`: the kernel's transport sources resolve
  // every scheme install/run do — `oci://` included — direct-to-origin. The
  // analyzer's `defaultSources()` (HTTP only) cannot resolve an OCI import, so
  // an `oci://` dependency (pinned or not) fails to load for analysis.
  const analysisLoader = new Loader([localFileSource, ...defaultTransportRegistry().sources()]);
  let analysisGraph;
  try {
    // `desugarImports` so inline `imports:` maps expand into synthetic
    // Telo.Import manifests and the imported kinds resolve during analysis.
    analysisGraph = await analysisLoader.loadGraph(filePath, { desugarImports: true, migrate: true });
    if (analysisGraph.errors.length > 0) throw analysisGraph.errors[0].error;
  } catch (err) {
    outErrLine(
      log.err.error("error") +
        `  Failed to load manifest for analysis: ${err instanceof Error ? err.message : String(err)}`,
    );
    return refused(
      "manifest_invalid",
      `Failed to load manifest for analysis: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  // A parse failure yields a mangled manifest tree; analyzing it would drown the
  // real error under spurious schema violations. Report the parse diagnostics
  // and stop before analysis — mirrors the kernel's load-time short-circuit.
  if (analysisGraph.parseDiagnostics.length > 0) {
    const parsed = formatAnalysisDiagnostics(
      analysisGraph.parseDiagnostics,
      analysisGraph,
      log,
      filePath,
    );
    return refused("manifest_invalid", "the manifest does not parse", {
      diagnostics: parsed.diagnostics,
    });
  }
  // What `telo check` reports — the load findings, the entry's analysis and
  // every library's verdict — so what it refuses is refused here too.
  const { diagnostics } = await analyzeLoadedGraph(analysisGraph);
  const { errorCount, diagnostics: located } = formatAnalysisDiagnostics(
    diagnostics,
    analysisGraph,
    log,
    filePath,
  );
  if (errorCount > 0) {
    return refused(
      "manifest_invalid",
      `static analysis reported ${errorCount} error${errorCount !== 1 ? "s" : ""}`,
      { diagnostics: located.filter((d) => d.severity === "error") },
    );
  }
  // Some diagnostics are warnings while a manifest merely runs and fatal the
  // moment it is published. Descriptive metadata is the case: nothing reads
  // `version` or `license` at runtime, so refusing to start an app over one is
  // worse than the mistake — but publish is where those fields become the
  // module's public face, projected onto the artifact's annotations and indexed
  // by the hub, and a wrong one there is permanent for that version.
  const blocking = diagnostics.filter(
    (d) => typeof d.code === "string" && PUBLISH_BLOCKING_CODES.has(d.code),
  );
  if (blocking.length > 0) {
    outErrLine(
      `${log.err.error("error")}  ${blocking.length} metadata problem${blocking.length !== 1 ? "s" : ""} must be fixed before publishing ` +
        `(reported as warnings above). These fields describe the module to everyone who finds it, ` +
        `and this version's copy of them cannot be changed once published.`,
    );
    return refused(
      "manifest_invalid",
      `${blocking.length} metadata problem${blocking.length !== 1 ? "s" : ""} must be fixed before publishing`,
      {
        diagnostics: located.filter(
          (d) => d.code !== undefined && PUBLISH_BLOCKING_CODES.has(d.code),
        ),
      },
    );
  }
  stepOk(log, "check", "static analysis passed");

  // A revision in the bill of materials is what OSV is asked about, so it must be
  // a commit of the repository it names before the record is written.
  const revisionRefusals = await verifyDeclaredRevisions(filePath, analysisGraph, revisions);
  if (revisionRefusals.length > 0) {
    const located = formatAnalysisDiagnostics(revisionRefusals, analysisGraph, log, filePath, "stderr");
    const unreachable = revisionRefusals.filter((d) => d.code === SOURCE_REVISION_UNREACHABLE).length;
    // An unreachable revision is the manifest's to fix; a host giving no history is not.
    return unreachable > 0
      ? refused(
          "manifest_invalid",
          `${unreachable} declared revision${unreachable !== 1 ? "s are" : " is"} not in its repository's history`,
          { diagnostics: located.diagnostics },
        )
      : refused(
          "source_repository_unreadable",
          `${revisionRefusals.length} declared revision${revisionRefusals.length !== 1 ? "s" : ""} could not be checked: the repository gave no history`,
          { diagnostics: located.diagnostics },
        );
  }

  // Declared runtime requirements: verify the module's own `requires.telo` range
  // by RUNNING the CLI at each edge of it. Publishing is where the claim becomes
  // consequential — a consumer resolves against it and is told, at load, that
  // this version needs a newer runtime — so it is where an unverified claim must
  // be caught. Without this the declaration is only as honest as each
  // publisher's CI, and a wrong one hands a consumer a confusing failure instead
  // of a clear one, which is the exact outcome the mechanism exists to remove.
  if (!(await verifyDeclaredRequirements(filePath, analysisGraph, log))) {
    return refused(
      "requires_refuted",
      "the module's declared `requires.telo` range does not hold; see the report on stderr",
    );
  }

  // Build exactly what will be pushed, through the shared payload builder — the
  // same computation `telo release` digests, so the ledger's number and the
  // registry's are answers to one question. It canonicalizes relative imports,
  // derives each sibling's pin from the sibling's own published bytes, refuses a
  // remote import the author left unpinned, inlines `include:` partials, and
  // BUILDS every bundled controller from source rather than reading a
  // gitignored artifact that may be stale or absent.
  let payload: ModulePayload;
  try {
    payload = await publishPayloadBuilder(filePath, assignment).payload(filePath, destination);
  } catch (err) {
    outErrLine(log.err.error("error") + `  ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, error: publishFailureReport(err) };
  }
  content = payload.manifest;
  const partition = payload.partition;
  const layers = payload.layers;

  // Strict: a published app does not publish its siblings, so every sibling a
  // relative import names must already be published, serving the manifest its
  // pin names (publish the sibling first, or earlier in this invocation), and
  // every author-written pin must still describe what the registry serves.
  // Skipped on --dry-run (nothing is published yet).
  if (!dryRun) {
    try {
      await verifySiblingPins(payload, log);
      await verifyImportPins(payload, log);
    } catch (err) {
      outErrLine(log.err.error("error") + `  ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, error: publishFailureReport(err) };
    }
  }

  const outcome = await pushManifest(destination, content, layers, partition, {
    dryRun,
    authoredAnnotations,
    log,
    nested: payload.nested,
    unattributed: payload.billOfMaterials.unattributed,
    beforePush: (version) => publishControllerPackages(controllers, filePath, version, skipControllers, dryRun, log),
  });
  return outcome.ok && assignment
    ? { ...outcome, released: { module: assignment.module, ref: assignment.destination! } }
    : outcome;
}

/** What a push needs beyond the manifest and its layers. */
interface PushOptions {
  dryRun: boolean;
  authoredAnnotations: Readonly<Record<string, string>>;
  log: Logger;
  /** Libraries shipping inside this artifact. */
  nested?: readonly NestedModulePayload[];
  /** Bundle inputs the bill of materials could attribute to no package. */
  unattributed?: readonly UnattributedInput[];
  /** Runs once the pin gate and the annotations have passed and before anything
   *  is pushed; a refusal it returns ends the publish. */
  beforePush: (version: string | undefined) => Promise<PublishOutcome | undefined>;
}

/** The pin gate, the annotation projection and the push — the tail every
 *  published manifest shares, a module's and a built-in vocabulary archive's. */
async function pushManifest(
  destination: string,
  content: string,
  layers: BuiltLayer[],
  partition: Partition,
  { dryRun, authoredAnnotations, log, beforePush, nested = [], unattributed = [] }: PushOptions,
): Promise<PublishOutcome> {
  // The pin, not a ledger: a version already published must be republished
  // byte-for-byte or not at all, because every import pinned to it verifies
  // against its telo.yaml. Runs before the push (and on --dry-run) so the
  // release fails while it is still a fixable working copy.
  const version = readOwnerVersion(content);
  const integrity = await manifestPin(content);
  let identical = false;
  if (version) {
    let check;
    try {
      check = await checkPublishedPin(destination, version, content, layers);
    } catch (err) {
      // A registry that could not answer is not a pass. Fail the publish and say
      // why, rather than shipping on the assumption that nothing changed.
      const message = err instanceof Error ? err.message : String(err);
      outErrLine(log.err.error("error") + `  ${message}`);
      return refused("registry_unavailable", message);
    }
    if (check.status === "moved") {
      const message = describePinMove(destination, version, check);
      outErrLine(log.err.error("error") + `  ${message}`);
      return refused("version_content_mismatch", message, {
        version,
        publishedIntegrity: check.publishedPin,
        builtIntegrity: check.builtPin,
      });
    }
    if (check.status === "identical") {
      identical = true;
      stepOk(log, "manifest", `identical to the published ${version} (${check.pin})`);
    }
  }

  // The complete set the push writes: what the transport derives from
  // `metadata`, plus exactly this invocation's annotations.
  let annotations: Record<string, string>;
  try {
    annotations = defaultTransportRegistry().publishedAnnotations(
      destination,
      content,
      authoredAnnotations,
    );
  } catch (err) {
    outErrLine(log.err.error("error") + `  ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, error: publishFailureReport(err) };
  }

  const refusal = await beforePush(version);
  if (refusal) return refusal;

  if (dryRun) {
    for (const line of describePartition(partition)) stepDry(log, "layer", line);
    for (const line of describeUnattributed(unattributed)) stepDry(log, "sbom", line);
    for (const library of nested) {
      for (const line of describePartition(library.partition)) {
        stepDry(log, "layer", `${library.path}: ${line}`);
      }
      for (const line of describeUnattributed(library.billOfMaterials.unattributed)) {
        stepDry(log, "sbom", `${library.path}: ${line}`);
      }
    }
    for (const [key, value] of Object.entries(annotations)) stepDry(log, "annotate", `${key}=${value}`);
    stepDry(log, "push", destination);
    return { ok: true, annotations, version, integrity, identical };
  }

  for (const line of describePartition(partition)) stepOk(log, "layer", line);
  for (const line of describeUnattributed(unattributed)) stepOk(log, "sbom", line);
  for (const library of nested) {
    for (const line of describePartition(library.partition)) {
      stepOk(log, "layer", `${library.path}: ${line}`);
    }
    for (const line of describeUnattributed(library.billOfMaterials.unattributed)) {
      stepOk(log, "sbom", `${library.path}: ${line}`);
    }
  }
  for (const [key, value] of Object.entries(annotations)) stepOk(log, "annotate", `${key}=${value}`);

  // The transport pushes each layer as its own blob, injects the resulting
  // `layers:` index into the manifest, and pushes the manifest layer last.
  let result;
  try {
    result = await defaultTransportRegistry().publish(
      destination,
      {
        manifest: content,
        layers: pushableLayers(layers),
        nested: nested.map((library) => ({
          path: library.path,
          manifest: library.manifest,
          layers: pushableLayers(library.layers),
        })),
      },
      {
        annotations: authoredAnnotations,
        onRetry: ({ reason, attempt, maxAttempts, delayMs }) =>
          outErrLine(
            `    ${"retry".padEnd(STEP_WIDTH)}${log.err.warn(reason)}  attempt ${attempt}/${maxAttempts - 1}, ` +
              `waiting ${Math.round(delayMs / 100) / 10}s`,
          ),
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    outErrLine(log.err.error("error") + `  ${message}`);
    return refused("registry_unavailable", message);
  }

  stepOk(log, "push", `${result.label} → ${result.url}`);
  return { ok: true, annotations, version, integrity, digest: result.digest, identical };
}

/** A module whose controller is delivered from npm has to push that tarball
 *  too, and before the manifest that names it — otherwise the artifact points
 *  at a version npm has never seen. Skipped with `--skip-controllers`, which
 *  already names this step. */
async function publishControllerPackages(
  controllers: ParsedController[],
  filePath: string,
  version: string | undefined,
  skipControllers: boolean,
  dryRun: boolean,
  log: Logger,
): Promise<PublishOutcome | undefined> {
  if (skipControllers) return undefined;
  const owned = ownedNpmPackages(controllers, path.dirname(filePath));
  for (const pkg of owned) {
    const skew = describeVersionSkew(pkg, version);
    if (skew) {
      outErrLine(log.err.error("error") + `  ${skew}`);
      return refused("publish_failed", skew);
    }
    if (await isPublished(pkg.name, pkg.packageVersion)) {
      stepOk(log, "npm", `${pkg.name}@${pkg.packageVersion} already published`);
      continue;
    }
    if (dryRun) {
      stepDry(log, "npm", `publish ${pkg.name}@${pkg.packageVersion}`);
      continue;
    }
    try {
      await publishPackage(pkg);
    } catch (err) {
      outErrLine(
        log.err.error("error") +
          `  npm publish ${pkg.name}@${pkg.packageVersion} failed: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return refused(
        "publish_failed",
        `npm publish ${pkg.name}@${pkg.packageVersion} failed: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    stepOk(log, "npm", `${pkg.name}@${pkg.packageVersion} published`);
  }
  return undefined;
}

/** A registration that failed is a warning with the command that redoes it;
 *  it changes neither `ok` nor the exit status. */
function printRegistrations(registrations: readonly Registration[], dryRun: boolean, log: Logger): void {
  for (const { hub, ref, outcome, indexing, error, ok } of registrations) {
    if (ok) {
      const said = `${hub}  ${outcome.replace(/-/g, " ")}${indexing ? ` (${indexing.status})` : ""}`;
      if (dryRun) stepDry(log, "register", said);
      else stepOk(log, "register", said);
      continue;
    }
    const where = hub ?? "a hub";
    const what = dryRun ? `could not ask ${where} about ${ref}` : `published, but not registered with ${where}`;
    const why = error ? `: ${error.message.replace(/\.$/, "")}.  ${log.err.dim(error.code)}` : ": cancelled.";
    outErrLine(`${log.err.warn("warning")}  ${what}${why}`);
    outErrLine(`  run: telo module register ${ref}${hub === null ? "" : ` --hub-url ${hub}`}`);
    if (error?.code === "module_rejected") outErrLine(unreadablePackageHint(ref!));
  }
}

// ---------------------------------------------------------------------------
// Destination-first positional — `telo publish <destination> <paths…>`. The
// destination is an OCI repo (`oci://host/repo`); publishing over plain HTTP has
// been removed. A leading positional is classified so an old-style HTTP
// destination gets a clear error rather than being read as a path.
// ---------------------------------------------------------------------------

type DestinationKind = "oci" | "http" | null;

function classifyDestination(arg: string): DestinationKind {
  if (arg.startsWith("oci://")) return "oci";
  if (arg.startsWith("http://") || arg.startsWith("https://")) return "http";
  if (arg.startsWith(".") || arg.startsWith("/")) return null;
  if (fs.existsSync(arg)) return null; // a real local file/dir wins
  if (arg.endsWith(".yaml") || arg.endsWith(".yml")) return null;
  // Host-like bare destination (the old HTTP form, e.g. ghcr.io is written
  // `oci://…`). First path segment carries a dot.
  return arg.split("/")[0].includes(".") ? "http" : null;
}

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

export interface PublishDeps {
  /** Reads the repositories a module's `vcs:` revisions are checked against. */
  readonly revisions?: CommitHistoryReader;
  /** What registering on publish takes from its process. */
  readonly registration?: PublishRegistrationContext;
}

export async function publish(argv: {
  paths: string[];
  bump?: BumpLevel;
  dryRun: boolean;
  skipControllers: boolean;
  /** Every `--annotation` occurrence; yargs yields one string for a single use. */
  annotation?: string | string[];
}, deps: PublishDeps = {}): Promise<void> {
  if (argv.bump && argv.skipControllers) {
    outErrLine("error: --bump and --skip-controllers are mutually exclusive");
    process.exit(1);
  }

  // The push destination is the leading positional, an OCI repo.
  let paths = argv.paths;
  let destination: string | undefined;
  if (paths.length > 0) {
    const kind = classifyDestination(paths[0]);
    if (kind === "http") {
      outErrLine(
        "error: publishing over plain HTTP has been removed. " +
          "Publish to an OCI registry, e.g. `telo publish oci://ghcr.io/<org>/<name> ./telo.yaml`.",
      );
      process.exit(1);
    }
    if (kind === "oci") {
      destination = paths[0];
      paths = paths.slice(1);
    }
  }
  if (!destination) {
    outErrLine(
      "error: no publish destination — pass an OCI repo as the first argument, " +
        "e.g. `telo publish oci://ghcr.io/<org>/<name> ./telo.yaml`.",
    );
    process.exit(1);
  }
  if (paths.length === 0) {
    outErrLine("error: no manifest paths to publish");
    process.exit(1);
  }

  // Before anything is built or fetched: a refused annotation is a typo in the
  // command line, and finding it after a full build wastes the build.
  let authoredAnnotations: Record<string, string>;
  try {
    authoredAnnotations = parseAnnotationFlags(
      argv.annotation === undefined ? [] : [argv.annotation].flat(),
    );
    defaultTransportRegistry().checkAuthoredAnnotations(destination, authoredAnnotations);
  } catch (err) {
    outErrLine(`error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const log = createLogger(false);
  let failed = false;
  const published: string[] = [];
  const failures: string[] = [];
  const annotations: Record<string, Record<string, string>> = {};
  const modules: Array<Record<string, unknown>> = [];
  const registration = new PublishRegistration(deps.registration);
  for (const p of paths) {
    const filePath = path.resolve(process.cwd(), p);
    const relPath = path.relative(process.cwd(), filePath);
    outLine(`\nPublishing ${log.dim(relPath)}${log.dim(` → ${destination}`)}`);
    const outcome = await publishOne(
      filePath,
      destination,
      argv.bump,
      argv.dryRun,
      argv.skipControllers,
      authoredAnnotations,
      log,
      deps.revisions,
    );
    (outcome.ok ? published : failures).push(relPath);
    if (outcome.ok) {
      annotations[relPath] = outcome.annotations;
      const registrations = outcome.released
        ? await registration.register({ ...outcome.released, version: outcome.version, dryRun: argv.dryRun })
        : [];
      printRegistrations(registrations, argv.dryRun, log);
      modules.push({
        path: relPath,
        ok: true,
        version: outcome.version ?? null,
        digest: outcome.digest ?? null,
        integrity: outcome.integrity,
        identical: outcome.identical,
        registrations,
      });
    } else {
      failed = true;
      modules.push({ path: relPath, ok: false, error: outcome.error, registrations: [] });
    }
  }
  outLine("");
  outEmit({
    ok: !failed,
    destination,
    dryRun: argv.dryRun ?? false,
    published,
    failed: failures,
    annotations,
    // One entry per manifest, in the order given: a stable failure code, or the
    // version, digest, integrity and registrations of what was pushed.
    modules,
  });
  // `process.exitCode`, not `process.exit()`: the structured payload was just
  // written, and on a pipe `write` is asynchronous while `exit` does not flush. A
  // large diagnostic set exceeds the 64 KB pipe buffer, and truncated JSON is a
  // parse failure for the one consumer this format exists for. Returning lets
  // the event loop drain.
  if (failed) process.exitCode = 1;
}

export function publishCommand(yargs: Argv): Argv {
  return yargs.command(
    "publish <paths..>",
    "Publish one or more module manifests to an OCI registry",
    (y) =>
      y
        .positional("paths", {
          describe:
            "Leading OCI destination (oci://host/repo) followed by paths to telo.yaml files to publish",
          type: "string",
          array: true,
          demandOption: true,
        })
        .option("bump", {
          type: "string",
          choices: ["patch", "minor", "major"] as const,
          describe: "Bump controller package versions before publishing",
        })
        .option("dry-run", {
          type: "boolean",
          default: false,
          describe: "Show what would happen without making any changes",
        })
        .option("annotation", {
          type: "string",
          requiresArg: true,
          describe:
            "Write <key>=<value> onto the pushed OCI manifest (repeatable; a reverse-domain key). " +
            "Replaces the annotations a republish carried; the ones telo derives from metadata are refused",
        })
        .option("skip-controllers", {
          type: "boolean",
          default: false,
          describe:
            "Skip controller build/publish/PURL rewrite; only run static analysis and push the manifest to the OCI registry",
        }),
    // `--frozen` is gone rather than kept as a no-op: it selected between
    // best-effort pinning and a hard error, and best-effort no longer exists.
    // An unpinned remote import is always refused and every author-written pin
    // is always verified, so the flag named a choice there is nothing left to
    // make — and its help text said the opposite of what now happens.
    async (argv) => {
      await publish(argv as any);
    },
  );
}
