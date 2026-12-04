/**
 * Which compiled validators a cache keeps, and the count of compiles.
 *
 * A validator compiled for a frozen copy the registry holds (a kind's schema,
 * a named shape, a validation schema derived from one) is kept for as long as
 * its cache lives. While a declaration judgement runs, a schema the judged
 * document carries itself is compiled for that judgement only: nothing keeps
 * it, and each instance that compiled it drops it when the judgement ends, so
 * judging many documents never grows a cache.
 *
 * Browser-safe.
 */
import { isFrozenSchema } from "./frozen-kind-schema.js";

let compiles = 0;
let drops: (() => void)[] | undefined;

/** Counts one validator compiled — kept or not. */
export function countValidatorCompile(): void {
  compiles++;
}

/** How many validators have been compiled in this process. */
export function validatorCompiles(): number {
  return compiles;
}

/** Whether a validator compiled for `schema` may be kept: always outside a
 *  judgement, inside one only for a frozen registry-held schema. */
export function keepsValidator(schema: object): boolean {
  return drops === undefined || isFrozenSchema(schema);
}

/** Records how to drop a validator nothing keeps, once the judgement ends. */
export function dropAfterJudgement(drop: () => void): void {
  if (!drops) throw new Error("internal: a validator was left unkept outside a declaration judgement.");
  drops.push(drop);
}

/** `body`, run as a judgement: every validator it compiles for a schema that
 *  is not registry-held is dropped when it returns. */
export function withJudgementValidators<T>(body: () => T): T {
  if (drops) return body();
  const own: (() => void)[] = [];
  drops = own;
  try {
    return body();
  } finally {
    drops = undefined;
    for (const drop of own) drop();
  }
}
