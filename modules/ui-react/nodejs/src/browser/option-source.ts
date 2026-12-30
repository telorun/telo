import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { changeKey, resolveRequest, type AddressWire } from "./address-wire.js";
import { resolveBasePath, unresolvedFailure, type BasePath } from "./base-path.js";
import { boundFilters, fetchPage, filterFailure, filterParam, send, type Operator, type Param } from "./collection.js";
import { clockBindings, outcomeKey, useClockSite } from "./clock-site.js";
import { evaluate, readPath, type Binding, type PathBinding } from "./delegated.js";
import { extendRoots, type Roots } from "./scope.js";
import type { Say } from "./texts.js";
import { resolveDestination, type DestinationWire, type ResolvedDestination } from "./destination.js";
import { useHost, type Host } from "./host.js";
import { queryRoot } from "./query-root.js";
import { RendererContext, underMount } from "./renderer-context.js";
import { findingText, useSay } from "./texts.js";
import { errorSpec, UiError, type ErrorSpec, type OwnText } from "./ui-error.js";
import { validate, type JsonSchema } from "./validation.js";

/** What every source says of the options it offers. */
interface OfferedOptions {
  schema: JsonSchema;
  value: PathBinding;
  label: Binding;
  hint?: Binding;
  to?: DestinationWire;
  pageSize: number;
}

/** The records of a collection. */
export interface CollectionOptionsSpec extends OfferedOptions {
  type: "collection";
  basePath: BasePath;
  filters: Record<string, Binding>;
  /** Absent: nothing is searched. */
  search?: { type: "filter"; property: string; operator: Operator } | { type: "text" };
}

/** What a route answers as `{ choices, next }`, searched and paged by it. */
export interface EndpointOptionsSpec extends OfferedOptions {
  type: "endpoint";
  /** The page's query parameters `url` reads as `query`. */
  query: Record<string, JsonSchema>;
  url: AddressWire;
}

/** Where a field's options come from, as the page document says. */
export type OptionSourceSpec = CollectionOptionsSpec | EndpointOptionsSpec;

/** Whether typed text narrows what a source offers. */
export const searchable = (spec: OptionSourceSpec): boolean => spec.type === "endpoint" || spec.search !== undefined;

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
  const options = useMemo(() => computed ?? derive(), reads ? [key, null, null, null] : [spec, rows, say, roots]);
  useClockSite(reads || reading.length > 0, () => `${outcomeKey(reading, roots)}\u0000${reads ? derive().map(optionText).join("\u0000") : ""}`);
  return options;
}

/** The filter a chosen value is looked up by: `value`'s one property under `in`. */
const valueProperty = (spec: OptionSourceSpec): string | undefined =>
  "root" in spec.value && spec.value.path.length === 1 ? spec.value.path[0] : undefined;

/** How many answers in a row with no option and a further page are read on without being asked. */
const READ_ON = 5;

interface Page {
  rows: OptionRow[];
  next: string | null;
}

/** What a source reads over the roots in scope. */
interface SourceReads {
  /** What it asks, as one text; undefined while it can read nothing. */
  key?: string;
  failure?: ErrorSpec;
  /** The path a write under reads it again. */
  changePath?: string;
  page(cursor?: string): Promise<Page>;
  /** The records holding these values of `property`; absent where a source looks none up. */
  lookup?(property: string, values: readonly unknown[]): Promise<Page>;
}

/** The records of a collection read as options: by its filters, and what was searched for. */
function collectionReads(spec: CollectionOptionsSpec, roots: Roots, search: string, host: Host, prefix: string): SourceReads {
  const base = resolveBasePath(spec.basePath, roots, "option source basePath");
  const at = base.ok ? underMount(prefix, base.address) : "";
  const bound = base.ok ? boundFilters(spec.filters, roots) : ({ kind: "nothing" } as const);
  const searched: Param[] =
    search === "" || !spec.search ? [] : [spec.search.type === "filter" ? filterParam(spec.search.property, spec.search.operator, search) : ["search", search]];
  const filters = bound.kind === "params" ? [...bound.params, ...searched] : undefined;
  return {
    ...(filters ? { key: JSON.stringify([at, ...filters]) } : {}),
    failure: unresolvedFailure(base) ?? (bound.kind === "failure" ? filterFailure(bound) : undefined),
    ...(base.ok ? { changePath: base.address } : {}),
    page: (cursor) => fetchPage(host, at, { limit: spec.pageSize, cursor, filters: filters ?? [] }),
    lookup: (property, values) => fetchPage(host, at, { limit: spec.pageSize, filters: [...(filters ?? []), ...values.map((value) => filterParam(property, "in", String(value)))] }),
  };
}

const endpointAnswer = (schema: JsonSchema): JsonSchema => ({
  type: "object",
  required: ["choices", "next"],
  properties: { choices: { type: "array", items: schema }, next: { type: ["string", "null"] } },
});

/** What a route answers read as options: its own address, then the search, the page's size and where it starts. */
function endpointReads(spec: EndpointOptionsSpec, roots: Roots, search: string, host: Host, prefix: string, say: Say): SourceReads {
  const scope = extendRoots(roots, { query: queryRoot(spec.query, host.location.search) }, { query: { type: "object", properties: spec.query } });
  const url = resolveRequest(spec.url, scope, "option source url");
  if (!url.ok) return { failure: unresolvedFailure(url), page: () => Promise.reject(url.error) };
  return {
    key: JSON.stringify([url.address, search]),
    changePath: changeKey(url.address),
    page: async (cursor) => {
      const sent = new URLSearchParams([...(search === "" ? [] : [["search", search]]), ["limit", String(spec.pageSize)], ...(cursor === undefined ? [] : [["cursor", cursor]])]);
      const response = await send(host, underMount(prefix, `${url.address}${url.address.includes("?") ? "&" : "?"}${sent}`), { headers: { accept: "application/json" } });
      const invalid = (key: string, values?: OwnText["values"]) => new UiError("ERR_UI_RESPONSE_INVALID", say(key, values), { key, ...(values ? { values } : {}) });
      const answer = (await response.json().catch(() => {
        throw invalid("answerNotJson");
      })) as { choices: OptionRow[]; next: string | null };
      const findings = validate(endpointAnswer(spec.schema), answer, [], { formats: false });
      if (findings.length > 0) throw invalid("answerNotModel", { detail: findingText(findings[0], say) });
      return { rows: answer.choices, next: answer.next };
    },
  };
}

function useSourceReads(spec: OptionSourceSpec, roots: Roots, search = ""): SourceReads {
  const host = useHost();
  const say = useSay();
  const { prefix } = useContext(RendererContext);
  return spec.type === "endpoint" ? endpointReads(spec, roots, search, host, prefix, say) : collectionReads(spec, roots, search, host, prefix);
}

/** How often what a source reads was written under since it was drawn: each write reads it again, as it does a listing. */
function useChanges(path: string | undefined): number {
  const host = useHost();
  const [changes, setChanges] = useState(0);
  useEffect(() => (path === undefined ? undefined : host.onChanged(path, () => setChanges((count) => count + 1))), [path]);
  return changes;
}

export interface OptionPages {
  options: ChoiceOption[];
  loading: boolean;
  failure?: ErrorSpec;
  /** Whether a further page exists. */
  more: boolean;
  /** Whether the pages read on by themselves ended with no option and a further page: it is read when asked for. */
  paused: boolean;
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
  // What the source requests is the caller's place: an address or filter reading `clock` is requested again only when it changes.
  const requests = useMemo(() => clockBindings(spec.type === "endpoint" ? [spec.url] : [spec.basePath, spec.filters]), [spec]);
  const source = useSourceReads(spec, roots, search);
  const changes = useChanges(source.changePath);
  const key = source.key === undefined ? undefined : JSON.stringify([source.key, changes]);
  const [state, setState] = useState<{ key?: string; rows: OptionRow[]; cursor: string | null; loading: boolean; paused?: boolean; failure?: ErrorSpec }>({
    rows: [],
    cursor: null,
    loading: false,
  });
  const latest = useRef(0);
  const inFlight = useRef(false);

  /** One page, and the ones after it while a route answers none with a further page. */
  const readOn = async (cursor: string | undefined): Promise<Page> => {
    for (let follows = 0, at = cursor; ; follows++) {
      const page = await source.page(at);
      const rows = page.rows.filter((row) => optionValue(spec, row, roots) !== undefined);
      if (spec.type !== "endpoint" || rows.length > 0 || page.next === null || follows === READ_ON) return { rows, next: page.next };
      at = page.next;
    }
  };
  const read = (cursor: string | undefined, append: boolean) => {
    if (key === undefined) return;
    const request = ++latest.current;
    inFlight.current = true;
    setState((held) => ({ ...held, key, loading: true }));
    readOn(cursor).then(
      (page) => {
        if (request !== latest.current) return;
        inFlight.current = false;
        const paused = spec.type === "endpoint" && page.rows.length === 0 && page.next !== null;
        setState((held) => ({ key, rows: append ? [...held.rows, ...page.rows] : page.rows, cursor: page.next, loading: false, paused }));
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
  const options = useOptionsOf(spec, current ? state.rows : NO_ROWS, roots, requests);
  return {
    options,
    loading: current && state.loading,
    ...(source.failure ? { failure: source.failure } : current && state.failure ? { failure: state.failure } : {}),
    more: current && state.cursor !== null,
    paused: current && state.paused === true,
    next: () => {
      if (!current || inFlight.current || state.cursor === null) return;
      read(state.cursor, true);
    },
    reading: key !== undefined,
  };
}

/**
 * The options of the chosen values, labelled: those the read pages hold, and
 * the rest looked up by `value` under `in` — in batches of a collection's page
 * size, under its current filters; a route is asked for none, so its chosen values stay. A chosen value no lookup returns is dropped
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
  const say = useSay();
  const source = useSourceReads(spec, roots);
  // A write under the source's path looks every chosen value up again, though the picker is closed.
  const changes = useChanges(source.changePath);
  const filtersKey = source.key === undefined ? undefined : JSON.stringify([source.key, changes]);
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
    const { lookup } = source;
    if (!lookup) return;
    if (filtersKey === undefined) {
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
    Promise.all(batches.map((batch) => lookup(property, batch))).then(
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

  // A route is asked for no label: the one its pages gave is kept while the field stands, else the label is read over the value alone.
  const seen = useRef(new Map<string, ChoiceOption>());
  if (spec.type === "endpoint") for (const option of labelled.values()) seen.current.set(optionKey(option.value), option);
  return chosen.map((value) => labelled.get(optionKey(value)) ?? seen.current.get(optionKey(value)) ?? { value, label: labelOver(spec, value, roots) });
}

/** The label of a value no record was read for: over a record holding the value alone where a route offers it, else its text. */
export function labelOver(spec: OptionSourceSpec, value: unknown, roots: Roots): string {
  if (spec.type !== "endpoint" || !("root" in spec.value) || spec.value.path.length === 0) return String(value);
  const row = [...spec.value.path].reverse().reduce<unknown>((held, name) => ({ [name]: held }), value);
  const outcome = evaluate(spec.label, extendRoots(roots, { row }, { row: spec.schema }));
  return outcome.kind === "value" ? String(outcome.value) : String(value);
}
