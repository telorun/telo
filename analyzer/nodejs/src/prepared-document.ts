/**
 * A stored declaration read for preparation: one YAML document an untrusted
 * author wrote, refused for what no manifest declaration of record may hold
 * and handed back with its kind canonical and its reference slots filled from
 * its caller's mapping — each with a reference, or with one to a stand-in the
 * judgement names — what `ctx.prepareDeclaration` judges next.
 *
 * It may declare inline what a slot only reads (every use `dependency` or
 * `schema`), at any depth, each kind canonical as the document's own is; what
 * it dispatches comes only from its caller's mapping.
 *
 * Every refusal is a finding about the document; the host refuses the call
 * itself (a malformed mapping) before reading. Browser-safe.
 */
import type { CelEnvironment } from "@telorun/cel";
import type { ResourceManifest } from "@telorun/sdk";
import {
  celEngine,
  siteEnvironment,
  expansionTagLabel,
  interpolateEngine,
  interpolationShape,
  isExpansionSentinel,
  isRefSentinel,
  isTaggedSentinel,
  literalEngine,
} from "@telorun/templating";
import { parseYamlText } from "./parse-loaded-file.js";
import { expandManifestFragments } from "./manifest-schemas.js";
import { precompileDoc } from "./precompile.js";
import { METADATA_RESERVED_FIELD, metadataStampMessage, writtenMetadataStamps } from "./metadata-stamps.js";
import type { ReachSite } from "./reach-sites.js";
import { setOwnProperty } from "./own-property.js";
import { possibleUses, type RefUse } from "./ref-slot.js";
import {
  isInlineDeclaration,
  RESOLVED_REFERENCE_MARKER,
  resolvedReference,
  type ResolvedReference,
} from "./resolved-reference.js";
import { untaggedInterpolationMessage } from "./untagged-interpolation.js";

/** The tags a stored document may hold: the expression tags and `!literal`. */
const ACCEPTED_ENGINES: ReadonlySet<string> = new Set([celEngine.name, interpolateEngine.name, literalEngine.name]);

/** One refusal of a stored document. */
export interface PreparedDocumentFinding {
  /** A JSON Pointer into the document, `""` for the whole of it. */
  readonly pointer: string;
  readonly code: string;
  readonly message: string;
}

/** What a mapped reference slot is filled with. */
export type MappedReference =
  | { readonly reference: ResolvedReference }
  /** The caller's pointer reaches no declaration; `message` says which. */
  | { readonly unresolved: string }
  /** A target known only by kind and contract, judged as one. */
  | { readonly standIn: TargetContract };

/** A target known only by kind and contract: the canonical kind, and the
 *  contract it holds itself — each self-contained, absent for its kind's. */
export interface TargetContract {
  readonly kind: string;
  readonly inputType?: Readonly<Record<string, unknown>>;
  readonly outputType?: Readonly<Record<string, unknown>>;
}

/** A stand-in the document's slot at `keys` is judged against. */
export interface PreparedStandIn extends TargetContract {
  readonly keys: readonly string[];
}

/** What the host answers for a stored document while it is read. */
export interface PreparedDocumentHost {
  /** The canonical kind `kind` names where the document is read, or the
   *  refusal of it. */
  resolveKind(kind: string): { readonly kind: string } | { readonly code: string; readonly message: string };
  /** The mapping, by the document pointer's segments. */
  readonly references: ReadonlyArray<{ readonly at: readonly string[]; readonly fill: MappedReference }>;
  /** Every concrete reference site of the document, its kind canonical. */
  referenceSites(document: ResourceManifest): ReachSite[];
}

/** An inline declaration the document holds at a slot that only reads it. */
export interface PreparedInline {
  /** Its place in the document, by segment. */
  readonly keys: readonly string[];
  /** Its canonical kind. */
  readonly kind: string;
}

/** The document, refused, or ready to be compiled and judged. */
export interface PreparedDocumentReading {
  readonly findings: PreparedDocumentFinding[];
  readonly document?: ResourceManifest;
  /** Every inline declaration it holds, each before those inside it. */
  readonly inlines?: readonly PreparedInline[];
  /** Every slot filled with a stand-in, each holding a reference to it the
   *  judgement names. */
  readonly standIns?: readonly PreparedStandIn[];
}

/** The uses a slot reads what it holds through, never dispatching to it. */
const READING_USES: ReadonlySet<RefUse> = new Set<RefUse>(["dependency", "schema"]);

export function readPreparedDocument(text: string, host: PreparedDocumentHost): PreparedDocumentReading {
  const parsed = parseYamlText(text);
  if (parsed.parseErrors.length > 0) {
    return {
      findings: parsed.parseErrors.map((error) => ({
        pointer: "",
        code: error.code ?? "MANIFEST_PARSE_FAILED",
        message: error.range
          ? `line ${error.range.start.line + 1}, column ${error.range.start.character + 1}: ${error.message}`
          : error.message,
      })),
    };
  }
  if (parsed.manifests.length !== 1) {
    return {
      findings: [
        {
          pointer: "",
          code: "MANIFEST_PARSE_FAILED",
          message: `The text holds ${parsed.manifests.length} YAML documents; a stored declaration is exactly one.`,
        },
      ],
    };
  }
  const written = parsed.manifests[0] as unknown;
  if (!isPlainMapping(written)) {
    return {
      findings: [{ pointer: "", code: "SCHEMA_VIOLATION", message: "The document is not a mapping; a stored declaration is a resource declaration." }],
    };
  }
  const findings: PreparedDocumentFinding[] = [];
  for (const field of writtenMetadataStamps(written)) {
    findings.push({
      pointer: `/metadata/${escape(field)}`,
      code: METADATA_RESERVED_FIELD,
      message: metadataStampMessage(written, field),
    });
  }
  walkWritten(written, [], findings);

  const kind = typeof written.kind === "string" ? host.resolveKind(written.kind) : undefined;
  if (!kind) {
    findings.push({ pointer: "/kind", code: "UNDEFINED_KIND", message: "The document declares no kind." });
  } else if ("code" in kind) {
    findings.push({ pointer: "/kind", code: kind.code, message: kind.message });
  }
  if (findings.length > 0 || !kind || "code" in kind) return { findings };

  // Read as the loader reads a file for analysis: shared fragments expanded.
  const document = { ...written, kind: kind.kind } as unknown as ResourceManifest;
  expandManifestFragments(document);
  const placed = new Set<unknown>();
  const standIns: PreparedStandIn[] = [];
  for (const { at, fill } of host.references) {
    const pointer = renderPointer(at);
    if ("unresolved" in fill) {
      findings.push({ pointer, code: "UNRESOLVED_REFERENCE", message: fill.unresolved });
      continue;
    }
    // A slot is filled whether or not the document wrote it: the mappings on
    // the way are made, while a list the document wrote is never extended.
    const parent = containerAt(document, at.slice(0, -1));
    const reference =
      "standIn" in fill ? resolvedReference(fill.standIn.kind, STAND_IN_PLACEHOLDER) : structuredClone(fill.reference);
    if (parent === undefined || !setAt(parent, at[at.length - 1]!, reference)) {
      findings.push({
        pointer,
        code: "SCHEMA_VIOLATION",
        message: `'${pointer}' is where the caller fills a reference, but the document holds no place for it: a list on the way has no such item, or a value there is no mapping.`,
      });
      continue;
    }
    placed.add(reference);
    if ("standIn" in fill) standIns.push({ keys: [...at], ...fill.standIn });
  }
  const inlines: PreparedInline[] = [];
  const readInlines = (declaration: ResourceManifest, keys: readonly string[]): void => {
    for (const site of host.referenceSites(declaration)) {
      if (site.refs.length === 0 || placed.has(site.data) || !isInlineDeclaration(site.data)) continue;
      const at = [...keys, ...site.keys.map(String)];
      const pointer = renderPointer(at);
      const inline = site.data;
      const uses = [...new Set(site.refs.flatMap(({ slot }) => possibleUses(slot)))];
      if (uses.length === 0 || !uses.every((use) => READING_USES.has(use))) {
        findings.push({
          pointer,
          code: "INVALID_REFERENCE",
          message:
            `'${pointer}' declares a ${inline.kind} inline at a slot that does not only read what it holds ` +
            `(use: ${uses.join(", ") || "none declared"}): what a stored document dispatches comes only from its caller's references.`,
        });
        continue;
      }
      for (const field of writtenMetadataStamps(inline)) {
        findings.push({
          pointer: `${pointer}/metadata/${escape(field)}`,
          code: METADATA_RESERVED_FIELD,
          message: metadataStampMessage(inline, field),
        });
      }
      const resolved = host.resolveKind(inline.kind);
      if ("code" in resolved) {
        findings.push({ pointer: `${pointer}/kind`, code: resolved.code, message: resolved.message });
        continue;
      }
      inline.kind = resolved.kind;
      inlines.push({ keys: at, kind: resolved.kind });
      readInlines(inline as unknown as ResourceManifest, at);
    }
  };
  readInlines(document, []);
  return findings.length > 0 ? { findings } : { findings, document, inlines, standIns };
}

/** The name a stand-in's reference holds until a judgement names the stand-in. */
const STAND_IN_PLACEHOLDER = "targetStandIn";

/** Every tag, untagged hole and authored reference marker the document holds. */
function walkWritten(value: unknown, keys: readonly string[], findings: PreparedDocumentFinding[]): void {
  const pointer = renderPointer(keys);
  if (typeof value === "string") {
    if (interpolationShape(value) !== "none") {
      findings.push({ pointer, code: "UNTAGGED_INTERPOLATION", message: untaggedInterpolationMessage(pointer) });
    }
    return;
  }
  if (isRefSentinel(value)) {
    findings.push({
      pointer,
      code: "UNRESOLVED_REFERENCE",
      message:
        `'!ref ${value.source}' names a resource, which a stored document never does: ` +
        `its caller maps a reference of its own declaration into each slot it fills.`,
    });
    return;
  }
  if (isTaggedSentinel(value)) {
    if (!ACCEPTED_ENGINES.has(value.engine)) findings.push(unsupportedTag(pointer, `!${value.engine}`));
    return;
  }
  if (isExpansionSentinel(value)) {
    findings.push(unsupportedTag(pointer, expansionTagLabel(value)!));
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkWritten(item, [...keys, String(index)], findings));
    return;
  }
  if (!isPlainMapping(value)) return;
  if (Object.hasOwn(value, RESOLVED_REFERENCE_MARKER)) {
    findings.push({
      pointer: renderPointer([...keys, RESOLVED_REFERENCE_MARKER]),
      code: "INVALID_REFERENCE_FORM",
      message: `'${RESOLVED_REFERENCE_MARKER}' is written by reference resolution and cannot be written in a document. Remove it.`,
    });
  }
  for (const [key, member] of Object.entries(value)) walkWritten(member, [...keys, key], findings);
}

function unsupportedTag(pointer: string, tag: string): PreparedDocumentFinding {
  return {
    pointer,
    code: "PREPARED_TAG_UNSUPPORTED",
    message:
      `'${pointer || "/"}' is tagged ${tag}, which a stored document cannot hold: ` +
      `it may hold only !cel, !interpolate and !literal.`,
  };
}

/** The container at `keys`, each mapping a key names and nothing holds made on
 *  the way; undefined where a list holds no such item or a value is no
 *  container. */
function containerAt(root: unknown, keys: readonly string[]): Record<string, unknown> | unknown[] | undefined {
  let at: unknown = root;
  for (const key of keys) {
    if (Array.isArray(at)) {
      const index = Number(key);
      at = Number.isInteger(index) && String(index) === key ? at[index] : undefined;
    } else if (isPlainMapping(at)) {
      if (!Object.hasOwn(at, key) || at[key] === undefined) setOwnProperty(at, key, {});
      at = at[key];
    } else return undefined;
  }
  return Array.isArray(at) || isPlainMapping(at) ? at : undefined;
}

/** Writes `value` at `key` of `container`: any key of a mapping, an existing
 *  index of a list. False where a list holds no such index. */
function setAt(container: Record<string, unknown> | unknown[], key: string, value: unknown): boolean {
  if (!Array.isArray(container)) {
    setOwnProperty(container, key, value);
    return true;
  }
  const index = Number(key);
  if (!Number.isInteger(index) || String(index) !== key || index >= container.length) return false;
  container[index] = value;
  return true;
}

function isPlainMapping(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function escape(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** A JSON Pointer of `keys`. */
export function renderPointer(keys: readonly string[]): string {
  return keys.map((key) => `/${escape(key)}`).join("");
}

/** A read document compiled as the loader compiles a file's documents for a
 *  run: every expression compiled against `moduleNames`, the names of the
 *  module it is judged in; the read document itself stays as analysis reads
 *  it. Read it first: what it refuses is what compiling would throw on. */
export function compilePreparedDocument(
  document: ResourceManifest,
  environment: CelEnvironment,
  moduleNames: ReadonlySet<string>,
): ResourceManifest {
  return precompileDoc(structuredClone(document), siteEnvironment(environment, moduleNames), moduleNames) as ResourceManifest;
}
