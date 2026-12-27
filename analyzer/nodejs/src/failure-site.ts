import { getRefIdentity, isCompiledValue, type ResourceManifest } from "@telorun/sdk";
import { expansionTagOf, isExpansionSentinel, isTaggedSentinel, type ExpansionSentinel } from "@telorun/templating";
import { branchesOf, branchValue } from "./choice-reading.js";
import type { LoadedGraph } from "./loaded-types.js";
import { isInlineDeclaration, isResolvedReference } from "./resolved-reference.js";
import {
  formatSegments,
  originSegments,
  readOrigin,
  type Segment,
} from "./rewrite-synthetic-origins.js";

/** The written place of a value a running resource holds, in the shape a
 *  diagnostic's `data` is located by (`locateDiagnostic`). */
export interface WrittenFailureSite {
  filePath: string;
  resource: { kind: string; name: string };
  /** The place in the position index's spelling (`steps[1].inputs.expected`);
   *  absent for the written document itself. */
  path?: string;
}

/**
 * Where `declaration` holds the value at `pointer` (RFC 6901) in the file it was
 * written in. A declaration extracted from another (`metadata.xTeloOrigin`) is
 * followed to its parent through `parentOf`, which answers only for a declaration
 * the caller knows was read from the load.
 *
 * Undefined unless the place is provably the written one: walking the written
 * document and the declaration side by side, every list entry on the way has one
 * written entry it can have come from ({@link writtenEntryOf}), every choice one
 * branch, and the value at the place is the one written. A place two written
 * ones could have given, or one derived from what was written, therefore yields
 * nothing rather than a neighbouring line. A place deeper than the written value
 * reaches (inside an expression's result) resolves to the deepest written node
 * above it.
 */
export function writtenFailureSite(
  graph: LoadedGraph,
  declaration: ResourceManifest,
  pointer: string | undefined,
  parentOf: (child: ResourceManifest, parentName: string) => ResourceManifest | undefined,
): WrittenFailureSite | undefined {
  const chain = originChain(declaration, parentOf);
  if (!chain) return undefined;
  const root = chain[chain.length - 1]!;
  const source = root.metadata?.source;
  const name = root.metadata?.name;
  if (typeof source !== "string" || typeof name !== "string" || typeof root.kind !== "string") {
    return undefined;
  }
  const document = writtenDocument(graph, source, root.kind, name);
  if (!document) return undefined;

  let written: unknown = document;
  const path: Segment[] = [];
  for (let i = chain.length - 2; i >= 0; i--) {
    const walked = walk(written, chain[i + 1], originSegments(readOrigin(chain[i])!));
    if (!walked || !walked.complete) return undefined;
    path.push(...walked.keys);
    written = walked.written;
  }
  if (pointer !== undefined) {
    const walked = walk(written, declaration, pointerSegments(pointer));
    if (!walked || !sameWritten(walked.written, walked.declared)) return undefined;
    path.push(...walked.keys);
  }
  return {
    filePath: source,
    resource: { kind: root.kind, name },
    ...(path.length > 0 ? { path: formatSegments(path) } : {}),
  };
}

function originChain(
  declaration: ResourceManifest,
  parentOf: (child: ResourceManifest, parentName: string) => ResourceManifest | undefined,
): ResourceManifest[] | undefined {
  const chain: ResourceManifest[] = [declaration];
  for (let origin = readOrigin(declaration); origin; ) {
    if (chain.length > 64) return undefined;
    const parent = parentOf(chain[chain.length - 1]!, origin.parentName);
    if (!parent) return undefined;
    chain.push(parent);
    origin = readOrigin(parent);
  }
  return chain;
}

/** The resource `declaration` was written under: itself, or the root of the
 *  declarations it was extracted from. Undefined when the chain cannot be followed. */
export function writtenRootOf(
  declaration: ResourceManifest,
  parentOf: (child: ResourceManifest, parentName: string) => ResourceManifest | undefined,
): { kind: string; name: string } | undefined {
  const chain = originChain(declaration, parentOf);
  const root = chain?.[chain.length - 1];
  const name = root?.metadata?.name;
  return root && typeof name === "string" && typeof root.kind === "string"
    ? { kind: root.kind, name }
    : undefined;
}

function writtenDocument(
  graph: LoadedGraph,
  source: string,
  kind: string,
  name: string,
): ResourceManifest | undefined {
  for (const module of graph.modules.values()) {
    for (const file of [module.owner, ...module.partials]) {
      if (file.source !== source) continue;
      const found = file.manifests.find((m) => m?.kind === kind && m.metadata?.name === name);
      if (found) return found;
    }
  }
  return undefined;
}

interface Walked {
  written: unknown;
  declared: unknown;
  keys: Segment[];
  /** False when the walk stopped above the last segment: neither side holds it,
   *  or the written value there is an expression. */
  complete: boolean;
}

/** Descend the written value and the declared one by `segments` together;
 *  undefined at the first place they disagree. */
function walk(written: unknown, declared: unknown, segments: readonly Segment[]): Walked | undefined {
  const keys: Segment[] = [];
  for (const segment of segments) {
    if (!isContainer(written)) return { written, declared, keys, complete: false };
    let next: { value: unknown; keys: Segment[] } | undefined;
    let nextDeclared: unknown;
    if (Array.isArray(written)) {
      const index = typeof segment === "number" ? segment : /^(0|[1-9]\d*)$/.test(segment) ? Number(segment) : -1;
      if (index < 0 || !Array.isArray(declared)) return undefined;
      nextDeclared = declared[index];
      if (nextDeclared === undefined) {
        // Past both lists the place is one the value never reached.
        return written.length <= index && !written.some(isExpansionSentinel)
          ? { written, declared, keys, complete: false }
          : undefined;
      }
      next = writtenEntryOf(written, declared, index);
      if (!next) return undefined;
    } else {
      if (!isPlainRecord(declared)) return undefined;
      const key = String(segment);
      const value = (written as Record<string, unknown>)[key];
      nextDeclared = declared[key];
      if (value === undefined && nextDeclared === undefined) {
        return { written, declared, keys, complete: false };
      }
      if (value === undefined || nextDeclared === undefined) return undefined;
      const leaf = isExpansionSentinel(value)
        ? only(leavesOf(value).leaves.filter((each) => canBe(each.value, nextDeclared)))
        : { value, keys: [] };
      if (!leaf) return undefined;
      next = { value: leaf.value, keys: [key, ...leaf.keys] };
    }
    keys.push(...next.keys);
    written = next.value;
    declared = nextDeclared;
  }
  return { written, declared, keys, complete: true };
}

/** What a written position can hold once its choices are taken: each leaf with
 *  the branch keys leading to it, and whether it can hold nothing. */
interface Leaves {
  leaves: { value: unknown; keys: Segment[] }[];
  /** A choice without a branch for every value may leave the position out. */
  mayBeAbsent: boolean;
  /** Any number of entries, unknown before the expansion: a repeat. */
  open: boolean;
}

function leavesOf(written: unknown): Leaves {
  if (!isExpansionSentinel(written)) return { leaves: [{ value: written, keys: [] }], mayBeAbsent: false, open: false };
  const tag = expansionTagOf(written);
  if (tag !== "if" && tag !== "switch") return { leaves: [], mayBeAbsent: true, open: true };
  const sentinel = written as ExpansionSentinel;
  const out: Leaves = { leaves: [], mayBeAbsent: !((tag === "if" ? "else" : "default") in sentinel), open: false };
  for (const [branch, branchKeys] of branchesOf({ sentinel, tag })) {
    const chosen = branchValue(sentinel, branch);
    if (!chosen.written) {
      out.mayBeAbsent = true;
      continue;
    }
    const inner = leavesOf(chosen.value);
    out.leaves.push(...inner.leaves.map((leaf) => ({ value: leaf.value, keys: [...branchKeys, ...leaf.keys] })));
    out.mayBeAbsent ||= inner.mayBeAbsent;
    out.open ||= inner.open;
  }
  return out;
}

/**
 * The one written entry `declared[index]` can have come from, with its keys in
 * the written list. Entries keep their written order and each is one entry of
 * the running list, a choice at most one, a repeat any number; an entry is the
 * answer only when every way to lay the written list over the running one gives
 * it. Declarations extracted into a scope's list follow the written ones.
 */
function writtenEntryOf(
  written: readonly unknown[],
  declared: readonly unknown[],
  index: number,
): { value: unknown; keys: Segment[] } | undefined {
  if (!written.some(isExpansionSentinel)) {
    const value = written[index];
    return value !== undefined && canBe(value, declared[index]) ? { value, keys: [index] } : undefined;
  }
  let length = declared.length;
  while (length > 0 && readOrigin(declared[length - 1])) length--;
  if (index >= length) return undefined;

  const entries = written.map(leavesOf);
  const fits = (w: number, d: number) => entries[w]!.open || entries[w]!.leaves.some((leaf) => canBe(leaf.value, declared[d]));
  // before[w][d]: written[0..w) can be declared[0..d); after[w][d]: written[w..) can be declared[d..).
  const table = () => Array.from({ length: entries.length + 1 }, () => new Array<boolean>(length + 1).fill(false));
  const before = table();
  const after = table();
  before[0]![0] = true;
  after[entries.length]![length] = true;
  for (let w = 0; w < entries.length; w++) {
    const { mayBeAbsent, open } = entries[w]!;
    for (let d = 0; d <= length; d++) {
      before[w + 1]![d] =
        (mayBeAbsent && before[w]![d]!) ||
        (d > 0 && fits(w, d - 1) && (before[w]![d - 1]! || (open && before[w + 1]![d - 1]!)));
    }
  }
  for (let w = entries.length - 1; w >= 0; w--) {
    const { mayBeAbsent, open } = entries[w]!;
    for (let d = length; d >= 0; d--) {
      after[w]![d] =
        (mayBeAbsent && after[w + 1]![d]!) ||
        (d < length && fits(w, d) && (after[w + 1]![d + 1]! || (open && after[w]![d + 1]!)));
    }
  }
  const sources = entries.flatMap(({ leaves, open }, w) => {
    const placed =
      (before[w]![index]! || (open && before[w + 1]![index]!)) &&
      (after[w + 1]![index + 1]! || (open && after[w]![index + 1]!));
    if (!placed) return [];
    // A repeat's entry is written in its `emit`, for no one entry.
    if (open) return [undefined];
    return leaves
      .filter((leaf) => canBe(leaf.value, declared[index]))
      .map((leaf) => ({ value: leaf.value, keys: [w, ...leaf.keys] }));
  });
  return only(sources);
}

function only<T>(values: readonly T[]): T | undefined {
  return values.length === 1 ? values[0] : undefined;
}

/**
 * Whether `declared` can be what the written `written` became, read off what the
 * load never changes: a reference's target, an inline declaration's kind and the
 * name its author gave it, a record's name (a step's `name`, an emitted step's
 * `__emitted`), a plain value. An expression can have been evaluated to anything.
 */
function canBe(written: unknown, declared: unknown): boolean {
  if (isTaggedSentinel(written)) return written.engine !== "ref" || sameReference(written, declared);
  if (isInlineDeclaration(written)) {
    const drawn = referenceOf(declared);
    const name = declaredName(written);
    if (drawn) {
      return kindSuffix(drawn.kind) === kindSuffix(written.kind) && (typeof name !== "string" || name === drawn.name);
    }
    return isPlainRecord(declared) && declared.kind === written.kind && (typeof name !== "string" || name === declaredName(declared));
  }
  if (isPlainRecord(written)) {
    const name = entryName(written);
    return isPlainRecord(declared) && (isTaggedSentinel(name) || name === entryName(declared));
  }
  if (Array.isArray(written)) return Array.isArray(declared);
  return written === declared;
}

/** The reference a slot holds, before or after its instance was injected. */
function referenceOf(declared: unknown): { kind: string; name: string } | undefined {
  if (isResolvedReference(declared)) return declared;
  return declared !== null && typeof declared === "object" ? getRefIdentity(declared) : undefined;
}

/** A kind's own name: its prefix is an alias in one module and another in the next. */
function kindSuffix(kind: string): string {
  return kind.slice(kind.lastIndexOf(".") + 1);
}

function declaredName(declaration: Record<string, unknown>): unknown {
  return (declaration.metadata as { name?: unknown } | undefined)?.name;
}

function entryName(entry: Record<string, unknown>): unknown {
  return entry.name ?? entry.__emitted;
}

/** Whether `declared` is the value `written` reads as: an expression by its
 *  source, a reference by the name it names, everything else by value. */
function sameWritten(written: unknown, declared: unknown): boolean {
  if (isTaggedSentinel(written)) {
    if (written.engine === "ref") return sameReference(written, declared);
    return (
      (isCompiledValue(declared) || isTaggedSentinel(declared)) &&
      (declared as { source?: unknown }).source === written.source
    );
  }
  if (Array.isArray(written)) {
    return (
      Array.isArray(declared) &&
      declared.length === written.length &&
      written.every((item, i) => sameWritten(item, declared[i]))
    );
  }
  if (isPlainRecord(written)) {
    if (!isPlainRecord(declared)) return false;
    const keys = Object.keys(written);
    return (
      keys.length === Object.keys(declared).length &&
      keys.every((key) => key in declared && sameWritten(written[key], declared[key]))
    );
  }
  return written === declared;
}

function sameReference(written: { parsed?: unknown }, declared: unknown): boolean {
  const parsed = written.parsed as { alias?: string; name?: string } | undefined;
  if (typeof parsed?.name !== "string") return false;
  if (isResolvedReference(declared)) {
    return declared.name === parsed.name && (declared.alias ?? undefined) === (parsed.alias ?? undefined);
  }
  return declared !== null && typeof declared === "object" && getRefIdentity(declared)?.name === parsed.name;
}

function isContainer(value: unknown): boolean {
  return Array.isArray(value) || (isPlainRecord(value) && !isTaggedSentinel(value));
}

/** A plain object that is data; a live resource its controller built as one is not. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && getRefIdentity(value) === undefined;
}

function pointerSegments(pointer: string): string[] {
  if (pointer === "") return [];
  return pointer
    .split("/")
    .slice(1)
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
}
