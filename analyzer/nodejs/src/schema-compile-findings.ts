/**
 * The schema compile failures of the kind documents, over every
 * configuration at once.
 *
 * A kind's schema is compiled once with every named shape it references read
 * as its stand-in (`NamedShapeReader.standIns`), so its own content decides
 * its own verdict. Each class of each shape it reaches is compiled once on its
 * own, its own named references stood in the same way; a failing reference
 * pair — the document writing the reference and the shape it names — is one
 * `SCHEMA_COMPILE_ERROR` at the kind, held where the pair is reached and the
 * shape there does not compile or holds no node at the pointer. The plain
 * analysis runs the same rule over its one configuration. A pattern RE2 refuses
 * is never one of these: the schema fragments report it as `SCHEMA_VIOLATION`
 * where the schema is written. Nor is a document whose compile overflowed
 * because it recurses in place, where that cycle is reported at its declaration
 * (`schema-in-place-cycle-findings.ts`): one mistake is one finding.
 *
 * A shape of a library imported more than once is read as the classes of
 * every instance (`NamedShapeReader.classes`), never one instance's: a kind
 * document is one document for every instance of its module, so what it finds
 * through a shape holds where some instance reads that class.
 *
 * Browser-safe.
 */
import { schemaPatternRefusalIn } from "./schema-validation.js";
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { SchemaCompileFailure } from "./definition-schema-store.js";
import { declaringModuleScope } from "./module-alias-scope.js";
import type { ModuleDocuments } from "./module-documents.js";
import { nodeAtPointer, type NamedShapeReader, type ShapeClass, type ShapeEdge } from "./named-shape-reader.js";
import { FALSE, TRUE, type Condition } from "./presence-condition.js";
import { canonicalShapeSchema } from "./resolve-schema-type-refs.js";
import { cycleJudgedKinds, shapeCycleReportedWhere } from "./schema-in-place-cycle-findings.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { ReadFinding } from "./union-passes.js";
import { printedKindOf } from "./kind-spelling.js";
import { localInPlaceCycles, shapeInPlaceCycle } from "./validated-schemas.js";

const SOURCE = "telo-analyzer";

export interface SchemaCompileScope {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: Set<string>;
}

/** A kind document's schema, canonical in its declaring module: each
 *  `telo://<authority>/<Type>` made `telo:<module>/<Type>`; a tag stays the
 *  text it compiles as. */
export function canonicalKindSchema(m: ResourceManifest, scope: SchemaCompileScope): Record<string, any> | undefined {
  const schema = (m as Record<string, any>).schema;
  if (!schema || typeof schema !== "object") return undefined;
  // The copy the registry froze for the kind, when `m` is the document it was registered from.
  const registered = scope.defs.registeredSchemaOf(m);
  if (registered) return registered;
  const module = (m.metadata as { module?: string } | undefined)?.module;
  if (!module) return schema as Record<string, any>;
  const moduleScope = declaringModuleScope(module, scope.aliases, scope);
  return canonicalShapeSchema(schema as Record<string, any>, module, moduleScope);
}

/** The kind documents' schemas, canonical in their declaring modules. */
function kindSchemas(kinds: readonly ResourceManifest[], scope: SchemaCompileScope) {
  const out: { m: ResourceManifest; name: string; schema: Record<string, any> }[] = [];
  for (const m of kinds) {
    if (m.kind !== "Telo.Definition" && m.kind !== "Telo.Abstract") continue;
    const name = m.metadata?.name as string | undefined;
    if (!name) continue;
    const schema = canonicalKindSchema(m, scope);
    if (schema) out.push({ m, name, schema });
  }
  return out;
}

/** Whether `error` is the schema pattern seam's refusal of a pattern `schema`
 *  holds — a `SCHEMA_VIOLATION` at the pattern, which the schema fragments report
 *  where the schema is written, never a compile error. */
function isPatternRefusal(schema: unknown, error: string): boolean {
  return schemaPatternRefusalIn(schema)?.message === error;
}

/** What AJV reports for a reference that names nothing. */
function missingReference(ref: string, from: string): string {
  return `can't resolve reference ${ref} from id ${from}`;
}

export function schemaCompileFindings(
  kinds: readonly ResourceManifest[],
  shapes: NamedShapeReader,
  scope: SchemaCompileScope,
  /** Each imported library's own documents. */
  moduleDocuments: readonly ModuleDocuments[],
): ReadFinding[] {
  const { space } = shapes;
  const written = kindSchemas(kinds, scope);
  const roots = written.map((each) => shapes.edges(each.schema));
  const cycleJudged = cycleJudgedKinds(kinds);
  return scope.defs.withStandInCompiler(shapes.standIns(roots), (compile) => {
    const classFailure = (id: string, shape: ShapeClass): SchemaCompileFailure | undefined => {
      const failure = shapes.verdict("compile", shape, () => compile(shape.schema, id));
      return failure !== undefined && isPatternRefusal(shape.schema, failure.text) ? undefined : failure;
    };
    /** Where `failure` of `shape` is the in-place cycle reported at the shape. */
    const reportedAsCycle = (id: string, shape: ShapeClass, failure: SchemaCompileFailure): Condition =>
      failure.overflow && shapeInPlaceCycle(id, shape.schema, () => undefined) !== undefined
        ? shapeCycleReportedWhere(id, shapes, moduleDocuments)
        : FALSE;
    /** Where `edge`'s target compiles and holds a node at its pointer. */
    const compilesAt = (edge: ShapeEdge) => {
      let held = FALSE;
      for (const shape of shapes.classes(edge.target)) {
        const failure = classFailure(edge.target, shape);
        const compiled = failure ? reportedAsCycle(edge.target, shape, failure) : TRUE;
        if (compiled === FALSE) continue;
        const node = nodeAtPointer(shape.schema, edge.pointer);
        if (!node || typeof node !== "object") continue;
        held = space.or(held, space.and(shape.condition, compiled));
      }
      return held;
    };
    const out: ReadFinding[] = [];
    written.forEach(({ m, name, schema }, at) => {
      const diagnostic = (text: string): AnalysisDiagnostic => ({
        severity: DiagnosticSeverity.Error,
        code: "SCHEMA_COMPILE_ERROR",
        source: SOURCE,
        message: `${printedKindOf(m)}/${name}: definition schema failed to compile: ${text}`,
        data: {
          resource: { kind: m.kind, name },
          filePath: (m.metadata as { source?: string } | undefined)?.source,
          path: "schema",
        },
      });
      const own = compile(schema);
      const reported = own?.overflow && cycleJudged.has(m) && localInPlaceCycles([{ path: "schema", schema }]).length > 0;
      if (own !== undefined && !reported && !isPatternRefusal(schema, own.text)) {
        out.push({ held: TRUE, render: () => [diagnostic(own.text)] });
      }
      for (const pair of shapes.reach(roots[at]!)) {
        const held = space.and(pair.condition, space.not(compilesAt(pair)));
        if (held === FALSE) continue;
        const from = pair.writer ?? (typeof schema.$id === "string" ? schema.$id : "#");
        out.push({
          held,
          render: (read) => {
            const shape = shapes.classAt(pair.target, read);
            const failure = shape ? classFailure(pair.target, shape) : undefined;
            const cycle = shape !== undefined && failure !== undefined && read.holds(reportedAsCycle(pair.target, shape, failure));
            return [diagnostic(failure && !cycle ? failure.text : missingReference(pair.ref, from))];
          },
        });
      }
    });
    return out;
  });
}
