/**
 * Telo's own code for `contains` and list-form `items`, registered on every validator
 * the configuration factory builds (`createAjv`).
 *
 * AJV's code for both reads a verdict variable that belongs to the whole generated
 * function before anything set it for the array at hand: an empty array under
 * `contains` then took the verdict of the array validated before it, and an array
 * shorter than a list-form `items`, in a validation stopping at the first error, ended
 * its other keywords. Each here is AJV's draft-07 code with that variable set first;
 * errors, their order and everything else are AJV's.
 *
 * The code is generated, never a `validate` function, so a standalone validator the
 * kernel writes to disk carries it.
 */

import * as AjvNS from "ajv";
import type { KeywordCxt } from "ajv";
import * as AjvUtil from "ajv/dist/compile/util.js";
import type { SchemaAjv } from "./schema-validation.js";

const { _ } = ((AjvNS as any).default ?? AjvNS) as typeof AjvNS;
const { alwaysValidSchema, Type } = ((AjvUtil as any).default ?? AjvUtil) as typeof AjvUtil;

/** Folded into the kernel's validator cache key. Bump it with any change to the code
 *  either keyword emits: a validator compiled before the change is otherwise served
 *  from disk unchanged. */
export const ARRAY_APPLICATOR_KEYWORDS_VERSION = 1;

function containsCode(cxt: KeywordCxt): void {
  const { gen, schema, data, it } = cxt;
  const len = gen.const("len", _`${data}.length`);
  cxt.setParams({ min: 1, max: undefined });
  if (alwaysValidSchema(it, schema)) {
    cxt.pass(_`${len} >= 1`);
    return;
  }
  const valid = gen.name("valid");
  gen.var(valid, false);
  gen.forRange("i", 0, len, (i) => {
    cxt.subschema({ keyword: "contains", dataProp: i, dataPropType: Type.Num, compositeRule: true }, valid);
    gen.if(valid, () => gen.break());
  });
  cxt.result(valid, () => cxt.reset());
}

function tupleItemsCode(cxt: KeywordCxt): void {
  const { gen, data, keyword, it } = cxt;
  const valid = gen.name("valid");
  const len = gen.const("len", _`${data}.length`);
  gen.var(valid, true);
  (cxt.schema as (object | boolean)[]).forEach((element, i) => {
    if (alwaysValidSchema(it, element)) return;
    gen.if(_`${len} > ${i}`, () => {
      cxt.subschema({ keyword, schemaProp: i, dataProp: i }, valid);
    });
    cxt.ok(valid);
  });
}

/** Replaces `ajv`'s `items` and `contains` with this module's code, each where it stood
 *  in the order the keywords run in. A single-schema `items` stays AJV's. */
export function registerArrayApplicatorKeywords(ajv: SchemaAjv): void {
  const items = ajv.RULES.all.items.definition;
  const contains = ajv.RULES.all.contains.definition;
  const replacements = [
    { ...items, code: (cxt: KeywordCxt) => (Array.isArray(cxt.schema) ? tupleItemsCode(cxt) : items.code(cxt)) },
    { ...contains, code: containsCode },
  ];
  for (const replacement of replacements) {
    ajv.removeKeyword(replacement.keyword);
    ajv.addKeyword(replacement);
  }
}
