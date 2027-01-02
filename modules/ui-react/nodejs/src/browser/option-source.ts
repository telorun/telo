import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { changeKey, resolveRequest, type AddressWire } from "./address-wire.js";
import { AskedOnce } from "./asked-once.js";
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
import { useChangesInSight, useSight } from "./sight.js";
import { findingText, useSay } from "./texts.js";
import { errorSpec, standsBeside, UiError, withdraws, type ErrorSpec, type OwnText } from "./ui-error.js";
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
  /** The record offering it; none for a value shown by itself. */
  row?: OptionRow;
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
  return { value, label: text(spec.label, scope, say) ?? String(value), ...(hint ? { hint } : {}), ...(to ? { to } : {}), row };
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
  useChangesInSight(path === undefined ? undefined : (listener) => host.onChanged(path, listener), () => setChanges((count) => count + 1), [path]);
  return changes;
}

export interface OptionPages {
  options: ChoiceOption[];
  loading: boolean;
  failure?: ErrorSpec;
  /** A read failed saying the viewer may no longer see the options, and none answered since. */
  withdrawn: boolean;
  /** Whether a further page exists. */
  more: boolean;
  /** Whether the pages read on by themselves ended with no option and a further page: it is read when asked for. */
  paused: boolean;
  /** Read the next page; nothing while one is in flight. */
  next(): void;
  /** Whether the source can read anything now: every filter it reads holds a value. */
  reading: boolean;
  /** Whether what is asked now has been answered, one way or the other: a source that can read nothing has. */
  settled: boolean;
}

/** The pages read of a source, and what for. */
interface PagesState {
  /** The question asked last, and the trigger it was asked at. */
  question?: string;
  trigger?: string;
  /** The question `rows` answered: they are drawn until another is answered or fails. */
  answered?: string;
  rows: OptionRow[];
  cursor: string | null;
  loading: boolean;
  paused?: boolean;
  failure?: ErrorSpec;
  withdrawn?: boolean;
}

const NO_PAGES: PagesState = { rows: [], cursor: null, loading: false, paused: false };

/**
 * The options a source offers over the roots in scope, read page by page.
 * Nothing is read, and nothing offered, while a filter the source reads holds
 * nothing, or while its path does not resolve — that is its failure; a change
 * of filters, search or path starts again from the first page, and an answer
 * to an older one is discarded. A write under the path, and coming back into
 * sight, read the first page again; out of sight nothing is read. The options
 * drawn stay until the answer, and beside a failure of the same question,
 * unless it says the viewer may no longer see them.
 */
export function useOptionPages(spec: OptionSourceSpec, roots: Roots, search = "", active = true): OptionPages {
  // What the source requests is the caller's place: an address or filter reading `clock` is requested again only when it changes.
  const requests = useMemo(() => clockBindings(spec.type === "endpoint" ? [spec.url] : [spec.basePath, spec.filters]), [spec]);
  const source = useSourceReads(spec, roots, search);
  const changes = useChanges(source.changePath);
  const sight = useSight();
  const question = source.key;
  const trigger = JSON.stringify([question ?? null, changes, sight.returns]);
  const [state, setState] = useState<PagesState>(NO_PAGES);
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
    if (question === undefined) return;
    const request = ++latest.current;
    inFlight.current = true;
    setState((held) => ({ ...held, question, trigger, loading: true }));
    readOn(cursor).then(
      (page) => {
        if (request !== latest.current) return;
        inFlight.current = false;
        const paused = spec.type === "endpoint" && page.rows.length === 0 && page.next !== null;
        setState((held) => ({ question, trigger, answered: question, rows: append ? [...held.rows, ...page.rows] : page.rows, cursor: page.next, loading: false, paused }));
      },
      (error) => {
        if (request !== latest.current) return;
        inFlight.current = false;
        const failure = errorSpec(error, "ERR_UI_REQUEST_FAILED");
        setState((held) => ({
          ...held,
          ...(standsBeside(failure, held.answered === question) ? {} : NO_PAGES),
          loading: false,
          failure,
          withdrawn: held.withdrawn === true || withdraws(failure.status),
        }));
      },
    );
  };

  /** Whether this was in use when last looked at, so that coming near is not taken for being opened. */
  const wasActive = useRef(false);
  useEffect(() => {
    if (!active) wasActive.current = false;
    if (!active || !sight.inView) return;
    const opened = !wasActive.current;
    wasActive.current = true;
    if (question === undefined) {
      latest.current++;
      inFlight.current = false;
      setState(NO_PAGES);
      return;
    }
    // Opened again, a source that holds nothing is asked again.
    if (state.trigger === trigger && (!opened || state.loading || state.rows.length > 0 || state.cursor !== null)) return;
    read(undefined, false);
  }, [trigger, active, sight.inView]);

  // Options read before the last trigger are offered only by a list that reads them again.
  const current = question !== undefined && state.question === question && (active || state.trigger === trigger);
  const options = useOptionsOf(spec, current ? state.rows : NO_ROWS, roots, requests);
  return {
    options,
    loading: current && state.loading,
    ...(source.failure ? { failure: source.failure } : current && state.failure ? { failure: state.failure } : {}),
    withdrawn: state.withdrawn === true,
    more: current && state.cursor !== null,
    paused: current && state.paused === true,
    next: () => {
      if (!current || inFlight.current || state.cursor === null) return;
      read(state.cursor, true);
    },
    reading: question !== undefined,
    settled: question === undefined || (current && !state.loading),
  };
}

/** The records labelling the chosen values, by value, and the question they answer. */
interface Labelling {
  question?: string;
  rows: ReadonlyMap<string, OptionRow>;
}

const NO_LABELS: ReadonlyMap<string, OptionRow> = new Map();

/** What a field reading no pages of its own offers. */
export const NOTHING_OFFERED: Pick<OptionPages, "options" | "withdrawn"> = { options: [], withdrawn: false };

/**
 * The options of the chosen values, labelled: by the read pages, and the rest
 * looked up by `value` under `in` — in batches of a collection's page
 * size, under its current filters; a route is asked for none, so its chosen
 * values stay. A chosen value a lookup does not return is dropped through
 * `onDropped`; so is every value while the source can read nothing. A change of
 * filters, a write under the path and coming back into sight look every chosen
 * value up again; out of sight nothing is looked up. The labels drawn stay until
 * the answer, and through a failure of the same question, unless it says the
 * viewer may no longer see them; a lookup that failed is made again at the next
 * of those, and drops no value.
 */
export function useChosenOptions(
  spec: OptionSourceSpec,
  roots: Roots,
  chosen: unknown[],
  pages: Pick<OptionPages, "options" | "withdrawn">,
  onDropped: (kept: unknown[]) => void,
): ChoiceOption[] {
  const source = useSourceReads(spec, roots);
  // A write under the source's path looks every chosen value up again, though the picker is closed.
  const changes = useChanges(source.changePath);
  const sight = useSight();
  const looksUp = spec.type !== "endpoint";
  // A route is asked for no label: the one its pages gave is kept while the field stands.
  const question = looksUp ? source.key : "";
  const trigger = JSON.stringify([question ?? null, changes, sight.returns]);
  const [known, setKnown] = useState<Labelling>({ rows: NO_LABELS });
  const asked = useRef(new AskedOnce()).current;
  // The records of the pages already taken as labels, each once: what was withdrawn since is not taken again.
  const taken = useRef(new WeakSet<OptionRow>()).current;
  const keys = chosen.map(optionKey);
  const chosenKey = JSON.stringify(keys);
  const now = useRef({ chosen, question, onDropped });
  now.current = { chosen, question, onDropped };

  const rows = known.question === question ? known.rows : NO_LABELS;
  const offered = useMemo(() => new Map(pages.options.flatMap(({ value, row }) => (row === undefined ? [] : [[optionKey(value), row] as const]))), [pages.options]);
  const rowOf = (key: string): OptionRow | undefined => {
    const page = offered.get(key);
    return page !== undefined && !taken.has(page) ? page : rows.get(key);
  };
  const labelRows = keys.map(rowOf).filter((row) => row !== undefined);
  const labelRowsAt = useRef(labelRows);
  // One list while the records are the same, so the options are derived again only when they are not.
  if (labelRows.length !== labelRowsAt.current.length || labelRows.some((row, at) => row !== labelRowsAt.current[at])) labelRowsAt.current = labelRows;
  const labelled = new Map(useOptionsOf(spec, labelRowsAt.current, roots).map((option) => [optionKey(option.value), option]));
  const missing = keys.filter((key) => rowOf(key) === undefined);

  useEffect(() => {
    if (!sight.inView || chosen.length === 0 || !source.lookup) return;
    if (question === undefined) {
      now.current.onDropped([]);
      return;
    }
    const { lookup } = source;
    const property = valueProperty(spec);
    if (property === undefined) return;
    const due = new Set(asked.next(trigger, keys, (key) => rowOf(key) !== undefined));
    if (due.size === 0) return;
    const wanted = chosen.filter((value) => due.has(optionKey(value)));
    const batches: unknown[][] = [];
    for (let at = 0; at < wanted.length; at += spec.pageSize) batches.push(wanted.slice(at, at + spec.pageSize));
    const counts = () => asked.standsAt(trigger) && now.current.question === question;
    Promise.all(batches.map((batch) => lookup(property, batch))).then(
      (answers) => {
        if (!counts()) return;
        const found = new Map<string, OptionRow>();
        for (const row of answers.flatMap((page) => page.rows)) {
          const value = optionValue(spec, row, roots);
          if (value !== undefined) found.set(optionKey(value), row);
        }
        setKnown((held) => ({ question, rows: new Map([...(held.question === question ? held.rows : []), ...found].filter(([key]) => found.has(key) || !due.has(key))) }));
        const kept = now.current.chosen.filter((value) => found.has(optionKey(value)) || !due.has(optionKey(value)));
        if (kept.length === now.current.chosen.length) return;
        now.current.chosen = kept;
        now.current.onDropped(kept);
      },
      (error) => {
        // The values stay whatever failed, shown by themselves where their labels go.
        if (!counts() || !withdraws(errorSpec(error, "ERR_UI_REQUEST_FAILED").status)) return;
        asked.settle(now.current.chosen.map(optionKey));
        setKnown({ question, rows: NO_LABELS });
      },
    );
  }, [trigger, JSON.stringify(missing), sight.inView]);

  // The labels of the pages are kept past them: a collection's while the value is chosen, a route's while the field stands.
  useEffect(() => {
    const standing = new Set(keys);
    if (looksUp) asked.keep(standing);
    const fresh = [...offered].filter(([key, row]) => (!looksUp || standing.has(key)) && !taken.has(row));
    for (const [, row] of fresh) taken.add(row);
    for (const [key, row] of offered) if (looksUp && !standing.has(key)) taken.delete(row);
    const stays = (key: string) => !looksUp || standing.has(key);
    if (question === undefined || (fresh.length === 0 && [...rows.keys()].every(stays))) return;
    setKnown((held) => ({ question, rows: new Map([...[...(held.question === question ? held.rows : [])].filter(([key]) => stays(key)), ...fresh]) }));
  }, [offered, chosenKey, question]);
  useEffect(() => {
    if (pages.withdrawn) setKnown({ question, rows: NO_LABELS });
  }, [pages.withdrawn]);

  return chosen.map((value) => labelled.get(optionKey(value)) ?? { value, label: labelOver(spec, value, roots) });
}

/** The label of a value no record was read for: over a record holding the value alone where a route offers it, else its text. */
export function labelOver(spec: OptionSourceSpec, value: unknown, roots: Roots): string {
  if (spec.type !== "endpoint" || !("root" in spec.value) || spec.value.path.length === 0) return String(value);
  const row = [...spec.value.path].reverse().reduce<unknown>((held, name) => ({ [name]: held }), value);
  const outcome = evaluate(spec.label, extendRoots(roots, { row }, { row: spec.schema }));
  return outcome.kind === "value" ? String(outcome.value) : String(value);
}
