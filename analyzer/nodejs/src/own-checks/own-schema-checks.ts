/**
 * A declaration's own schema checks: its configuration against its kind's author schema,
 * value-schema slots, projection failures, serializable shapes and the readers of its
 * configuration the group runs, with the helpers they share.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { OwnCheckWorld, OwnFinding } from "./own-check-world.js";
import { VALUE_TYPES } from "@telorun/sdk";
import { valueTypeRefusalCode } from "../schema-error-report.js";
import { isTaggedSentinel } from "@telorun/templating";
import { messageLead } from "../declaration-label.js";
import { quoteKindFor } from "../kind-spelling.js";
import { importerDefResolver, inheritedRequiredFields, kindRole } from "../extends-resolution.js";
import { writtenShapeSchema } from "../derived-shape.js";
import { valueSchemaSites } from "../derived-slots.js";
import { refusing } from "../placement.js";
import { moduleReadThroughRefusal } from "../requires-gate.js";
import { pointerToPath } from "../resource-rule.js";
import { navigatePath } from "../peer-binding.js";
import { describeProjectionFailure, isReportedAtConsumer, resolveSchemaProjections, type ProjectionFailure } from "../schema-projection.js";
import { pathParamsProblems } from "../path-params-slot.js";
import { namespacePrefixProblems, XPATH_PREFIX_UNDECLARED } from "../namespaces-from-slot.js";
import { renderValuePath } from "../value-schema-walk.js";
import { PROPERTY_NAME_UNDECLARED, propertyNameFindings } from "../property-name-of.js";
import { serializableProblems } from "../serializable-slot.js";
import { navigateSchemaToExprPath, type SchemaIssue } from "../schema-compat.js";
import { ownValuePositions } from "../own-value-positions.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededSentence, type ValidationUnfinished } from "../schema-validation.js";
import { valueSchemaJudgement } from "../validate-value-schema.js";
import { issuesOf, unfinishedOf, type ValueComparison } from "../schema-comparison.js";
import { judgeComparison, judgePlan, judgePrepared, prepared, resolveJudgement } from "../schema-judge.js";
import { relocatedFill } from "../fill-reading.js";
import { focusedSchema } from "../comparison-boundaries.js";
import { knownValueProblems, knownValuesHost, VALUE_UNKNOWN } from "../known-values.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "../types.js";
import { isNullPortDefaultFinding } from "../validate-input-defaults.js";
import { alsoAccepts, HOST_PATH_SOURCES } from "../host-path-slot.js";
import { moduleFileEntryMismatches } from "../validate-host-path-entries.js";
import { needTableReportsFinding, needTypeOf } from "../need-type.js";
import { importPathOf } from "../scoped-name-resolver.js";
import { withNarrowedLiterals } from "../narrowed-literals.js";
import { type DeclaredDefinition } from "../declared-definition.js";
import { synthesisOf } from "../value-schema-slot.js";
import { parseKeys, pathText } from "../template-expansion.js";
import { readingFor, recordRead } from "../read-ledger.js";
import { recordingCarveFocus, withFill } from "../schema-carve.js";
import { quotingIssue, withQuotedPath, type QuotedPlace } from "../quoted-place.js";

const SOURCE = "telo-analyzer";

/** The place a schema issue's keyword was evaluated at. */
function judgedPlaceOf(issue: SchemaIssue): string {
  if (issue.keyword !== "required" || issue.missingProperty === undefined) return issue.path;
  const keys = parseKeys(issue.path);
  keys.pop();
  return pathText(keys);
}

/** The code a projection failure reported at its consumer is raised under. */
export function projectionFailureCode(failure: ProjectionFailure): string {
  return failure.reason === "condition-unfinished" ? SCHEMA_NESTING_EXCEEDED : "SCHEMA_PROJECTION_FROM_UNRESOLVED";
}

/** `SCHEMA_NESTING_EXCEEDED` for a validation of `m` that could not finish: of
 *  the value at `path`, the whole declaration when there is none, `place` naming
 *  it in the message. */
function nestingDiagnostic(
  m: ResourceManifest,
  place: string,
  unfinished: ValidationUnfinished,
  path?: string,
): AnalysisDiagnostic {
  const name = m.metadata?.name as string;
  const diagnostic: AnalysisDiagnostic = {
    severity: DiagnosticSeverity.Error,
    code: SCHEMA_NESTING_EXCEEDED,
    source: SOURCE,
    message: `${messageLead(m, name)}${schemaNestingExceededSentence(place, unfinished)}`,
    data: {
      resource: { kind: m.kind, name },
      filePath: (m.metadata as { source?: string } | undefined)?.source,
      ...(path ? { path } : {}),
    },
  };
  return path ? withQuotedPath(diagnostic, path) : diagnostic;
}

/** `value` with an empty object or list at each missing place on the way to
 *  `at`, the place itself left as it is. */
function withWayTo(value: unknown, at: readonly (string | number)[]): unknown {
  if (at.length === 0 || value === null || typeof value !== "object") return value;
  const [key, ...rest] = at;
  const holder = value as Record<string | number, unknown>;
  const inner = holder[key as string] ?? (rest.length === 0 ? undefined : typeof rest[0] === "number" ? [] : {});
  const next = withWayTo(inner, rest);
  if (next === holder[key as string]) return value;
  const copy = (Array.isArray(value) ? [...value] : { ...holder }) as Record<string | number, unknown>;
  copy[key as string] = next;
  return copy;
}

/**
 * A schema finding on a `Telo.Definition` / `Telo.Abstract` document that a
 * dedicated check reports instead, so each mistake is one diagnostic: the
 * `extends:` pattern (`EXTENDS_MALFORMED`) and the `throws:` refusals.
 */
function kindDocumentFindingReportedElsewhere(issue: SchemaIssue): boolean {
  if (issue.path === "extends") return true;
  if (/^throws\.(inherit|passthrough)$/.test(issue.path) && issue.keyword === "false schema") return true;
  return issue.path === "" && issue.keyword === "if";
}

/**
 * A declaration's own schema checks: the built-in shape of a `Telo.Abstract`;
 * for a declaration of a resolved kind, its configuration against the kind's
 * author schema (projections resolved, decided inputs as their literals), each
 * `x-telo-value-schema-from` slot against the types its locations name, and a
 * module file named at a host-path slot against the entry the slot names.
 */
export function ownSchemaChecks(world: OwnCheckWorld, m: ResourceManifest, declared: DeclaredDefinition): OwnFinding[] {
  const { defs, aliases, rootModules } = world;
  const out: OwnFinding[] = [];
  const filePath = (m.metadata as { source?: string } | undefined)?.source;
  const push = (diagnostic: AnalysisDiagnostic, judgedAt = (diagnostic.data as { path?: string }).path ?? "") =>
    out.push({ diagnostic, judgedAt });
  if (declared.status === "abstract-document") {
    // An abstract is held to the built-in `Telo.Abstract` schema, which the
    // kernel validates it against when it registers.
    const abstractDefinition = defs.resolve("Telo.Abstract");
    if (!abstractDefinition) return out;
    const verdict = judgeComparison({ kind: "value", value: m, schema: world.validationSchemaFor(abstractDefinition) }, defs);
    const unfinished = unfinishedOf(verdict);
    if (unfinished) {
      push(nestingDiagnostic(m, "the document", unfinished));
      return out;
    }
    for (const issue of issuesOf(verdict)) {
      // `throws:` is the rule-8 pass's, which names the rule.
      if (kindDocumentFindingReportedElsewhere(issue) || /^throws(\.|$)/.test(issue.path)) continue;
      const quoted = quotingIssue(messageLead(m, m.metadata?.name), issue, issue.path);
      push(
        {
          severity: DiagnosticSeverity.Error,
          code: "SCHEMA_VIOLATION",
          source: SOURCE,
          message: quoted.message,
          data: {
            resource: { kind: m.kind, name: m.metadata?.name as string },
            filePath,
            path: issue.path,
            ...(quoted.quotedPlace ? { quotedPlace: quoted.quotedPlace } : {}),
          },
        },
        judgedPlaceOf(issue),
      );
    }
    return out;
  }
  if (declared.status !== "ok") return out;
  const { definition, ownModule } = declared;
  const resource = { kind: m.kind, name: m.metadata?.name as string };
  const schema = world.focus ? focusedSchema(world.focus.at, world.focus.ref) : world.validationSchemaFor(definition);
  if (Object.keys(schema).length === 0) return out;
  // A kind's own schema may point a slot at a PROJECTION — of a resource it
  // references, or of this very declaration — resolved per resource. A failure
  // is reported, never dropped: an entry that could not be read vanishes from
  // the projected shape, so the slot typed from it would reject a field the
  // author did declare with nothing saying why.
  const projectionFailures: ProjectionFailure[] = [];
  const projected = resolveSchemaProjections(
    schema,
    m as Record<string, any>,
    world.projectionScope,
    projectionFailures,
  ) as Record<string, any>;
  if (projected !== schema) readingFor(m, "", () => recordRead(undefined, "schema", projected));
  if (!ownModule || rootModules.has(ownModule)) {
    for (const failure of projectionFailures) {
      // A projection through a library's own resource INPUT is the injection
      // site's to judge.
      if (!isReportedAtConsumer(failure)) continue;
      push({
        severity: DiagnosticSeverity.Error,
        code: projectionFailureCode(failure),
        source: SOURCE,
        message: `${messageLead(m, resource.name)}${describeProjectionFailure(failure)}`,
        data: { resource, filePath, path: pointerToPath(failure.pointer) },
      });
    }
  }
  // AJV on substituted data — CEL fields replaced with typed placeholders —
  // through the REGISTRY, so a kind whose schema references a shape declared
  // elsewhere is checked on the instance that holds it. A whole-value chain to
  // an input the configuration decides is held to its slot as that literal.
  const narrowed = withNarrowedLiterals(m as Record<string, unknown>, world.narrowing?.(ownModule, importPathOf(m))?.chains);
  const creation = world.creation?.(m);
  // A sub-verdict's value as the validator holds it on reaching its boundary.
  const handed = creation?.prefill
    ? withFill(
        creation.prefill.way ? withWayTo(narrowed.value, creation.prefill.at) : narrowed.value,
        relocatedFill(creation.prefill.fill, creation.prefill.at),
      )
    : narrowed.value;
  const comparison: ValueComparison = {
    kind: "value",
    value: handed,
    schema: projected,
    // A resource's own config: the kernel decodes its plain-encoded
    // literals and fills its defaults when it creates it.
    substitute: { decode: true },
    defaults: "creation",
    // Each value validated on its own is a leaf of the resource's depth.
    ownValues: ownValuePositions(m as Record<string, unknown>, projected, defs.referenceSites(m, aliases, world.aliasesByModule)),
  };
  const ready = creation ? creation.filling(() => prepared(comparison, projected, defs)) : prepared(comparison, projected, defs);
  creation?.prepared(projected, handed, ready.data);
  if (creation?.discover) return out;
  // A sub-verdict's summary is read off this validation.
  const own = recordingCarveFocus(() => judgePrepared(comparison, projected, ready, defs));
  // Value slots that must satisfy a type declared elsewhere on the resource
  // (`x-telo-value-schema-from`).
  const valueSchemaDeclared = valueSchemaJudgement(m as Record<string, any>, schema, world.types, world.valueSchemaHost);
  const valueSchema = resolveJudgement(valueSchemaDeclared, (plan) => judgePlan(plan, defs), defs);
  // A validation that could not finish holds no verdict on its value: that is
  // its one finding.
  const ownUnfinished = unfinishedOf(own);
  if (ownUnfinished) {
    const found = nestingDiagnostic(m, "the resource", ownUnfinished);
    // A named shape read as the empty schema: what the module's other findings
    // say was read through it.
    const deepShape = kindRole(definition, (k) => defs.resolve(k)) === "Telo.Type" && writtenShapeSchema(m.schema) !== m.schema;
    push(deepShape ? refusing(found, [moduleReadThroughRefusal(world.moduleFiles(ownModule))]) : found);
  }
  for (const { path, unfinished } of valueSchema.unfinished) push(nestingDiagnostic(m, `'${path}'`, unfinished, path));
  const issues = [...issuesOf(own), ...valueSchema.issues];
  // A module file named at a host-path slot that says what the path names,
  // where the loader found the other kind of entry.
  if (!ownModule || rootModules.has(ownModule)) {
    // A shape whose values are stored or serialized holds no live value.
    for (const problem of serializableProblems(
      projected,
      m,
      (value) => world.valueSchemaHost.typeSchemaOf(value, m as Record<string, any>),
      (ref) => defs.schemaForId(ref),
    )) {
      push({
        severity: DiagnosticSeverity.Error,
        code: "SCHEMA_NOT_SERIALIZABLE",
        source: SOURCE,
        message: `${messageLead(m, resource.name)}${problem.message}`,
        data: { resource, filePath, path: pointerToPath(problem.pointer) },
      });
    }
    // A map of path variables against the template it fills.
    for (const problem of pathParamsProblems(projected, m as Record<string, any>, {
      external: (ref) => defs.schemaForId(ref),
      declarationOf: (value, holder) => {
        const found = world.projectionScope.resolveManifest(value, holder);
        return found && "manifest" in found ? found.manifest : undefined;
      },
      typedValues: () => valueSchemaSites(m as Record<string, any>, schema, world),
    })) {
      push(
        {
          severity: DiagnosticSeverity.Error,
          code: problem.code,
          source: SOURCE,
          message: `${messageLead(m, resource.name)}${problem.message}`,
          data: { resource, filePath, path: problem.path },
        },
        problem.judgedAt,
      );
    }
    // A selector's namespace prefixes against the map its annotation names.
    for (const problem of namespacePrefixProblems(projected, m as Record<string, unknown>, (ref) => defs.schemaForId(ref))) {
      push({
        severity: DiagnosticSeverity.Error,
        code: XPATH_PREFIX_UNDECLARED,
        source: SOURCE,
        message: `${messageLead(m, resource.name)}${problem.message}`,
        data: { resource, filePath, path: problem.path },
      });
    }
    // A literal against the map its known values are read from.
    const knownHost = knownValuesHost(world.types, defs, aliases, world.aliasesByModule);
    for (const problem of knownValueProblems(projected, m as Record<string, unknown>, m as Record<string, any>, knownHost)) {
      const path = renderValuePath(problem.path);
      push({
        severity: DiagnosticSeverity.Error,
        code: VALUE_UNKNOWN,
        source: SOURCE,
        message: `${messageLead(m, resource.name)}${problem.message}`,
        data: { resource, filePath, path },
      });
    }
    // A string naming a property of a schema computed from the resource.
    for (const finding of propertyNameFindings(m as Record<string, any>, synthesisOf(world.valueSchemaHost))) {
      push({
        severity: DiagnosticSeverity.Error,
        code: PROPERTY_NAME_UNDECLARED,
        source: SOURCE,
        message: `${messageLead(m, resource.name)}${finding.message}`,
        data: { resource, filePath, path: finding.path },
      });
    }
    for (const diagnostic of moduleFileEntryMismatches(m, (path) => navigateSchemaToExprPath(projected, path))) {
      push(diagnostic);
    }
  }
  // A child extending without `base:` keeps its parent's `required` on its own
  // surface; a missing field it inherits says so, matched against names derived
  // from the parent, never against the validator's prose.
  const inheritedRequired = inheritedRequiredFields(definition, importerDefResolver(defs, aliases));
  const parentKind = (definition as { extends?: string } | undefined)?.extends;
  const fulfilment = needTypeOf(definition) !== undefined;
  const kindDocument = m.kind === "Telo.Definition";
  for (const issue of issues) {
    // An undeclared or missing field of a fulfilment is the need table's one
    // report.
    if (fulfilment && needTableReportsFinding(issue)) continue;
    if (kindDocument && kindDocumentFindingReportedElsewhere(issue)) continue;
    // A port's `default: null` is `DEFAULT_INVALID`'s one report.
    if (isNullPortDefaultFinding(m, issue.path)) continue;
    const judgedAt = judgedPlaceOf(issue);
    const inherited =
      issue.keyword === "required" && issue.missingProperty !== undefined
        ? inheritedRequired.filter((f) => f === issue.missingProperty)
        : [];
    const hint =
      inherited.length > 0 && parentKind
        ? ` — ${inherited.map((f) => `'${f}'`).join(", ")} ${inherited.length > 1 ? "come" : "comes"} from ${quoteKindFor(m, parentKind)}, which this kind extends without a 'base:' mapping, so the parent's required fields stay on this kind's author surface. Add 'base:' to set them internally; that also narrows the surface to this kind's own schema.`
        : "";
    // A value type admitting text refuses one that does not read under its own
    // code, the reason already in the message.
    const lead = messageLead(m, resource.name);
    const quote = (quoted: { quotedPlace?: QuotedPlace[] }) => (quoted.quotedPlace ? { quotedPlace: quoted.quotedPlace } : {});
    const textRefusal = valueTypeRefusalCode(issue);
    if (textRefusal !== undefined) {
      const quoted = quotingIssue(lead, issue, issue.path);
      push(
        {
          severity: DiagnosticSeverity.Error,
          code: textRefusal,
          source: SOURCE,
          message: quoted.message,
          data: { resource, filePath, path: issue.path, ...quote(quoted) },
        },
        judgedAt,
      );
      continue;
    }
    // A relative literal at a host-path slot is its own finding, with the
    // repair that is right when the path names a file of the module.
    if (issue.valueType && VALUE_TYPES.get(issue.valueType)?.fromHost !== undefined) {
      const written = navigatePath(m, issue.path);
      // A tag that always builds a string (`!interpolate`) is a string source
      // whatever its text, never a relative literal to repair.
      const slotSchema = navigateSchemaToExprPath(projected, issue.path);
      if (isTaggedSentinel(written)) {
        push(
          {
            severity: DiagnosticSeverity.Error,
            code: "HOST_PATH_UNTYPED_SOURCE",
            source: SOURCE,
            message:
              `${messageLead(m, resource.name)}'${issue.path}' is a Telo.HostPath, but !${written.engine} ` +
              `produces a plain string. ${HOST_PATH_SOURCES}${alsoAccepts(slotSchema)}`,
            data: { resource, filePath, path: issue.path },
          },
          judgedAt,
        );
        continue;
      }
      const quoted = quotingIssue(lead, issue, issue.path, `.${alsoAccepts(slotSchema)}`);
      push(
        {
          severity: DiagnosticSeverity.Error,
          code: "HOST_PATH_RELATIVE",
          source: SOURCE,
          message: quoted.message,
          data: {
            resource,
            filePath,
            path: issue.path,
            ...quote(quoted),
            ...(typeof written === "string" ? { fix: { replacement: written, tag: "module-path" as const } } : {}),
          },
        },
        judgedAt,
      );
      continue;
    }
    const quoted = quotingIssue(lead, issue, issue.path, hint);
    push(
      {
        severity: DiagnosticSeverity.Error,
        code: "SCHEMA_VIOLATION",
        source: SOURCE,
        message: quoted.message,
        data: { resource, filePath, path: issue.path, ...quote(quoted) },
      },
      judgedAt,
    );
  }
  return out;
}
