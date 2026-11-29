import { parseExpression, plainMemberChain } from "@telorun/cel";
import type { Binding } from "../src/browser/delegated.js";
import { documentRoots } from "../src/browser/scope.js";
import { wireText } from "./ui-texts.js";

/** An expression as the kernel delivers one: its source, with `chain` where it is a plain member chain. */
export function expressionOf(source: string): Binding {
  const chain = plainMemberChain(parseExpression(source).root);
  return chain === undefined ? { expression: source } : { expression: source, chain: { root: chain.root, path: [...chain.path] } };
}

/** A row's roots, each typed by its schema where the row gives one. */
export const rootsOf = (roots: Record<string, unknown> = {}, schemas: Record<string, unknown> = {}) => documentRoots(undefined, roots, schemas);

/** A place a field names (`!path`), as the kernel delivers it. */
export const pathOf = (root: string, ...path: string[]) => ({ root, path });

/** A place read as a delegated value: the expression naming it, with its chain. */
export const boundTo = (root: string, ...path: string[]): Binding => ({ expression: [root, ...path].join("."), chain: { root, path } });

/** A delegated boolean comparing a place with a literal, as an author writes `values.month == "x"`. */
export const equalsTo = (place: Binding, literal: unknown): Binding => ({ expression: `${(place as { expression: string }).expression} == ${JSON.stringify(literal)}` });

/** A rule of an enablement over a delegated boolean. */
export const rule = (condition: Binding, message: string) => ({ condition, message: wireText(message) });
