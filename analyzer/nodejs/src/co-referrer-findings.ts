/**
 * The co-referrer checks over every configuration at once: passes over the
 * conditioned call graph, computed over its connectives — and once in each
 * branch no configuration takes, at its witness.
 *
 * A co-referrer is a declaration of a kind some registered `callsCoReferrers`
 * names (or a kind extending it) holding a reference at that call's slot; the
 * candidates are read once per world and shared by both passes.
 *
 * `scopedCoReferrers` — `CO_REFERRER_SCOPED`, each where the declaration's
 * reading and its reference at the slot hold:
 *  - a scope member: the graph's node carries its scope site and owner;
 *  - a declaration of the library instance a scoped `Telo.Import` reaches whose
 *    target lives in another domain — one that outlives it: the graph carries
 *    the node's lifetime, held where that import is present.
 * Each is worded as a configuration's own finding words it, from the member's
 * scope field and owner, and the scoped import's alias.
 *
 * `unreachedCoReferrers` — `CO_REFERRER_UNREACHED`, under an Application root,
 * at a module-scope candidate of the entry's own modules: held where the node
 * and the edge at its slot are present and no co-referrer edge into it is;
 * worded as imported more than once where a dispatch of the same call naming
 * another instance of its name and module holds.
 *
 * A finding is in the raw form a configuration's own takes, about the node it
 * is reported at — placement moves it to where it is written.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { ResourceGraphNode } from "./call-graph.js";
import { coReferrerScopedMessage, registeredCoReferrerCalls, scopedCoReferrerCalls } from "./co-referrers.js";
import type { CoReferrerCall } from "./ref-slot.js";
import type { ConditionedCallGraph, GraphWorld, HeldGraphEdge, HeldGraphNode, HeldLifetime } from "./conditioned-call-graph.js";
import type { ChoiceDecider, ConditionedDeclaration, ConditionedExpansion } from "./conditioned-expansion.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { writtenPlaceOf } from "./diagnostic-identity.js";
import { printedKindOf } from "./kind-spelling.js";
import { aboutDeclaration } from "./placement.js";
import type { Condition } from "./presence-condition.js";
import { importAnchoredDiagnostic, importReach } from "./reaching-import.js";
import { pointerToPath } from "./resource-rule.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { readDeadBranches, type PassTable } from "./union-passes.js";
import { CO_REFERRER_SCOPED, coReferrerKindIn, shownReferenceValue } from "./validate-co-referrers.js";
import { unreachedCoReferrerDiagnostic } from "./validate-unreached-co-referrers.js";
import type { DeadBranchRun, WorldReader } from "./world-reader.js";

type Keys = readonly (string | number)[];

export interface CoReferrerPassInputs {
  readonly graph: ConditionedCallGraph;
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  readonly union: ConditionedExpansion;
  readonly deadBranches: readonly DeadBranchRun[];
}

/** A refusal of the pass, where it holds and what it says there. */
interface Entry<T> {
  readonly held: T;
  render(read: ChoiceDecider): AnalysisDiagnostic[];
}

/** The edge at one reference place of a node, where it is the first there. */
interface WrittenPart<T> {
  readonly edge: HeldGraphEdge;
  readonly held: T;
}

/** A node that would be a co-referrer: one reading of it, its kind, and the
 *  call whose slot it holds a reference at, with the edges there. */
interface Candidate<T> {
  readonly held: HeldGraphNode;
  readonly node: ResourceGraphNode;
  readonly call: CoReferrerCall;
  readonly slot: string;
  readonly parts: readonly WrittenPart<T>[];
}

/** Both co-referrer passes, each built when asked, their candidates read
 *  once per world. */
export function coReferrerPasses(inputs: CoReferrerPassInputs): { scoped(): PassTable; unreached(): PassTable } {
  const { graph } = inputs;
  const live = new CoReferrers<Condition>(inputs, graph.conditionWorld());
  const atBranch = new Map<DeadBranchRun, CoReferrers<boolean>>();
  const at = (branch: DeadBranchRun): CoReferrers<boolean> => {
    let found = atBranch.get(branch);
    if (!found) atBranch.set(branch, (found = new CoReferrers<boolean>(inputs, graph.witnessWorld(branch.world))));
    return found;
  };
  const found = (entries: readonly Entry<Condition>[]) =>
    entries.map((entry) => ({ held: entry.held, render: (read: WorldReader<Condition>) => entry.render(read) }));
  const dead = (pass: "scopedCoReferrers" | "unreachedCoReferrers", entries: (world: CoReferrers<boolean>) => readonly Entry<boolean>[]) =>
    readDeadBranches(pass, inputs.deadBranches, (branch) =>
      entries(at(branch))
        .filter((entry) => entry.held)
        .map((entry) => ({ branch, render: (read: ChoiceDecider) => entry.render(read) })),
    );
  return {
    scoped: () => ({ found: found(live.scoped()), dead: dead("scopedCoReferrers", (world) => world.scoped()) }),
    unreached: () => ({ found: found(live.unreached()), dead: dead("unreachedCoReferrers", (world) => world.unreached()) }),
  };
}

/** The co-referrer checks in one world. */
class CoReferrers<T> {
  private candidatesRead: Candidate<T>[] | undefined;

  constructor(
    private readonly pass: CoReferrerPassInputs,
    private readonly world: GraphWorld<T>,
  ) {}

  /** Every candidate: each reading of a resource node whose kind some
   *  registered call names, at each such call's slot it holds a reference at. */
  private candidates(): Candidate<T>[] {
    if (this.candidatesRead) return this.candidatesRead;
    const { graph, defs } = this.pass;
    const resolve = (kind: string) => defs.resolve(kind);
    const calls = registeredCoReferrerCalls(
      defs.kinds().flatMap((kind) => defs.resolve(kind) ?? []),
      resolve,
    );
    const out: Candidate<T>[] = [];
    // One node id may be declared by several declarations, each read on its own.
    const seen = new Map<string, Set<ConditionedDeclaration>>();
    for (const held of calls.length === 0 ? [] : graph.nodes) {
      if (held.node.type !== "resource") continue;
      const declarations = seen.get(held.id) ?? new Set();
      if (declarations.has(held.declaration)) continue;
      seen.set(held.id, declarations.add(held.declaration));
      const node = held.node as ResourceGraphNode;
      const kind = coReferrerKindIn(defs, this.pass.aliases, this.pass.aliasesByModule, node.manifest);
      if (!kind) continue;
      const written = this.writtenOf(held.id, held.declaration);
      for (const call of scopedCoReferrerCalls(kind, new Set(written.keys()), calls, resolve)) {
        const slot = pointerToPath(call.slot);
        out.push({ held, node, call, slot, parts: written.get(slot)! });
      }
    }
    return (this.candidatesRead = out);
  }

  /** `CO_REFERRER_SCOPED`: a scope member, or a declaration of a scoped import's
   *  instance naming a target that outlives it. */
  scoped(): Entry<T>[] {
    const { graph } = this.pass;
    const { logic } = this.world;
    const out: Entry<T>[] = [];
    for (const { held, node, slot, parts } of this.candidates()) {
      const lifetime = held.site ? undefined : graph.lifetimeOf(held.id);
      if (!held.site && !lifetime) continue;
      for (const part of parts) {
        if (held.site) {
          out.push({ held: part.held, render: (read) => [this.memberFinding(held, node, part.edge, slot, read)] });
          continue;
        }
        // A co-referrer of a scoped import's instance naming a target that
        // outlives that instance, where the import is present.
        let present = logic.FALSE;
        for (const reading of lifetime!.readings) present = logic.or(present, this.world.at(reading));
        for (const target of this.world.targets(part.edge)) {
          if (target.to === undefined || graph.lifetimeOf(target.to)?.domain.key === lifetime!.domain.key) continue;
          const at = logic.and(logic.and(part.held, target.held), present);
          if (logic.isFalse(at)) continue;
          out.push({ held: at, render: (read) => [this.instanceFinding(node, lifetime!.domain, part.edge, slot, read)] });
        }
      }
    }
    return out;
  }

  /** `CO_REFERRER_UNREACHED`: under an Application root, a module-scope
   *  candidate of the entry's own modules no dispatch reaches. */
  unreached(): Entry<T>[] {
    const { graph, rootModules, union } = this.pass;
    if (!union.declarations.some((d) => d.manifest.kind === "Telo.Application")) return [];
    const { logic } = this.world;
    const out: Entry<T>[] = [];
    const dispatches = graph.edges.filter((edge) => edge.edge.callsCoReferrers);
    for (const { held, node, call, slot, parts } of this.candidates()) {
      if (held.site) continue;
      const module = (graph.manifestOf(held.id).metadata as { module?: string } | undefined)?.module;
      if (!module || !rootModules.has(module)) continue;
      let present = logic.FALSE;
      for (const reading of graph.readingsOf(held.id)) {
        if (reading.declaration === held.declaration) present = logic.or(present, this.world.at(reading));
      }
      let called = logic.FALSE;
      for (const incoming of this.world.incoming(held.id)) {
        if (incoming.edge.edge.coReferrer) called = logic.or(called, incoming.held);
      }
      const uncalled = logic.and(present, logic.not(called));
      if (logic.isFalse(uncalled)) continue;
      for (const part of parts) {
        for (const target of this.world.targets(part.edge)) {
          const targetNode = target.to === undefined ? undefined : graph.node(target.to);
          if (targetNode?.node.type !== "resource") continue;
          const at = logic.and(uncalled, logic.and(part.held, target.held));
          if (logic.isFalse(at)) continue;
          const named = targetNode.node as ResourceGraphNode;
          const targetModule = (graph.manifestOf(targetNode.id).metadata as { module?: string } | undefined)?.module;
          // Where a dispatch of the same call names another instance of the target.
          let twin = logic.FALSE;
          for (const dispatch of dispatches) {
            const calls = dispatch.edge.callsCoReferrers!;
            if (calls.kind !== call.kind || calls.slot !== call.slot) continue;
            for (const other of this.world.targets(dispatch)) {
              const otherNode = other.to === undefined ? undefined : graph.node(other.to);
              if (otherNode?.node.type !== "resource" || otherNode.id === targetNode.id) continue;
              if ((otherNode.node as ResourceGraphNode).name !== named.name) continue;
              if ((graph.manifestOf(otherNode.id).metadata as { module?: string } | undefined)?.module !== targetModule) continue;
              twin = logic.or(twin, other.held);
            }
          }
          const render = (twinModule: string | undefined) => () => {
            const found = unreachedCoReferrerDiagnostic(node, this.shown(part.edge), slot, twinModule);
            return [held.keys.length > 0 ? aboutDeclaration(found, held.id) : found];
          };
          const twinned = logic.and(at, twin);
          if (!logic.isFalse(twinned)) out.push({ held: twinned, render: render(targetModule ?? "") });
          const alone = logic.and(at, logic.not(twin));
          if (!logic.isFalse(alone)) out.push({ held: alone, render: render(undefined) });
        }
      }
    }
    return out;
  }

  /**
   * The edges `declaration` writes at node `id`'s own reference places, by
   * their path: at each, the first edge holding in the order a run adds them,
   * each where it is that.
   */
  private writtenOf(id: string, declaration: ConditionedDeclaration): Map<string, WrittenPart<T>[]> {
    const { logic } = this.world;
    const out = new Map<string, WrittenPart<T>[]>();
    const earlier = new Map<string, T>();
    for (const edge of this.pass.graph.edgesFrom(id)) {
      const { nested, moduleCall, coReferrer, path } = edge.edge;
      if (nested || moduleCall || coReferrer || edge.declaration !== declaration) continue;
      const at = this.world.at(edge);
      const before = earlier.get(path) ?? logic.FALSE;
      earlier.set(path, logic.or(before, at));
      const held = logic.and(at, logic.not(before));
      const list = out.get(path) ?? [];
      out.set(path, list);
      if (!logic.isFalse(held)) list.push({ edge, held });
    }
    return out;
  }

  /** Each dependency's first-reaching import of the entry, among the imports
   *  present where `read` decides the choices. */
  private reachAt(read: ChoiceDecider): ReturnType<typeof importReach> {
    const { union, rootModules } = this.pass;
    const present = union.declarations
      .filter((declaration) => read.taken(declaration))
      .map((declaration) => union.projectBy(declaration.manifest, read).value as ResourceManifest);
    return importReach(present, rootModules);
  }

  /** The reference `edge` holds as written (`Lib.Joined`). */
  private shown(edge: HeldGraphEdge): string {
    for (const view of this.pass.graph.views) {
      if (view.declaration !== edge.declaration || !this.pass.graph.homeOf(view, edge.keys)) continue;
      const shown = shownReferenceValue(valueAt(view.manifests[0]!.manifest, edge.keys));
      if (shown !== undefined) return shown;
    }
    return edge.edge.toName;
  }

  /** A scope member that would be a co-referrer, at its slot. */
  private memberFinding(held: HeldGraphNode, node: ResourceGraphNode, edge: HeldGraphEdge, slot: string, read: ChoiceDecider): AnalysisDiagnostic {
    const { graph } = this.pass;
    const owner = held.owner !== undefined && graph.node(held.owner) ? graph.identityBy(held.owner, read).name : "";
    const message = coReferrerScopedMessage({
      kind: printedKindOf(node.manifest),
      name: node.name,
      target: this.shown(edge),
      slot,
      scope: held.site!.field.replace(/^\//, ""),
      owner,
    });
    return this.report(node, message, slot, false, held.keys.length > 0 ? held.id : undefined, read);
  }

  /** A co-referrer of a scoped import's instance whose target outlives it. */
  private instanceFinding(
    node: ResourceGraphNode,
    domain: HeldLifetime["domain"],
    edge: HeldGraphEdge,
    slot: string,
    read: ChoiceDecider,
  ): AnalysisDiagnostic {
    const message = coReferrerScopedMessage({
      kind: printedKindOf(node.manifest),
      name: node.name,
      target: this.shown(edge),
      slot,
      scope: domain.field,
      owner: domain.holders[domain.holders.length - 1] ?? "",
      through: domain.alias,
    });
    return this.report(node, message, slot, true, undefined, read);
  }

  /** A finding at `node`'s slot: at the import reaching a dependency's —
   *  `contextual` for a refusal the consumer's scoped import makes, which the
   *  library's own check never reports. */
  private report(
    node: ResourceGraphNode,
    message: string,
    slot: string,
    contextual: boolean,
    about: string | undefined,
    read: ChoiceDecider,
  ): AnalysisDiagnostic {
    const module = (node.manifest.metadata as { module?: string } | undefined)?.module;
    const via = module && !this.pass.rootModules.has(module) ? this.reachAt(read).of(module) : undefined;
    const written: AnalysisDiagnostic = {
      severity: DiagnosticSeverity.Error,
      code: CO_REFERRER_SCOPED,
      source: "telo-analyzer",
      message,
      data: {
        resource: { kind: node.kind, name: node.name },
        filePath: (node.manifest.metadata as { source?: string } | undefined)?.source,
        path: slot,
      },
    };
    if (via) return importAnchoredDiagnostic(CO_REFERRER_SCOPED, module!, via, message, contextual ? null : writtenPlaceOf(written));
    return about !== undefined ? aboutDeclaration(written, about) : written;
  }
}

/** The value at `keys` of `root`, undefined where nothing is. */
function valueAt(root: unknown, keys: Keys): unknown {
  let node = root;
  for (const key of keys) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[key];
  }
  return node;
}
