/**
 * How deeply a value nests, and the limit a validation holds it to.
 *
 * Every array and plain object is one level (`{}` is 1, `{ a: {} }` is 2); an
 * instance value and anything else is a leaf. A validation refuses to run over a
 * value nested past `maxValueDepth` (`analyzer/validation-limits.json`, shared by
 * every runtime), so where a deep value is refused does not depend on the stack of
 * the engine validating it. The walk keeps its own stack and visits each node once.
 * A written schema is measured as expansion would leave it
 * ({@link schemaNestsPastValueDepth}).
 *
 * Browser-safe. Twin: `analyzer/rust/src/value_depth.rs`.
 */

import { CEL_VALUE_TYPE } from "@telorun/cel";
import { expansionTagOf, SPLICE_KEY, type ExpansionSentinel } from "@telorun/templating";
import LIMITS from "./validation-limits.json" with { type: "json" };

/** The deepest a value may nest and still be validated. */
export const MAX_VALUE_DEPTH: number = LIMITS.maxValueDepth;

function isLevel(value: unknown): value is object {
  if (Array.isArray(value)) return true;
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return (value as { [CEL_VALUE_TYPE]?: unknown })[CEL_VALUE_TYPE] === undefined;
}

/** The places of a value that hold values validated on their own — each a path
 *  of keys (an array index as its number or its text) from the value's root. */
export type OwnValuePositions = readonly (readonly (string | number)[])[];

/** A trie of {@link OwnValuePositions}: `true` marks a position. */
type PositionTrie = Map<string, PositionTrie | true>;

function positionTrie(positions: OwnValuePositions): PositionTrie | undefined {
  if (positions.length === 0) return undefined;
  const root: PositionTrie = new Map();
  for (const keys of positions) {
    if (keys.length === 0) continue;
    let at = root;
    for (const [index, key] of keys.entries()) {
      const text = String(key);
      if (index === keys.length - 1) {
        at.set(text, true);
        break;
      }
      const next = at.get(text);
      if (next === true) break;
      if (next) at = next;
      else at.set(text, (at = new Map()));
    }
  }
  return root;
}

/** Whether `value` nests deeper than {@link MAX_VALUE_DEPTH}, each value at one
 *  of `ownValues` counted as one leaf: that value is validated, and its depth
 *  judged, on its own. */
export function nestsPastValueDepth(value: unknown, ownValues: OwnValuePositions = []): boolean {
  if (!isLevel(value)) return false;
  const pending: [object, number, PositionTrie | undefined][] = [[value, 1, positionTrie(ownValues)]];
  while (pending.length > 0) {
    const [node, depth, positions] = pending.pop()!;
    if (depth > MAX_VALUE_DEPTH) return true;
    const keys = Array.isArray(node) ? Array.from({ length: node.length }, (_, index) => String(index)) : Object.keys(node);
    for (const key of keys) {
      const item = (node as Record<string, unknown>)[key];
      if (!isLevel(item)) continue;
      const below = positions?.get(key);
      if (below === true) continue;
      pending.push([item, depth + 1, below]);
    }
  }
  return false;
}

/** Where a value written in a document stands: the level it lands at once every
 *  expansion tag above it is expanded, and its level as written, counted from
 *  the outermost of those tags — 0 where none stands above it. */
export interface WrittenLevel {
  readonly landed: number;
  readonly written: number;
}

/** Lands nowhere: a condition, a list a repeat runs over. */
const NOWHERE = 0;

/** What an expansion tag's mapping may leave in the tag's place, each with its
 *  keys from the mapping: a branch, a case, the default, what a repeat emits —
 *  each item of an emitted list. */
export function landingOptions(tag: ExpansionSentinel): { keys: readonly (string | number)[]; value: unknown }[] {
  const body = tag as Record<string, unknown>;
  const at = (key: string) => (Object.hasOwn(body, key) ? [{ keys: [key], value: body[key] }] : []);
  switch (expansionTagOf(tag)) {
    case "if":
      return [...at("then"), ...at("else")];
    case "switch":
      return [
        ...(isMapping(body.cases) ? Object.entries(body.cases).map(([key, value]) => ({ keys: ["cases", key], value })) : []),
        ...at("default"),
      ];
    default:
      return Array.isArray(body.emit) ? body.emit.map((value, index) => ({ keys: ["emit", index], value })) : at("emit");
  }
}

/** The levels `item`, one of {@link landingOptions} of a tag at `level`, stands at. */
export function optionLevel(level: WrittenLevel, item: { readonly keys: readonly unknown[] }): WrittenLevel {
  return { landed: level.landed, written: Math.max(level.written, 1) + item.keys.length };
}

/** What a list or mapping holds, each with its keys: the items of a list under
 *  a `...` key stand where the key does. */
export function heldValues(node: object): { keys: readonly (string | number)[]; value: unknown }[] {
  if (Array.isArray(node)) return node.map((value, index) => ({ keys: [index], value }));
  return Object.entries(node).flatMap(([key, value]) =>
    key === SPLICE_KEY && Array.isArray(value)
      ? value.map((repeat, index) => ({ keys: [key, index], value: repeat }))
      : [{ keys: [key], value }],
  );
}

/** The levels `item`, one of {@link heldValues} of a value at `level`, stands at. */
export function heldLevel(level: WrittenLevel, item: { readonly keys: readonly unknown[] }): WrittenLevel {
  return { landed: level.landed + 1, written: level.written > 0 ? level.written + item.keys.length : 0 };
}

const isMapping = (value: unknown): value is Record<string, unknown> => isLevel(value) && !Array.isArray(value);

/** Whether a value at `level` stands past the limit: where it lands, or as the
 *  outermost tag above it is written. */
export const pastValueDepth = ({ landed, written }: WrittenLevel): boolean =>
  landed > MAX_VALUE_DEPTH || written > MAX_VALUE_DEPTH;

/**
 * Whether the schema `value` writes at `level` nests past
 * {@link MAX_VALUE_DEPTH} as expansion would leave it: an option of an
 * expansion tag counts from the tag's own level, neither the tag's mapping nor
 * its `cases` counting. The outermost tag's own mapping is held to the same
 * limit as written, so nested tags are bounded too. Each value at one of
 * `ownValues` is one leaf of what lands.
 */
export function schemaNestsPastValueDepth(value: unknown, level: WrittenLevel, ownValues: OwnValuePositions = []): boolean {
  const pending: [unknown, WrittenLevel, PositionTrie | undefined][] = [[value, level, positionTrie(ownValues)]];
  while (pending.length > 0) {
    const [node, at, positions] = pending.pop()!;
    if (!isLevel(node)) continue;
    if (pastValueDepth(at)) return true;
    const tag = expansionTagOf(node) ? (node as ExpansionSentinel) : undefined;
    if (!tag) {
      for (const item of heldValues(node)) {
        const below = positions?.get(String(item.keys[0]));
        const stands = heldLevel(at, item);
        if (below !== true) pending.push([item.value, at.landed === NOWHERE ? { ...stands, landed: NOWHERE } : stands, below]);
        else if (stands.written > 0) pending.push([item.value, { ...stands, landed: NOWHERE }, undefined]);
      }
      continue;
    }
    const written = Math.max(at.written, 1);
    const landing = landingOptions(tag);
    for (const item of landing) pending.push([item.value, optionLevel(at, item), positions]);
    const lands = new Set(landing.map((item) => item.keys[0]));
    for (const [key, held] of Object.entries(tag)) {
      // A mapping of cases or a list a repeat emits is itself one written level.
      if (lands.has(key)) {
        if ((key === "cases" || Array.isArray(held)) && written + 1 > MAX_VALUE_DEPTH) return true;
        continue;
      }
      pending.push([held, { landed: NOWHERE, written: written + 1 }, undefined]);
    }
  }
  return false;
}
