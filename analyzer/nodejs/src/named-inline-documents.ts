/**
 * The named inline declarations of a library's documents, as documents of their
 * own: what a consumer's analysis holds of the library — its exports, and what
 * its forwarded declarations name — is found by name among documents, and one
 * written at another's slot is found as any other.
 *
 * One written beneath a choice is a document chosen by that choice, so it is
 * there exactly where its slot is reached.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import {
  expansionBody,
  EXPANSION_MARKER,
  expansionTagOf,
  isExpansionSentinel,
  type ExpansionSentinel,
} from "@telorun/templating";
import { writtenInlineName } from "./generated-name.js";
import { isKindDocument } from "./kind-declaration.js";
import { isModuleKind } from "./module-kinds.js";
import { isNamedDeclarationShape, type NamedInlineScope } from "./named-inline-declarations.js";
import { isWalkedContainer, nestedDeclarationsOf } from "./nested-declarations.js";
import { pathText } from "./template-expansion.js";

type Keys = readonly (string | number)[];

/** A named inline declaration of a library document, and the document it reads as. */
export interface NamedInlineDocument {
  readonly name: string;
  /** The declaration where its holder writes it. */
  readonly inline: object;
  readonly document: ResourceManifest;
}

/** A branch of a choice on the way to a value: its choice, and the branch's keys in it. */
interface Branch {
  readonly choice: ExpansionSentinel;
  readonly at: Keys;
}

interface Candidate {
  readonly value: Record<string, unknown>;
  /** Its keys in its document, every choice on the way transparent. */
  readonly keys: Keys;
  readonly branches: readonly Branch[];
}

/** Every named inline declaration of `manifests` its module declares. */
export function namedInlineDocuments(manifests: readonly ResourceManifest[], scope: NamedInlineScope): NamedInlineDocument[] {
  const out: NamedInlineDocument[] = [];
  for (const holder of manifests) {
    if (isModuleKind(holder.kind) || isKindDocument(holder) || holder.kind === "Telo.Import") continue;
    const candidates = candidatesOf(holder);
    const read = new Map<string, ReadonlySet<string>>();
    const steps = new Map<object, number>();
    for (const candidate of candidates) {
      const way = candidate.branches.map((branch) => {
        if (!steps.has(branch.choice)) steps.set(branch.choice, steps.size);
        return [steps.get(branch.choice), ...branch.at];
      });
      const key = JSON.stringify(way);
      let declared = read.get(key);
      if (!declared) read.set(key, (declared = declaredAlong(holder, candidate.branches, scope)));
      if (!declared.has(pathText(candidate.keys))) continue;
      const name = writtenInlineName(candidate.value)!;
      out.push({ name, inline: candidate.value, document: documentOf(holder, candidate, name) });
    }
  }
  return out;
}

function candidatesOf(holder: ResourceManifest): Candidate[] {
  const out: Candidate[] = [];
  const visit = (value: unknown, keys: Keys, branches: readonly Branch[]): void => {
    if (!isWalkedContainer(value)) return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => visit(item, [...keys, i], branches));
      return;
    }
    if (isExpansionSentinel(value)) {
      for (const at of branchesOf(value)) visit(branchAt(value, at), keys, [...branches, { choice: value, at }]);
      return;
    }
    if (keys.length > 0 && isNamedDeclarationShape(value)) out.push({ value, keys, branches });
    for (const [key, field] of Object.entries(value)) {
      if (keys.length === 0 && (key === "kind" || key === "metadata")) continue;
      visit(field, [...keys, key], branches);
    }
  };
  visit(holder, [], []);
  return out;
}

/** Where each branch of a choice is written in it; none for a repeat, which no
 *  library document holds outside a template body. */
function branchesOf(choice: ExpansionSentinel): Keys[] {
  const tag = expansionTagOf(choice);
  const written = expansionBody(choice);
  if (tag === "if") return ["then", "else"].filter((key) => written[key] !== undefined).map((key) => [key]);
  if (tag !== "switch") return [];
  return [
    ...Object.keys((written.cases ?? {}) as object).map((key) => ["cases", key]),
    ...(written.default !== undefined ? [["default"]] : []),
  ];
}

function branchAt(choice: ExpansionSentinel, at: Keys): unknown {
  let node: unknown = choice;
  for (const key of at) node = (node as Record<string | number, unknown> | null | undefined)?.[key];
  return node;
}

/** The places of `holder`, read where `branches` are taken and every other
 *  choice at its first branch, its module declares a named inline one at. */
function declaredAlong(holder: ResourceManifest, branches: readonly Branch[], scope: NamedInlineScope): ReadonlySet<string> {
  const taken = new Map(branches.map((branch) => [branch.choice as object, branch.at]));
  const read = (value: unknown): unknown => {
    if (!isWalkedContainer(value)) return value;
    if (isExpansionSentinel(value)) {
      const at = taken.get(value) ?? branchesOf(value)[0];
      return at ? read(branchAt(value, at)) : undefined;
    }
    // An item no branch gives keeps its place.
    if (Array.isArray(value)) return value.map((item) => read(item) ?? {});
    return Object.fromEntries(Object.entries(value).flatMap(([key, field]) => {
      const inner = read(field);
      return inner === undefined ? [] : [[key, inner]];
    }));
  };
  const projected = read(holder) as ResourceManifest;
  const { defs, aliases, aliasesByModule } = scope;
  const found = nestedDeclarationsOf([{ ...projected, metadata: holder.metadata } as ResourceManifest], defs, aliases, aliasesByModule);
  return new Set(
    found
      .filter((each) => !each.scope && !each.scopeAt && (each.manifest.metadata as { xTeloOrigin?: { named?: true } }).xTeloOrigin?.named === true)
      .map((each) => pathText(each.keys)),
  );
}

function documentOf(holder: ResourceManifest, candidate: Candidate, name: string): ResourceManifest {
  const { module, source, sourceLine } = (holder.metadata ?? {}) as Record<string, unknown>;
  const metadata = { ...(candidate.value.metadata as Record<string, unknown>), name, module, source, sourceLine };
  if (candidate.branches.length === 0) return { ...candidate.value, metadata } as unknown as ResourceManifest;
  const { metadata: written, ...declared } = candidate.value;
  let value: unknown = declared;
  for (const { choice, at } of [...candidate.branches].reverse()) {
    const condition = Object.fromEntries(Object.entries(expansionBody(choice)).filter(([key]) => !["then", "else", "cases", "default", "metadata"].includes(key)));
    const branch = at.length === 2 ? { [at[0]!]: { [at[1]!]: value } } : { [at[0]!]: value };
    value = { [EXPANSION_MARKER]: expansionTagOf(choice), ...condition, ...branch };
  }
  return { ...(value as Record<string, unknown>), metadata } as unknown as ResourceManifest;
}
