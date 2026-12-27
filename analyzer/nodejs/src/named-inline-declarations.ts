/**
 * The declarations an author named where a slot holds them, as declarations of
 * the union: each is drawn out of the declaration it is written in, which keeps
 * a `!ref` to it, and joins the set it lands in — the module's declarations, or
 * the scope list a member of that scope would stand in — held where its slot is
 * reached. A key, a pass and a name lookup then read it as any declaration of
 * that set; only its place is another's, where every finding about it is
 * reported.
 *
 * Which records are declarations at a slot is inline normalization's to say
 * (`normalize-inline-resources.ts`), asked of the declaration read along the
 * options on the way. One no name was written on stays where it is, since
 * nothing reads it by name — but in a template body, where one whose kind has a
 * body or a mapping of its own is an entry going by its place.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel, REF_ENGINE } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import type { AnalysisRegistry } from "./analysis-registry.js";
import type { ChoiceExpansion } from "./choice-expansion.js";
import {
  Alternatives,
  heldNode,
  holdingOf,
  isAlternatives,
  meet,
  relocatorOf,
  unionOfExpansion,
  type AlternativeOption,
  type ChoiceStep,
  type ConditionedDeclaration,
  type ConditionedExpansion,
  type Holding,
} from "./conditioned-expansion.js";
import { carryAuthoredSchemaRef } from "./authored-schema-refs.js";
import { declareWrittenInside } from "./declared-place.js";
import { printedKindOf } from "./kind-spelling.js";
import { inheritSchemaPlace } from "./schema-provenance.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { isKindDocument } from "./kind-declaration.js";
import { isNamedInline, writtenInlineName } from "./generated-name.js";
import { scopeFieldsOf } from "./scope-fields.js";
import { FALSE, type ConditionSpace } from "./presence-condition.js";
import { isResolvedReference, resolvedReference } from "./resolved-reference.js";
import { nestedDeclarationsOf, recordsBeneath, type NestedCandidate, type NestedDeclaration } from "./nested-declarations.js";
import { pathText } from "./template-expansion.js";
import { isPlainContainer } from "./validate-callable-data.js";

type Keys = readonly (string | number)[];

export interface NamedInlineScope {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
}

/** What an analysis over `registry` reads a slot through. */
export function namedInlineScopeOf(registry: AnalysisRegistry): NamedInlineScope {
  const ctx = registry._context();
  return { defs: ctx.definitions!, aliases: ctx.aliases!, aliasesByModule: ctx.aliasesByModule ?? new Map() };
}

/** A named declaration written at a slot, one way of reaching it: where it
 *  holds, how a run holds it, and the scope list it joins — none for the
 *  module's own declarations. */
interface NamedInline {
  readonly candidate: NestedCandidate;
  readonly holding: Holding;
  readonly manifest: ResourceManifest;
  readonly scopeAt?: Keys;
  /** For one drawn out under no name its author wrote: its place, which it
   *  goes by. */
  readonly place?: string;
}

/** Whether `record` may be a declaration its author named, by its shape alone. */
export function isNamedDeclarationShape(record: Readonly<Record<string, unknown>>): boolean {
  return typeof record.kind === "string" && writtenInlineName(record) !== undefined && !isResolvedReference(record);
}

/** Draws every named inline declaration of `union` out of the declaration it is
 *  written in, in place. */
export function drawOutNamedInlines(union: ConditionedExpansion, scope: NamedInlineScope): void {
  for (const declaration of [...union.declarations]) {
    if (isKindDocument(declaration.manifest)) continue;
    const named = namedInlinesOf(union.space, declaration, scope);
    if (named.length > 0) drawOut(union, declaration, named);
  }
}

/** `expansion`, one configuration's, with every named inline declaration drawn
 *  out of the declaration it is written in, as {@link drawOutNamedInlines}
 *  draws it out of the union: what the union projects to there. */
export function withNamedInlinesDrawnOut(expansion: ChoiceExpansion, scope: NamedInlineScope): Omit<ChoiceExpansion, "placesOf"> {
  const union = unionOfExpansion(expansion);
  drawOutNamedInlines(union, scope);
  const projections = union.declarations.map((declaration) => union.project(declaration.manifest, {}));
  const identityOf = (m: { readonly kind?: unknown; readonly metadata?: unknown }) => {
    const meta = m.metadata as { name?: unknown; source?: unknown } | undefined;
    return JSON.stringify([m.kind, meta?.name, meta?.source]);
  };
  const places = new Map(
    projections.flatMap((p) => (p.places.mappings.length > 0 ? [[identityOf(p.value as ResourceManifest), p.places] as const] : [])),
  );
  return {
    manifests: projections.map((p) => p.value as ResourceManifest),
    relocate: relocatorOf(projections),
    relocationOf: (manifest) => JSON.stringify(places.get(identityOf(manifest)) ?? null),
  };
}

/** An entry of a template body, and where the body declares it. */
export interface HeldBodyEntry {
  readonly manifest: ResourceManifest;
  /** The `resources:` item it is written in. */
  readonly index: number;
  readonly holding: Holding;
  /** For one drawn out of an entry under no name its author wrote, where the
   *  body writes it: the name it goes by. */
  readonly place?: string;
}

/** `entries` of a body of `module`, then every declaration named where a slot of
 *  one holds it, drawn out of its entry: what the body declares by name. One
 *  beneath an item a repeat emitted — `emitted`, by its place in the body —
 *  goes by the name the repeat gives it, so it stays in its entry unnamed.
 *  One `expands` takes is an entry whatever its name, which none can reference
 *  it by. */
export function withNamedInlineEntries(
  space: ConditionSpace,
  entries: readonly HeldBodyEntry[],
  module: string | undefined,
  scope: NamedInlineScope,
  emitted: readonly Keys[],
  expands?: (record: Readonly<Record<string, unknown>>) => boolean,
): HeldBodyEntry[] {
  const out: HeldBodyEntry[] = [];
  const inline: HeldBodyEntry[] = [];
  for (const entry of entries) {
    const { condition, path } = entry.holding;
    // Read as a declaration of its own, whatever drew the entry itself out.
    const manifest = { ...entry.manifest, metadata: { ...entry.manifest.metadata, module, xTeloOrigin: undefined } } as unknown as ResourceManifest;
    const declaration: ConditionedDeclaration = { condition, path, manifest, holder: manifest, at: [] };
    const isEmitted = (each: NamedInline) => emitted.some((at) => isBeneath(at, ["resources", entry.index, ...each.candidate.unionKeys]));
    const entryName = entry.manifest.metadata?.name;
    const named = typeof entryName === "string" || expands ? namedInlinesOf(space, declaration, scope, expands).flatMap((each): NamedInline[] => {
      const isNamed = isNamedDeclarationShape(each.candidate.value) && typeof entryName === "string";
      if (!expands?.(each.candidate.value) || (isNamed && !isEmitted(each))) return isNamed ? [each] : [];
      return each.scopeAt ? (isNamed ? [each] : []) : [{ ...each, place: placeBeneath(typeof entryName === "string" ? entryName : `resources[${entry.index}]`, each.candidate.unionKeys) }];
    }) : [];
    if (named.length === 0) {
      out.push(entry);
      continue;
    }
    const { holder, drawn } = drawnFrom(space, () => undefined, declaration, named, (each) => each.place === undefined && isEmitted(each));
    out.push({ ...entry, manifest: { ...holder, metadata: entry.manifest.metadata } as ResourceManifest });
    for (const each of drawn) inline.push({ manifest: each.manifest, index: entry.index, holding: each.holding, ...(each.place === undefined ? {} : { place: each.place }) });
  }
  return [...out, ...inline];
}

/** The place `keys` of the entry `name`, as a message writes it. */
const placeBeneath = (name: string, keys: Keys): string => {
  const place = pathText(keys);
  return place.startsWith("[") ? `${name}${place}` : `${name}.${place}`;
};

/** Every named declaration written at a slot of `declaration` — and every one
 *  `taken` takes, named or not — at any depth and in every option, each way of
 *  reaching it. */
function namedInlinesOf(
  space: ConditionSpace,
  declaration: ConditionedDeclaration,
  scope: NamedInlineScope,
  taken?: (record: Readonly<Record<string, unknown>>) => boolean,
): NamedInline[] {
  const candidates = recordsBeneath(space, declaration, (record) => isNamedDeclarationShape(record) || (!isResolvedReference(record) && taken?.(record) === true));
  if (candidates.length === 0) return [];
  const { defs, aliases, aliasesByModule } = scope;
  const runs = new Map<string, readonly NestedDeclaration[]>();
  const steps = new Map<ChoiceStep["sentinel"], number>();
  const runAlong = (path: readonly ChoiceStep[]): readonly NestedDeclaration[] => {
    const key = path
      .map((step) => {
        if (!steps.has(step.sentinel)) steps.set(step.sentinel, steps.size);
        return `${steps.get(step.sentinel)}=${String(step.branch)}`;
      })
      .join(",");
    let found = runs.get(key);
    if (!found) runs.set(key, (found = nestedDeclarationsOf([alongPath(declaration.manifest, path) as ResourceManifest], defs, aliases, aliasesByModule)));
    return found;
  };
  return candidates.flatMap((candidate) => {
    const at = pathText(candidate.unionKeys);
    // A scope list a choice declares is read in each of its options.
    const read = (holding: Holding, scopes: readonly Alternatives[]): NamedInline[] => {
      const [first, ...rest] = scopes;
      if (first) {
        return first.options.flatMap((option) => {
          const taken = meet(space, holding, holdingOf(option));
          return taken.condition === FALSE && holding.condition !== FALSE ? [] : read(taken, rest);
        });
      }
      const found = runAlong(holding.path).find(
        (each) =>
          pathText(each.keys) === at &&
          (isNamedInline(each.manifest) || (each.via === "extraction" && taken?.(candidate.value) === true)),
      );
      return found ? [{ candidate, holding, manifest: found.manifest, ...(found.scopeAt ? { scopeAt: found.scopeAt } : {}) }] : [];
    };
    return read(candidate.holding, chosenScopesAbove(declaration.manifest, candidate, scope));
  });
}

/** `value` as a run reads it where `path`'s choices are taken: every other
 *  choice at its first option, every list item keeping its place. */
function alongPath(value: unknown, path: readonly ChoiceStep[]): unknown {
  const taken = new Map(path.map((step) => [step.sentinel, step.branch]));
  const follows = (steps: readonly ChoiceStep[]) => steps.every((step) => !taken.has(step.sentinel) || taken.get(step.sentinel) === step.branch);
  const walk = (node: unknown): { present: boolean; value?: unknown } => {
    if (isAlternatives(node)) {
      const option = node.options.find((o) => follows(o.path) && (o.present || o.path.some((step) => taken.has(step.sentinel)))) ?? node.options.find((o) => o.present);
      return option?.present ? walk(option.value) : { present: false };
    }
    if (!isPlainContainer(node)) return { present: true, value: node };
    if (Array.isArray(node)) {
      return { present: true, value: node.map((item) => walk(item)).map((item) => (item.present ? item.value : {})) };
    }
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(node)) {
      const inner = walk(field);
      if (inner.present) out[key] = inner.value;
    }
    return { present: true, value: out };
  };
  return walk(value).value;
}

/** The scope lists a choice declares on the declarations enclosing `candidate`,
 *  none taken on the way to it. */
function chosenScopesAbove(root: ResourceManifest, candidate: NestedCandidate, scope: NamedInlineScope): Alternatives[] {
  const taken = new Set(candidate.holding.path.map((step) => step.sentinel));
  const out: Alternatives[] = [];
  const read = (node: unknown): void => {
    if (!isPlainContainer(node) || Array.isArray(node) || typeof node.kind !== "string") return;
    const metadata = { ...(root.metadata as Record<string, unknown>), ...(node.metadata as Record<string, unknown> | undefined) };
    for (const field of scopeFieldsOf(scope.defs, { kind: node.kind, metadata: { ...metadata, module: (root.metadata as { module?: unknown } | undefined)?.module } }, scope.aliases, scope.aliasesByModule)) {
      const value = node[field];
      if (isAlternatives(value) && !value.options.some((option) => option.path.some((step) => taken.has(step.sentinel)))) out.push(value);
    }
  };
  let node: unknown = root;
  for (const key of candidate.unionKeys) {
    read(node);
    node = settled((node as Record<string | number, unknown> | undefined)?.[key], candidate.holding.path);
  }
  return out;
}

/** The option of `node` a value reached through `path` stands beneath; `other`
 *  is told of each option passed beside it. */
function settled(node: unknown, path: readonly ChoiceStep[], other?: (option: AlternativeOption) => void): unknown {
  let at = node;
  while (isAlternatives(at)) {
    const taken = at.options.find((option) => option.present && option.path.every((step) => path.includes(step)));
    if (other) for (const option of at.options) if (option !== taken) other(option);
    at = taken?.value;
  }
  return at;
}

/** Every option that leaves `candidate` out where the choices enclosing it on
 *  the way are taken: with its own holding, each way `root` holds the place. */
function optionsBeside(root: ResourceManifest, candidate: NestedCandidate): AlternativeOption[] {
  const out: AlternativeOption[] = [];
  let node: unknown = root;
  for (const key of candidate.unionKeys) {
    node = settled((node as Record<string | number, unknown> | undefined)?.[key], candidate.holding.path, (option) => out.push(option));
  }
  return out;
}

/** Rewrites `declaration` with a reference at the place of each of `named`, and
 *  declares each in the set it joins. */
function drawOut(union: ConditionedExpansion, declaration: ConditionedDeclaration, named: readonly NamedInline[]): void {
  const { holder, drawn } = drawnFrom(union.space, (value, at) => union.hold(value, at), declaration, named);
  const reportedAs = union.placeOf(declaration.manifest).resource ?? {
    kind: declaration.manifest.kind,
    name: declaration.manifest.metadata?.name as string,
  };
  union.replace(declaration, holder);
  for (const { manifest, holding, written } of drawn) {
    declareWrittenInside(manifest, declaration.manifest, pathText(written), reportedAs);
    union.declareDrawnOut(
      {
        condition: holding.condition,
        manifest,
        holder: declaration.holder,
        at: written,
        path: holding.path,
        ...(holding.condition === FALSE ? { unreachable: true as const } : {}),
      },
      reportedAs,
      { kind: declaration.manifest.kind, name: declaration.manifest.metadata?.name as string, label: printedKindOf(declaration.manifest) },
    );
  }
}

const isBeneath = (at: Keys, keys: Keys) => at.length <= keys.length && at.every((key, i) => key === keys[i]);

function withoutName(declaration: Record<string, unknown>): Record<string, unknown> {
  const { name, ...metadata } = declaration.metadata as Record<string, unknown>;
  return { ...declaration, metadata };
}

/** A named declaration drawn out into the set its holder is declared in. */
interface DrawnOut {
  readonly place?: string;
  readonly manifest: ResourceManifest;
  readonly holding: Holding;
  readonly written: Keys;
}

/** `declaration` with a reference at the place of each of `named` — one a scope
 *  of it takes appended to that scope's list — and every other one drawn out. */
function drawnFrom(
  space: ConditionSpace,
  hold: (value: object, at: Keys) => void,
  declaration: ConditionedDeclaration,
  named: readonly NamedInline[],
  /** Of `named`, one left where it is without its name. */
  unnamed: (each: NamedInline) => boolean = () => false,
): { holder: ResourceManifest; drawn: DrawnOut[] } {
  // By the value and its place: a body's choice writes the options of one list
  // at places of its own, which no written place tells apart.
  const drawn = new Map<object, Map<string, NamedInline>>();
  for (const each of named) {
    const at = pathText(each.candidate.unionKeys);
    const known = drawn.get(each.candidate.value);
    if (known) known.set(at, each);
    else drawn.set(each.candidate.value, new Map([[at, each]]));
  }
  const joining = new Map<string, NamedInline[]>();
  for (const each of named) {
    if (!each.scopeAt || unnamed(each)) continue;
    const key = pathText(each.scopeAt);
    joining.set(key, [...(joining.get(key) ?? []), each]);
  }

  /** Whether a place at or beneath this one changes. */
  const touched = (unionKeys: Keys) =>
    named.some((each) => isBeneath(unionKeys, each.candidate.unionKeys) || (each.scopeAt !== undefined && isBeneath(unionKeys, each.scopeAt)));

  const contents = new Map<object, Record<string, unknown>>();
  /** What the declaration written at `each` holds, what is named beneath it drawn out. */
  const contentOf = (each: NamedInline): Record<string, unknown> => {
    let content = contents.get(each.candidate.value);
    if (!content) {
      content = container(each.candidate.value, each.candidate.written, each.candidate.unionKeys, each.candidate.holding) as Record<string, unknown>;
      contents.set(each.candidate.value, content);
    }
    return content;
  };
  const declared = (each: NamedInline): ResourceManifest => {
    const holder = declaration.manifest.metadata as { source?: unknown; sourceLine?: unknown };
    // A scope member's source is its place among the members of one reading.
    const { source, ...metadata } = each.manifest.metadata as Record<string, unknown>;
    const origin = metadata.xTeloOrigin as { outsideScopes?: unknown };
    const manifest = {
      ...contentOf(each),
      metadata: {
        ...metadata,
        ...(each.place === undefined ? {} : { name: each.place }),
        ...(each.scopeAt ? {} : { source: holder.source, sourceLine: holder.sourceLine }),
        // Written in its holder and a declaration beside it: only what its
        // place withholds from it is kept.
        xTeloOrigin: { named: true, ...(origin.outsideScopes ? { outsideScopes: origin.outsideScopes } : {}) },
      },
    } as unknown as ResourceManifest;
    hold(manifest, each.candidate.written);
    return manifest;
  };

  const rewrite = (value: unknown, written: Keys, unionKeys: Keys, holding: Holding): unknown => {
    if (isAlternatives(value)) {
      if (!touched(unionKeys)) return value;
      return new Alternatives(
        value.options.map((option) =>
          option.present ? { ...option, value: rewrite(option.value, option.at, unionKeys, meet(space, holding, holdingOf(option))) } : option,
        ),
      );
    }
    if (!isPlainContainer(value) || !touched(unionKeys)) return value;
    const each = Array.isArray(value) ? undefined : drawn.get(value)?.get(pathText(unionKeys));
    if (each && unnamed(each)) return withoutName(contentOf(each));
    if (each?.place !== undefined) return resolvedReference(each.manifest.kind, each.place);
    if (each) return makeTaggedSentinel(REF_ENGINE, each.manifest.metadata!.name as string);
    return container(value, written, unionKeys, holding);
  };
  const container = (value: unknown[] | Record<string, unknown>, written: Keys, unionKeys: Keys, holding: Holding): unknown => {
    let copy: unknown[] | Record<string, unknown>;
    if (Array.isArray(value)) {
      copy = value.map((item, i) => rewrite(item, [...written, i], [...unionKeys, i], holding));
      for (const each of joining.get(pathText(unionKeys)) ?? []) {
        // Only where this list is the one declared there.
        const held = meet(space, holding, each.holding);
        if (!holding.path.every((step) => each.holding.path.includes(step))) continue;
        if (held.condition === FALSE && each.holding.condition !== FALSE) continue;
        const absent = optionsBeside(declaration.manifest, each.candidate).map((option): AlternativeOption => {
          const { condition, path } = meet(space, holding, holdingOf(option));
          return { condition, taken: condition, path, present: false, at: each.candidate.written, moved: false };
        });
        copy.push(new Alternatives([...heldNode(declared(each), held, each.candidate.written, true).options, ...absent]));
      }
    } else {
      copy = {};
      for (const [key, field] of Object.entries(value)) copy[key] = rewrite(field, [...written, key], [...unionKeys, key], holding);
    }
    hold(copy, written);
    carryAuthoredSchemaRef(value, copy);
    return inheritSchemaPlace(copy, value);
  };

  const root = declaration.manifest as unknown as Record<string, unknown>;
  const rewritten = container(root, declaration.at, [], { condition: declaration.condition, path: declaration.path }) as Record<string, unknown>;
  rewritten.kind = root.kind;
  rewritten.metadata = root.metadata;
  return {
    holder: rewritten as unknown as ResourceManifest,
    drawn: named.flatMap((each) =>
      each.scopeAt || unnamed(each) ? [] : [{ manifest: declared(each), holding: each.holding, written: each.candidate.written, ...(each.place === undefined ? {} : { place: each.place }) }],
    ),
  };
}
