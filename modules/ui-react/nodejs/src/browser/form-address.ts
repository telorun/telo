import type { Over } from "./edit-record.js";
import { useEffect, useRef } from "react";
import { addressedText, readParameters, startingParameters, withoutParameters, writeParameters, type FormParameters, type ParameterForm } from "./form-parameters.js";
import { useHost, useHostStore } from "./host.js";
import type { SettledEntry } from "./form-records.js";
import type { useRecordEntry } from "./record-entry.js";
import { enteredRecord, enteredValues, placeKey, recordNow, sameValues, type EnteredValues } from "./record-fields.js";
import type { Roots } from "./scope.js";

/** What a form writing to the page's address does with it. */
export interface FormAddress {
  /** Each text of the address no field takes, by the place that says so. */
  ignored: Record<string, string>;
  /** What the address would say of each parameter it does not hold. */
  starting: string;
  /** Whether the address speaks of a property now. */
  speaksOf(property: string): boolean;
  /** The viewer changed a property, which is written once it settles. */
  changed(property: string): void;
  /** Write what the viewer changed, the entry replaced and never pushed; a value refused stays unwritten. */
  write(): void;
  /** The record the form holds: a value not yet written, or refused, is the address's, so what reads the form stays as it was. */
  settled(over?: Over): SettledEntry;
  /** Take every parameter out, so each value is the one the form starts from. */
  reset(): void;
}

const NONE: ParameterForm = { schema: {}, fields: [], parameters: {} };

/**
 * The page's address as a form with `parameters` keeps its values: what the
 * viewer enters is written to it, and whatever else changes it — a chart's
 * selection, Back, a link — is followed. `followed` is told of each value
 * taken from the address, and `unmoved` that the address changed and no value did.
 */
export function useFormAddress(
  spec: Omit<ParameterForm, "parameters"> & { parameters?: FormParameters | null },
  entry: ReturnType<typeof useRecordEntry>,
  roots: Roots,
  followed: (values: EnteredValues) => void,
  unmoved: () => void,
): FormAddress {
  const host = useHost();
  const store = useHostStore();
  const form: ParameterForm = spec.parameters ? { schema: spec.schema, fields: spec.fields, parameters: spec.parameters } : NONE;
  const { search } = host.location;
  const written = form.fields.filter((field) => Object.hasOwn(form.parameters, field.property)).map((field) => field.property);
  const textsIn = (query: string) => Object.fromEntries(written.map((property) => [property, addressedText(form.parameters, property, query)]));
  const latest = useRef({ entry, roots });
  latest.current = { entry, roots };
  // What the address said of each property when this form last wrote or followed it.
  const known = useRef<Record<string, string>>(undefined);
  known.current ??= textsIn(search);
  const waiting = useRef(new Set<string>());

  const refusedAt = (place: string) => Object.keys(latest.current.entry.findings).some((each) => each === place || each.startsWith(`${place}/`));
  const heldIn = (query: string, properties: readonly string[]): EnteredValues => {
    const { record } = readParameters(form, query, latest.current.entry.starting());
    return enteredValues(form.schema, form.fields.filter((field) => properties.includes(field.property)), record);
  };
  const follow = (query: string, properties: readonly string[]) => {
    for (const property of properties) waiting.current.delete(property);
    const values = heldIn(query, properties);
    const { entry: current } = latest.current;
    const fields = form.fields.filter((field) => properties.includes(field.property));
    current.follow(values);
    if (sameValues(fields, values, current.values)) unmoved();
    else followed(values);
  };

  useEffect(() => {
    const texts = textsIn(search);
    const moved = written.filter((property) => texts[property] !== known.current![property]);
    known.current = texts;
    if (moved.length > 0) follow(search, moved);
  }, [search]);

  const replaceSearch = (next: string) => {
    const { path, search: before, hash } = store.snapshot().location;
    known.current = textsIn(next);
    if (next !== before) host.navigate(path + next + hash, { replace: true });
  };

  return {
    ignored: spec.parameters ? readParameters(form, search, entry.starting()).ignored : {},
    starting: spec.parameters ? startingParameters(form, entry.starting(), roots) : "",
    speaksOf: (property) => Object.hasOwn(form.parameters, property) && !/^\[(\[\],?)*\]$/.test(addressedText(form.parameters, property, search)),
    changed: (property) => {
      if (Object.hasOwn(form.parameters, property)) waiting.current.add(property);
    },
    write: () => {
      if (waiting.current.size === 0) return;
      const { entry: current, roots: within } = latest.current;
      const properties = [...waiting.current];
      // A refused value waits for its correction.
      waiting.current = new Set(properties.filter((property) => refusedAt(placeKey([property]))));
      replaceSearch(writeParameters(form, store.snapshot().location.search, current.starting(), current.values, properties, refusedAt, within));
    },
    settled: (over = latest.current.entry.over) => {
      const { entry: current, roots: within } = latest.current;
      // What is typed but not settled, and what is refused, is not in the address yet.
      const unwritten = written.filter((property) => waiting.current.has(property) || refusedAt(placeKey([property])));
      const values = unwritten.length === 0 ? current.values : { ...current.values, ...heldIn(store.snapshot().location.search, unwritten) };
      const { schema, shown } = current;
      return { record: enteredRecord(schema, shown, values, {}, within, over), now: () => recordNow(schema, shown, values, within, over) };
    },
    reset: () => {
      const next = withoutParameters(form.parameters, store.snapshot().location.search);
      replaceSearch(next);
      follow(next, written);
    },
  };
}
