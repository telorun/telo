/**
 * `ZONE_ATTRIBUTE_VIOLATED` for a call that is not safe to repeat inside
 * anything that repeats it, over one configuration: the repeat check
 * (`repeat-check.ts`) over the call graph. Its twin over every configuration is
 * `zone-region-findings.ts`.
 *
 * It runs after the CEL walk, since a value that may be null, or that varies
 * with time, clears nothing.
 *
 * Browser-safe: no Node built-ins.
 */
import { parseCanonicalTypeSchemaId, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import type { CallGraph, CallGraphEdge, ResourceGraphNode, StepGraphNode } from "./call-graph.js";
import type { CallableFlags } from "./callable-flags.js";
import { bodyWriterIn } from "./body-writer.js";
import type { CelFactMaps } from "./cel-judge.js";
import type { DeclarationRequests } from "./declaration-requests.js";
import { BOOLEAN_LOGIC } from "./dependency-graph.js";
import { contractDeclarer, effectiveContractField } from "./extends-resolution.js";
import { isGeneratedDeclaration } from "./generated-name.js";
import { printedKindOf } from "./kind-spelling.js";
import { moduleCallNamesOf } from "./module-call-names.js";
import {
  repeatFindings,
  type RepeatEdge,
  type RepeatFacts,
  type RepeatNode,
  type RepeatScope,
  type RepeatSource,
  type RepeatWorld,
} from "./repeat-check.js";
import type { ExternalSchemaResolver } from "./schema-compat.js";
import { parseKeys, pathText } from "./template-expansion.js";
import type { TemplateForwardViews } from "./template-forward.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { resolveTypeFieldToSchema } from "./validate-cel-context.js";
import { registeredKinds, type DefinitionLookup } from "./zone-kinds.js";

type Keys = readonly (string | number)[];

/** What the check reads of the kinds, whichever driver runs it. */
export interface RepeatKinds {
  readonly resolveDef: DefinitionLookup;
  readonly schemaOf: (definition: ResourceDefinition) => Record<string, any> | undefined;
  /** The declarations a contract naming a shape resolves among. */
  readonly declarations: DeclarationRequests;
  readonly external?: ExternalSchemaResolver;
  /** Whether some configuration varies the named shape at an id. Absent, none is. */
  readonly varies?: (id: string) => boolean;
  readonly moduleCallNames: ReadonlyMap<string, ReadonlySet<string>>;
  /** The entry's own modules. */
  readonly reportModules: ReadonlySet<string>;
}

/** The scope both drivers read kinds and modules through. */
export function repeatScope(kinds: RepeatKinds, bodyWriterOf: RepeatScope["bodyWriterOf"]): RepeatScope {
  const resolve = registeredKinds(kinds.resolveDef);
  const varies = (id: string): boolean => kinds.varies?.(id) ?? false;
  // A shape some configuration varies decides nothing, so it answers none.
  const external: ExternalSchemaResolver = (ref) => (varies(ref) ? undefined : kinds.external?.(ref));
  return {
    resolveDef: kinds.resolveDef,
    schemaOf: kinds.schemaOf,
    contractOf: (definition) => {
      const declared = effectiveContractField(definition, resolve, "inputType");
      // A named shape is read as registered, whose references are canonical in
      // the module that wrote them; a declaration of the set may hold them as
      // written.
      const id = (declared as { $ref?: unknown } | undefined)?.$ref;
      if (parseCanonicalTypeSchemaId(id)) {
        if (varies(id as string)) return undefined;
        const registered = external(id as string);
        if (registered) return registered;
      }
      return resolveTypeFieldToSchema(
        declared,
        kinds.declarations,
        contractDeclarer(definition, resolve, "inputType") as Record<string, any> | undefined,
      );
    },
    external,
    moduleCallNamesOf: (manifest) => moduleCallNamesOf(kinds.moduleCallNames, manifest),
    owned: (manifest) => {
      const module = (manifest.metadata as { module?: string } | undefined)?.module;
      return !module || kinds.reportModules.size === 0 || kinds.reportModules.has(module);
    },
    bodyWriterOf,
  };
}

/** One finding's raw form, about the resource `about`. */
export function repeatDiagnostic(
  about: { readonly kind: string; readonly name: string; readonly manifest: ResourceManifest },
  message: string,
  path: string | undefined,
): AnalysisDiagnostic {
  return {
    severity: DiagnosticSeverity.Error,
    code: "ZONE_ATTRIBUTE_VIOLATED",
    source: "telo",
    message,
    data: {
      resource: { kind: about.kind, name: about.name },
      filePath: (about.manifest.metadata as { source?: string } | undefined)?.source,
      ...(path ? { path } : {}),
    },
  };
}

/** A resource as a message names it. */
export function repeatLabel(node: { kind: string; name: string; manifest: ResourceManifest }): string {
  return isGeneratedDeclaration(node.manifest) ? `the inline ${printedKindOf(node.manifest)}` : `${printedKindOf(node.manifest)} '${node.name}'`;
}

export interface RepeatArgs extends RepeatKinds {
  /** The call graph, with each templated declaration's dispatch edges. */
  readonly graph: CallGraph;
  readonly forwardViews?: TemplateForwardViews;
  readonly moduleCallFlags: (caller: ResourceManifest, qualified: string) => CallableFlags | undefined;
  /** What the CEL walk typed each expression as. */
  readonly facts: Pick<CelFactMaps, "checkedTypeByPath" | "sourceSchemaByPath" | "timeVaryingByPath">;
  /** Every declaration of the set, where an extraction's origin is found. */
  readonly manifests: readonly ResourceManifest[];
}

export function validateRepeats(args: RepeatArgs): AnalysisDiagnostic[] {
  const { graph, forwardViews, facts } = args;
  const steps = new Map<string, readonly RepeatNode[]>();
  const nodes = new Map<string, RepeatNode>();
  for (const node of graph.nodes.values()) nodes.set(node.id, { id: node.id, node });
  const resourceOf = (id: string): ResourceGraphNode => nodes.get(id)!.node as ResourceGraphNode;
  const placeOf = (node: RepeatNode): Keys => (node.node.type === "step" ? parseKeys(node.node.path) : []);
  const ownerOf = (node: RepeatNode): ResourceManifest =>
    node.node.type === "step" ? resourceOf(node.node.owner).manifest : node.node.manifest;

  // The walk types a kind document as the set holds it, not as it is registered.
  const documents = new Map(args.manifests.filter((m) => m.kind === "Telo.Definition").map((m) => [documentKey(m), m]));
  const factsAt = (source: RepeatSource, keys: Keys): RepeatFacts[] => {
    const manifest = "document" in source ? (documents.get(documentKey(source.document)) ?? source.document) : ownerOf(source.node);
    const path = pathText("document" in source ? keys : [...placeOf(source.node), ...keys]);
    const checkedType = facts.checkedTypeByPath.get(manifest)?.get(path);
    const produced = facts.sourceSchemaByPath.get(manifest)?.get(path);
    const timeVarying = facts.timeVaryingByPath.get(manifest)?.get(path);
    if (checkedType === undefined && produced === undefined && timeVarying === undefined) return [];
    return [{ ...(checkedType ? { checkedType } : {}), ...(produced ? { produced } : {}), ...(timeVarying ? { timeVarying } : {}) }];
  };

  const world: RepeatWorld<boolean> = {
    logic: BOOLEAN_LOGIC,
    resources: [...nodes.values()].filter((node) => node.node.type === "resource"),
    node: (id) => nodes.get(id),
    at: () => true,
    stepsOf: (id) => {
      let found = steps.get(id);
      if (!found) steps.set(id, (found = graph.steps(id).map((step) => nodes.get(step.id)!)));
      return found;
    },
    ownerOf: (step) => nodes.get((step.node as StepGraphNode).owner)!,
    edgesFrom: (id) => graph.edgesFrom(id).map((edge): RepeatEdge => ({ edge })),
    targets: ({ edge }) => [{ to: edge.to, held: true }],
    valueOf: (node) => (node.node.type === "step" ? node.node.step : node.node.manifest),
    keysOf: ({ edge }) => keysBeneath(edge, graph),
    placeOf,
    open: (value, held) => [{ value, held }],
    facts: (source, keys, held) => [{ held, facts: factsAt(source, keys) }],
    flagParts: (held, render) => (held ? [{ held, value: render(args.moduleCallFlags) }] : []),
  };

  const writerOf = bodyWriterIn(graph, forwardViews);
  const scope = repeatScope(args, (node, keys) =>
    writerOf(node.node.type === "step" ? resourceOf(node.node.owner) : node.node, [...placeOf(node), ...keys]),
  );
  const wording = {
    kindOf: (id: string) => printedKindOf(resourceOf(id).manifest),
    labelled: (id: string) => repeatLabel(resourceOf(id)),
    pathOf: (node: string, keys: Keys) => pathText(keys),
  };
  return repeatFindings(world, scope).map((finding) =>
    repeatDiagnostic(resourceOf(finding.node), finding.message(wording), finding.keys && pathText(finding.keys)),
  );
}

const documentKey = (document: ResourceManifest): string => {
  const { name, module } = (document.metadata ?? {}) as { name?: unknown; module?: unknown };
  return JSON.stringify([module ?? null, name ?? null]);
};

/** Where an edge's reference is written, beneath the node it leaves. */
function keysBeneath(edge: CallGraphEdge, graph: CallGraph): Keys {
  const keys = parseKeys(edge.path);
  const from = graph.nodes.get(edge.from);
  return from?.type === "step" ? keys.slice(parseKeys(from.path).length) : keys;
}
