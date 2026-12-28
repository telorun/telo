import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { resolveBasePath } from "./base-path.js";
import { boundFilters, fetchRequest, filterParam, type Param } from "./collection.js";
import { useSay } from "./texts.js";
import { DestinationAnchor } from "./destination.js";
import { useHost, useHostStore } from "./host.js";
import { linkAddress } from "./link-address.js";
import { useClockPlace } from "./clock-site.js";
import { labelOver, optionKey, optionOf, optionValue, type ChoiceOption, type CollectionOptionsSpec, type OptionRow, type OptionSourceSpec } from "./option-source.js";
import { RendererContext, RootsContext } from "./renderer-context.js";
import type { Roots } from "./scope.js";
import { errorSpec, type ErrorSpec } from "./ui-error.js";

/** What one source has labelled: the record per value asked for, or `null`
 *  for one its answer did not hold. The option a record offers is derived where it is drawn. */
type Known = ReadonlyMap<string, OptionRow | null>;

export interface RelatedLabels {
  /** The option a value of a source is labelled with, once its lookup answered, derived as it is asked. */
  label(source: string, value: unknown): ChoiceOption | undefined;
  /** What a source's options are drawn from, for the place drawing them, and the roots they are read over. */
  drawn(source: string): readonly unknown[];
  roots: Roots;
  /** Lookups that failed, by source. */
  failures: Readonly<Record<string, ErrorSpec>>;
}

/** The property of a related record a value is looked up by: the source's `value` path of one step. */
const valueProperty = (spec: CollectionOptionsSpec): string | undefined =>
  "root" in spec.value && spec.value.path.length === 1 ? spec.value.path[0] : undefined;

/** Every value a property holds — each item of a list. */
export const heldValues = (value: unknown): unknown[] =>
  value === null || value === undefined ? [] : Array.isArray(value) ? value.filter((item) => item !== null && item !== undefined) : [value];

/**
 * The label engine: the values wanted from each source, as one render turn
 * collected them, looked up with `in` in batches of the source's `pageSize`,
 * a value already labelled — or already asked — never asked again. A change
 * announced for a source's `basePath` — as it resolves over `roots`, the roots
 * in scope when none are given — forgets its labels, so the values still
 * wanted are looked up again. A source whose path does not resolve labels nothing,
 * and a route, asked for no label, has its values labelled over the value alone.
 */
export function useRelatedLabels(
  given: Readonly<Record<string, OptionSourceSpec>>,
  wanted: Readonly<Record<string, readonly unknown[]>>,
  over?: Roots,
): RelatedLabels {
  const host = useHost();
  const { prefix } = useContext(RendererContext);
  const say = useSay();
  const inScope = useContext(RootsContext);
  const roots = over ?? inScope;
  const sources = useMemo(() => Object.fromEntries(Object.entries(given).filter((entry): entry is [string, CollectionOptionsSpec] => entry[1].type === "collection")), [given]);
  const [known, setKnown] = useState<Readonly<Record<string, Known>>>({});
  const [failures, setFailures] = useState<Readonly<Record<string, ErrorSpec>>>({});
  const [forgotten, setForgotten] = useState(0);
  // Values asked for and not yet answered, by source; a forgetting starts a new generation.
  const asked = useRef(new Map<string, Set<string>>());
  const generation = useRef(new Map<string, number>());

  const basePaths = Object.entries(sources).flatMap(([name, spec]) => {
    const base = resolveBasePath(spec.basePath, roots, `relation '${name}' basePath`);
    return base.ok ? [[name, base.address] as const] : [];
  });
  const resolvedPaths = new Map(basePaths);
  useEffect(() => {
    const stops = basePaths.map(([name, basePath]) =>
      host.onChanged(basePath, () => {
        generation.current.set(name, (generation.current.get(name) ?? 0) + 1);
        asked.current.delete(name);
        setKnown((current) => {
          const next = { ...current };
          delete next[name];
          return next;
        });
        setForgotten((count) => count + 1);
      }),
    );
    return () => stops.forEach((stop) => stop());
  }, [JSON.stringify(basePaths)]);

  const missing: Record<string, unknown[]> = {};
  for (const [name, values] of Object.entries(wanted)) {
    const spec = sources[name];
    if (!spec) continue;
    const held = known[name];
    const seen = new Set<string>();
    for (const value of values) {
      const key = optionKey(value);
      if (seen.has(key) || held?.has(key)) continue;
      seen.add(key);
      (missing[name] ??= []).push(value);
    }
  }
  const missingKey = JSON.stringify(missing);

  useEffect(() => {
    for (const [name, values] of Object.entries(missing)) {
      const spec = sources[name];
      const property = valueProperty(spec);
      const bound = boundFilters(spec.filters, roots);
      const filters = bound.kind === "params" ? bound.params : undefined;
      const basePath = resolvedPaths.get(name);
      if (property === undefined || filters === undefined || basePath === undefined) continue;
      const inFlight = asked.current.get(name) ?? new Set<string>();
      asked.current.set(name, inFlight);
      const fresh = values.filter((value) => !inFlight.has(optionKey(value)));
      if (fresh.length === 0) continue;
      for (const value of fresh) inFlight.add(optionKey(value));
      const at = generation.current.get(name) ?? 0;
      for (let start = 0; start < fresh.length; start += spec.pageSize) {
        const batch = fresh.slice(start, start + spec.pageSize);
        const params: Param[] = [["limit", String(spec.pageSize)], ...filters, ...batch.map((value) => filterParam(property, "in", String(value)))];
        fetchRequest(host, prefix, { path: basePath, params }).then(
          (page) => {
            if ((generation.current.get(name) ?? 0) !== at) return;
            setKnown((current) => {
              const next = new Map(current[name] ?? []);
              for (const value of batch) if (!next.has(optionKey(value))) next.set(optionKey(value), null);
              for (const row of page.rows) {
                const value = optionValue(spec, row, roots);
                if (value !== undefined) next.set(optionKey(value), row);
              }
              return { ...current, [name]: next };
            });
            setFailures((current) => {
              if (!(name in current)) return current;
              const next = { ...current };
              delete next[name];
              return next;
            });
          },
          (error) => {
            if ((generation.current.get(name) ?? 0) !== at) return;
            // Asked again on the next change announced for the source.
            setFailures((current) => ({ ...current, [name]: errorSpec(error, "ERR_UI_REQUEST_FAILED") }));
          },
        );
      }
    }
  }, [missingKey, forgotten]);

  return useMemo(
    () => ({
      label: (source, value) => {
        const spec = given[source];
        if (spec?.type === "endpoint") return { value, label: labelOver(spec, value, roots) };
        const row = known[source]?.get(optionKey(value));
        return row && sources[source] ? optionOf(sources[source], row, say, roots) : undefined;
      },
      drawn: (source) => (given[source] ? [given[source].label, given[source].hint, given[source].to] : []),
      roots,
      failures,
    }),
    [known, failures, given, sources, say, roots],
  );
}

/** The relations a listing labels its records through, for whatever draws a value of a record. */
export interface RelatedScope {
  relations: Readonly<Record<string, CollectionOptionsSpec>>;
  labels: RelatedLabels;
}

export const RelatedContext = createContext<RelatedScope | undefined>(undefined);

/** A related record's label, linked where its source gives a link. */
function RelatedLabel({ option }: { option: ChoiceOption }) {
  const store = useHostStore();
  const href = option.to === undefined ? undefined : linkAddress(store, option.to.address);
  return option.to && href ? (
    <DestinationAnchor destination={option.to} naming={option.label} data-telo-part="link" href={href}>
      {option.label}
    </DestinationAnchor>
  ) : (
    <>{option.label}</>
  );
}

/**
 * A value of a property with a relation: each related record it names as its
 * label, linked where the relation gives a link; a value not yet labelled — or
 * that names no record — as it is.
 */
export function RelatedValue({ relation, value }: { relation: string; value: unknown }): ReactNode {
  const scope = useContext(RelatedContext);
  // The labels it draws read the clock as the source's own do: a place of its own.
  useClockPlace(scope?.labels.drawn(relation) ?? [], scope?.labels.roots);
  const values = heldValues(value);
  return values.map((each, index) => {
    const option = scope?.labels.label(relation, each);
    return (
      <Fragment key={index}>
        {index > 0 && ", "}
        {option ? <RelatedLabel option={option} /> : String(each)}
      </Fragment>
    );
  });
}
