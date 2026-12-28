// What an `x-telo-schema-from` slot reports: the failures a resource's kind
// alone decides, and at each site the failures a sibling decides and the
// mismatches between the value and the schema derived for it.

import { joinConcretePath, type ResourceManifest } from "@telorun/sdk";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionLookup } from "./definition-registry.js";
import type { DerivedSlotContext } from "./derived-slots.js";
import { printedKindOf } from "./kind-spelling.js";
import type { SchemaFromSiteEvent } from "./manifest-visitor.js";
import { withQuotedPath } from "./quoted-place.js";
import { declared, issuesOf, unfinishedOf, type Judgement, type ValueComparison } from "./schema-comparison.js";
import { valueTypeRefusalCode } from "./schema-error-report.js";
import { isSchemaFromSite, schemaFromIsKindDecidable, schemaFromSites, type SchemaFromFailure } from "./schema-from-sites.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededMessage } from "./schema-validation.js";

const SOURCE = "telo-analyzer";

/** A failure an `x-telo-schema-from` slot of `r` raises, as reported. */
export function schemaFromFailureDiagnostic(r: ResourceManifest, failure: SchemaFromFailure): AnalysisDiagnostic {
  return withQuotedPath(
    {
      severity: DiagnosticSeverity.Error,
      code: failure.code,
      source: SOURCE,
      message: failure.message,
      data: {
        resource: { kind: r.kind, name: r.metadata!.name as string },
        filePath: (r.metadata as { source?: string } | undefined)?.source,
        path: failure.path,
      },
    },
    failure.path,
  );
}

/**
 * The failures `r`'s kind alone decides at its `x-telo-schema-from` slots — a
 * malformed expression, an alias-qualified anchor naming nothing — each once,
 * at the declared pattern, whatever `r` wrote.
 */
export function schemaFromDeclaredFailures(
  r: ResourceManifest,
  registry: DefinitionLookup,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver> | undefined,
  ctx: DerivedSlotContext,
): SchemaFromFailure[] {
  const out: SchemaFromFailure[] = [];
  const seen = new Set<string>();
  const declared = registry.declaredReachOf(r, aliases, aliasesByModule);
  for (const stop of declared?.stops ?? []) {
    if (stop.viaAnchor) continue;
    for (const { schemaFrom } of stop.schemaFrom) {
      if (!schemaFromIsKindDecidable(schemaFrom)) continue;
      const slot = { fieldPath: stop.path, path: stop.path, value: undefined };
      for (const site of schemaFromSites(r as Record<string, any>, slot, schemaFrom, ctx)) {
        if (isSchemaFromSite(site)) continue;
        const key = `${site.code}\0${site.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(site);
      }
    }
  }
  return out;
}

/**
 * One concrete `x-telo-schema-from` site of `r`: the anchor ref resolved to the
 * concrete kind, the JSON Pointer navigated into that kind's (or instance's)
 * schema, and the value validated against it — a failure that turns on the
 * sibling anchor's value, and each mismatch.
 */
export function schemaFromSiteDiagnostics(
  r: ResourceManifest,
  e: Pick<SchemaFromSiteEvent, "fieldPath" | "concretePath" | "value" | "holder" | "entry">,
  registry: DefinitionLookup,
  ctx: DerivedSlotContext,
): Judgement<{ failures: SchemaFromFailure[]; diagnostics: AnalysisDiagnostic[] }> {
  const resourceLabel = `${printedKindOf(r)}/${r.metadata!.name as string}`;
  const resourceData = { kind: r.kind, name: r.metadata!.name as string };
  const filePath = (r.metadata as { source?: string } | undefined)?.source;
  const kindDecidable = schemaFromIsKindDecidable(e.entry.schemaFrom);
  const sites = schemaFromSites(
    r as Record<string, any>,
    { fieldPath: e.fieldPath, path: e.concretePath, value: e.value, holder: e.holder },
    e.entry.schemaFrom,
    ctx,
  );
  const judged = sites.filter(isSchemaFromSite);
  // An enumerated derived slot: the kernel decodes it at creation.
  const comparisons: ValueComparison[] = judged.map((site) => ({
    kind: "value",
    value: site.value,
    schema: site.schema,
    substitute: { decode: true },
  }));
  return declared(comparisons, (verdicts) => {
    const failures: SchemaFromFailure[] = [];
    const diagnostics: AnalysisDiagnostic[] = [];
    for (const site of sites) {
      if (!isSchemaFromSite(site)) {
        // A kind-decided failure is the declared half's.
        if (!kindDecidable) failures.push(site);
        continue;
      }
      const verdict = verdicts[judged.indexOf(site)]!;
      const unfinished = unfinishedOf(verdict);
      if (unfinished) {
        diagnostics.push(
          withQuotedPath(
            {
              severity: DiagnosticSeverity.Error,
              code: SCHEMA_NESTING_EXCEEDED,
              source: SOURCE,
              message: schemaNestingExceededMessage(resourceLabel, `'${site.path}'`, unfinished),
              data: { resource: resourceData, filePath, path: site.path },
            },
            site.path,
          ),
        );
        continue;
      }
      const issues = issuesOf(verdict);
      if (site.form !== "anchored") {
        const against = site.form === "instance" ? site.source : `schema from '${site.source}'`;
        for (const issue of issues) {
          diagnostics.push(
            withQuotedPath(
              {
                severity: DiagnosticSeverity.Error,
                code: valueTypeRefusalCode(issue) ?? "DEPENDENT_SCHEMA_MISMATCH",
                source: SOURCE,
                message: `${resourceLabel}: '${site.path}' does not match ${against}: ${issue.message}`,
                data: { resource: resourceData, filePath, path: site.path },
              },
              site.path,
            ),
          );
        }
        continue;
      }
      // Anchored at the offending node INSIDE the value, not at the slot: a
      // `returns:` list is an array of entries, and reporting every issue on the
      // `returns:` line puts them all on one line and none on the entry.
      for (const issue of issues) {
        diagnostics.push(
          withQuotedPath(
            {
              severity: DiagnosticSeverity.Error,
              code: valueTypeRefusalCode(issue) ?? "DEPENDENT_SCHEMA_MISMATCH",
              source: SOURCE,
              message: `${resourceLabel}: '${site.path}' does not match schema from '${site.source}': ${issue.message}`,
              data: {
                resource: resourceData,
                filePath,
                // An index-first sub-path (`[0].content`) joins with no dot.
                path: !issue.path
                  ? site.path
                  : issue.path.startsWith("[")
                    ? `${site.path}${issue.path}`
                    : joinConcretePath(site.path, issue.path),
              },
            },
            site.path,
          ),
        );
      }
    }
    return { failures, diagnostics };
  });
}
