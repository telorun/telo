import { expansionTagOf, isExpansionSentinel, type ExpansionSentinel } from "@telorun/templating";
import { branchesOf } from "./choice-branches.js";
import { needSupplyOf, type NeedSupply } from "./need-type.js";

/**
 * The readings of an import's `needs:` that between them take every option it
 * writes — each a plain map of supplies, a key an option leaves out absent. A
 * key's options are read independently, so the readings number at most the
 * options of the key writing the most, never their product: what a need table
 * reads of one supply depends on that supply alone.
 *
 * A choice inside a field-by-field supply is left as written, since the supply
 * is a field map in every option. Browser-safe.
 */
export function suppliedNeedReadings(needs: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const whole of optionsOf(needs)) {
    if (whole === ABSENT || !whole || typeof whole !== "object" || Array.isArray(whole)) {
      out.push({});
      continue;
    }
    const keys = Object.entries(whole as Record<string, unknown>).map(([key, value]) => [key, optionsOf(value)] as const);
    const count = Math.max(1, ...keys.map(([, options]) => options.length));
    for (let i = 0; i < count; i++) {
      const reading: Record<string, unknown> = {};
      for (const [key, options] of keys) {
        const option = options[Math.min(i, options.length - 1)];
        if (option !== ABSENT) reading[key] = option;
      }
      out.push(reading);
    }
  }
  return out;
}

/** Whether `needs:` writes a choice at its top or at one of its supplies. */
export function needsWriteChoice(needs: unknown): boolean {
  if (isExpansionSentinel(needs)) return true;
  if (!needs || typeof needs !== "object" || Array.isArray(needs)) return false;
  return Object.values(needs).some(isExpansionSentinel);
}

/** What is written for one need, with every choice around it kept: nothing
 *  (`unsupplied`), a choice and what each of its options writes, or one supply.
 *  `keys` is its place in the document writing it. */
export type WrittenSupply =
  | { readonly form: "unsupplied" }
  | {
      readonly form: "choice";
      readonly sentinel: ExpansionSentinel;
      readonly keys: readonly (string | number)[];
      /** Each option by its branch id; `null` for an `!if` taking none. */
      readonly options: readonly { readonly branch: string | null; readonly supply: WrittenSupply }[];
    }
  | (NeedSupply & { readonly keys: readonly (string | number)[] });

/** What an import writes in its `needs:` for the need `name`. */
export function writtenSupplyOf(importDoc: unknown, name: string): WrittenSupply {
  return writtenIn((importDoc as { needs?: unknown } | undefined)?.needs, ["needs"], (needs, keys) =>
    needs && typeof needs === "object" && !Array.isArray(needs) && Object.hasOwn(needs, name)
      ? writtenIn((needs as Record<string, unknown>)[name], [...keys, name], (value, at) =>
          value === undefined ? UNSUPPLIED : { ...needSupplyOf(value), keys: at },
        )
      : UNSUPPLIED,
  );
}

/** What a fulfilment — the declaration itself, or a choice declaring it — writes
 *  in its `fields:`. */
export function writtenFulfilmentOf(declaration: unknown): WrittenSupply {
  return writtenIn(declaration, [], (document, keys) =>
    writtenIn((document as { fields?: unknown } | undefined)?.fields, [...keys, "fields"], (fields, at) =>
      fields === undefined
        ? { form: "fields", fields: {}, keys: at }
        : fields && typeof fields === "object" && !Array.isArray(fields)
          ? { form: "fields", fields: fields as Record<string, unknown>, keys: at }
          : { form: "invalid", keys: at },
    ),
  );
}

const UNSUPPLIED: WrittenSupply = { form: "unsupplied" };

/** `read` over `value`, or over each option of the choice it is. */
function writtenIn(
  value: unknown,
  keys: readonly (string | number)[],
  read: (value: unknown, keys: readonly (string | number)[]) => WrittenSupply,
): WrittenSupply {
  const tag = isExpansionSentinel(value) ? expansionTagOf(value) : undefined;
  if (tag !== "if" && tag !== "switch") return read(value, keys);
  const sentinel = value as ExpansionSentinel;
  const branches = branchesOf({ sentinel, tag });
  const options: { branch: string | null; supply: WrittenSupply }[] = branches.map(([branch, at]) => ({
    branch,
    supply: writtenIn(at.reduce<unknown>((node, key) => (node as Record<string | number, unknown>)[key], value), [...keys, ...at], read),
  }));
  // A selector no case covers is refused; an `!if` may take no option.
  if (tag === "if" && branches.length < 2) options.push({ branch: null, supply: UNSUPPLIED });
  return { form: "choice", sentinel, keys, options };
}

const ABSENT = Symbol("absent");

/** Every value `value` may take, `ABSENT` where an option writes nothing. */
function optionsOf(value: unknown): unknown[] {
  if (!isExpansionSentinel(value)) return [value];
  const body = value as Record<string, unknown>;
  const branch = (key: string): unknown[] => (Object.hasOwn(body, key) ? optionsOf(body[key]) : [ABSENT]);
  switch (expansionTagOf(value)) {
    case "if":
      return [...branch("then"), ...branch("else")];
    case "switch": {
      const cases = body.cases && typeof body.cases === "object" && !Array.isArray(body.cases) ? Object.values(body.cases) : [];
      return [...cases.flatMap(optionsOf), ...branch("default")];
    }
    default:
      return [value];
  }
}
