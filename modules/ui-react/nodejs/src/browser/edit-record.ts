import { differs, isRecord, memberPatch, present, setMember } from "./merge-patch.js";
import { validate, type JsonSchema } from "./validation.js";

type Record_ = Record<string, unknown>;

/** What a set of fields enters: the shapes the record they make is held to, and each property — an object field's as a set of its own, any other's `null`, one value. */
export interface Entering {
  readonly schemas: readonly JsonSchema[];
  readonly fields: ReadonlyMap<string, Entering | null>;
}

/** Input a control holds that makes no value — text not read into one, a row whose key is empty or taken — beside the value the rest of the control makes. */
export class UnreadInput {
  constructor(
    readonly made: unknown,
    /** The control's whole input as text, which tells one from another. */
    readonly input: string,
  ) {}
}

const madeOf = (held: unknown): unknown => (held instanceof UnreadInput ? held.made : held);

/** Whether a control makes another value than at `base`: input that makes none is a change, and leaves the value as it was. */
const makesAnother = (base: unknown, held: unknown): boolean => (held instanceof UnreadInput ? differs(madeOf(base), held.made) : differs(base, held));

/** What unchanged fields are told by and what they hold, as records. */
export interface Over {
  /** What the controls held when the form took the record. */
  readonly controls: Record_;
  /** What the form holds of it while nothing changes. */
  readonly entered: Record_;
}

/** A stored record as a form's fields hold it. */
export interface StoredRecord extends Over {
  readonly record: Record_;
}

const recordOf = (value: unknown): Record_ => (isRecord(value) ? value : {});

/** The part of an object field's record within what holds it. */
export const overInside = (over: Over, name: string): Over => ({ controls: recordOf(over.controls[name]), entered: recordOf(over.entered[name]) });
export const storedInside = (stored: StoredRecord, name: string): StoredRecord => ({ ...overInside(stored, name), record: recordOf(stored.record[name]) });

/** Whether the shapes a record is held to refuse the value stored for a property, one it requires left out included. */
function refuses({ schemas }: Entering, name: string, stored: unknown): boolean {
  if (stored === undefined) return schemas.some((schema) => Array.isArray(schema.required) && schema.required.includes(name));
  return schemas.some((schema) => schema.properties?.[name] !== undefined && validate(schema.properties[name], stored).length > 0);
}

/** What a form holds of a record it read, nothing changed: each value exactly as read where its control makes something of it and the model accepts it, else what the control holds. */
export function overRead(entering: Entering, record: Record_, controls: Record_): StoredRecord {
  const entered: Record_ = {};
  for (const [name, nested] of entering.fields) {
    const stored = record[name];
    const held = madeOf(controls[name]);
    if (nested !== null && isRecord(held)) setMember(entered, name, overRead(nested, recordOf(stored), held).entered);
    else if (present(held)) setMember(entered, name, present(stored) && !refuses(entering, name, stored) ? stored : held);
  }
  return { record, controls, entered };
}

/** Each field's value of `values`, but of `unchanged` where `changed` says its control holds what it held at `base`, member by member in an object field. */
export function unchangedFrom(entering: Entering, base: Record_, controls: Record_, unchanged: Record_, values: Record_ = controls, changed = makesAnother): Record_ {
  const held: Record_ = {};
  for (const [name, nested] of entering.fields) {
    const value =
      nested !== null && isRecord(controls[name])
        ? unchangedFrom(nested, recordOf(base[name]), controls[name], recordOf(unchanged[name]), recordOf(values[name]), changed)
        : (changed(base[name], controls[name]) ? values : unchanged)[name];
    if (present(value)) setMember(held, name, value);
  }
  return held;
}

/** What a form holds of every field it enters, a hidden one included: what is `held` of a drawn one, else what its control holds. */
export function heldOrEntered(entering: Entering, controls: Record_, held: Record_): Record_ {
  const all: Record_ = {};
  for (const [name, nested] of entering.fields) {
    const value = nested !== null && isRecord(controls[name]) ? heldOrEntered(nested, controls[name], recordOf(held[name])) : present(held[name]) ? held[name] : madeOf(controls[name]);
    if (present(value)) setMember(all, name, value);
  }
  return all;
}

/** What a write's controls held, but `at`'s value of each field a read has moved since, `read`, that the form holds as read, `now`: such a field is the write's no more. */
export function controlsStanding(entering: Entering, at: Record_, read: Record_, now: Record_, controls: Record_): Record_ {
  const standing: Record_ = {};
  for (const [name, nested] of entering.fields) {
    const held = controls[name];
    const value =
      nested !== null && isRecord(held)
        ? controlsStanding(nested, recordOf(at[name]), recordOf(read[name]), recordOf(now[name]), held)
        : (differs(at[name], read[name]) && !differs(read[name], now[name]) ? at : controls)[name];
    if (present(value)) setMember(standing, name, value);
  }
  return standing;
}

/** What the controls held once what they make is stored, a field left alone since `base` as in `unchanged`: input that makes no value is not stored, so it stays a change. */
export function controlsStored(entering: Entering, base: Record_, controls: Record_, unchanged: Record_): Record_ {
  return unchangedFrom(entering, base, controls, unchanged, heldOrEntered(entering, controls, {}), differs);
}

/** `stands` once a write sending each property whole is stored: without what `controls` held of a field the write left out, `held` lacking it, so that stays a change. */
export function leftOut(entering: Entering, controls: Record_, held: Record_, stands: Record_): Record_ {
  const kept: Record_ = {};
  for (const [name, nested] of entering.fields) {
    const own = controls[name];
    const value = nested !== null && isRecord(own) ? leftOut(nested, own, recordOf(held[name]), recordOf(stands[name])) : present(madeOf(own)) && !present(held[name]) ? undefined : stands[name];
    if (present(value)) setMember(kept, name, value);
  }
  return kept;
}

/** Whether a field holds input that makes no value and was not there at `base`. */
export function holdsUnread(entering: Entering, base: Record_, controls: Record_): boolean {
  return [...entering.fields].some(([name, nested]) => {
    const held = controls[name];
    if (held instanceof UnreadInput) return differs(base[name], held);
    return nested !== null && isRecord(held) && holdsUnread(nested, recordOf(base[name]), held);
  });
}

/** What the controls held at a record taken as it is, `read`: a field holding input that makes no value, and no other change, is still told by what it held at `base`, so it holds the value read. */
export function controlsTaken(entering: Entering, base: Record_, controls: Record_, read: Record_): Record_ {
  const taken: Record_ = {};
  for (const [name, nested] of entering.fields) {
    const held = controls[name];
    const value =
      nested !== null && isRecord(held)
        ? controlsTaken(nested, recordOf(base[name]), held, recordOf(read[name]))
        : (held instanceof UnreadInput && !makesAnother(base[name], held) ? base : read)[name];
    if (present(value)) setMember(taken, name, value);
  }
  return taken;
}

/**
 * The merge patch an edit sends over the stored record: each changed field
 * whose value differs from the stored one, and each unchanged one whose stored
 * value the model refuses, as `held` has it; within an object field, its
 * members by the same rule. Held to `conformance/merge-patch.json`.
 */
export function editPatch(entering: Entering, at: StoredRecord, controls: Record_, held: Record_): Record_ {
  const patch: Record_ = {};
  for (const [name, nested] of entering.fields) {
    const stored = at.record[name];
    const changed = makesAnother(at.controls[name], controls[name]);
    if (nested !== null && isRecord(controls[name])) {
      const absent = !isRecord(stored);
      if (absent && !changed && !refuses(entering, name, stored)) continue;
      const members = editPatch(nested, storedInside(at, name), controls[name], recordOf(held[name]));
      if (absent || Object.keys(members).length > 0) setMember(patch, name, members);
    } else if (changed || refuses(entering, name, stored)) {
      const change = memberPatch(stored, held[name]);
      if (change !== undefined) setMember(patch, name, change);
    }
  }
  return patch;
}
