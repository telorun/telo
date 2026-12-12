/**
 * `OBSERVED_STATE_NEVER_RUN` over every configuration at once: each candidate
 * a CEL key emits — a status read, naming the declaration it resolves to — is
 * held where its key holds and nothing starts that declaration — and once in
 * each branch no configuration takes, at its witness.
 *
 * The cover is what the start walk records (`boot-targets.ts`), matched by
 * declaration and never by name, each where it holds: one reach over
 * control-transferring edges from the root `targets:` items, the injected
 * declarations (in a library's own analysis its exported resources too) and
 * what an edge of a declaration that is neither a service nor a runnable
 * reaches, a started service or runnable following its own edges. Where
 * nothing starts the read's declaration, the finding names the first service
 * or runnable the entry can write a reference to that holds an edge to it and
 * that nothing starts, else says whether another resource of its name is
 * started.
 *
 * A key places its candidate where it is written, so what this pass finds is
 * written already: placement leaves it as it is. A candidate a lifted template
 * body's key emits is decided the same way, under that key's condition, and
 * reported as the body's finding.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { BootGraph, BootGraphs } from "./boot-targets.js";
import { reportPassBranch } from "./cel-site-judgements.js";
import type { KeyEmission } from "./cel-site-solve.js";
import type { UnreachableBranch } from "./choice-reading.js";
import type { ConditionedCallGraph, GraphWorld } from "./conditioned-call-graph.js";
import type { ConditionedExpansion } from "./conditioned-expansion.js";
import { candidateOf, neverRunFinding } from "./observed-state-never-run.js";
import { FALSE, type Condition } from "./presence-condition.js";
import type { AnalysisDiagnostic } from "./types.js";
import type { PassBodyFinding, PassTable, WrittenDeadFinding, WrittenFinding } from "./union-passes.js";

export interface NeverRunPassInputs {
  readonly union: ConditionedExpansion;
  readonly graph: ConditionedCallGraph;
  /** The configurations kept. */
  readonly universe: Condition;
  /** Every candidate the CEL keys emitted, where each holds. */
  readonly candidates: readonly KeyEmission[];
  /** The root module's start walk, over the union and at each witness. */
  readonly boot: BootGraphs;
  readonly deadBranches: readonly UnreachableBranch[];
  /** Every candidate a lifted template body's keys emitted: the definition
   *  declaring the body, where the key holds, and the body's branch no value
   *  takes for a key inside one. */
  readonly bodyCandidates?: readonly BodyCandidate[];
}

export interface BodyCandidate {
  readonly definition: ResourceManifest;
  readonly diagnostic: AnalysisDiagnostic;
  readonly condition: Condition;
  readonly bodyDead?: { readonly sentinel: object; readonly branch: string };
}

export function neverRunPass(inputs: NeverRunPassInputs): PassTable {
  const { union, graph, universe } = inputs;
  const { space } = union;
  const live = new Cover<Condition>(graph, graph.conditionWorld(), inputs.boot.live);
  const found: WrittenFinding[] = [];
  for (const emission of inputs.candidates) {
    if (emission.dead) continue;
    const held = space.and(emission.condition, universe);
    if (held === FALSE) continue;
    found.push(...live.decide(emission.diagnostic, held));
  }
  const body: PassBodyFinding[] = [];
  for (const { definition, diagnostic, condition, bodyDead } of inputs.bodyCandidates ?? []) {
    const held = space.and(condition, universe);
    if (held === FALSE) continue;
    for (const part of live.decide(diagnostic, held)) {
      body.push(
        bodyDead
          ? { diagnostic: part.diagnostic, definition, dead: { sentinel: bodyDead.sentinel, branch: bodyDead.branch }, configuration: part.held }
          : { diagnostic: part.diagnostic, definition, live: part.held, configuration: space.existsDefinitions(part.held) },
      );
    }
  }
  const dead: WrittenDeadFinding[] = [];
  for (const branch of inputs.deadBranches) {
    reportPassBranch("observedStateNeverRun", branch);
    const inBranch = inputs.candidates.filter((e) => e.dead?.sentinel === branch.site.sentinel && e.dead.branch === branch.branch);
    if (inBranch.length === 0) continue;
    const witness = branch.world;
    const cover = new Cover<boolean>(graph, graph.witnessWorld(witness), inputs.boot.at(witness));
    for (const emission of inBranch) {
      for (const part of cover.decide(emission.diagnostic, true)) {
        if (part.held) dead.push({ diagnostic: part.diagnostic, branch: { sentinel: branch.site.sentinel, branch: branch.branch } });
      }
    }
  }
  return { found: [], dead: [], body, written: { found, dead } };
}

/** What starts each declaration, in one world. */
class Cover<T> {
  private readonly started = new Map<string, { readonly name: string; held: T }>();
  /** The started declarations of each name. */
  private readonly byName = new Map<string, string[]>();
  /** Per declaration, each service or runnable holding an edge to it that the entry can write, where. */
  private readonly namedBy = new Map<string, { readonly target: string; readonly label: string; readonly held: T }[]>();

  constructor(
    private readonly graph: ConditionedCallGraph,
    private readonly world: GraphWorld<T>,
    boot: BootGraph<T>,
  ) {
    const { logic } = world;
    for (const [id, { name, held }] of boot.started) {
      if (logic.isFalse(held)) continue;
      const declaration = graph.declarationOf(id);
      const known = this.started.get(declaration);
      if (known) known.held = logic.or(known.held, held);
      else this.started.set(declaration, { name, held });
    }
    for (const [id, { name }] of this.started) (this.byName.get(name) ?? this.byName.set(name, []).get(name)!).push(id);
    for (const [id, namings] of boot.namedBy) {
      const key = graph.declarationOf(id);
      const list = this.namedBy.get(key) ?? this.namedBy.set(key, []).get(key)!;
      for (const naming of namings) list.push({ ...naming, target: graph.declarationOf(naming.target) });
    }
  }

  private startedAt(declaration: string): T {
    return this.started.get(declaration)?.held ?? this.world.logic.FALSE;
  }

  /** The candidate `diagnostic`, held where `held` does: where nothing starts
   *  its declaration, worded by the first service or runnable holding an edge
   *  to it that nothing starts, else by whether another resource of its name
   *  is started. */
  decide(diagnostic: AnalysisDiagnostic, held: T): { diagnostic: AnalysisDiagnostic; held: T }[] {
    const { logic } = this.world;
    const candidate = candidateOf(diagnostic);
    if (!candidate) throw new Error("internal: a never-run candidate carries no declaration.");
    const declaration = this.graph.declarationOf(candidate.declaration);
    let rest = logic.and(held, logic.not(this.startedAt(declaration)));
    if (logic.isFalse(rest)) return [];
    const out: { diagnostic: AnalysisDiagnostic; held: T }[] = [];
    for (const naming of this.namedBy.get(declaration) ?? []) {
      const unstarted = logic.and(naming.held, logic.not(this.startedAt(naming.target)));
      const part = logic.and(rest, unstarted);
      if (logic.isFalse(part)) continue;
      out.push({ diagnostic: neverRunFinding(diagnostic, { target: naming.label }), held: part });
      rest = logic.and(rest, logic.not(unstarted));
    }
    if (logic.isFalse(rest)) return out;
    let another = logic.FALSE;
    for (const id of this.byName.get(candidate.name) ?? []) {
      if (id !== declaration) another = logic.or(another, this.startedAt(id));
    }
    const named = logic.and(rest, another);
    if (!logic.isFalse(named)) out.push({ diagnostic: neverRunFinding(diagnostic, { another: true }), held: named });
    const alone = logic.and(rest, logic.not(another));
    if (!logic.isFalse(alone)) out.push({ diagnostic: neverRunFinding(diagnostic, {}), held: alone });
    return out;
  }
}
