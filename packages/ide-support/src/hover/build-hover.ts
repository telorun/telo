import {
  canonicalKindName,
  CelParseError,
  parseToAst,
  readRefSlot,
  type AnalysisRegistry,
  type AstDocument,
  type CelNode,
  type CelScopeQuery,
  type ManifestAnalysis,
} from "@telorun/analyzer";
import type { HoverResult } from "../types.js";
import { chainAt } from "../cel-chain.js";
import { describeFunction, functionSignature, moduleCallAt } from "../cel/module-calls.js";
import { macroAt } from "../cel/macro-calls.js";
import { celSymbolAt, describeBinder } from "../cel/symbols.js";
import { describeKnownValue, knownValuesOf } from "../completions/known-value-offers.js";
import { docIdentity } from "../doc-identity.js";
import { policyHover, retryHover } from "./retry-hover.js";
import { annotationValueSchema } from "../completions/annotation-value-schema.js";
import { navigateSchema } from "../completions/detect-context.js";
import {
  resolveNodeAtPosition,
  scalarString,
  type ResolvedCursor,
} from "../completions/resolve-node.js";

type Definition = NonNullable<ReturnType<AnalysisRegistry["resolveDefinition"]>>;

/** Docs for the structural keys shared by every module doc, so hover is useful
 *  even at the root, where there is no user-authored schema to navigate. */
const STRUCTURAL_KEY_DOCS: Record<string, string> = {
  kind: "The resource kind — `Alias.Name` for an imported kind, or a `Telo.*` root kind.",
  metadata: "Resource identity: `name` (kebab-case, dot-free) and optional `namespace`.",
  imports: "Dependency map: PascalCase alias → `namespace/name@version` source string or object.",
  targets: "Boot sequence run after init — references to executable or `Telo.Service` resources, or inline invoke steps.",
  variables: "Typed inputs bound from host env vars (`env:` + JSON-Schema `type:`).",
  secrets: "Secret inputs bound from host env vars (`env:` + `type:`).",
  ports: "Inbound ports the app listens on, each bound to a host env var (Application only).",
  exports: "What importers may reference: `kinds` (kind gate) and `resources` (instance singletons).",
  include: "Partial files loaded into this module scope (paths / globs).",
  schema: "JSON Schema for the kind's config fields, with `x-telo-*` annotations.",
  extends: "What this kind is: a lifecycle role, an abstract contract or a concrete parent kind.",
  base: "Construction mapping (`super(...)`) over `self` for a concrete-`extends` definition.",
  controllers: "Controller locator (`pkg:npm`) implementing this kind.",
};

/** The kind value of the map that directly encloses `keyName` in the value slot. */
function typeName(t: string | Record<string, any> | undefined): string | undefined {
  if (typeof t === "string") return t;
  if (t && typeof t === "object" && typeof t.title === "string") return t.title;
  return undefined;
}

function kindHover(kind: string, def: Definition | undefined, registry: AnalysisRegistry | undefined): string {
  if (!def) return `\`${kind}\``;
  const lines: string[] = [`### ${kind}`];
  const effective = registry?.effectiveKindOf(def);
  const role = effective?.role ? `\`${effective.role}\`` : "resource";
  const nameOf = (identity: string) => registry?.moduleNameOf(identity) ?? identity;
  const module = def.metadata?.module ? ` · module \`${nameOf(def.metadata.module)}\`` : "";
  lines.push(`${role}${module}`);
  const schema = (effective ? effective.schema : def.schema) as Record<string, any> | undefined;
  const desc = schema?.description ?? schema?.title;
  if (typeof desc === "string" && desc) lines.push("", desc);
  if (def.extends) lines.push("", `Extends \`${canonicalKindName(def.extends, nameOf)}\``);
  const input = typeName(def.inputType);
  const output = typeName(def.outputType);
  if (input) lines.push(`Input \`${input}\``);
  if (output) lines.push(`Output \`${output}\``);
  return lines.join("\n");
}

function fieldHover(keyName: string, field: Record<string, any>): string {
  const lines: string[] = [];
  const type = Array.isArray(field.type) ? field.type.join(" | ") : field.type;
  const head = type ? `**${keyName}**: \`${type}\`` : `**${keyName}**`;
  lines.push(head);
  if (typeof field.description === "string" && field.description) {
    lines.push("", field.description);
  }
  // Through the shared accessor, so a slot whose constraint sits in an `anyOf`
  // branch — or in a `kind:` list — hovers like any other. Reading the raw
  // annotation here meant those slots showed no reference line at all.
  const refKinds = readRefSlot(field)?.kinds ?? [];
  if (refKinds.length > 0) {
    lines.push("", `Reference → ${refKinds.map((k) => `\`${k}\``).join(" | ")}`);
  }
  if (Array.isArray(field.enum) && field.enum.length > 0) {
    lines.push("", `Allowed: ${field.enum.map((v: unknown) => `\`${v}\``).join(", ")}`);
  }
  if (field.default !== undefined) lines.push(`Default: \`${JSON.stringify(field.default)}\``);
  return lines.length > 0 ? lines.join("\n") : `**${keyName}**`;
}

/** Field schema at the nearest enclosing resource, or undefined when the scope
 *  can't be resolved (no kind-bearing ancestor, or the path doesn't navigate). */
function fieldSchemaFor(
  resourceKind: string | undefined,
  relativePath: string[],
  registry: AnalysisRegistry | undefined,
): Record<string, any> | undefined {
  if (!resourceKind || !registry) return undefined;
  const schema = registry.effectiveKind(resourceKind)?.schema;
  if (!schema) return undefined;
  return navigateSchema(schema, relativePath, (from) =>
    registry.resolveSchemaFrom(from, resourceKind),
  );
}

export function buildHover(
  text: string,
  line: number,
  character: number,
  registry: AnalysisRegistry | undefined,
  docs?: AstDocument[],
  /** The host's analysis. Without it a CEL identifier hovers as nothing — its
   *  type is a property of the resolved scope, and there is no second source
   *  for it. */
  analysis?: ManifestAnalysis,
): HoverResult | undefined {
  const astDocs = docs ?? parseToAst(text);
  const resolved = resolveNodeAtPosition(text, astDocs, line, character);
  if (!resolved) return undefined;

  if (resolved.cel) {
    const hover = hoverForCel(text, resolved, astDocs, analysis?.celScope);
    // A CEL body is still a field value; when the cursor is on nothing
    // nameable inside it (an operator, a literal), fall through to the field's
    // own hover rather than reporting nothing.
    if (hover) return hover;
  }
  if (resolved.slot === "value") {
    return hoverForValue(resolved, registry, analysis, docIdentity(astDocs[resolved.docIndex]));
  }
  return hoverForKey(resolved, registry, text, astDocs);
}

/**
 * Hover for one identifier of a CEL chain.
 *
 * The TYPE comes from the resolved scope; a DESCRIPTION comes from whatever
 * schema node declared the name. Where to jump is the other half's answer
 * (`resolveCelTarget`) and is deliberately not consulted here — hover must
 * still say what `steps.encode.result` IS even though nothing in the manifest
 * declares it.
 */
function hoverForCel(
  text: string,
  resolved: ResolvedCursor,
  docs: AstDocument[],
  scopeQuery: CelScopeQuery | undefined,
): HoverResult | undefined {
  if (!resolved.cel || !scopeQuery) return undefined;
  const identity = docIdentity(docs[resolved.docIndex]);
  const resource = scopeQuery.resourceFor(identity.kind, identity.name);
  if (!resource) return undefined;

  let ast: CelNode;
  try {
    ast = resolved.cel.segment.ast();
  } catch (error) {
    // An expression the author is still writing does not parse. That means
    // there is no chain to hit-test, not an error to report from a hover — the
    // analyzer reports the syntax error itself. Only that failure is tolerated.
    if (!(error instanceof CelParseError)) throw error;
    return undefined;
  }

  const scope = scopeQuery.scopeAt(resource, resolved.concretePath ?? "");
  // A module call's name hovers as the function it binds to: its signature and
  // what it promises about determinism.
  const call = moduleCallAt(text, ast, resolved.cel.offset, scope);
  if (call && !call.onReceiver) {
    const fn = scope.moduleFunction(call.qualified);
    if (!fn) return undefined;
    const lines = ["```\n" + functionSignature(call.qualified, fn).label + "\n```"];
    const about = describeFunction(fn, scope.moduleCallFlags(call.qualified));
    if (about) lines.push("", about);
    return { contents: lines.join("\n") };
  }

  const macro = macroAt(text, ast, resolved.cel.offset, scope);
  if (macro) return { contents: macro };

  const hit = chainAt(ast, resolved.cel.offset);
  if (!hit) return undefined;
  // The chain UP TO the cursor, not the whole chain: hovering `resources` in
  // `resources.db.url` describes `resources`.
  const parts = hit.parts.slice(0, hit.index + 1).map((p) => p.name);
  const symbol = celSymbolAt(scope, parts);
  if (!symbol) return undefined;

  const lines = [symbol.type ? `**${symbol.name}**: \`${symbol.type}\`` : `**${symbol.name}**`];
  if (symbol.description) lines.push("", symbol.description);
  const binder = describeBinder(symbol);
  if (binder) lines.push("", binder);
  const chainText = parts.join(".");
  if (chainText !== symbol.name) lines.push("", `\`${chainText}\``);
  return { contents: lines.join("\n") };
}

function hoverForValue(
  resolved: ResolvedCursor,
  registry: AnalysisRegistry | undefined,
  analysis: ManifestAnalysis | undefined,
  resource: { kind?: string; name?: string },
): HoverResult | undefined {
  const key = resolved.path[resolved.path.length - 1];
  const value = scalarString(resolved.node);
  const range = resolved.replaceRange;

  if (key === "kind" && value) {
    return { contents: kindHover(value, registry?.resolveDefinition(value), registry), range };
  }

  // Field value: describe the field via the enclosing resource's schema. Works
  // when the value sits directly under a kind-bearing map (`siblingKind`); the
  // field path relative to that map is just the key.
  const field = key ? fieldSchemaFor(resolved.siblingKind, [key], registry) : undefined;
  const fieldDoc = key && field ? fieldHover(key, field) : undefined;

  // A literal naming one of the analyzer's known values for this field shows
  // that value's description, above the field's own.
  const known = value
    ? knownValuesOf(analysis, resource.kind, resource.name, resolved.concreteKeys ?? []).find(
        (k) => k.value === value,
      )
    : undefined;
  const about = known ? describeKnownValue(known.description) : undefined;
  if (about) {
    return { contents: [`**${value}**`, "", about, ...(fieldDoc ? ["", fieldDoc] : [])].join("\n"), range };
  }
  return fieldDoc ? { contents: fieldDoc, range } : undefined;
}

const resourceKindOf = (resolved: ResolvedCursor): string | undefined => resolved.resourceKind ?? resolved.docKind;

function hoverForKey(
  resolved: ResolvedCursor,
  registry: AnalysisRegistry | undefined,
  text: string,
  docs: AstDocument[],
): HoverResult | undefined {
  const keyName = scalarString(resolved.node);
  if (!keyName) return undefined;
  const range = resolved.replaceRange;

  // A resource's retry policy tied to a slot, and a step's `retry` beside the
  // `invoke:` it re-attempts: the schema walk below cannot see either, so say
  // which failures of the call they repeat.
  if (resolved.path.length === (resolved.resourceDepth ?? 0)) {
    const policy = policyHover(resolved.container, resourceKindOf(resolved), keyName, text, docs, registry);
    if (policy) {
      // The field's own description first, then what its policy repeats.
      const own = fieldSchemaFor(resourceKindOf(resolved), [keyName], registry);
      return { contents: own ? `${fieldHover(keyName, own)}\n\n${policy}` : policy, range };
    }
  }
  if (keyName === "retry") {
    const repeated = retryHover(resolved.container, text, docs, registry);
    if (repeated) return { contents: repeated, range };
  }

  const resourceKind = resolved.resourceKind ?? resolved.docKind;
  const relativePath = [...resolved.path.slice(resolved.resourceDepth ?? 0), keyName];
  const annotationKey = resourceKind
    ? (annotationValueSchema(resourceKind, relativePath.slice(0, -1))?.properties as Record<string, any> | undefined)?.[keyName]
    : undefined;
  const field = annotationKey ?? fieldSchemaFor(resourceKind, relativePath, registry);
  if (field) return { contents: fieldHover(keyName, field), range };

  const structural = STRUCTURAL_KEY_DOCS[keyName];
  if (structural && relativePath.length === 1) {
    return { contents: `**${keyName}**\n\n${structural}`, range };
  }
  return undefined;
}
