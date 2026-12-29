import { joinConcretePath } from "@telorun/sdk";
import type { ResourceManifest } from "@telorun/sdk";
import { withQuotedPath } from "./quoted-place.js";
import { abstractKindMessage, isInstantiableDefinition } from "./instantiable-kind.js";
import { collectRefs } from "./reference-field-map.js";
import { isInlineDeclaration } from "./resolved-reference.js";
import { collectProperties, resolveRef } from "./schema-compat.js";
import { SCHEMA_NESTING_EXCEEDED, schemaNestingExceededSentence } from "./schema-validation.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { valueSchemaJudgement } from "./validate-value-schema.js";
import {
  declared,
  issuesOf,
  joinJudgements,
  mapJudgement,
  unfinishedOf,
  type Judgement,
  type ValueComparison,
} from "./schema-comparison.js";
import { answeringInOrder, NO_SHAPE_READS, resolveJudgement } from "./schema-judge.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import { parseKeys, pathText } from "./template-expansion.js";
import { ownValuePositions } from "./own-value-positions.js";
import { printKind, printWrittenKind, quoteKind, type KindSpeller } from "./kind-spelling.js";

const SOURCE = "telo-analyzer";

/** Minimal view of a definition needed to validate an inline resource's config.
 *  `kind` is the DEFINITION DOC's kind (`Telo.Definition` / `Telo.Abstract`) —
 *  what says whether the declaration may exist at all — and `metadata` names the
 *  canonical kind the implementations hint is looked up under. */
export interface InlineDefinitionLookup {
  (kind: string):
    | { kind?: string; metadata?: { module?: string; name?: unknown }; schema?: Record<string, any> }
    | undefined;
}

/**
 * Inline extraction replaces two kinds of inline declaration with a reference,
 * and the per-resource walk checks each one it extracts: one at a reference site
 * of the kind's reach, and the dispatch target of a named step in a step body.
 * This pass checks every inline declaration extraction leaves in place: whether
 * its kind exists, whether it can be instantiated, and its config schema. Those
 * sit at an `x-telo-ref` slot inside a step body — the target of a step with no
 * `name`, every target of a body a `base:` mapping forwards other than verbatim
 * as `self.<field>`, and any reference slot of a step other than its dispatch
 * field. It also checks, recursively, every inline declaration nested inside one
 * it checks — e.g. `invoke: { kind: Acme.ReadLine, prompt: "…" }`, where
 * `prompt` belongs in the step's `inputs`, not the config.
 *
 * Walks the manifest data together with its definition schema, resolving local
 * `$ref`s (so step trees of arbitrary depth are covered). At each `x-telo-ref`
 * slot holding an inline resource, the inline's config is validated against its
 * own kind's schema, then recursed into so inline resources nested inside
 * inline resources are covered.
 *
 * {@link nestedInlineAnchors} finds each such declaration, and
 * {@link validateNestedInline} judges one. Non-mutating: diagnostics are
 * anchored to the holder's identity and a concrete dotted path matching the
 * position-index key format; `rewriteSyntheticOrigins` reroutes those on
 * inline-extracted (synthetic) manifests back to the root doc.
 *
 * This finds every such declaration at a reference slot of `root` — not one
 * nested inside another, which its holder's check reaches — with its keys.
 */
export function nestedInlineAnchors(
  root: unknown,
  rootSchema: Record<string, any>,
): { readonly keys: readonly (string | number)[]; readonly value: Record<string, any> }[] {
  const out: { keys: readonly (string | number)[]; value: Record<string, any> }[] = [];
  walkSlots(root, rootSchema, rootSchema, [], (data, keys) => {
    if (data && typeof data === "object" && !Array.isArray(data) && isInlineDeclaration(data)) {
      out.push({ keys, value: data as Record<string, any> });
    }
  });
  return out;
}

/** The reference slots `data` holds a value at, walking it with its schema
 *  where the schema declares structure. */
function walkSlots(
  data: unknown,
  schema: Record<string, any> | undefined,
  schemaRoot: Record<string, any>,
  keys: readonly (string | number)[],
  atSlot: (data: unknown, keys: readonly (string | number)[]) => void,
): void {
  if (!schema || typeof schema !== "object") return;
  const resolved = resolveRef(schema, schemaRoot);

  // Reference slot: the value is either a named reference (`{kind, name}`,
  // validated as its own manifest) or an inline resource to validate here.
  if (collectRefs(resolved).length > 0) {
    atSlot(data, keys);
    return;
  }

  if (Array.isArray(data)) {
    const itemSchema = resolved.items as Record<string, any> | undefined;
    if (!itemSchema) return;
    for (let i = 0; i < data.length; i++) {
      walkSlots(data[i], itemSchema, schemaRoot, [...keys, i], atSlot);
    }
    return;
  }

  if (data && typeof data === "object") {
    const props = collectProperties(resolved);
    const additional =
      resolved.additionalProperties &&
      typeof resolved.additionalProperties === "object" &&
      !Array.isArray(resolved.additionalProperties)
        ? (resolved.additionalProperties as Record<string, any>)
        : undefined;
    // Descend only where the schema declares structure. Freeform fields
    // (`additionalProperties: true`, e.g. step `inputs`) carry caller data
    // that may coincidentally look like `{kind: …}`; not descending there
    // keeps the inline-resource detection anchored to real ref slots.
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      const propSchema = props[key] ?? additional;
      if (!propSchema) continue;
      walkSlots(value, propSchema as Record<string, any>, schemaRoot, [...keys, key], atSlot);
    }
  }
}

/**
 * One inline declaration at `path` of the declaration `resource` names:
 * whether its kind exists, whether it can be instantiated, and its config
 * schema — then every inline declaration nested inside it, recursively. Its
 * config's comparisons are declared, in written order, each declaration's
 * before those nested inside it.
 */
export function validateNestedInline(
  inline: Record<string, any>,
  path: string,
  at: {
    readonly resource: { kind: string; name: string };
    readonly filePath: string | undefined;
    /** The scope the declaration is written in, which spells its kinds. */
    readonly scope: KindSpeller;
    /** The declaration a judgement was asked about: its findings carry no label. */
    readonly unlabelled?: boolean;
  },
  lookupDefinition: InlineDefinitionLookup,
  types: DeclarationRequests,
  implementationsOf: (canonicalKind: string) => string[],
): Judgement<AnalysisDiagnostic[]> {
  const { resource, filePath, scope } = at;
  const lead = at.unlabelled ? "" : `${printWrittenKind(resource.kind, scope)}/${resource.name}: `;

  function validateInline(inline: Record<string, any>, path: string): Judgement<AnalysisDiagnostic[]> {
    const kind = inline.kind as string;
    const def = lookupDefinition(kind);
    // Unknown kind: these step-body slots are invisible to the reach-driven
    // reference checks too, so nothing else would flag it — report here.
    if (!def) {
      return [
        {
          severity: DiagnosticSeverity.Error,
          code: "UNDEFINED_KIND",
          source: SOURCE,
          message: `${lead}inline ${kind} at '${path}': No Telo.Definition found for kind '${kind}'.`,
          data: { resource, filePath, path: `${path}.kind` },
        },
      ];
    }
    // A contract written where an instance belongs. Checked before the schema
    // bail-out below, because an abstract routinely declares no `schema:` —
    // returning there would leave the declaration unreported at both ends,
    // static and, until dispatch, runtime.
    if (!isInstantiableDefinition(def)) {
      const canonical = `${def.metadata?.module}.${def.metadata?.name as string}`;
      return [
        {
          severity: DiagnosticSeverity.Error,
          code: "ABSTRACT_KIND_INSTANTIATED",
          source: SOURCE,
          message: `${lead}inline ${printKind(canonical, scope, kind)} at '${path}': ${abstractKindMessage(quoteKind(canonical, scope, kind), implementationsOf(canonical))}`,
          data: { resource, filePath, path: `${path}.kind` },
        },
      ];
    }
    // Kind exists but declares no config schema (e.g. a pure Telo.Type): no
    // config to validate and no schema-declared slots to nest resources in.
    if (!def.schema) return [];
    const schema = def.schema;
    // `kind` / `metadata` are implicit on every resource; inject them so a
    // strict `additionalProperties: false` config schema doesn't reject them.
    const effectiveSchema =
      schema.additionalProperties === false
        ? {
            ...schema,
            properties: {
              kind: { type: "string" },
              metadata: { type: "object" },
              ...schema.properties,
            },
          }
        : schema;
    // Inline resources omit `metadata` — it is synthesized when the kernel
    // registers them (and by `normalizeInlineResources` for extracted slots,
    // which assigns a derived `metadata.name`). Config schemas conventionally
    // declare `required: ["metadata", …]` with `metadata.name` required, so add
    // a placeholder before validating to mirror the post-registration shape.
    const existingMeta =
      inline.metadata && typeof inline.metadata === "object"
        ? (inline.metadata as Record<string, unknown>)
        : {};
    const data = { ...inline, metadata: { name: "__inline__", ...existingMeta } };
    // The same two passes the top-level resource loop runs, on the same
    // validator, so a kind's guarantees don't depend on whether the author wrote
    // it standalone or inline (under a step's `invoke:`, or in a `with:` scope)
    // — and CLAUDE.md mandates inline for a single-use resource, so inline is
    // the common shape rather than the exception. `data` carries the synthesized
    // metadata; `x-telo-value-schema-from` reads sibling fields off the
    // resource, which are present either way. A resource's own config, inline
    // or standalone: the kernel decodes its plain-encoded literals when it
    // creates it.
    const own: ValueComparison = {
      kind: "value",
      value: data,
      schema: effectiveSchema,
      substitute: { decode: true, root: effectiveSchema },
      ownValues: ownValuePositions(data, effectiveSchema, []),
    };
    const valueSchema = valueSchemaJudgement(data, schema, types);
    return declared([own, ...valueSchema.comparisons], ([ownVerdict, ...valueVerdicts]) => {
      const diagnostics: AnalysisDiagnostic[] = [];
      const values = resolveJudgement(valueSchema, answeringInOrder(valueVerdicts), NO_SHAPE_READS);
      const ownUnfinished = unfinishedOf(ownVerdict!);
      const unfinishedAt = [...(ownUnfinished ? [{ path: "", unfinished: ownUnfinished }] : []), ...values.unfinished];
      for (const { path: at, unfinished } of unfinishedAt) {
        const place = joinConcretePath(path, at);
        diagnostics.push(
          withQuotedPath(
            {
              severity: DiagnosticSeverity.Error,
              code: SCHEMA_NESTING_EXCEEDED,
              source: SOURCE,
              message: `${lead}${schemaNestingExceededSentence(`the inline ${printWrittenKind(kind, scope)} at '${place}'`, unfinished)}`,
              data: { resource, filePath, path: place },
            },
            place,
          ),
        );
      }
      const inlineIssues = [...issuesOf(ownVerdict!), ...values.issues];
      for (const issue of inlineIssues) {
        diagnostics.push(
          withQuotedPath(
            {
              severity: DiagnosticSeverity.Error,
              code: "SCHEMA_VIOLATION",
              source: SOURCE,
              message: `${lead}inline ${printWrittenKind(kind, scope)} at '${path}': ${issue.message}`,
              data: { resource, filePath, path: joinConcretePath(path, issue.path) },
            },
            [
              path,
              // The inline declaration's own places, written relative to it.
              ...(issue.places ?? []).map((text, i) => ({ text, relativeTo: path, mark: "`" as const, anywhere: i > 0 })),
            ],
          ),
        );
      }
      // Recurse into the inline body against its own schema so deeper inline
      // resources (e.g. an inline Telo.Sequence's own steps) are validated too.
      const nested: Judgement<AnalysisDiagnostic[]>[] = [];
      walkSlots(inline, schema, schema, parseKeys(path), (data, keys) => {
        if (data && typeof data === "object" && !Array.isArray(data) && isInlineDeclaration(data)) {
          nested.push(validateInline(data as Record<string, any>, pathText(keys)));
        }
      });
      return mapJudgement(joinJudgements(nested), (found) => [...diagnostics, ...found.flat()]);
    });
  }

  return validateInline(inline, path);
}
