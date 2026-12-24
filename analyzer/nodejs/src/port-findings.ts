/**
 * The port checks over every configuration at once, both reading the one bind
 * reach (`bind-reach.ts`) lifted over the union.
 *
 * - `portBinds` — `PORT_LOOPBACK_BIND` / `PORT_LOCAL_BIND_EXPOSED`: each endpoint of
 *   the entry's own modules and each stamped import input whose port is a plain
 *   chain to a root `ports:` entry, judged once per option of its address, held
 *   where the endpoint, that option and the entry are; in each branch no
 *   configuration takes holding one, read at its witness.
 * - `portListeners` — `PORT_LISTENER_UNDECLARED` at `ports.<name>`: held where the
 *   entry is present, a `Telo.DesktopHost` need names it and nothing reaching it is. It stands at the root `ports:`
 *   entry, outside every branch, so no branch no configuration takes is read.
 *
 * A source is a resource node of the conditioned call graph — a declaration, one
 * extraction draws out of it, or a scope member — read where the graph holds it,
 * a `Telo.Import` of the union, or a scoped import of the scoped-import index. A
 * forward view reaches nothing. A finding is in the raw form a configuration's own
 * takes; placement moves it to where it is written.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { readApplicationPorts } from "./application-ports.js";
import { endpointLabel, portChainOf, type BindReader, type ValueReading } from "./bind-endpoints.js";
import { bindReachOf, listenPortStamp, type BindReachItem, type BindSource } from "./bind-reach.js";
import type { ResourceGraphNode } from "./call-graph.js";
import type { ConditionedCallGraph, HeldAt, HeldGraphNode } from "./conditioned-call-graph.js";
import {
  holdingOf,
  isAlternatives,
  takenAt,
  type ChoiceDecider,
  type ConditionedDeclaration,
  type ConditionedExpansion,
} from "./conditioned-expansion.js";
import { isModuleKind } from "./module-kinds.js";
import { printedKindOf } from "./kind-spelling.js";
import { aboutDeclaration } from "./placement.js";
import { FALSE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { placeByUnionKeysBy } from "./region-part.js";
import type { ScopedImportIndex } from "./scoped-import-index.js";
import { isKindDocumentOrImport } from "./system-kinds.js";
import { pathText } from "./template-expansion.js";
import type { AnalysisDiagnostic } from "./types.js";
import { readDeadBranches, type PassTable, type ReadFinding } from "./union-passes.js";
import { DESKTOP_HOST_TYPE } from "./desktop-host.js";
import { listenerDiagnostic } from "./validate-port-listeners.js";
import { bindVerdict, endpointBindDiagnostic, importBindDiagnostic } from "./validate-port-binds.js";
import type { DeadBranchRun } from "./world-reader.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

type Keys = readonly (string | number)[];

export interface PortPassInputs {
  readonly union: ConditionedExpansion;
  readonly graph: ConditionedCallGraph;
  readonly reader: BindReader;
  readonly rootModules: ReadonlySet<string>;
  /** The scoped imports the union's declarations write. */
  readonly scopedImports: ScopedImportIndex;
  /** The branches no configuration takes, each read once. */
  readonly deadBranches: readonly DeadBranchRun[];
}

/** Where a source of the reach stands: a resource node of the graph, a `Telo.Import`
 *  of the union, or a scoped import inside the declaration holding it. */
type PortSource =
  | { readonly from: "node"; readonly node: HeldGraphNode; readonly manifest: ResourceManifest }
  | { readonly from: "import"; readonly declaration: ConditionedDeclaration }
  | { readonly from: "scoped"; readonly declaration: ConditionedDeclaration; readonly unionKeys: Keys; readonly metadata: Record<string, unknown> };

type Item = BindReachItem<HeldAt, PortSource>;

/** Each option of a choice, read with where it is: an option leaving its place
 *  empty holds no value there. */
function unionReading(space: ConditionSpace): ValueReading<HeldAt> {
  const options = (value: unknown, held: HeldAt): { value: unknown; holding: HeldAt }[] => {
    if (!isAlternatives(value)) return [{ value, holding: held }];
    return value.options.flatMap((option) =>
      options(option.present ? option.value : undefined, {
        condition: space.and(held.condition, option.condition),
        holdings: [...held.holdings, holdingOf(option)],
      }),
    );
  };
  return { options };
}

/** The value at `node`'s keys in its declaration, each choice on the way decided as the node's view takes it. */
function valueAtNode(graph: ConditionedCallGraph, node: HeldGraphNode): unknown {
  const taken = graph.takenOf(node);
  let value: unknown = node.declaration.manifest;
  for (const key of node.keys) {
    while (isAlternatives(value)) value = value.options[taken.get(value) ?? 0]?.value;
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string | number, unknown>)[key];
  }
  while (isAlternatives(value)) value = value.options[taken.get(value) ?? 0]?.value;
  return value;
}

function moduleOf(metadata: unknown): string | undefined {
  const module = (metadata as { module?: unknown } | undefined)?.module;
  return typeof module === "string" ? module : undefined;
}

/** Every source of the reach in the entry's own modules. */
function sourcesOf(inputs: PortPassInputs): BindSource<HeldAt, PortSource>[] {
  const { union, graph, rootModules, scopedImports } = inputs;
  const views = new Set<ConditionedDeclaration>(union.views);
  const out: BindSource<HeldAt, PortSource>[] = [];
  const seen = new Set<unknown>();
  for (const node of graph.nodes) {
    if (node.node.type !== "resource" || views.has(node.declaration)) continue;
    const viewed = (node.node as ResourceGraphNode).manifest;
    // A top-level reading is its own declaration; anything beneath one is written
    // in its holder's module.
    const manifest = node.keys.length === 0 ? node.declaration.manifest : viewed;
    if (typeof manifest.kind !== "string" || isModuleKind(manifest.kind) || isKindDocumentOrImport(manifest)) continue;
    const module = moduleOf(manifest.metadata) ?? moduleOf(node.declaration.manifest.metadata);
    if (module === undefined || !rootModules.has(module)) continue;
    const value = valueAtNode(graph, node);
    if (value === undefined || seen.has(value)) continue;
    seen.add(value);
    out.push({
      source: { from: "node", node, manifest },
      value,
      kind: manifest.kind,
      writtenIn: { ...(manifest.metadata as object), module },
      holding: { condition: graph.conditionOf(node), holdings: graph.holdingsOf(node) },
    });
  }
  for (const declaration of union.declarations) {
    const manifest = declaration.manifest;
    if (manifest.kind !== "Telo.Import" || views.has(declaration)) continue;
    const module = moduleOf(manifest.metadata);
    if (module === undefined || !rootModules.has(module)) continue;
    out.push({
      source: { from: "import", declaration },
      value: manifest,
      kind: "Telo.Import",
      writtenIn: manifest.metadata,
      stamped: listenPortStamp(manifest.metadata),
      holding: { condition: declaration.condition, holdings: [{ condition: declaration.condition, path: declaration.path }] },
    });
  }
  for (const [module, byAlias] of scopedImports) {
    if (!rootModules.has(module)) continue;
    for (const entries of byAlias.values()) {
      for (const entry of entries) {
        const declaration = entry.declaration as ConditionedDeclaration;
        const metadata = { ...(entry.member.metadata as Record<string, unknown>), module };
        out.push({
          source: { from: "scoped", declaration, unionKeys: entry.unionKeys, metadata },
          value: entry.member,
          kind: "Telo.Import",
          writtenIn: metadata,
          stamped: listenPortStamp(metadata),
          holding: { condition: entry.holding.condition, holdings: [entry.holding] },
        });
      }
    }
  }
  return out;
}

/** The root Application of the entry's own modules. */
function entryApplication(union: ConditionedExpansion, rootModules: ReadonlySet<string>): ConditionedDeclaration | undefined {
  return union.declarations.find(
    (d) => d.manifest.kind === "Telo.Application" && rootModules.has(moduleIdentityOfDocument(d.manifest) ?? ""),
  );
}

/** The Application as `read` decides the choices in its `ports:` and `variables:`. */
function applicationAt(union: ConditionedExpansion, app: ConditionedDeclaration, read: ChoiceDecider): ResourceManifest {
  const { kind, metadata, ports, variables } = app.manifest as Record<string, unknown>;
  return union.projectBy({ kind, metadata, ports, variables }, read).value as ResourceManifest;
}

/** The projected path of the place at `keys` beneath the node at `base` of
 *  `declaration`, where `read` decides the choices. */
function pathIn(union: ConditionedExpansion, declaration: ConditionedDeclaration, base: Keys, keys: Keys, read: ChoiceDecider): string {
  const at = placeByUnionKeysBy(union, declaration, [...base, ...keys], read).at;
  const own = base.length === 0 ? [] : placeByUnionKeysBy(union, declaration, base, read).at;
  return pathText(at.slice(own.length));
}

/** What `item` finds where `read` decides the choices. */
function bindFindingAt(inputs: PortPassInputs, app: ConditionedDeclaration, item: Item, read: ChoiceDecider): AnalysisDiagnostic[] {
  const { union, graph } = inputs;
  if (item.reach === "fed") return [];
  const application = applicationAt(union, app, read);
  const ports = new Map(readApplicationPorts(application).map((port) => [port.name, port]));
  const verdict = bindVerdict(ports, item.port, item.reach === "endpoint" ? item.endpoint.address : item.address, application);
  if (!verdict) return [];
  const source = item.source;
  if (item.reach === "input") {
    if (source.from === "import") {
      const metadata = (source.declaration.manifest.metadata ?? {}) as Record<string, unknown>;
      return [
        importBindDiagnostic(verdict, metadata, item.input, {
          resource: { kind: "Telo.Import", name: String(metadata.name ?? "") },
          filePath: typeof metadata.source === "string" ? metadata.source : undefined,
          path: `variables.${item.input.input}`,
        }),
      ];
    }
    if (source.from !== "scoped") return [];
    // A scoped import's finding is its holder's, at the member's place there.
    const holder = source.declaration.manifest;
    const member = placeByUnionKeysBy(union, source.declaration, source.unionKeys, read).at;
    return [
      importBindDiagnostic(verdict, source.metadata, item.input, {
        resource: { kind: String(holder.kind), name: String(holder.metadata?.name ?? "") },
        filePath: (holder.metadata as { source?: string } | undefined)?.source,
        path: pathText([...member, "variables", item.input.input]),
      }),
    ];
  }
  if (source.from !== "node") return [];
  const { node } = source;
  const identity =
    node.keys.length === 0
      ? { kind: String(source.manifest.kind), name: String(source.manifest.metadata?.name ?? ""), manifest: source.manifest }
      : graph.identityBy(node.id, read);
  const path = (keys: Keys) => pathIn(union, node.declaration, node.keys, keys, read);
  const found = endpointBindDiagnostic(
    verdict,
    { kind: identity.kind, name: identity.name },
    printedKindOf(identity.manifest),
    endpointLabel(item.endpoint.named, path),
    (identity.manifest.metadata as { source?: string } | undefined)?.source,
    path(item.endpoint.anchor),
  );
  return [node.keys.length > 0 ? aboutDeclaration(found, node.id) : found];
}

/** Whether `held` is taken in a branch no configuration takes, at its witness. */
function takenIn(space: ConditionSpace, held: HeldAt, branch: DeadBranchRun): boolean {
  return held.holdings.every((holding) => takenAt(space, holding.condition, holding.path, branch.baseline, branch.forcing));
}

/** `PORT_LOOPBACK_BIND` / `PORT_LOCAL_BIND_EXPOSED` over every configuration, and
 *  in each branch no configuration takes holding a bind. */
export function portBindPass(inputs: PortPassInputs): PassTable {
  const { union, rootModules } = inputs;
  const { space } = union;
  const app = entryApplication(union, rootModules);
  if (!app) return { found: [], dead: readDeadBranches("portBinds", inputs.deadBranches, () => []) };
  // Only a port that is a plain chain to a root entry is judged.
  const items = bindReachOf(inputs.reader, sourcesOf(inputs), unionReading(space)).filter(
    (item) => item.reach !== "fed" && portChainOf(item.port) !== undefined,
  );
  const found: ReadFinding[] = items
    .filter((item) => item.holding.condition !== FALSE)
    .map((item) => ({ held: item.holding.condition, render: (read) => bindFindingAt(inputs, app, item, read) }));
  return {
    found,
    dead: readDeadBranches("portBinds", inputs.deadBranches, (branch) =>
      items
        .filter((item) => item.holding.condition === FALSE && takenIn(space, item.holding, branch))
        .map((item) => ({ branch, render: (read) => bindFindingAt(inputs, app, item, read) })),
    ),
  };
}

/** Where each `ports:` key is named by a `Telo.DesktopHost` need's `port` parameter. */
function desktopHostNamed(app: ConditionedDeclaration, reading: ValueReading<HeldAt>, everywhere: HeldAt, space: ConditionSpace): Map<string, Condition> {
  const named = new Map<string, Condition>();
  const objects = (value: unknown, held: HeldAt) =>
    reading.options(value, held).filter((o): o is { value: Record<string, unknown>; holding: HeldAt } =>
      o.value !== null && typeof o.value === "object" && !Array.isArray(o.value),
    );
  for (const block of objects((app.manifest as Record<string, unknown>).needs, everywhere)) {
    for (const entry of Object.values(block.value)) {
      for (const need of objects(entry, block.holding)) {
        if (need.value.kind !== DESKTOP_HOST_TYPE) continue;
        for (const parameters of objects(need.value.parameters, need.holding)) {
          for (const port of reading.options(parameters.value.port, parameters.holding)) {
            if (typeof port.value !== "string") continue;
            named.set(port.value, space.or(named.get(port.value) ?? FALSE, port.holding.condition));
          }
        }
      }
    }
  }
  return named;
}

/** `PORT_LISTENER_UNDECLARED` over every configuration: each root `ports:` entry
 *  a `Telo.DesktopHost` need names, held where it is present and nothing reaching it is. */
export function portListenerPass(inputs: PortPassInputs): PassTable {
  const { union, rootModules } = inputs;
  const { space } = union;
  const app = entryApplication(union, rootModules);
  if (!app) return { found: [], dead: [] };
  const reading = unionReading(space);
  const everywhere: HeldAt = { condition: app.condition, holdings: [] };
  // Where each entry of `ports:` is present.
  const present = new Map<string, Condition>();
  for (const block of reading.options((app.manifest as Record<string, unknown>).ports, everywhere)) {
    if (block.value === null || typeof block.value !== "object" || Array.isArray(block.value)) continue;
    for (const [name, entry] of Object.entries(block.value as Record<string, unknown>)) {
      for (const option of reading.options(entry, block.holding)) {
        if (option.value === undefined) continue;
        present.set(name, space.or(present.get(name) ?? FALSE, option.holding.condition));
      }
    }
  }
  if (present.size === 0) return { found: [], dead: [] };
  // Where something reaching each entry is.
  const reached = new Map<string, Condition>();
  for (const item of bindReachOf(inputs.reader, sourcesOf(inputs), reading)) {
    const name = portChainOf(item.port);
    if (name !== undefined) reached.set(name, space.or(reached.get(name) ?? FALSE, item.holding.condition));
  }
  const named = desktopHostNamed(app, reading, everywhere, space);
  const found: ReadFinding[] = [];
  for (const [name, condition] of present) {
    const held = space.and(space.and(condition, named.get(name) ?? FALSE), space.not(reached.get(name) ?? FALSE));
    if (held === FALSE) continue;
    found.push({
      held,
      render: (read) => {
        const application = applicationAt(union, app, read);
        const port = readApplicationPorts(application).find((each) => each.name === name);
        return port ? [listenerDiagnostic(application, port)] : [];
      },
    });
  }
  return { found, dead: [] };
}
