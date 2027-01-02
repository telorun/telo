import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { clockBindings, useClockSite } from "./clock-site.js";
import { pageMoment } from "./date-range-control.js";
import type { Entering, Over } from "./edit-record.js";
import { presetNames, startingPreset } from "./date-range-entry.js";
import {
  keepable,
  readValueAddress,
  readValueStore,
  valueStorage,
  valueStorageKey,
  writeValueAddress,
  writeValueStore,
  type KeptRanges,
  type KeptState,
} from "./form-state.js";
import { useHost, useHostStore, type HostStore } from "./host.js";
import { readParameters, type FormParameters } from "./form-parameters.js";
import { parsedReadiness } from "./parsed-text.js";
import { passwordSchema, withoutPasswords } from "./password-values.js";
import { currentPreferences } from "./range-preferences.js";
import {
  enteredRecord,
  enteredValues,
  fieldFindings,
  heldControls,
  heldSchema,
  hiddenFindings,
  keptRecord as keptOf,
  nestedHiddenFindings,
  parsedEntriesOf,
  placeKey,
  placeKeys,
  rangeEntry,
  requiredEnds,
  shownEntering,
  shownFields,
  type EnteredValues,
  type Field,
  type Group,
  recordNow,
  valuesNow,
} from "./record-fields.js";
import { RendererContext, RootsContext } from "./renderer-context.js";
import { extendRoots } from "./scope.js";
import { validate, type JsonSchema } from "./validation.js";
import { useSay, useText } from "./texts.js";
import type { ChangeKind } from "./typing-pause.js";

/** What a form or an action is told of what it enters. */
export interface EntrySpec {
  schema: JsonSchema;
  fields: Field[];
  groups: Group[];
  state: KeptState;
  /** The query parameters of the page's address holding its values, where a form keeps them there. */
  parameters?: FormParameters | null;
}

/** The names of each date range's presets, by property. */
const rangesOf = (fields: Field[]): KeptRanges =>
  Object.fromEntries(fields.flatMap((field) => (field.type === "dateRange" ? [[field.property, presetNames(rangeEntry(field))]] : [])));

/** A viewer's own default for a range's presets, where they keep one beyond the control. */
const viewerDefault = (host: HostStore, prefix: string, field: Field): string | null =>
  field.presets?.state && !field.shared ? (currentPreferences(host, prefix, field.presets, "").default ?? null) : null;

/** A new record: the model's defaults, and the preset each date range starts
 *  at — its own default, else the viewer's, else its presets' — resolved when
 *  the record is entered. */
function newRecord(schema: JsonSchema, fields: Field[], defaultOf: (field: Field) => string | null): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const field of fields) {
    const declared = (schema.properties as Record<string, JsonSchema> | undefined)?.[field.property];
    if (field.type === "object") {
      // An object field starts from its model's defaults, over its property's own.
      const own = declared?.default !== null && typeof declared?.default === "object" && !Array.isArray(declared.default) ? declared.default : {};
      const nested = { ...newRecord(field.model!, field.fields!, defaultOf), ...own };
      if (Object.keys(nested).length > 0) record[field.property] = nested;
    } else if (declared?.default !== undefined) record[field.property] = declared.default;
    else if (field.type === "dateRange") {
      const start = startingPreset(rangeEntry(field), defaultOf(field), {
        ...pageMoment(field.timeZone),
        maximumLength: field.maximumLength,
        requires: requiredEnds(declared ?? {}),
      });
      if (start !== null) record[field.property] = start;
    }
  }
  return record;
}

/**
 * The record a form starts from: the one it edits, else what the address
 * keeps, else what the store keeps, else a new record. `stale` says that what
 * was kept held a value the form no longer reads back, and is rewritten.
 */
function startRecord(
  entry: EntrySpec,
  initial: Record<string, unknown> | undefined,
  search: string,
  storedAt: string | undefined,
  fresh: boolean,
  defaultOf: (field: Field) => string | null,
): { record: Record<string, unknown>; stale: boolean } {
  if (initial) return { record: fresh ? { ...newRecord(entry.schema, entry.fields, defaultOf), ...initial } : initial, stale: false };
  const storage = valueStorage(entry.state);
  const ranges = rangesOf(entry.fields);
  const held = heldSchema(entry.schema, entry.fields);
  const kept =
    readValueAddress(search, held, entry.state, ranges) ??
    (storage && storedAt ? readValueStore(storage, storedAt, held, entry.state, ranges) : undefined);
  const record = newRecord(entry.schema, entry.fields, defaultOf);
  // An entry holding a password is rewritten without it.
  const clean = kept && (withoutPasswords(passwordSchema(held, entry.fields), kept.values) as Record<string, unknown>);
  for (const field of entry.fields) if (clean && Object.hasOwn(clean, field.property)) record[field.property] = clean[field.property];
  return { record, stale: kept?.dropped === true || JSON.stringify(clean) !== JSON.stringify(kept?.values) };
}

/** Each kept property's value as compared between entries: its JSON, `""` for none. */
const keptText = (value: unknown): string => JSON.stringify(value) ?? "";

/** Whether a change's path names a union field, in any variant that has one there. */
function namesUnion(fields: readonly Field[], [property, ...rest]: readonly string[]): boolean {
  return fields.some((field) => {
    if (field.property !== property) return false;
    if (rest.length === 0) return field.type === "union";
    const nested = field.type === "union" ? field.variants!.flatMap((variant) => variant.fields) : (field.fields ?? []);
    return namesUnion(nested, field.type === "repeater" ? rest.slice(1) : rest);
  });
}

/**
 * What a form or an action holds while values are entered: the values, the
 * fields drawn now, the record they make, and what is wrong with it — a field's
 * own finding once it has been touched, a server's detail until the field
 * changes again. Every change is kept where the state record says, and the
 * entries sharing its key and a place to keep it — the address, or one store —
 * hold each kept property as one value: a change one makes is followed by
 * every other mounted, except one editing a record, which starts from that record.
 * Entered `overOf` a stored record, a field left alone holds that record's value.
 */
export function useRecordEntry(entry: EntrySpec, initial?: Record<string, unknown>, fresh = false, held?: EnteredValues, overOf?: (started: EnteredValues) => Over) {
  const host = useHost();
  const store = useHostStore();
  const { prefix } = useContext(RendererContext);
  const roots = useContext(RootsContext);
  const say = useSay();
  const text = useText();
  const { schema, fields, groups, state } = entry;
  const storedAt = state.key === undefined ? undefined : valueStorageKey(prefix, state.key);
  const defaultOf = (field: Field) => viewerDefault(store, prefix, field);
  const { parameters } = entry;
  /** The record it starts from with neither the address nor the store: the one it edits, else a new record. */
  const startingFrom = (record = initial): Record<string, unknown> => (record && !fresh ? record : { ...newRecord(schema, fields, defaultOf), ...record });
  const starting = () => startingFrom();
  /** A record with each property the address holds in the form's parameters read from it. */
  const addressed = (record: Record<string, unknown>) => (parameters ? readParameters({ schema, fields, parameters }, store.snapshot().location.search, record).record : record);
  const started = useMemo(() => {
    if (held) {
      const inAddress = parameters ? fields.filter((field) => Object.hasOwn(parameters, field.property)) : [];
      return { stored: held, values: inAddress.length > 0 ? { ...held, ...enteredValues(schema, inAddress, addressed(starting())) } : held, stale: false };
    }
    const start = startRecord(entry, initial, host.location.search, storedAt, fresh, defaultOf);
    const stored = enteredValues(schema, fields, start.record);
    // What the address says is a change of the record it starts from.
    return { stored, values: parameters ? enteredValues(schema, fields, addressed(start.record)) : stored, stale: start.stale };
  }, []);
  const [values, setValues] = useState<EnteredValues>(started.values);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [served, setServed] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();

  const over = overOf?.(started.stored);
  const shown = shownFields(schema, fields, values, roots, groups, over);
  // Which fields are drawn is this place's: each field's and group's `visible`, over `values`.
  const visibleReads = useMemo(() => clockBindings([fields.map((field) => field.visible), groups.map((group) => group.visible)]), [fields, groups]);
  useClockSite(visibleReads.length > 0, () => shownFields(schema, fields, values, roots, groups, over).map((field) => field.property).join("\u0000"));
  const record = enteredRecord(schema, shown, values, {}, roots, over);
  const live = fieldFindings(schema, shown, record, values, say, roots, over);
  const errors: Record<string, string> = {};
  for (const place of placeKeys(shown, [], values)) {
    const message = served[place] ?? (touched.has(place) ? live[place] : undefined);
    if (message !== undefined) errors[place] = message;
  }

  // Kept as it changes, the address replaced and never pushed.
  const refused = useRef(false);
  const first = useRef(true);
  const self = useRef({}).current;
  // What this entry knows each kept property to hold: what it wrote, or followed.
  const known = useRef<Record<string, string>>({});
  const keptRecord = withoutPasswords(passwordSchema(heldSchema(schema, fields), fields), keptOf(schema, fields, values, roots)) as Record<string, unknown>;
  const keptKey = JSON.stringify(state.fields.map((property) => keptRecord[property]));
  useEffect(() => {
    if (first.current) {
      first.current = false;
      for (const property of state.fields) known.current[property] = keptText(keptRecord[property]);
      // What was kept wrongly — a range naming a preset no longer offered — is rewritten at once.
      if (!started.stale) return;
    }
    if (state.key === undefined) return;
    if (state.address) {
      const location = store.snapshot().location;
      const search = writeValueAddress(location.search, state, keptRecord);
      if (search.slice(1) !== new URLSearchParams(location.search).toString()) host.navigate(location.path + search + location.hash, { replace: true });
    }
    const storage = valueStorage(state);
    if (storage && storedAt && !refused.current) refused.current = !writeValueStore(storage, storedAt, state, keptRecord);
    // What this entry changed, told to the others: what it followed is not told again.
    const changed: Record<string, unknown> = {};
    for (const property of state.fields) {
      const text = keptText(keptRecord[property]);
      if (known.current[property] === text) continue;
      known.current[property] = text;
      changed[property] = keptRecord[property];
    }
    if (Object.keys(changed).length > 0) store.kept({ from: self, key: state.key, values: changed, address: state.address, store: state.store.type });
  }, [keptKey]);

  // Follow what another entry of the key changes, where the two keep it in one place.
  useEffect(() => {
    if (state.key === undefined || initial) return;
    return store.onKept((change) => {
      if (change.from === self || change.key !== state.key) return;
      // One address is one store's: a page opened over another keeps its own.
      const shared = (state.address && change.address && change.at === store) || (state.store.type !== "memory" && state.store.type === change.store);
      if (!shared) return;
      const ranges = rangesOf(fields);
      const held = heldSchema(schema, fields);
      const followed = fields.filter((field) => {
        if (!state.fields.includes(field.property) || !Object.hasOwn(change.values, field.property)) return false;
        const value = change.values[field.property];
        return value === undefined || keepable(held, ranges, field.property, value);
      });
      if (followed.length === 0) return;
      for (const field of followed) known.current[field.property] = keptText(change.values[field.property]);
      setValues((held) => ({ ...held, ...enteredValues(schema, followed, change.values) }));
    });
  }, [state.key]);

  /** Nothing is touched, and a server's word on it is gone; the values stay. */
  const clearFindings = () => {
    setTouched(new Set());
    setServed({});
    setFormError(undefined);
  };

  return {
    schema,
    groups,
    values,
    shown,
    record,
    over,
    /** What the controls hold by themselves, every field's, a hidden one included. */
    controls: heldControls(schema, fields, values, roots),
    /** What the fields drawn now enter. */
    entering: (): Entering => shownEntering(schema, shown, values, roots, over),
    errors,
    /** What is wrong with the record now, by place, touched or not. */
    findings: live,
    starting,
    formError,
    roots: extendRoots(roots, { values: record }, { values: schema }),
    /** The record as it is sent at this moment: a period held by a preset's name is resolved again. */
    recordNow: (): Record<string, unknown> => recordNow(schema, shown, values, roots, over) ?? record,
    /** Change one field's value — `within` names the nested field an object field changed at; `how` is the field's own, read by the form, not here —: it is touched, and a server's word on it is gone. Choosing a union's variant also forgets what was touched or said beneath the union, whose places the other variant's fields take. */
    change(property: string, next: unknown, how?: ChangeKind, within: string[] = []) {
      const path = [property, ...within];
      const places = [placeKey(path), placeKey([property])];
      const chosen = namesUnion(fields, path) ? `${placeKey(path)}/` : undefined;
      const beneath = (place: string) => chosen !== undefined && place.startsWith(chosen);
      setValues((held) => ({ ...held, [property]: next }));
      setTouched((held) => (places.every((place) => held.has(place)) && ![...held].some(beneath) ? held : new Set([...[...held].filter((place) => !beneath(place)), ...places])));
      setServed((held) => {
        const gone = Object.keys(held).filter((place) => places.includes(place) || beneath(place));
        if (gone.length === 0) return held;
        const rest = { ...held };
        for (const place of gone) delete rest[place];
        return rest;
      });
    },
    /** Hold the record to the model before it is sent: every field counts as
     *  touched, and a hidden required property blocks it under the form.
     *  `controls` is what the controls hold as they are sent now. */
    check(held: Record<string, unknown> = {}): { ok: true; record: Record<string, unknown>; controls: Record<string, unknown> } | { ok: false } {
      setTouched(new Set(placeKeys(fields, [], values)));
      const hidden = fields.filter((field) => !shown.includes(field));
      const now = valuesNow(schema, shown, values);
      const sent = enteredRecord(schema, shown, now, held, roots, over);
      const invalid = fieldFindings(schema, shown, sent, now, say, roots, over);
      const unshown = [...hiddenFindings(schema, hidden, sent, say, (label) => text(label)), ...nestedHiddenFindings(shown, sent, values, say, (label) => text(label), roots, over)];
      if (Object.keys(invalid).length > 0 || unshown.length > 0) {
        setFormError(unshown.length > 0 ? unshown.join(" ") : undefined);
        return { ok: false };
      }
      setFormError(undefined);
      setServed({});
      return { ok: true, record: sent, controls: heldControls(schema, fields, now, roots) };
    },
    /** A refusal: the issues naming a field land on it, the rest under the form. */
    refuse(byField: Record<string, string>, other: string[]) {
      // An issue naming a row or a nested field no longer drawn is said on the nearest place that is.
      const drawn = new Set(placeKeys(shown, [], values));
      const placed: Record<string, string> = {};
      for (const [place, message] of Object.entries(byField)) {
        const segments = place.split("/");
        while (segments.length > 1 && !drawn.has(segments.join("/"))) segments.pop();
        placed[segments.join("/")] ??= message;
      }
      setServed(placed);
      setFormError(other.length > 0 ? other.join(" ") : undefined);
    },
    /** The values the form starts again from: the record given, else the one it
     *  edits, else a new record, under what the address holds of its parameters. */
    restarted(record?: Record<string, unknown>): EnteredValues {
      return enteredValues(schema, fields, addressed(startingFrom(record)));
    },
    /** What the fields show of a record as it is stored, the address left out: what it says is a change of the record. */
    asStored(record?: Record<string, unknown>): EnteredValues {
      return enteredValues(schema, fields, startingFrom(record));
    },
    /** Take these values from the page's address: what it says is not the viewer's entry, so nothing counts as touched. */
    follow(next: EnteredValues) {
      const places = Object.keys(next).map((property) => placeKey([property]));
      const elsewhere = (place: string) => !places.some((each) => place === each || place.startsWith(`${each}/`));
      setValues((held) => ({ ...held, ...next }));
      setTouched((held) => new Set([...held].filter(elsewhere)));
      setServed((held) => Object.fromEntries(Object.entries(held).filter(([place]) => elsewhere(place))));
    },
    /** Hold the values another placement of the form holds, as entered there. */
    adopt(next: EnteredValues) {
      setValues(next);
    },
    /** Whether a place — a field's `placeKey`, a nested one included — has been changed, or a submission held every field to the model. An object field counts once any field nested in it has. */
    touched: (place: string) => touched.has(place) || [...touched].some((each) => each.startsWith(`${place}/`)),
    /** Start again from these values, nothing touched. */
    reset(next: EnteredValues) {
      setValues(next);
      clearFindings();
    },
    clearFindings,
  };
}

/**
 * A submission that waits for the typed text of every shown parsed-text field
 * to be read: `proceed` runs at once when none waits, else once each answers,
 * over the values of that render. A refused text is a finding of its field,
 * so the check `proceed` makes blocks it.
 */
export function useParsedSubmit(shown: Field[], values: EnteredValues, proceed: () => void): () => void {
  const [waiting, setWaiting] = useState(false);
  const latest = useRef(proceed);
  latest.current = proceed;
  const readiness = parsedReadiness(parsedEntriesOf(shown, values));
  useEffect(() => {
    if (!waiting || readiness === "waiting") return;
    setWaiting(false);
    latest.current();
  });
  return () => (readiness === "waiting" ? setWaiting(true) : proceed());
}
