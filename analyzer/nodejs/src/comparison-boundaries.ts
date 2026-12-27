/**
 * A COMPARISON JUDGED UP TO ITS BOUNDARIES. A key holds only the named shapes
 * it names directly; a reference written inside such a shape to a shape some
 * configuration varies that the key does not hold is a boundary. A value
 * comparison is judged with each boundary standing in as its fill — empty
 * wherever its class fills nothing — at a member-wise position, or as its
 * schema carve beneath a keyword relating members (`schema-carve.ts`), and is
 * handed back as a {@link BoundaryLeaf}: its value as written and as the
 * holder prepared it, and the boundaries its prepared value meets, each with
 * what the preparation filled before reaching it and what the holder reads of
 * its fill (`fill-reading.ts`) — what the caller judges a sub-verdict beneath
 * (`cel-site-solve.ts`). A schema comparison defers each pair a boundary is a
 * side of (`DeferredPair`), each judged by the comparison judge per class
 * pair. Judged again with each leaf's sub-verdicts resolved into its verdict,
 * a judgement is phrased from the verdict a whole validation or comparison
 * gives.
 *
 * Browser-safe.
 */
import { comparisonJudgeFor } from "./comparison-judge.js";
import { nodeAtPointer } from "./named-shape-reader.js";
import { schemaBoundaries, type SchemaBoundary } from "./schema-boundaries.js";
import {
  unionConflict,
  type AlternativeProbe,
  type CompatibilityConflict,
  type CompatibilityRoles,
  type CompatJudgement,
  type CompatOrder,
  type CompatSide,
  type DeferredPair,
  type PairSide,
  type UnionTerm,
} from "./schema-compat.js";
import { schemaReferenceParts } from "./schema-reference.js";
import type { BoundaryFill, CarveContext, CarveTextReading, SchemaCarveSummary } from "./schema-carve.js";
import { currentCarveContext, fillBetween, recordingCarveFocus, withCarveContext } from "./schema-carve.js";
import { fillReadingAt, type FillReading } from "./fill-reading.js";
import {
  issuesOf,
  type Comparison,
  type ComparisonPlan,
  type ComparisonVerdict,
  type SchemaComparison,
  type ValueComparison,
} from "./schema-comparison.js";
import type { SchemaIssue } from "./schema-error-report.js";
import {
  judgeComparison,
  judgePlanWith,
  judgePrepared,
  prepared,
  schemaComparisonReading,
  schemaComparisonSides,
  validatesThroughShapes,
  type SchemaJudgeRegistry,
} from "./schema-judge.js";

/** How a comparison prepares its value, which a sub-verdict beneath one of its
 *  boundaries prepares the value there by, against the class it reads. */
export interface BoundaryPreparation {
  /** CEL leaves substituted by their stand-ins. */
  readonly substitute: boolean;
  /** A plain-encoded literal decoded. */
  readonly decode: boolean;
  /** Named shapes seen through while substituting. */
  readonly throughShapes: boolean;
  /** Contract defaults filled. */
  readonly defaults: boolean;
  /** Only whether the value is accepted is read. */
  readonly acceptance: boolean;
}

/** One comparison a judgement judged up to its boundaries, by its ordinal in
 *  judged order. */
export type BoundaryLeaf = ValueBoundaryLeaf | SchemaBoundaryLeaf;

export interface ValueBoundaryLeaf {
  readonly kind: "value";
  readonly ordinal: number;
  /** The value as the call site produced it. */
  readonly written: unknown;
  /** The value as the holder prepared it. */
  readonly prepared: unknown;
  readonly preparation: BoundaryPreparation;
  /** Every boundary its prepared value meets, in written order. */
  readonly boundaries: readonly MetBoundary[];
  /** The holder's verdict, each boundary standing in. */
  readonly verdict: ComparisonVerdict;
  /** Each carve whose findings the holder's judgement reported
   *  (`JSON.stringify([carve, place])`): its pass-through. */
  readonly passed: readonly string[];
  /** Each finding phrased over carves' texts. */
  readonly textReads: readonly CarveTextReading[];
}

/** A boundary a value meets, and — where the preparation filling defaults
 *  reached its stand-in — what it filled there first and what the holder reads
 *  of the boundary's fill. */
export interface MetBoundary extends SchemaBoundary {
  readonly reached?: { readonly prefill: BoundaryFill; readonly reading: FillReading };
}

/** Each boundary's fill a judgement writes: carve, then data position. */
export type BoundaryFills = ReadonlyMap<string, ReadonlyMap<string, BoundaryFill>>;

/** How a schema comparison reads what it reads beneath a boundary. */
export interface PairReading {
  readonly roles?: CompatibilityRoles;
  readonly shapes?: "plain";
  readonly fragments?: SchemaComparison["fragments"];
  readonly references?: SchemaComparison["references"];
  /** The comparison's target refuses a member a closed object does not name. */
  readonly refusesUndeclared?: true;
  /** Every value the comparison's source admits has to be taken. */
  readonly everySourceValue?: true;
}

export interface SchemaBoundaryLeaf {
  readonly kind: "schema";
  readonly ordinal: number;
  /** Its own judgement, every boundary pair deferred. */
  readonly judgement: CompatJudgement;
  readonly reading: PairReading;
  readonly verdict: ComparisonVerdict;
}

/** What a leaf's sub-verdicts make of it: a value comparison's verdict joined
 *  by each one's, a schema comparison's conflicts once its pairs are read. */
export type LeafResolution = { readonly entries: readonly SubVerdictEntry[] } | { readonly conflicts: readonly CompatibilityConflict[] };

/** A sub-verdict, as it joins its holder's verdict. */
export interface SubVerdictEntry {
  readonly issues: readonly SchemaIssue[];
  readonly filled: readonly string[];
  readonly refuses: boolean;
}

/** What judging up to the boundaries reads. */
export interface BoundaryJudging {
  readonly registry: SchemaJudgeRegistry;
  /** Whether a reference to `id`, written inside a named shape, is a boundary. */
  readonly stops: (id: string) => boolean;
  /** The door's carves: the stand-ins its layer registered. */
  readonly carves: CarveContext;
  /** Each leaf's carve summaries, by ordinal: carve, then data position. */
  readonly tables: ReadonlyMap<number, ReadonlyMap<string, ReadonlyMap<string, SchemaCarveSummary>>>;
  /** Each leaf's boundary fills, by ordinal. */
  readonly fills?: ReadonlyMap<number, BoundaryFills>;
  /** The sub-verdicts resolved into a leaf's verdict: none in a judgement
   *  whose verdicts are its holders'. */
  readonly resolved?: (leaf: BoundaryLeaf) => LeafResolution | undefined;
  /** Names what `stops` decides, for the comparison judge's memo. */
  readonly stopsText: string;
}

/** A plan judge stopping at boundaries, and the leaves it judged. */
export function boundaryPlanJudge(judging: BoundaryJudging): {
  readonly judge: (plan: ComparisonPlan) => ComparisonVerdict;
  readonly leaves: readonly BoundaryLeaf[];
} {
  const { registry, carves, tables, fills, resolved, stops, stopsText } = judging;
  const leaves: BoundaryLeaf[] = [];
  let next = 0;
  const leaf = (comparison: Comparison): ComparisonVerdict => {
    const ordinal = next++;
    if (comparison.kind === "schema") {
      const reading: PairReading = {
        ...(comparison.roles ? { roles: comparison.roles } : {}),
        ...(comparison.shapes ? { shapes: comparison.shapes } : {}),
        ...(comparison.fragments ? { fragments: comparison.fragments } : {}),
        ...(comparison.references ? { references: comparison.references } : {}),
        ...(comparison.options?.targetRefusesUndeclared ? { refusesUndeclared: true as const } : {}),
        ...(comparison.options?.everySourceValue ? { everySourceValue: true as const } : {}),
      };
      const { source, target } = schemaComparisonSides(comparison);
      const judgement = comparisonJudgeFor(registry).schemas(
        source,
        target,
        deferringReading(reading, registry, stops, stopsText),
        comparison.roles,
        comparison.options,
      );
      const verdict = conflictsVerdict(judgement.conflicts);
      const judged: SchemaBoundaryLeaf = { kind: "schema", ordinal, judgement, reading, verdict };
      leaves.push(judged);
      const resolution = resolved?.(judged);
      return resolution && "conflicts" in resolution ? conflictsVerdict(resolution.conflicts) : verdict;
    }
    if (!validatesThroughShapes(comparison)) return judgeComparison(comparison, registry);
    const schema = comparison.schema;
    if (comparison.uncompiled === "refuses" && registry.schemaCompileError(schema) !== undefined) return { verdict: "uncompiled" };
    const document = comparison.substitute?.root ?? schema;
    const value = withCarveContext(carves, () => preparedFilling(comparison, schema, registry, fills?.get(ordinal)));
    // Every reference to a varying shape the key does not hold reads an empty
    // stand-in, wherever the comparison's schema writes it: each is a boundary.
    const boundaries = metBoundaries(
      schemaBoundaries(value.data, [], schema, document, true, { lookup: (id) => registry.schemaForId(id), stops }),
      carves,
      schema,
      document,
      registry,
    );
    carves.table.clear();
    for (const [carve, places] of tables.get(ordinal) ?? []) carves.table.set(carve, new Map(places));
    carves.passed.clear();
    carves.textReads.length = 0;
    const holder = withCarveContext(carves, () => judgePrepared(comparison, schema, value, registry));
    const judged: ValueBoundaryLeaf = {
      kind: "value",
      ordinal,
      written: comparison.value,
      prepared: value.data,
      preparation: preparationOf(comparison),
      boundaries,
      verdict: holder,
      passed: [...carves.passed],
      textReads: [...carves.textReads],
    };
    leaves.push(judged);
    const resolution = resolved?.(judged);
    return resolution && "entries" in resolution && resolution.entries.length > 0 ? withSubVerdicts(holder, resolution.entries) : holder;
  };
  return { judge: (plan) => judgePlanWith(plan, leaf), leaves };
}

/** `comparison`'s value prepared in the current door, each boundary's fill in
 *  `fills` written where the preparation reaches its stand-in. */
function preparedFilling(
  comparison: ValueComparison,
  schema: Record<string, any>,
  registry: SchemaJudgeRegistry,
  fills: BoundaryFills | undefined,
): ReturnType<typeof prepared> {
  const ctx = currentCarveContext()!;
  ctx.fills.clear();
  for (const [carve, places] of fills ?? []) ctx.fills.set(carve, new Map(places));
  ctx.reached.clear();
  return prepared(comparison, schema, registry);
}

/** `boundaries` with what the preparation just made in `carves` reached of
 *  each, and what the holder `schema` reads of its fill there. */
function metBoundaries(
  boundaries: readonly SchemaBoundary[],
  carves: CarveContext,
  schema: Record<string, any>,
  document: Record<string, any>,
  registry: SchemaJudgeRegistry,
): MetBoundary[] {
  return boundaries.map((boundary) => {
    const carve = `${boundary.id}${schemaReferenceParts(boundary.ref).pointer}`;
    const prefill = carves.reached.get(carve)?.get(pointerOfKeys(boundary.at));
    if (!prefill) return boundary;
    const reading = fillReadingAt(schema, document, (id) => registry.schemaForId(id), boundary.at, carve);
    return { ...boundary, reached: { prefill, reading } };
  });
}

const pointerOfKeys = (keys: readonly (string | number)[]): string =>
  keys.map((key) => `/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");

const valueAtKeys = (data: unknown, keys: readonly (string | number)[]): unknown => {
  let at = data;
  for (const key of keys) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at;
};

function preparationOf(comparison: ValueComparison): BoundaryPreparation {
  const { substitute } = comparison;
  return {
    substitute: substitute !== undefined,
    decode: substitute?.decode === true,
    throughShapes: substitute?.throughShapes !== false,
    defaults: comparison.defaults === "contract",
    acceptance: comparison.uncompiled === "refuses",
  };
}

/** `holder` with `entries` resolved into it: their issues after its own, and
 *  each path a default was filled at. A verdict that did not finish or compile
 *  holds no sub-verdict. */
function withSubVerdicts(holder: ComparisonVerdict, entries: readonly SubVerdictEntry[]): ComparisonVerdict {
  if (holder.verdict !== "accepts" && holder.verdict !== "refuses") return holder;
  const filled = [...holder.filled, ...entries.flatMap((entry) => entry.filled)];
  if (holder.verdict === "accepts" && !entries.some((entry) => entry.refuses)) return { verdict: "accepts", filled };
  return {
    verdict: "refuses",
    issues: [...issuesOf(holder), ...entries.flatMap((entry) => entry.issues)],
    filled,
    ...(holder.verdict === "refuses" && holder.conflicts ? { conflicts: holder.conflicts } : {}),
  };
}

/** A schema holding nothing but a path to `at`, where `ref` is in force: what
 *  a sub-verdict judges a value against, so each finding keeps its place. */
export function focusedSchema(at: readonly (string | number)[], ref: string): Record<string, any> {
  let node: Record<string, any> = { $ref: ref };
  for (let i = at.length - 1; i >= 0; i--) {
    const key = at[i]!;
    node = typeof key === "number" ? { items: [...Array.from({ length: key }, () => ({})), node] } : { properties: { [key]: node } };
  }
  return node;
}

/** What a sub-verdict beneath a comparison's boundary finds: the value there
 *  prepared against the class the layer holds as `ref` names it — as the
 *  holder prepared everything above — validated through the focused schema,
 *  its summary recorded where the boundary is a carve; and the boundaries its
 *  prepared value meets beneath, in written order. Discovering, it is
 *  prepared and walked alone. */
export function judgeSubVerdictValue(
  registry: SchemaJudgeRegistry,
  value: unknown,
  at: readonly (string | number)[],
  ref: string,
  preparation: BoundaryPreparation,
  stops: (id: string) => boolean,
  discover: boolean,
  fills?: BoundaryFills,
): {
  readonly entry?: SubVerdictEntry;
  readonly verdict?: ComparisonVerdict;
  readonly prepared: unknown;
  readonly boundaries: readonly MetBoundary[];
  /** What the class fills on the value at `at`, beneath sub-verdicts' fills
   *  included. */
  readonly fill: BoundaryFill;
} {
  const schema = focusedSchema(at, ref);
  const comparison: ValueComparison = {
    kind: "value",
    value,
    schema,
    ...(preparation.substitute
      ? { substitute: { decode: preparation.decode, ...(preparation.throughShapes ? {} : { throughShapes: false as const }) } }
      : {}),
    ...(preparation.defaults ? { defaults: "contract" as const } : {}),
  };
  const data = preparedFilling(comparison, schema, registry, fills);
  const carves = currentCarveContext()!;
  const boundaries = metBoundaries(
    schemaBoundaries(data.data, [], schema, schema, false, { lookup: (id) => registry.schemaForId(id), stops }),
    carves,
    schema,
    schema,
    registry,
  );
  const fill = preparation.defaults ? fillBetween(valueAtKeys(value, at), valueAtKeys(data.data, at)) : [];
  if (discover) return { prepared: data.data, boundaries, fill };
  const verdict = recordingCarveFocus(() => judgePrepared(comparison, schema, data, registry));
  if (verdict.verdict === "unfinished" || verdict.verdict === "uncompiled") return { verdict, prepared: data.data, boundaries, fill };
  return {
    fill,
    entry: {
      issues: preparation.acceptance ? [] : issuesOf(verdict),
      filled: verdict.filled,
      refuses: verdict.verdict === "refuses",
    },
    verdict,
    prepared: data.data,
    boundaries,
  };
}

function conflictsVerdict(conflicts: readonly CompatibilityConflict[]): ComparisonVerdict {
  return conflicts.length === 0 ? { verdict: "accepts", filled: [] } : { verdict: "refuses", issues: [], filled: [], conflicts: [...conflicts] };
}

/** A schema comparison's reading through `registry`, deferring every pair a
 *  reference to a shape `stops` names is a side of. */
function deferringReading(reading: PairReading, registry: SchemaJudgeRegistry, stops: (id: string) => boolean, stopsText: string) {
  const through = schemaComparisonReading(reading, registry);
  return {
    ...through,
    kind: `${through.kind}\0${stopsText}`,
    defers: (node: Record<string, any>) => {
      if (typeof node.$ref !== "string") return undefined;
      const { shape, pointer } = schemaReferenceParts(node.$ref);
      return shape !== undefined && stops(shape) ? { target: shape, pointer } : undefined;
    },
  };
}

/** A comparison's pairs and unions, and its own conflicts where it has any. */
type Probe = Pick<AlternativeProbe, "pairs" | "unions"> & { readonly conflicts?: readonly CompatibilityConflict[] };

/** Every deferred pair `judgement` holds, its unions' alternatives' included,
 *  in the order they are met. */
export function deferredPairsOf(judgement: Probe): DeferredPair[] {
  const out: DeferredPair[] = [];
  const visit = (probe: Probe): void => {
    out.push(...probe.pairs);
    for (const union of probe.unions) {
      for (const alternative of union.alternatives) visit(alternative.fails ? alternative.probe : alternative);
    }
  };
  visit(judgement);
  return out;
}

/** The judgement of a deferred pair where it is read; none where a named side
 *  names nothing there, which compares as compatible. */
export type PairResolver = (pair: DeferredPair) => Probe | undefined;

/** The conflicts `judgement` holds once each deferred pair is read, in the
 *  order and words a comparison reading through every reference gives. */
export function resolvedConflicts(judgement: Probe, resolve: PairResolver): CompatibilityConflict[] {
  const conflicts = judgement.conflicts ?? [];
  const events: ({ readonly order: CompatOrder } & ({ readonly pair: DeferredPair } | { readonly union: UnionTerm }))[] = [
    ...judgement.pairs.map((pair) => ({ order: pair.order, pair })),
    ...judgement.unions.map((union) => ({ order: union.order, union })),
  ].sort((a, b) => a.order.conflicts - b.order.conflicts || a.order.seq - b.order.seq);
  const out: CompatibilityConflict[] = [];
  let next = 0;
  const upTo = (count: number) => {
    while (next < count) out.push(conflicts[next++]!);
  };
  for (const event of events) {
    upTo(event.order.conflicts);
    if ("pair" in event) {
      const found = resolve(event.pair);
      if (found) out.push(...resolvedConflicts(found, resolve));
    } else out.push(...unionConflicts(event.union, resolve));
  }
  upTo(conflicts.length);
  return out;
}

function unionConflicts(union: UnionTerm, resolve: PairResolver): CompatibilityConflict[] {
  const found: CompatibilityConflict[][] = [];
  for (const alternative of union.alternatives) {
    const conflicts = resolvedConflicts(alternative.fails ? alternative.probe : alternative, resolve);
    if (conflicts.length === 0) return [];
    found.push(conflicts);
  }
  const conflict = unionConflict(union, found);
  return conflict ? [conflict] : [];
}

/** The side a deferred pair's `side` compares in the class `schema` of the
 *  shape it names; a node side as it is. */
export function pairSideIn(side: PairSide, schema: Record<string, any> | undefined): CompatSide | undefined {
  if (!side.named) return side.side;
  const node = schema && nodeAtPointer(schema, side.pointer);
  return node && typeof node === "object" && !Array.isArray(node)
    ? { node: node as Record<string, any>, root: schema!, at: side.pointer, doc: side.holder.doc }
    : undefined;
}

/** A deferred pair's sub-verdict: its two sides compared, each named side in
 *  the class the layer holds, every pair a varying shape `stops` names is a
 *  side of deferred again. */
export function judgePairSubVerdict(
  registry: SchemaJudgeRegistry,
  pair: DeferredPair,
  reading: PairReading,
  stops: (id: string) => boolean,
  stopsText: string,
): CompatJudgement | undefined {
  const through = schemaComparisonReading(reading, registry);
  const source = pairSideIn(pair.source, pair.source.named ? through.resolve(pair.source.target) : undefined);
  const target = pairSideIn(pair.target, pair.target.named ? through.resolve(pair.target.target) : undefined);
  if (!source || !target) return undefined;
  return comparisonJudgeFor(registry).schemas(source, target, deferringReading(reading, registry, stops, stopsText), reading.roles, {
    targetFillsDefaults: pair.fillsDefaults,
    ...(reading.refusesUndeclared ? { targetRefusesUndeclared: true } : {}),
    ...(reading.everySourceValue ? { everySourceValue: true } : {}),
    beneathTypeArgument: pair.beneathTypeArgument,
    path: pair.path,
  });
}
