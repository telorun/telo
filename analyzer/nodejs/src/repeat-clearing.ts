/**
 * What makes a call safe to repeat, once its values are known: the reading of
 * `x-telo-idempotent-input` marks the repeat check (`repeat-check.ts`) and a
 * runtime settling an attempt record share. The check asks it of what a manifest
 * writes, the runtime of what a call was sent.
 *
 * It names no kind. Browser-safe.
 */
import type { IdempotentInput, IdempotentInputMark } from "./idempotent-input.js";
import type { SchemaDefaults } from "./schema-defaults.js";

type Keys = readonly (string | number)[];

/** Whether `value`, sent at a marked member, clears a repeat: a listed literal
 *  at an `enum` mark, any value but null at a `true` one. */
export function markAccepts(mark: IdempotentInputMark, value: unknown): boolean {
  if (value === undefined || value === null) return false;
  return mark.values === undefined || mark.values.some((listed) => sameScalar(listed, value));
}

/** An integer an expression computed reaches a call as an int64. */
const sameScalar = (listed: string | number | boolean, value: unknown): boolean =>
  listed === value || (typeof value === "bigint" && Number.isInteger(listed) && BigInt(listed as number) === value);

/** Whether a resource writes its own input contract, which replaces its kind's:
 *  no mark of the kind's clears a call of it. */
export const contractOfItsOwn = (resource: unknown): boolean => ((resource as { inputType?: unknown }).inputType ?? undefined) !== undefined;

/** What a schema's defaults fill at `keys` of a value leaving it out, the first
 *  `reached` of them leading to an object the value holds — negative where they
 *  lead to something else — and an absent object on the way read as an empty
 *  one, or, `asHeld`, as absent. */
export function filledAt(defaults: SchemaDefaults, keys: Keys, reached = 0, asHeld = false): unknown {
  if (!defaults.fillsAny) return undefined;
  const last = asHeld ? reached : keys.length - 1;
  for (let depth = Math.abs(reached); depth <= last; depth++) {
    // An item is filled alike wherever it stands in its list.
    const holder = keys.slice(0, depth).reduceRight<unknown>((inner, key) => (typeof key === "number" ? [inner] : { [key]: inner }), {});
    const found = keys.reduce<unknown>(
      (at, key) => (at && typeof at === "object" ? (at as Record<string | number, unknown>)[typeof key === "number" ? 0 : key] : undefined),
      defaults.fill(holder),
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The configuration a call leaving a member out falls back to: what the kind
 *  declaring the contract received, and what each schema from the kind up to it
 *  fills. */
export interface KeptConfiguration {
  readonly configuration: unknown;
  readonly defaults: readonly SchemaDefaults[];
}

/** Whether a call sent `inputs` — its contract's defaults filled — is safe to
 *  repeat: some mark accepts what the call sends for it. `kept` is asked for only
 *  where a member is left out. */
export function callClears(marks: readonly IdempotentInput[], inputs: unknown, kept: () => KeptConfiguration | undefined): boolean {
  return marks.some(({ member, item, mark }) => {
    const sent = memberOf(inputs, member);
    if (item !== undefined) return Array.isArray(sent) && sent.every((element) => markAccepts(mark, memberOf(element, item)));
    if (sent !== undefined) return markAccepts(mark, sent);
    const configuration = mark.defaultAt && kept();
    return configuration ? markAccepts(mark, keptAt(configuration, mark.defaultAt!)) : false;
  });
}

const memberOf = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;

/** What the first of `places` holding anything holds; with none, what a schema
 *  fills at the first it fills. */
function keptAt({ configuration, defaults }: KeptConfiguration, places: readonly Keys[]): unknown {
  let filled: unknown;
  for (const keys of places) {
    let value = configuration;
    let reached = 0;
    for (const [depth, key] of keys.entries()) {
      if (value === null || typeof value !== "object") {
        value = undefined;
        reached = -depth;
        break;
      }
      value = (value as Record<string | number, unknown>)[key];
      reached = depth;
      if (value === undefined) break;
    }
    if (value !== undefined) return value;
    for (const each of defaults) filled ??= filledAt(each, keys, reached);
  }
  return filled;
}
