/**
 * `x-telo-context-item-fills: [<pointer>…]` and `CONTEXT_FILL_CYCLE`.
 *
 * The annotation sits on a binding of a region declared on a LIST, and says
 * which member of that binding each item of the list fills: the first pointer,
 * read from the item, that yields a literal string (`""` the item itself, so a
 * bare name fills that name; `/property` the item's `property`, read through
 * the declaration a reference names). A form's `fields` bind `values` this way.
 *
 * An item DEPENDS on member `q` when an expression — a `!cel`, a hole of an
 * `!interpolate`, a `!path` — written in the item, or in a resource it reaches
 * whose binding is forwarded from it (`x-telo-context-from-referrer`), reads `q`
 * off the binding. Items depending on
 * each other in a cycle (one on itself included) can never be entered in turn,
 * so each read forming such a dependency is `CONTEXT_FILL_CYCLE`: computed over
 * the binding flow, strongly connected components found once per binding
 * origin, linear in items plus reads.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey } from "@telorun/sdk";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { accessChains, readSourcesOf } from "./cel-access-chains.js";
import { readFromReferrer } from "./context-from-referrer.js";
import type { NamedShapeLookup } from "./eval-paths.js";
import { contextChainAt, extractContextsFromSchema } from "./validate-cel-context.js";
import { resolveScopeValues } from "./value-schema-slot.js";
import { READS_IDENTITY, type ReadReporter } from "./read-place.js";

export const ITEM_FILLS = "x-telo-context-item-fills";

/** The pointers a binding's annotation names, or undefined when it is absent or
 *  malformed (which the strict half reports). */
export function readItemFills(binding: unknown): readonly string[] | undefined {
  if (!binding || typeof binding !== "object") return undefined;
  const value = (binding as Record<string, unknown>)[ITEM_FILLS];
  return itemFillsValueProblem(value) === undefined ? (value as string[]) : undefined;
}

/** Why a written value is no non-empty list of pointers. */
export function itemFillsValueProblem(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return "it must be a non-empty list of JSON Pointers";
  const bad = value.find((p) => typeof p !== "string" || (p !== "" && !p.startsWith("/")));
  return bad === undefined ? undefined : `'${String(bad)}' is no JSON Pointer — write '' for the item itself or '/<field>'`;
}

/** What the pass needs from its host. */
export interface FillCycleHost {
  /** The declarations `m` references, each with the place it does at. */
  edgesFrom(m: ResourceManifest): readonly { readonly path: string; readonly to: ResourceManifest }[];
  readonly shapes: NamedShapeLookup;
  /** A resource's kind, resolved in its module's scope. */
  definitionOf(m: ResourceManifest): ResourceDefinition | undefined;
  /** The author schema of a definition, inheritance resolved. */
  schemaOf(definition: ResourceDefinition | undefined): Record<string, any> | undefined;
}

/** One read forming a cycle, where it is written and what it says. */
export interface FillCycleFinding {
  readonly manifest: ResourceManifest;
  readonly path: string;
  readonly message: string;
}

interface Read {
  readonly item: number;
  readonly member: string;
  readonly manifest: ResourceManifest;
  readonly path: string;
  readonly chain: string;
}

/** Every member read — a root and the first member read off it — the
 *  expressions beneath `value` make, with where each is written. */
function* memberReads(value: unknown, path: string): Generator<{ path: string; root: string; member: string; text: string }> {
  if (isTaggedSentinel(value)) {
    const seen = new Set<string>();
    for (const source of readSourcesOf(value.engine, value.source)) {
      for (const [root, member, ...rest] of accessChains(source)) {
        if (root === undefined || member === undefined || !IDENTIFIER.test(member)) continue;
        const text = [root, member, ...(rest.every((step) => IDENTIFIER.test(step)) ? rest : [])].join(".");
        if (seen.has(`${root}.${member}`)) continue;
        seen.add(`${root}.${member}`);
        yield { path, root, member, text };
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) yield* memberReads(value[i], `${path}[${i}]`);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (path === "" && (key === "kind" || key === "metadata")) continue;
    yield* memberReads(child, appendConcreteKey(path, key));
  }
}

const IDENTIFIER = /^[A-Za-z_]\w*$/;

const valueAt = (root: unknown, pointer: string): unknown => {
  if (pointer === "") return root;
  let node = root;
  for (const segment of pointer.slice(1).split("/")) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[segment.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return node;
};

/** The places of `owner`'s lists whose entries fill a binding's members. */
export function fillCycleLists(owner: ResourceManifest, host: Pick<FillCycleHost, "shapes" | "definitionOf" | "schemaOf">): string[] {
  const schema = host.schemaOf(host.definitionOf(owner));
  if (!schema) return [];
  const out = new Set<string>();
  for (const region of extractContextsFromSchema(schema, host.shapes)) {
    for (const declared of Object.values((region.schema.properties ?? {}) as Record<string, unknown>)) {
      if (!readItemFills(declared)) continue;
      for (const { path, value } of resolveScopeValues(owner as Record<string, any>, region.scope)) if (Array.isArray(value)) out.add(path);
    }
  }
  return [...out];
}

/** Every read forming a fill cycle in `owner`'s list at `at`. */
export function contextFillCycles(owner: ResourceManifest, host: FillCycleHost, at: string): FillCycleFinding[] {
  const schema = host.schemaOf(host.definitionOf(owner));
  if (!schema) return [];
  const regions = extractContextsFromSchema(schema, host.shapes);
  const findings: FillCycleFinding[] = [];
  const contextsOf = new Map<ResourceManifest, ReturnType<typeof extractContextsFromSchema>>();
  const regionsOf = (m: ResourceManifest) => {
    let found = contextsOf.get(m);
    if (!found) {
      const own = host.schemaOf(host.definitionOf(m));
      contextsOf.set(m, (found = own ? extractContextsFromSchema(own, host.shapes) : []));
    }
    return found;
  };
  const ownersAt = (m: ResourceManifest, path: string): Map<string, unknown> => {
    const owners = new Map<string, unknown>();
    for (const region of contextChainAt(regionsOf(m), path)) {
      for (const [name, binding] of Object.entries((region.schema.properties ?? {}) as Record<string, unknown>)) {
        owners.set(name, binding);
      }
    }
    return owners;
  };
  const targetOf = (m: ResourceManifest, path: string): ResourceManifest | undefined => {
    return host.edgesFrom(m).find((edge) => edge.path === path)?.to;
  };

  for (const region of regions) {
    for (const [binding, declared] of Object.entries((region.schema.properties ?? {}) as Record<string, unknown>)) {
      const pointers = readItemFills(declared);
      if (!pointers) continue;
      for (const { path: listPath, value: list } of resolveScopeValues(owner as Record<string, any>, region.scope)) {
        if (!Array.isArray(list) || listPath !== at) continue;
        const fills: (string | undefined)[] = list.map((item, i) => {
          const declaration = targetOf(owner, `${listPath}[${i}]`) ?? item;
          for (const pointer of pointers) {
            const filled = valueAt(pointer === "" ? item : declaration, pointer);
            if (typeof filled === "string") return filled;
          }
          return undefined;
        });
        const reads: Read[] = [];
        const readsIn = (
          item: number,
          m: ResourceManifest,
          prefix: string,
          value: unknown,
          carriers: (name: string, holder: unknown) => boolean,
          seen: Set<ResourceManifest>,
        ): void => {
          for (const read of memberReads(value, prefix)) {
            const holder = ownersAt(m, read.path).get(read.root);
            if (!carriers(read.root, holder)) continue;
            reads.push({ item, member: read.member, manifest: m, path: read.path, chain: read.text });
          }
          for (const edge of host.edgesFrom(m)) {
            if (prefix !== "" && edge.path !== prefix && !edge.path.startsWith(`${prefix}.`) && !edge.path.startsWith(`${prefix}[`)) continue;
            if (seen.has(edge.to)) continue;
            const node = { manifest: edge.to };
            // The names the referent's bindings forward: those in scope at the
            // slot that carry the origin's record.
            const forwarded = new Set(
              [...ownersAt(m, edge.path)].filter(([name, holder]) => carriers(name, holder)).map(([name]) => name),
            );
            if (forwarded.size === 0) continue;
            readsIn(
              item,
              node.manifest,
              "",
              node.manifest,
              (_name, holder) => {
                const from = readFromReferrer(holder);
                return from?.length === 1 && forwarded.has(from[0]!);
              },
              new Set([...seen, node.manifest]),
            );
          }
        };
        list.forEach((item, i) =>
          readsIn(
            i,
            owner,
            `${listPath}[${i}]`,
            item,
            (name, holder) => name === binding && readItemFills(holder) !== undefined,
            new Set([owner]),
          ),
        );

        // Strongly connected components over items, edges read → filler.
        const fillers = new Map<string, number[]>();
        fills.forEach((member, i) => {
          if (member === undefined) return;
          const list2 = fillers.get(member) ?? [];
          list2.push(i);
          fillers.set(member, list2);
        });
        const adjacency: number[][] = list.map(() => []);
        for (const read of reads) for (const j of fillers.get(read.member) ?? []) adjacency[read.item]!.push(j);
        const component = stronglyConnected(adjacency);
        const sizes = new Map<number, number>();
        for (const c of component) sizes.set(c, (sizes.get(c) ?? 0) + 1);
        for (const read of reads) {
          for (const j of fillers.get(read.member) ?? []) {
            const c = component[read.item]!;
            if (c !== component[j] || (sizes.get(c) === 1 && read.item !== j)) continue;
            const members = fills.filter((_, k) => component[k] === c && fills[k] !== undefined) as string[];
            const anchored = isForeign(read.manifest, owner)
              ? { manifest: owner, path: `${listPath}[${read.item}]` }
              : { manifest: read.manifest, path: read.path };
            findings.push({
              ...anchored,
              message:
                `'${read.chain}' makes ${describe(fills[read.item], read.item, listPath)} depend on '${read.member}', ` +
                `which ${read.item === j ? "it fills itself" : describe(fills[j], j, listPath) + " fills"}, so the entries of ` +
                `'${listPath}' depend on each other in a cycle (${[...new Set(members)].join(" → ")} → ${members[0]}) ` +
                `and none can be entered first. Read a member no entry of the cycle fills.`,
            });
            break;
          }
        }
      }
    }
  }
  return findings;
}

const describe = (member: string | undefined, index: number, list: string) =>
  member === undefined ? `'${list}[${index}]'` : `the entry filling '${member}'`;

/** A resource declared in another module than the owner. */
function isForeign(m: ResourceManifest, owner: ResourceManifest): boolean {
  const module = (m.metadata as { module?: string } | undefined)?.module;
  const own = (owner.metadata as { module?: string } | undefined)?.module;
  return module !== own;
}

/** Tarjan's algorithm: the component index of each node. */
function stronglyConnected(adjacency: readonly number[][]): number[] {
  const index: number[] = adjacency.map(() => -1);
  const low: number[] = adjacency.map(() => 0);
  const onStack: boolean[] = adjacency.map(() => false);
  const component: number[] = adjacency.map(() => -1);
  const stack: number[] = [];
  let next = 0;
  let count = 0;
  const visit = (v: number): void => {
    index[v] = low[v] = next++;
    stack.push(v);
    onStack[v] = true;
    for (const w of adjacency[v]!) {
      if (index[w] === -1) {
        visit(w);
        low[v] = Math.min(low[v]!, low[w]!);
      } else if (onStack[w]) low[v] = Math.min(low[v]!, index[w]!);
    }
    if (low[v] === index[v]) {
      let w: number;
      do {
        w = stack.pop()!;
        onStack[w] = false;
        component[w] = count;
      } while (w !== v);
      count++;
    }
  };
  for (let v = 0; v < adjacency.length; v++) if (index[v] === -1) visit(v);
  return component;
}

/** What `x-telo-context-item-fills` reads: every item of the list the region is
 *  declared on — what its members fill is decided by the items, a declaration
 *  they name by its identity. */
export const itemFillsReads: ReadReporter = ({ at }) => [{ kind: "reference", keys: at, transitive: false, reads: READS_IDENTITY }];
