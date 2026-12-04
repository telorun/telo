/**
 * **Whether one callable signature can stand in for another** — the one
 * comparison behind both places a function is held against a signature it does
 * not declare: a callable kind replacing an abstract ancestor's signature
 * (`CONTRACT_NOT_SUBSTITUTABLE`), and a function wired into a slot constrained to
 * a callable abstract it does not extend (`REFERENCE_KIND_MISMATCH`).
 *
 *  - `returns` is COVARIANT — a caller holding the function through the required
 *    signature reads the shape that signature declares.
 *  - `params` is CONTRAVARIANT, positional and NAMED: a CEL call site passes
 *    arguments by position, while a controller holding the function through a
 *    slot calls `call({ <name>: … })` with the names the slot's abstract
 *    declares. Arity is judged the same way, and only definitely: requiring more
 *    arguments than the required signature requires, or accepting fewer, fails a
 *    call written against it.
 *
 * Only DEFINITE mismatches are reported — the comparison judge's rule — so
 * narrowing a result or adding an optional parameter stays legal.
 *
 * Browser-safe: no Node built-ins.
 */
import {
  readParams,
  readReturns,
  signatureSchemaOf,
  type SignatureParam,
} from "./callable-signature.js";
import { declared, type Judgement, type SchemaComparison } from "./schema-comparison.js";

export type SignatureMismatch =
  | { readonly kind: "returns"; readonly issues: readonly string[] }
  | { readonly kind: "requires-more"; readonly required: number; readonly requires: number }
  | { readonly kind: "accepts-fewer"; readonly accepts: number; readonly required: number }
  | {
      readonly kind: "parameter";
      readonly index: number;
      readonly name: string;
      readonly issues: readonly string[];
    }
  | {
      readonly kind: "parameter-name";
      readonly index: number;
      readonly name: string;
      readonly expected: string;
    };

/** The halves of a signature each side declares — a document holding `params`
 *  and / or `returns`. */
export type SignatureDocument = Record<string, unknown> | undefined;

/** A pair of signature schemas whose compatibility decides one mismatch:
 *  the result, or the parameter at `index`. `source` must stand in for `target`. */
export type SignatureComparison =
  | { readonly kind: "returns"; readonly source: Record<string, any>; readonly target: Record<string, any> }
  | {
      readonly kind: "parameter";
      readonly index: number;
      readonly name: string;
      readonly source: Record<string, any>;
      readonly target: Record<string, any>;
    };

/**
 * What decides whether `own` stands in for `required`, in the order a
 * mismatch is reported: each arity or naming mismatch, already decided, and
 * each pair of schemas whose compatibility is still to be judged.
 */
export function signatureComparisons(
  own: SignatureDocument,
  required: SignatureDocument,
  halves: { readonly params: boolean; readonly returns: boolean },
): (SignatureMismatch | SignatureComparison)[] {
  const out: (SignatureMismatch | SignatureComparison)[] = [];

  if (halves.returns) {
    const ownSchema = signatureSchemaOf(readReturns(own));
    const requiredSchema = signatureSchemaOf(readReturns(required));
    if (ownSchema && requiredSchema) out.push({ kind: "returns", source: ownSchema, target: requiredSchema });
  }

  if (halves.params) {
    const ownParams = readParams(own) ?? [];
    const requiredParams = readParams(required) ?? [];
    const requiredCount = (params: readonly SignatureParam[]): number =>
      params.filter((p) => p.optional !== true).length;
    const ownRequired = requiredCount(ownParams);
    const requiredRequired = requiredCount(requiredParams);
    if (ownRequired > requiredRequired) {
      out.push({ kind: "requires-more", required: ownRequired, requires: requiredRequired });
    } else if (ownParams.length < requiredRequired) {
      out.push({ kind: "accepts-fewer", accepts: ownParams.length, required: requiredRequired });
    } else {
      ownParams.forEach((param, index) => {
        const counterpart = requiredParams[index];
        if (!counterpart) return;
        const name = typeof param.name === "string" ? param.name : `#${index}`;
        if (typeof counterpart.name === "string" && counterpart.name !== param.name) {
          out.push({ kind: "parameter-name", index, name, expected: counterpart.name });
          return;
        }
        const ownSchema = signatureSchemaOf(param);
        const requiredSchema = signatureSchemaOf(counterpart);
        if (!ownSchema || !requiredSchema) return;
        // Contravariant: the REQUIRED signature's argument must be acceptable
        // where this parameter is declared, so the arguments are swapped.
        out.push({ kind: "parameter", index, name, source: requiredSchema, target: ownSchema });
      });
    }
  }

  return out;
}

/** Whether `item` is a comparison still to be judged. */
export function isSignatureComparison(item: SignatureMismatch | SignatureComparison): item is SignatureComparison {
  return (item.kind === "returns" || item.kind === "parameter") && "source" in item;
}

/**
 * Why `own` cannot stand in for `required`, in the order a mismatch is
 * reported. Each pair of schemas is declared as a comparison, each signature
 * slot read as its own root: a slot's recursive fragments are hoisted into it,
 * so a `#/$defs/telo:<Name>` pointer inside either slot resolves against the
 * slot that holds it.
 */
export function signatureMismatches(
  own: SignatureDocument,
  required: SignatureDocument,
  halves: { readonly params: boolean; readonly returns: boolean },
): Judgement<SignatureMismatch[]> {
  const items = signatureComparisons(own, required, halves);
  const compared = items.filter(isSignatureComparison);
  return declared(
    compared.map(
      (item): SchemaComparison => ({
        kind: "schema",
        source: { schema: item.source },
        target: { schema: item.target },
        fragments: [item.source, item.target],
      }),
    ),
    (verdicts) => {
      const out: SignatureMismatch[] = [];
      let next = 0;
      for (const item of items) {
        if (!isSignatureComparison(item)) {
          out.push(item);
          continue;
        }
        const verdict = verdicts[next++]!;
        if (verdict.verdict !== "refuses") continue;
        const issues = (verdict.conflicts ?? []).map((conflict) => conflict.message);
        out.push(item.kind === "returns" ? { kind: "returns", issues } : { kind: "parameter", index: item.index, name: item.name, issues });
      }
      return out;
    },
  );
}
