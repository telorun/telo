import { joinConcretePath, parseConcretePath, type ResourceManifest } from "@telorun/sdk";
import { valueTypeRefusalCode } from "./schema-error-report.js";
import { valueSchemaSites, type ValueSchemaSite } from "./derived-slots.js";
import { type ExternalSchemaResolver, type SchemaIssue } from "./schema-compat.js";
import type { SchemaValidationOutcome, ValidationUnfinished } from "./schema-validation.js";
import type { StandIns } from "./stand-in-findings.js";
import type { OwnValuePositions } from "./value-depth.js";
import { declared, issuesOf, unfinishedOf, type DeclaredJudgement, type ValueComparison } from "./schema-comparison.js";
import { readingFor, recordRead } from "./read-ledger.js";
import { askedForSentence, locationPath, type ValueSchemaHost } from "./value-schema-slot.js";
import type { DeclarationRequests } from "./declaration-requests.js";

/**
 * `x-telo-value-schema-from: "<location>"` — the value written at the annotated
 * node must satisfy every type the location names from the resource: a field of
 * its own, or a pointer that may cross its references.
 *
 * The motivating shape is a kind with ONE declared output contract and SEVERAL
 * places that must each produce it — a decision table's rows, a switch's arms.
 * Only the branch that wins at runtime gets checked there, so a mistyped branch
 * ships and fails on the one input that selects it. This annotation checks every
 * branch statically instead.
 *
 * Generic and topology-driven: the analyzer hardcodes no kind. The slots and the
 * type each resolves to come from the shared reader (`derived-slots.ts`), which
 * the kernel decodes literals through at creation. A field that resolves to no
 * schema — an optional `outputType` left undeclared — is skipped: declaring the
 * contract is what opts into the check.
 */

/** The validator holding the registered shapes, and the resolver that lets the
 *  decoding walk see through them. */
export interface ShapeAwareValidator {
  validate(
    data: unknown,
    schema: Record<string, any>,
    standIns?: StandIns,
    ownValues?: OwnValuePositions,
  ): SchemaValidationOutcome;
  external: ExternalSchemaResolver;
}

/** What the `x-telo-value-schema-from` slots of one resource raise: each slot's
 *  issues, and the path of every slot whose validation could not finish. */
export interface ValueSchemaFindings {
  issues: SchemaIssue[];
  unfinished: { path: string; unfinished: ValidationUnfinished }[];
}

/**
 * Every `x-telo-value-schema-from` slot in one resource, held to its type.
 *
 * CEL leaves are replaced with schema-shaped placeholders before AJV runs
 * (`substituteCelFields`), so an expression is accepted wherever its slot's
 * declared type would be, and a literal in a value type's plain encoding is
 * decoded. What this DOES catch is structural disagreement no runtime value can
 * fix: a missing required property, an unknown property under
 * `additionalProperties: false`, or a literal of the wrong type. A shape the type
 * names is seen through by the decoding walk and the validator alike.
 */
export function valueSchemaJudgement(
  manifest: Record<string, any>,
  defSchema: Record<string, any> | undefined,
  /** The declarations a named type resolves against. */
  types: DeclarationRequests,
  /** Follows a location across a reference. Omitted by a caller holding no
   *  module scope, where a location is read off the resource alone. */
  valueSchemaHost?: ValueSchemaHost,
): DeclaredJudgement<ValueSchemaFindings> {
  return valueSitesJudgement(manifest, valueSchemaSites(manifest, defSchema, { types, valueSchemaHost }));
}

/** {@link valueSchemaJudgement} of `sites` alone, values `manifest` holds. */
export function valueSitesJudgement(
  manifest: Record<string, any>,
  sites: readonly ValueSchemaSite[],
): DeclaredJudgement<ValueSchemaFindings> {
  for (const { path, schema } of sites) {
    readingFor(manifest as ResourceManifest, path, () => recordRead(undefined, "schema", schema));
  }
  const comparisons: ValueComparison[] = sites.map(({ value, schema }) => ({
    kind: "value",
    value,
    schema,
    substitute: { decode: true },
  }));
  return declared(comparisons, (verdicts) => {
    const issues: SchemaIssue[] = [];
    const unfinished: ValueSchemaFindings["unfinished"] = [];
    sites.forEach(({ path, from: written, askedAt }, index) => {
      const from = locationAsPath(written);
      const verdict = verdicts[index]!;
      const stopped = unfinishedOf(verdict);
      if (stopped) {
        unfinished.push({ path, unfinished: stopped });
        return;
      }
      for (const issue of issuesOf(verdict)) {
        // The location is in the message already; where it ranges over several
        // places, the one asking is not.
        const askedFor =
          issue.missingProperty !== undefined && !(askedAt.length === 1 && askedAt[0] === from)
            ? askedForSentence(issue.missingProperty, askedAt)
            : undefined;
        issues.push({
          // A value type's own refusal keeps what names it, so it reports under the
          // type's code wherever the slot is.
          ...(valueTypeRefusalCode(issue) ? { keyword: issue.keyword, valueType: issue.valueType } : {}),
          message: `\`${path}\` does not satisfy the type declared at \`${from}\`: ${issue.message}${askedFor ? `. ${askedFor}` : ""}`,
          // The places the message writes, so a placement can write them again.
          places: [path, from].filter((place, i) => parseConcretePath(place) !== undefined && (i === 0 || place !== path)),
          path: joinConcretePath(path, issue.path),
        });
      }
    });
    return { issues, unfinished };
  });
}

/** A location written as a JSON Pointer (`/input/model`), as the path of the
 *  resource it is read from (`input.model`), so a finding moved under an inline
 *  declaration's place quotes it in full from there; any other form as written. */
function locationAsPath(location: string): string {
  if (!/^\/[^/]/.test(location) || /[\s{},]/.test(location)) return location;
  return locationPath(location.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~")));
}
