/**
 * How every zone pass — requirements, violations, regions, the repeat check,
 * over one configuration and over all of them — turns a kind name into its
 * definition. The name's writer decides how it is spelled:
 *
 *  - a manifest writes it through its module's aliases, and an alias may be
 *    spelled like another loaded module's name, so an alias that resolves is
 *    looked up alone;
 *  - a registered definition holds it canonical, resolved in the module that
 *    wrote it, so it goes through no alias;
 *  - a forward view, and a declaration its template body wrote, holds it
 *    canonical too, while standing in the consumer's module.
 *
 * Browser-safe.
 */
import type { ResourceDefinition } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { ResourceGraphNode } from "./call-graph.js";
import type { ConditionedCallGraph, HeldGraphNode } from "./conditioned-call-graph.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import type { DefResolver } from "./extends-resolution.js";
import { moduleAliasScope } from "./module-alias-scope.js";

/** Resolves a kind name to its definition: `module` is the one that wrote it,
 *  `readOff` the declaration of the graph it was read off, or `"registered"` for
 *  a registered definition. */
export type DefinitionLookup = (
  kind: string,
  module?: string,
  readOff?: ResourceGraphNode | "registered",
) => ResourceDefinition | undefined;

/** The lookup every zone pass takes. */
export function definitionResolver(
  defs: Pick<DefinitionRegistry, "resolve">,
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
  /** Whether a template body wrote a declaration a forward view holds. */
  writtenByBody: (node: ResourceGraphNode) => boolean = () => false,
): DefinitionLookup {
  return (kind, module, readOff) => {
    if (readOff === "registered" || (readOff && writtenByBody(readOff))) return defs.resolve(kind);
    return defs.resolve(moduleAliasScope({ module }, aliases, aliasesByModule).resolveKind(kind) ?? kind);
  };
}

/** The resolver walking an `extends` chain, each name read off a registered
 *  definition. */
export function registeredKinds(lookup: DefinitionLookup): DefResolver {
  return (kind, from) => lookup(kind, (from?.metadata as { module?: string } | undefined)?.module, "registered");
}

/** The nodes of `graph` a template body wrote, by the node each reading holds. */
export function writtenByBodyIn(
  graph: ConditionedCallGraph,
  wrote: (node: HeldGraphNode, keys: readonly (string | number)[]) => boolean,
): (node: ResourceGraphNode) => boolean {
  const written = new Set<unknown>(graph.nodes.filter((held) => held.node.type === "resource" && wrote(held, [])).map((held) => held.node));
  return (node) => written.has(node);
}
