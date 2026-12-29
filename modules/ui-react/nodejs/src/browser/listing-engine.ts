import { readMoment } from "./ambient-roots.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveBasePath } from "./base-path.js";
import { resolveParams } from "./bar-params.js";
import { fetchFacet, fetchRequest, type CollectionPage, type CollectionRequest, type Param } from "./collection.js";
import type { Host } from "./host.js";
import { pageRequest, pagesAfterRefusal, positionKey, RELOAD_PAGE_LIMIT, valuesRequest, type ListingReads, type ReadPlan, type ReadPosition, type RelatedSource } from "./listing-reads.js";
import { useReturned, type Sight } from "./sight.js";
import { useSay } from "./texts.js";
import { optionKey, optionValue, useOptionsOf, type ChoiceOption, type OptionRow, type CollectionOptionsSpec } from "./option-source.js";
import { errorSpec, standsBeside, withdraws, type ErrorSpec } from "./ui-error.js";

type Row = Record<string, unknown>;

/**
 * How one read reaches its further pages: `pages` shows one page at a time
 * behind a pager that keeps the cursors read, `more` appends each next page
 * when asked, `all` reads every page as soon as the one before it answers.
 */
export type ReadMode = "pages" | "more" | "all";

/** The way each layout reads: a table, a list and cards follow the listing's
 *  `paging`; a board and a tree always load more; a calendar and a timeline
 *  read all of a period's pages. A component reads as its plan says: a span
 *  all of a period's pages, a grouping or a tree more, pages alone as paged. */
export function readMode(layout: string, plan: ReadPlan, paging: "pages" | "more" | "scroll"): ReadMode {
  if (layout === "calendar" || layout === "timeline" || plan.span) return "all";
  if (layout === "board" || layout === "tree" || plan.groups || plan.parent !== undefined) return "more";
  return paging === "pages" ? "pages" : "more";
}

/** The listing's own filters and the bars', as one sequence of pages sends them. */
type SentFilters = Pick<ListingReads, "filters" | "bar">;
const NO_FILTERS: SentFilters = { filters: [], bar: [] };

interface ReadState {
  /** The pages drawn: every page loaded, or under `pages` the one shown. */
  pages: CollectionPage[];
  /** Under `pages`: the page shown, the cursor each page is read with and the
   *  number of its first record. */
  index: number;
  cursors: (string | undefined)[];
  starts: number[];
  /** The filters as this sequence of pages sends them, each value relative to
   *  now resolved at its first page: a later page's cursor was issued for them. */
  sent: SentFilters;
  loading: boolean;
  failure?: ErrorSpec;
  /** The failure is a reload's: what was read stays drawn beside it. */
  kept?: boolean;
  /** A failure since the last answer said the viewer may no longer see what was read, or that it is gone: whatever fails after, only an answer brings it back. */
  withdrawn?: boolean;
}

/** A record as a layout draws it: its key, and the row as read. */
export interface ListedRecord {
  key: string;
  row: Row;
}

/** One read of the plan's product as a layout draws it. */
export interface ReadView {
  key: string;
  position: ReadPosition;
  /** Every record read, in order, each key once. */
  records: ListedRecord[];
  /** The records by the page they came in: what a long listing draws in view. */
  blocks: ListedRecord[][];
  /** Every record the read matches, from the collection's `total`. */
  total?: number;
  /** Whether a first page has answered. */
  answered: boolean;
  loading: boolean;
  failure?: ErrorSpec;
  /** Whether the failure is a reload's, drawn beside the records it kept rather than in their place. */
  kept: boolean;
  /** Whether the viewer may no longer see `records`: they are held, never shown, until an answer comes. */
  withdrawn: boolean;
  /** Whether a further page exists. */
  hasMore: boolean;
  /** Read the next page and append it; nothing while one is in flight. */
  loadMore(): void;
  /** Under `pages`: the pager over the read. */
  pager?: { index: number; start: number; hasPrevious: boolean; hasNext: boolean; previous(): void; next(): void };
}

/** The filters as a first page sends them: each value relative to now resolved now. */
const sentNow = (listing: ListingReads, filtersNow: (() => Param[] | undefined) | undefined): SentFilters => ({
  filters: filtersNow?.() ?? listing.filters,
  bar: resolveParams(listing.bar, readMoment()),
});

const EMPTY: CollectionPage = { rows: [], total: 0, next: null };

const blank = (sent: SentFilters): ReadState => ({ pages: [], index: 0, cursors: [undefined], starts: [0], sent, loading: true });

interface ReadsInput {
  host: Host;
  prefix: string;
  /** What every read carries; absent while a fixed filter holds nothing, and nothing is read. */
  listing: ListingReads | undefined;
  /** The listing's own filters as they are asked with now, where a followed form holds a period by a preset's name. */
  filtersNow?: () => Param[] | undefined;
  plan: ReadPlan;
  mode: ReadMode;
  positions: readonly ReadPosition[];
  keyOf: (row: Row) => string;
  /** Out of sight, nothing is read; back in sight, every loaded page is read again under the reload rule. */
  sight: Sight;
}

export interface Reads {
  reads: ReadView[];
  /** Read every loaded page again, under the reload rule. */
  reload(): void;
  /** Draw a record a write answered with in place of the one of its key, wherever it is drawn. */
  patch(row: Row): void;
}

/**
 * The read executor: one read per position of the plan's product, each paged
 * as its mode says. A change of what the reads carry — a filter, the sort —
 * returns every read to its first page. A reload keeps what is drawn until it
 * answers: it refetches the loaded pages in order from the first, each with the
 * cursor the refetch before it answered, and draws them together; with more
 * than {@link RELOAD_PAGE_LIMIT} pages loaded it refetches the first page alone,
 * in place, and leaves the rest as drawn. Records are matched by key, so a
 * record whose key remains keeps its element. A read refused because the viewer
 * may no longer see it holds its records `withdrawn` until it answers, and then
 * reads them again from the first page.
 */
export function useListingReads({ host, prefix, listing, filtersNow, plan, mode, positions, keyOf, sight }: ReadsInput): Reads {
  const query = JSON.stringify([listing ?? null, plan, mode]);
  const [held, setHeld] = useState<{ query: string; reads: ReadonlyMap<string, ReadState> }>({ query, reads: new Map() });
  const latest = useRef(held);
  latest.current = held;
  const generations = useRef(new Map<string, number>());
  const [changes, setChanges] = useState(0);
  // What reads the loaded pages again: a change announced, and coming back into sight.
  const triggers = changes + sight.returns;
  const handled = useRef(triggers);
  const byKey = new Map(positions.map((position) => [positionKey(position), position]));
  const positionsKey = JSON.stringify([...byKey.keys()]);

  const write = (key: string, at: number, change: (state: ReadState) => ReadState) => {
    if ((generations.current.get(key) ?? 0) !== at) return;
    setHeld((current) => {
      if (current.query !== query) return current;
      const state = current.reads.get(key);
      if (!state) return current;
      const reads = new Map(current.reads);
      reads.set(key, change(state));
      const next = { query: current.query, reads };
      latest.current = next;
      return next;
    });
  };
  const begin = (key: string) => {
    const at = (generations.current.get(key) ?? 0) + 1;
    generations.current.set(key, at);
    return at;
  };
  const request = (position: ReadPosition, sent: SentFilters, cursor?: string): CollectionRequest => pageRequest({ ...listing!, ...sent }, plan, position, cursor);
  const resolved = () => sentNow(listing!, filtersNow);
  const failed = (key: string, at: number, reloading = false) => (error: unknown) => {
    const failure = errorSpec(error, "ERR_UI_REQUEST_FAILED");
    write(key, at, (state) => {
      const held = state.pages.length > 0;
      return { ...state, loading: false, failure, kept: reloading && held, withdrawn: state.withdrawn || (held && withdraws(failure.status)) };
    });
  };
  const settled = { loading: false, failure: undefined, kept: false, withdrawn: false };

  /** Under `all`, read the pages after `page` and append each. */
  const readOn = (key: string, position: ReadPosition, at: number, sent: SentFilters, page: CollectionPage) => {
    if (mode !== "all" || page.next === null) return write(key, at, (state) => ({ ...state, ...settled }));
    fetchRequest(host, prefix, request(position, sent, page.next)).then((next) => {
      write(key, at, (state) => ({ ...state, pages: [...state.pages, next] }));
      readOn(key, position, at, sent, next);
    }, failed(key, at));
  };

  const open = (key: string, position: ReadPosition) => {
    const at = begin(key);
    if (!listing) {
      setHeld((current) => ({ ...current, reads: new Map(current.reads).set(key, { ...blank(NO_FILTERS), pages: [EMPTY], loading: false }) }));
      return;
    }
    const sent = resolved();
    setHeld((current) => ({ ...current, reads: new Map(current.reads).set(key, blank(sent)) }));
    fetchRequest(host, prefix, request(position, sent)).then((page) => {
      write(key, at, (state) => ({ ...state, pages: [page], cursors: [undefined, page.next ?? undefined], starts: [0, page.rows.length] }));
      readOn(key, position, at, sent, page);
    }, failed(key, at));
  };

  /** Under `pages`, read the page at `index`: the first resolves the filters anew, a later one sends what its cursor was issued for. */
  const show = (key: string, position: ReadPosition, index: number, reloading = false) => {
    const state = latest.current.reads.get(key);
    if (!state || !listing) return;
    const sent = index === 0 ? resolved() : state.sent;
    const at = begin(key);
    write(key, at, (current) => ({ ...current, index, loading: true }));
    fetchRequest(host, prefix, request(position, sent, state.cursors[index])).then(
      (page) =>
        write(key, at, (current) => {
          const cursors = [...current.cursors];
          const starts = [...current.starts];
          cursors[index + 1] = page.next ?? undefined;
          starts[index + 1] = (starts[index] ?? 0) + page.rows.length;
          return { ...current, pages: [page], cursors, starts, sent, ...settled };
        }),
      failed(key, at, reloading),
    );
  };

  const more = (key: string, position: ReadPosition) => {
    const state = latest.current.reads.get(key);
    const last = state?.pages[state.pages.length - 1];
    if (!state || !listing || state.loading || state.withdrawn || !last || last.next === null) return;
    const at = generations.current.get(key) ?? 0;
    write(key, at, (current) => ({ ...current, loading: true }));
    fetchRequest(host, prefix, request(position, state.sent, last.next)).then(
      (page) => write(key, at, (current) => ({ ...current, pages: [...current.pages, page], ...settled })),
      failed(key, at),
    );
  };

  const reloadOne = (key: string, position: ReadPosition) => {
    const state = latest.current.reads.get(key);
    if (!state || !listing) return open(key, position);
    if (mode === "pages") return show(key, position, state.withdrawn ? 0 : state.index, true);
    const loaded = state.pages.length;
    if (loaded === 0) return open(key, position);
    const at = begin(key);
    write(key, at, (current) => ({ ...current, loading: true }));
    if (loaded > RELOAD_PAGE_LIMIT && !state.withdrawn) {
      // The later pages stay as drawn, so the first is read with what their cursors were issued for.
      fetchRequest(host, prefix, request(position, state.sent)).then(
        (page) => write(key, at, (current) => ({ ...current, pages: [page, ...current.pages.slice(1)], ...settled })),
        failed(key, at, true),
      );
      return;
    }
    // Every loaded page again, in order, each with the cursor the one before
    // answered, and every one with the filters resolved once for the cycle.
    const sent = resolved();
    const wanted = state.withdrawn ? pagesAfterRefusal(loaded, false) : loaded;
    const refetched: CollectionPage[] = [];
    const step = (cursor: string | undefined): Promise<void> =>
      fetchRequest(host, prefix, request(position, sent, cursor)).then((page): Promise<void> | void => {
        refetched.push(page);
        const further = page.next !== null && (mode === "all" || refetched.length < wanted);
        if (further) return step(page.next as string);
        write(key, at, (current) => ({ ...current, pages: refetched, sent, ...settled }));
      }, failed(key, at, true));
    void step(undefined);
  };

  useEffect(() => {
    if (!sight.inView) return;
    const current = latest.current;
    const fresh = current.query !== query;
    if (fresh) {
      const next = { query, reads: new Map<string, ReadState>() };
      latest.current = next;
      setHeld(next);
    } else {
      // A read no longer in the product is forgotten.
      const gone = [...current.reads.keys()].filter((key) => !byKey.has(key));
      if (gone.length > 0) {
        for (const key of gone) begin(key);
        setHeld((state) => {
          const reads = new Map(state.reads);
          for (const key of gone) reads.delete(key);
          return { ...state, reads };
        });
      }
    }
    const reloading = handled.current !== triggers;
    handled.current = triggers;
    for (const [key, position] of byKey) {
      if (fresh || !latest.current.reads.has(key)) open(key, position);
      else if (reloading) reloadOne(key, position);
    }
  }, [query, positionsKey, sight.inView, triggers]);

  const reads = useMemo(
    () =>
      [...byKey].map(([key, position]): ReadView => {
        const state = held.query === query ? held.reads.get(key) : undefined;
        const pages = state?.pages ?? [];
        const seen = new Set<string>();
        const blocks = pages.map((page) =>
          page.rows.flatMap((row) => {
            const recordKey = keyOf(row);
            if (seen.has(recordKey)) return [];
            seen.add(recordKey);
            return [{ key: recordKey, row }];
          }),
        );
        const last = pages[pages.length - 1];
        return {
          key,
          position,
          records: blocks.flat(),
          blocks,
          ...(pages[0] && !state?.withdrawn ? { total: pages[0].total } : {}),
          answered: pages.length > 0,
          loading: state?.loading ?? true,
          ...(state?.failure ? { failure: state.failure } : {}),
          kept: state?.kept === true,
          withdrawn: state?.withdrawn === true,
          hasMore: mode !== "pages" && !state?.withdrawn && last !== undefined && last.next !== null,
          loadMore: () => more(key, position),
          ...(mode === "pages" && state
            ? {
                pager: {
                  index: state.index,
                  start: state.starts[state.index] ?? 0,
                  hasPrevious: state.index > 0,
                  hasNext: !state.loading && last !== undefined && last.next !== null,
                  previous: () => state.index > 0 && show(key, position, state.index - 1),
                  next: () => last?.next != null && show(key, position, state.index + 1),
                },
              }
            : {}),
        };
      }),
    [held, query, positionsKey],
  );

  const keys = useRef(keyOf);
  keys.current = keyOf;
  const reload = useCallback(() => setChanges((count) => count + 1), []);
  const patch = useCallback((row: Row) => {
      const keyOf = keys.current;
      const recordKey = keyOf(row);
      setHeld((current) => {
        let touched = false;
        const reads = new Map<string, ReadState>();
        for (const [key, state] of current.reads) {
          const pages = state.pages.map((page) =>
            page.rows.some((each) => keyOf(each) === recordKey)
              ? ((touched = true), { ...page, rows: page.rows.map((each) => (keyOf(each) === recordKey ? row : each)) })
              : page,
          );
          reads.set(key, { ...state, pages });
        }
        if (!touched) return current;
        const next = { query: current.query, reads };
        latest.current = next;
        return next;
      });
  }, []);
  return { reads, reload, patch };
}

/** One value a grouping reads a group for: the value, as sent, and what it is shown as. */
export interface GroupValue {
  value: unknown;
  sent: string;
  /** How many records hold it, where the facet request said. */
  count?: number;
  /** The related record it names, where the values are related records, drawn as the relation's source says. */
  option?: ChoiceOption;
}

/** A value as the engine keeps it: the related record is kept, its option derived where it is drawn. */
type HeldValue = Omit<GroupValue, "option"> & { row?: OptionRow };

const NO_VALUES: HeldValue[] = [];

export interface GroupValues {
  values: GroupValue[];
  loading: boolean;
  failure?: ErrorSpec;
  /** The values were refused since they last answered: none is held, nor a record read for one, until they answer. */
  withdrawn?: boolean;
  hasMore: boolean;
  /** Read the next page of values. */
  more(): void;
}

/**
 * The values a grouping reads a group for: its listed values, or — paged —
 * the present values the facet request answers under the listing's and the
 * bars' filters, or the related records of its relation. A change announced
 * for the listing's collection reads the facet again, and any values whose last
 * read failed; coming back into sight reads the values again. Those drawn stay
 * until the answer, and beside a failure of the same question, unless it says
 * the viewer may no longer see them. A relation's path is
 * resolved over `roots`; one that does not resolve is the values' failure.
 */
export function useGroupValues(
  host: Host,
  prefix: string,
  listing: ListingReads | undefined,
  plan: ReadPlan,
  relations: Readonly<Record<string, CollectionOptionsSpec>>,
  roots: Readonly<Record<string, unknown>>,
  sight: Sight,
  changes: number,
  filtersNow?: () => Param[] | undefined,
): GroupValues | undefined {
  const say = useSay();
  const groups = plan.groups;
  const resolved = Object.entries(relations).map(([name, spec]) => [name, spec, resolveBasePath(spec.basePath, roots, `relation '${name}' basePath`)] as const);
  const relatedKey = JSON.stringify(resolved.map(([name, spec, base]) => [name, base.ok ? base.address : null, spec.pageSize]));
  const related = useMemo(() => {
    const sources: Record<string, RelatedSource> = {};
    for (const [name, spec, base] of resolved) if (base.ok) sources[name] = { basePath: base.address, pageSize: spec.pageSize };
    return sources;
  }, [relatedKey]);
  const unresolved = groups?.relation === undefined ? undefined : resolved.find(([name]) => name === groups.relation)?.[2];
  const question = JSON.stringify([listing ?? null, groups ?? null, relatedKey]);
  const query = JSON.stringify([question, groups?.values === "present" ? changes : 0]);
  /** `query` is what was last asked for, a reload's trigger included; `question` is it without; `answered` is the question `values` answered. */
  const [state, setState] = useState<{ query?: string; question?: string; answered?: string; values: HeldValue[]; next: string | null; sent: SentFilters; loading: boolean; failure?: ErrorSpec; withdrawn?: boolean }>({
    values: [],
    next: null,
    sent: NO_FILTERS,
    loading: false,
  });
  const generation = useRef(0);

  /** One page of values: the first resolves the filters anew, a later one sends what its cursor was issued for. */
  const read = (cursor: string | undefined, append: boolean, held: SentFilters = NO_FILTERS) => {
    if (!groups || !listing) return;
    if (groups.values !== "present" && unresolved !== undefined && !unresolved.ok) {
      setState({ query, question, values: [], next: null, sent: NO_FILTERS, loading: false, failure: errorSpec(unresolved.error, "ERR_UI_ADDRESS_UNRESOLVED") });
      return;
    }
    const at = ++generation.current;
    // A further page reads nothing again, so a reload still due stays due.
    const answering = append ? state.query : query;
    const sent = append ? held : sentNow(listing, filtersNow);
    const asked = valuesRequest({ ...listing, ...sent }, plan, related, cursor);
    if (!asked) return;
    setState((held) => ({ ...held, query: answering, question, loading: true }));
    const spec = groups.relation === undefined ? undefined : relations[groups.relation];
    const answered =
      groups.values === "present"
        ? fetchFacet(host, prefix, asked).then((page) => ({
            next: page.next,
            values: page.values.map((each) => ({ value: each.value, sent: String(each.value), count: each.count })),
          }))
        : fetchRequest(host, prefix, asked).then((page) => ({
            next: page.next,
            values: page.rows.flatMap((row) => {
              const value = spec ? optionValue(spec, row, roots) : undefined;
              return value === undefined ? [] : [{ value, sent: String(value), row }];
            }),
          }));
    answered.then(
      (page) => {
        if (at !== generation.current) return;
        setState((held) => ({ query: answering, question, answered: question, values: append ? [...held.values, ...page.values] : page.values, next: page.next, sent, loading: false }));
      },
      (error) => {
        if (at !== generation.current) return;
        const failure = errorSpec(error, "ERR_UI_REQUEST_FAILED");
        setState((held) => ({
          ...held,
          loading: false,
          failure,
          ...(standsBeside(failure, held.answered === question) ? {} : { values: [], next: null }),
          ...(withdraws(failure.status) ? { withdrawn: true } : {}),
        }));
      },
    );
  };

  const handled = useRef(changes);
  const returned = useReturned(sight);
  useEffect(() => {
    // Nothing asked for is taken up while there is nothing to read.
    if (!sight.inView || !listing || !groups || groups.enum) return;
    // Values whose last read failed are asked for at every reload, whichever way they are read.
    const again = returned() || (state.failure !== undefined && handled.current !== changes);
    handled.current = changes;
    if (state.query === query && !again) return;
    read(undefined, false);
  }, [query, sight.inView, sight.returns, changes]);

  // A trigger not read for yet, far from the viewport or in flight, leaves the values drawn.
  const current = state.question === question;
  const held = current ? state.values : NO_VALUES;
  const source = groups?.relation === undefined ? undefined : relations[groups.relation];
  const rows = useMemo(() => held.flatMap((value) => (value.row ? [value.row] : [])), [held]);
  const offered = useOptionsOf(source, rows, roots);
  const values = useMemo(() => {
    const byValue = new Map(offered.map((option) => [optionKey(option.value), option]));
    return held.map(({ row, ...value }) => {
      const option = row ? byValue.get(optionKey(value.value)) : undefined;
      return option ? { ...value, option } : value;
    });
  }, [held, offered]);
  if (!groups) return undefined;
  if (groups.enum) return { values: groups.enum.map((value) => ({ value, sent: String(value) })), loading: false, hasMore: false, more: () => {} };
  return {
    values,
    loading: !current || state.loading,
    ...(current && state.failure ? { failure: state.failure } : {}),
    withdrawn: state.withdrawn === true,
    hasMore: current && state.next !== null,
    more: () => {
      if (current && !state.loading && state.next !== null) read(state.next, true, state.sent);
    },
  };
}

/** The product of a plan's dimensions: a read per group, per shown period, per tree level. */
export function readPositions(
  plan: ReadPlan,
  groups: GroupValues | undefined,
  period: { from: string; to: string } | undefined,
  expanded: readonly string[],
): ReadPosition[] {
  const byGroup: (string | undefined)[] = plan.groups ? (groups?.values ?? []).map((value) => value.sent) : [undefined];
  const byPeriod = plan.span ? (period ? [period] : []) : [undefined];
  const byLevel: (string | undefined)[] = plan.parent !== undefined ? [undefined, ...expanded] : [undefined];
  return byGroup.flatMap((group) =>
    byPeriod.flatMap((shown) =>
      byLevel.map((parent) => ({
        ...(group !== undefined ? { group } : {}),
        ...(shown !== undefined ? { period: shown } : {}),
        ...(parent !== undefined ? { parent } : {}),
      })),
    ),
  );
}
