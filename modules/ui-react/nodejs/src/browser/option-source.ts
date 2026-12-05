import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { resolveBasePath, unresolvedFailure, type BasePath } from "./base-path.js";
import { boundFilters, fetchPage, filterFailure, filterParam, type Operator, type Param } from "./collection.js";
import { clockBindings, outcomeKey, useClockSite } from "./clock-site.js";
import { evaluate, readPath, type Binding, type PathBinding } from "./delegated.js";
import { extendRoots, type Roots } from "./scope.js";
import type { Say } from "./texts.js";
import { resolveDestination, type DestinationWire, type ResolvedDestination } from "./destination.js";
import { useHost } from "./host.js";
import { RendererContext, underMount } from "./renderer-context.js";
import { useSay } from "./texts.js";
import { errorSpec, type ErrorSpec } from "./ui-error.js";
import type { JsonSchema } from "./validation.js";

/** Where a field's options come from, as the page document says. */
export interface OptionSourceSpec {
  type: "collection";
  schema: JsonSchema;
  value: PathBinding;
  label: Binding;
  hint?: Binding;
  to?: DestinationWire;
  basePath: BasePath;
  filters: Record<string, Binding>;
  pageSize: number;
  /** Absent: nothing is searched. */
  search?: { type: "filter"; property: string; operator: Operator } | { type: "text" };
}

/** One option: the value choosing it yields, and how it is shown. */
export interface ChoiceOption {
  value: unknown;
  label: string;
  hint?: string;
  /** Where the option leads, over its record. */
  to?: ResolvedDestination;
}

/** A value as the key options and chosen values are matched by. */
export const optionKey = (value: unknown): string => JSON.stringify(value);

/** A label or hint over a record: its text, none where it holds nothing, and the text `valueUnavailable` where it fails. */
const text = (binding: Binding | undefined, roots: Roots, say: Say): string | undefined => {
  if (!binding) return undefined;
  const outcome = evaluate(binding, roots);
  if (outcome.kind === "failure") return say("valueUnavailable");
  return outcome.kind === "value" ? String(outcome.value) : undefined;
};

/** The option a record offers, read over the roots the source is used under with `row` laid over them. */
export function optionOf(spec: OptionSourceSpec, row: Record<string, unknown>, say: Say, roots: Roots): ChoiceOption | undefined {
  const scope = extendRoots(roots, { row }, { row: spec.schema });
  const value = readPath(spec.value, scope);
  if (value === undefined) return undefined;
  const hint = text(spec.hint, scope, say);
  const to = resolveDestination(spec.to, scope, "option source to");
  return { value, label: text(spec.label, scope, say) ?? String(value), ...(hint ? { hint } : {}), ...(to ? { to } : {}) };
}

/** A record of a source's collection, as its answer holds it. */
export type OptionRow = Record<string, unknown>;

const NO_ROWS: readonly OptionRow[] = [];

/** What an option comes to, as one text: two draws with equal text have drawn the same. */
const optionText = (option: ChoiceOption): string => JSON.stringify([option.value, option.label, option.hint ?? null, option.to?.address ?? null]);

/** The value a record offers, which no clock decides. */
export function optionValue(spec: OptionSourceSpec, row: OptionRow, roots: Roots): unknown {
  return readPath(spec.value, extendRoots(roots, { row }, { row: spec.schema }));
}

/**
 * The options the records kept offer, derived where they are drawn: a label, a hint or a
 * destination reading `clock` is a place, which registers once — beside the `reading`
 * bindings the caller also draws — and draws the options again on the tick their outcomes change.
 */
export function useOptionsOf(spec: OptionSourceSpec | undefined, rows: readonly OptionRow[], roots: Roots, reading: readonly Binding[] = []): ChoiceOption[] {
  const say = useSay();
  const own = useMemo(() => (spec ? clockBindings([spec.label, spec.hint, spec.to]) : []), [spec]);
  const reads = own.length > 0;
  const derive = () => (spec ? rows.flatMap((row) => optionOf(spec, row, say, roots) ?? []) : []);
  const computed = reads ? derive() : undefined;
  const key = computed?.map(optionText).join("\u0000");
  const options = useMemo(() => computed ?? derive(), reads ? [key] : [spec, rows, say, roots]);
  useClockSite(reads || reading.length > 0, () => `${outcomeKey(reading, roots)}\u0000${reads ? derive().map(optionText).join("\u0000") : ""}`);
  return options;
}

/** The filter a chosen value is looked up by: `value`'s one property under `in`. */
const valueProperty = (spec: OptionSourceSpec): string | undefined =>
  "root" in spec.value && spec.value.path.length === 1 ? spec.value.path[0] : undefined;

export interface OptionPages {
  options: ChoiceOption[];
  loading: boolean;
  failure?: ErrorSpec;
  /** Whether a further page exists. */
  more: boolean;
  /** Read the next page; nothing while one is in flight. */
  next(): void;
  /** Whether the source can read anything now: every filter it reads holds a value. */
  reading: boolean;
}

/**
 * The options a source offers over the roots in scope, read page by page.
 * Nothing is read, and nothing offered, while a filter the source reads holds
 * nothing, or while its path does not resolve — that is its failure; a change
 * of filters, search or path starts again from the first page, and an answer
 * to an older one is discarded.
 */
export function useOptionPages(spec: OptionSourceSpec, roots: Roots, search = "", active = true): OptionPages {
  const host = useHost();
  const say = useSay();
  const prefix = useContext(RendererContext).prefix;
  // What the source requests is the caller's place: an address or filter reading `clock` is requested again only when it changes.
  const requests = useMemo(() => clockBindings([spec.basePath, spec.filters]), [spec.basePath, spec.filters]);
  const base = resolveBasePath(spec.basePath, roots, "option source basePath");
  const collectionAt = base.ok ? underMount(prefix, base.address) : "";
  const bound = base.ok ? boundFilters(spec.filters, roots) : ({ kind: "nothing" } as const);
  const filters = bound.kind === "params" ? bound.params : undefined;
  const filterError = bound.kind === "failure" ? filterFailure(bound) : undefined;
  const searched: Param[] =
    search === "" || !spec.search ? [] : [spec.search.type === "filter" ? filterParam(spec.search.property, spec.search.operator, search) : ["search", search]];
  // A write under the source's path reads it again, as it does a listing.
  const [changes, setChanges] = useState(0);
  const changePath = base.ok ? base.address : undefined;
  useEffect(() => (changePath === undefined ? undefined : host.onChanged(changePath, () => setChanges((count) => count + 1))), [changePath]);
  const key = filters === undefined ? undefined : JSON.stringify([collectionAt, ...filters, ...searched, changes]);
  const [state, setState] = useState<{ key?: string; rows: OptionRow[]; cursor: string | null; loading: boolean; failure?: ErrorSpec }>({
    rows: [],
    cursor: null,
    loading: false,
  });
  const latest = useRef(0);
  const inFlight = useRef(false);

  const read = (cursor: string | undefined, append: boolean) => {
    if (filters === undefined) return;
    const request = ++latest.current;
    inFlight.current = true;
    setState((held) => ({ ...held, key, loading: true }));
    fetchPage(host, collectionAt, { limit: spec.pageSize, cursor, filters: [...filters, ...searched] }).then(
      (page) => {
        if (request !== latest.current) return;
        inFlight.current = false;
        const rows = page.rows.filter((row) => optionValue(spec, row, roots) !== undefined);
        setState((held) => ({ key, rows: append ? [...held.rows, ...rows] : rows, cursor: page.next, loading: false }));
      },
      (error) => {
        if (request !== latest.current) return;
        inFlight.current = false;
        setState((held) => ({ ...held, key, loading: false, failure: errorSpec(error, "ERR_UI_REQUEST_FAILED") }));
      },
    );
  };

  useEffect(() => {
    if (!active) return;
    if (key === undefined) {
      latest.current++;
      inFlight.current = false;
      setState({ rows: [], cursor: null, loading: false });
      return;
    }
    if (state.key === key && (state.loading || state.rows.length > 0 || state.cursor !== null)) return;
    read(undefined, false);
  }, [key, active]);

  const current = state.key === key && key !== undefined;
  const unresolved = unresolvedFailure(base) ?? filterError;
  const options = useOptionsOf(spec, current ? state.rows : NO_ROWS, roots, requests);
  return {
    options,
    loading: current && state.loading,
    ...(unresolved ? { failure: unresolved } : current && state.failure ? { failure: state.failure } : {}),
    more: current && state.cursor !== null,
    next: () => {
      if (!current || inFlight.current || state.cursor === null) return;
      read(state.cursor, true);
    },
    reading: key !== undefined,
  };
}

/**
 * The options of the chosen values, labelled: those the read pages hold, and
 * the rest looked up by `value` under `in` — in batches of the source's page
 * size, under its current filters. A chosen value no lookup returns is dropped
 * through `onDropped`; so is every value while the source can read nothing.
 * Labels are never kept beyond what the source answers.
 */
export function useChosenOptions(
  spec: OptionSourceSpec,
  roots: Roots,
  chosen: unknown[],
  offered: ChoiceOption[],
  onDropped: (kept: unknown[]) => void,
): ChoiceOption[] {
  const host = useHost();
  const prefix = useContext(RendererContext).prefix;
  const say = useSay();
  const base = resolveBasePath(spec.basePath, roots, "option source basePath");
  const collectionAt = base.ok ? underMount(prefix, base.address) : "";
  const bound = base.ok ? boundFilters(spec.filters, roots) : ({ kind: "nothing" } as const);
  const filters = bound.kind === "params" ? bound.params : undefined;
  // A write under the source's path looks every chosen value up again, though the picker is closed.
  const [changes, setChanges] = useState(0);
  const changePath = base.ok ? base.address : undefined;
  useEffect(() => (changePath === undefined ? undefined : host.onChanged(changePath, () => setChanges((count) => count + 1))), [changePath]);
  const filtersKey = filters === undefined ? undefined : JSON.stringify([collectionAt, ...filters, changes]);
  const [known, setKnown] = useState<{ filters?: string; options: Map<string, OptionRow> }>({ options: new Map() });
  const latest = useRef(0);
  const dropped = useRef(onDropped);
  dropped.current = onDropped;
  const fresh = known.filters === filtersKey;
  const keptRows = useMemo(() => [...(fresh ? known.options : new Map<string, OptionRow>()).values()], [known, fresh]);
  const kept = useOptionsOf(spec, keptRows, roots);
  const labelled = useMemo(() => {
    const map = new Map<string, ChoiceOption>();
    for (const option of kept) map.set(optionKey(option.value), option);
    for (const option of offered) map.set(optionKey(option.value), option);
    return map;
  }, [kept, offered]);
  const missing = chosen.filter((value) => !labelled.has(optionKey(value)));
  const missingKey = JSON.stringify(missing);

  useEffect(() => {
    if (chosen.length === 0) return;
    if (filters === undefined) {
      dropped.current([]);
      return;
    }
    // A change of filters holds every chosen value to them again.
    const asked = fresh ? missing : chosen;
    const property = valueProperty(spec);
    if (asked.length === 0 || property === undefined) return;
    const request = ++latest.current;
    const batches: unknown[][] = [];
    for (let at = 0; at < asked.length; at += spec.pageSize) batches.push(asked.slice(at, at + spec.pageSize));
    Promise.all(
      batches.map((batch) =>
        fetchPage(host, collectionAt, {
          limit: spec.pageSize,
          filters: [...filters, ...batch.map((value) => filterParam(property, "in", String(value)))],
        }),
      ),
    ).then(
      (pages) => {
        if (request !== latest.current) return;
        const found = new Map(fresh ? known.options : []);
        for (const row of pages.flatMap((page) => page.rows)) {
          const value = optionValue(spec, row, roots);
          if (value !== undefined) found.set(optionKey(value), row);
        }
        setKnown({ filters: filtersKey, options: found });
        const kept = chosen.filter((value) => found.has(optionKey(value)) || (fresh && labelled.has(optionKey(value))));
        if (kept.length !== chosen.length) dropped.current(kept);
      },
      // A lookup that fails labels nothing and drops nothing: the values are
      // shown as they are until a lookup answers.
      () => undefined,
    );
  }, [filtersKey, missingKey]);

  return chosen.map((value) => labelled.get(optionKey(value)) ?? { value, label: String(value) });
}
