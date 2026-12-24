import {
  appendConcreteKey,
  concretePathOf,
  hostAnchorOf,
  isAbsoluteHostPath,
  joinConcretePath,
  parseCanonicalTypeSchemaId,
  valueTypeOf,
  type ConcretePathKey,
  type ResourceManifest,
  type ValueTypeEntry,
} from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { isEntryOwned } from "./entry-ownership.js";
import { printedKindOf } from "./kind-spelling.js";
import { isHoistedFragmentDefKey } from "./manifest-schemas.js";
import type { NamedShapeReader } from "./named-shape-reader.js";
import { mapTextLeaves } from "./plain-literal-decoding.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import { withQuotedPath } from "./quoted-place.js";
import type { SchemaPart } from "./schema-defaults.js";
import { fittingUnionBranches, resolveRefIn } from "./schema-compat.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { ReadFinding } from "./union-passes.js";
import { canonicalInModule, type InputDefaultsScope } from "./validate-input-defaults.js";
import { schemaChildren } from "./value-schema-slot.js";
import { hostPathRelativeMessage } from "./value-type-keyword.js";
import type { WorldReader } from "./world-reader.js";

type Schema = Record<string, any>;

const SOURCE = "telo-analyzer";

/**
 * `HOST_PATH_RELATIVE` for a relative path a schema `default:` holds at a
 * `Telo.HostPath`, at any depth of the literal, reported where it is WRITTEN.
 *
 * A host path is anchored only where the host supplies it — an Application
 * variable's env value or the `default:` standing in for one. A kind's or a named
 * shape's schema default is text its author wrote, and resolving it against
 * whatever directory each consumer happened to start in would give one
 * declaration a different file in every runner, test and packaged app; so it is
 * refused there, rather than at every consumer that leaves the field out. The
 * same holds for a Library's variable, whose value comes from the importer's
 * manifest rather than from the host.
 *
 * A literal is read as the kernel reads a value of its node (`mapTextLeaves`):
 * through references, `allOf` members and the union branch it fits, a named shape
 * as the configurations judged take it. What a default reaches in a shape is that
 * shape's literal's, never this one's: each document reports what it writes.
 *
 * Entry-module-scoped: a dependency's kinds, shapes and inputs are its author's to
 * fix, and its own verdict reports them.
 *
 * Two stages: the kind documents' and the named shapes' schema defaults, and a
 * library's `variables:` / `secrets:` entries.
 */
export function kindHostPathDefaultFindings(
  kinds: readonly ResourceManifest[],
  shapes: NamedShapeReader,
  scope: InputDefaultsScope,
  shapesAt: (read: WorldReader<Condition>) => NamedShapeLookup,
): ReadFinding[] {
  const out: ReadFinding[] = [];
  for (const m of kinds) {
    if (m.kind !== "Telo.Definition" && m.kind !== "Telo.Abstract") continue;
    if (!isEntryOwned(m, scope.rootModules) || !holdsRelativeDefault(m.schema)) continue;
    out.push({ held: TRUE, render: (read) => schemaDefaultFindings(m, scope, shapesAt(read), KIND_DEFAULT) });
  }
  // Every declaration of an entry module's named shape, reached or not, each as
  // its own choices decide it. An `extends` parent's default is the parent's.
  for (const id of shapes.declaredIds()) {
    const module = parseCanonicalTypeSchemaId(id)?.moduleName;
    if (module === undefined || !scope.rootModules.has(module)) continue;
    for (const declaration of shapes.declarationsOf(id)) {
      const held = shapes.space.and(shapes.source.universe, declaration.condition);
      if (held === FALSE) continue;
      out.push({
        held,
        render: (read) => {
          const m = declaration.project(read);
          return m ? schemaDefaultFindings(m, scope, shapesAt(read), SHAPE_DEFAULT) : [];
        },
      });
    }
  }
  return out;
}

const KIND_DEFAULT =
  "A kind's default is resolved against nothing — drop it and make the field " +
  "required, so the importing application supplies it from its own host-path variable.";
const SHAPE_DEFAULT =
  "A named shape's default is resolved against nothing — drop it, so whatever " +
  "supplies the value gives the path.";
const LIBRARY_DEFAULT =
  "A library's value comes from its importer's manifest, not from the host, so " +
  "only the importing application can resolve a relative one — drop the default.";

function schemaDefaultFindings(m: ResourceManifest, scope: InputDefaultsScope, shapeOf: NamedShapeLookup, why: string): AnalysisDiagnostic[] {
  if (!holdsRelativeDefault(m.schema)) return [];
  return documentFindings(m, "schema", canonicalSchemaOf(m, scope), shapeOf, why);
}

/** `m`'s own schema, canonical in the module declaring it. */
function canonicalSchemaOf(m: { schema?: unknown; metadata?: unknown }, scope: InputDefaultsScope): Schema {
  const module = (m.metadata as { module?: string } | undefined)?.module;
  return module ? canonicalInModule(m.schema as Schema, module, scope) : (m.schema as Schema);
}

/** A library's relative host-path defaults of its `variables:` / `secrets:`
 *  entries, a named shape read through `shapeOf`. */
export function validateLibraryHostPathDefaults(
  manifests: readonly ResourceManifest[],
  scope: InputDefaultsScope,
  shapeOf: NamedShapeLookup,
): AnalysisDiagnostic[] {
  const out: AnalysisDiagnostic[] = [];
  for (const m of manifests) {
    const name = m.metadata?.name;
    if (m.kind !== "Telo.Library" || typeof name !== "string" || !scope.rootModules.has(name)) continue;
    for (const block of ["variables", "secrets"] as const) {
      const entries = (m as Record<string, unknown>)[block];
      if (!isSchema(entries)) continue;
      for (const [key, entry] of Object.entries(entries)) {
        if (!holdsRelativeDefault(entry)) continue;
        const schema = canonicalInModule(entry as Schema, name, scope);
        out.push(...documentFindings(m, appendConcreteKey(block, key), schema, shapeOf, LIBRARY_DEFAULT));
      }
    }
  }
  return out;
}

/** The findings of one schema document of `m`, standing at `path`. */
function documentFindings(m: ResourceManifest, path: string, document: Schema, shapeOf: NamedShapeLookup, why: string): AnalysisDiagnostic[] {
  const metadata = (m.metadata ?? {}) as Record<string, unknown>;
  const name = typeof metadata.name === "string" ? metadata.name : "";
  return schemaDefaultNodes(document).flatMap(({ keys, node }) =>
    relativeHostPaths({ schema: node, root: document }, shapeOf).map(({ keys: leaf, text, type }) => {
      const at = joinConcretePath(path, concretePathOf([...keys, "default", ...leaf]));
      return withQuotedPath(
        {
          severity: DiagnosticSeverity.Error,
          code: "HOST_PATH_RELATIVE",
          source: SOURCE,
          message: `${printedKindOf(m)}/${name}: default '${text}' at '${at}' ${hostPathRelativeMessage(type)}. ${why}`,
          data: {
            resource: { kind: m.kind, name },
            filePath: typeof metadata.source === "string" ? metadata.source : undefined,
            path: at,
          },
        },
        at,
      );
    }),
  );
}

/** A relative host path a default's literal holds, at its keys beneath the literal. */
export interface RelativeHostPath {
  readonly keys: readonly ConcretePathKey[];
  readonly text: string;
  readonly type: ValueTypeEntry;
}

/**
 * The relative host paths the literal `default:` of `part` holds. None for a
 * default holding a tag at any depth, which is never read as a value, nor for
 * text a branch beside the path may take (`":memory:"`).
 */
function relativeHostPaths(part: SchemaPart, shapeOf: NamedShapeLookup): RelativeHostPath[] {
  const written = part.schema.default;
  if (!holdsRelativeText(written)) return [];
  const out: RelativeHostPath[] = [];
  mapTextLeaves(
    structuredClone(written),
    part.schema,
    (slot, text, pointer, root) => {
      if (isAbsoluteHostPath(text)) return text;
      const node = hostPathNodeFor({ schema: slot, root }, text, shapeOf);
      if (node) out.push({ keys: keysAt(written, pointer), text, type: valueTypeOf(node)! });
      return text;
    },
    shapeOf,
    part.root,
  );
  return out;
}

/** The node declaring the host path `text` is refused by at `part`: its own, or that
 *  of the union branches the text may be written against, where each is a host path. */
function hostPathNodeFor(part: SchemaPart, text: string, shapeOf: NamedShapeLookup, met: ReadonlySet<object> = new Set()): Schema | undefined {
  const { schema, root } = resolveRefIn(part.schema, part.root, shapeOf);
  if (hostAnchorOf(schema) !== undefined) return schema;
  if (met.has(schema)) return undefined;
  const within = new Set(met).add(schema);
  const nodes = (fittingUnionBranches(schema, text, root, shapeOf) ?? []).map((branch) => hostPathNodeFor({ schema: branch, root }, text, shapeOf, within));
  return nodes.every((node) => node !== undefined) ? nodes[0] : undefined;
}

/** Every node of `document` declaring a `default:`, with its keys. A fragment the
 *  loader hoisted into `$defs` is not the author's. */
function schemaDefaultNodes(document: Schema): { keys: readonly ConcretePathKey[]; node: Schema }[] {
  const out: { keys: readonly ConcretePathKey[]; node: Schema }[] = [];
  const visit = (node: Schema, keys: readonly ConcretePathKey[]): void => {
    if (node.default !== undefined) out.push({ keys, node });
    for (const { keyword, at, schema } of schemaChildren(node)) {
      if ((keyword === "$defs" || keyword === "definitions") && isHoistedFragmentDefKey(String(at))) continue;
      visit(schema, at === undefined ? [...keys, keyword] : [...keys, keyword, at]);
    }
  };
  visit(document, []);
  return out;
}

/**
 * The relative paths a default that filled an input holds and this module reports
 * where the default is written: a library's own entry without `shape`, else the
 * named shape `shape`, `part` reached in it with its `extends` parents folded.
 */
export function reportedHostPaths(
  shapes: NamedShapeReader,
  read: WorldReader<Condition>,
  scope: InputDefaultsScope,
  shapeOf: NamedShapeLookup,
): (part: SchemaPart, shape: string | undefined) => RelativeHostPath[] {
  return (part, shape) => {
    const relative = relativeHostPaths(part, shapeOf);
    return relative.length === 0 || shape === undefined || writesInRootModule(shape, part.schema, shapes, read, scope) ? relative : [];
  };
}

/** Whether `node`'s default is written in a shape of an entry module: in whichever
 *  shape the fold of `id` takes it from — the shape itself, then the parent folded
 *  last. */
function writesInRootModule(
  id: string,
  node: Schema,
  shapes: NamedShapeReader,
  read: WorldReader<Condition>,
  scope: InputDefaultsScope,
): boolean {
  const text = JSON.stringify(node);
  for (const each of shapes.foldedFrom(id)) {
    const schema = shapes.writtenSchemaOf(each, read);
    if (!isSchema(schema)) continue;
    const module = parseCanonicalTypeSchemaId(each)!.moduleName;
    const written = schemaDefaultNodes(canonicalInModule(schema, module, scope));
    if (written.some((candidate) => JSON.stringify(candidate.node) === text)) return scope.rootModules.has(module);
  }
  return false;
}

const isSchema = (value: unknown): value is Schema => !!value && typeof value === "object" && !Array.isArray(value);

/** Whether some `default:` beneath `schema` holds text naming no absolute path. */
function holdsRelativeDefault(schema: unknown): boolean {
  return isSchema(schema) && schemaDefaultNodes(schema).some(({ node }) => holdsRelativeText(node.default));
}

/** Whether a literal holds text naming no absolute path, and no tag. */
function holdsRelativeText(literal: unknown): boolean {
  let relative = false;
  const untagged = (value: unknown): boolean => {
    if (typeof value === "string") relative ||= !isAbsoluteHostPath(value);
    if (value === null || typeof value !== "object") return true;
    return !isTaggedSentinel(value) && Object.values(value).every(untagged);
  };
  return untagged(literal) && relative;
}

/** The keys a JSON Pointer into `value` names, a list's as indexes. */
function keysAt(value: unknown, pointer: string): ConcretePathKey[] {
  const keys: ConcretePathKey[] = [];
  let at = value;
  for (const segment of pointer === "" ? [] : pointer.slice(1).split("/")) {
    const name = segment.replace(/~1/g, "/").replace(/~0/g, "~");
    const key = Array.isArray(at) ? Number(name) : name;
    keys.push(key);
    at = (at as Record<ConcretePathKey, unknown> | undefined)?.[key];
  }
  return keys;
}
