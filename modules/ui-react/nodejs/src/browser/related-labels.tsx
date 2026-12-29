import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AskedOnce } from "./asked-once.js";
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
import { useChangesInSight, useSight } from "./sight.js";
import { errorSpec, withdraws, type ErrorSpec } from "./ui-error.js";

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

/** What a source answered: the labels known of it, and the question they answer. */
interface Answered {
  question: string;
  rows: Known;
}

const NO_ROWS: Known = new Map();

/**
 * The label engine: the values wanted from each source, as one render turn
 * collected them, looked up with `in` in batches of the source's `pageSize`,
 * each value once until something reads the source again: another address — over
 * `roots`, the roots in scope when none are given — or other filters, a change
 * announced for its `basePath`, and coming back into sight. Out of sight nothing
 * is looked up. The labels drawn stay until the answer, and through a failure of
 * the same question, unless it says the viewer may no longer see them. A source
 * whose path does not resolve labels nothing, and a route, asked for no label,
 * has its values labelled over the value alone.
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
  const [known, setKnown] = useState<Readonly<Record<string, Answered>>>({});
  const [failures, setFailures] = useState<Readonly<Record<string, ErrorSpec>>>({});
  const [changes, setChanges] = useState<Readonly<Record<string, number>>>({});
  const sight = useSight();
  const asked = useRef(new Map<string, AskedOnce>()).current;

  /** What each source is asked now: where, under which filters, and both as one text. */
  const questions = new Map(
    Object.entries(sources).flatMap(([name, spec]) => {
      const base = resolveBasePath(spec.basePath, roots, `relation '${name}' basePath`);
      const filters = base.ok ? boundFilters(spec.filters, roots) : undefined;
      return base.ok && filters?.kind === "params" ? [[name, { basePath: base.address, filters: filters.params, text: JSON.stringify([base.address, filters.params]) }] as const] : [];
    }),
  );
  const questionsKey = JSON.stringify([...questions].map(([name, { text }]) => [name, text]));
  const paths = [...questions].map(([name, { basePath }]) => [name, basePath] as const);
  useChangesInSight<[name: string]>(
    (changed) => {
      const stops = paths.map(([name, basePath]) => host.onChanged(basePath, () => changed(name)));
      return () => stops.forEach((stop) => stop());
    },
    (name) => setChanges((current) => ({ ...current, [name]: (current[name] ?? 0) + 1 })),
    [JSON.stringify(paths)],
  );

  // At every draw, since any may want another value: what was asked already costs a look.
  useEffect(() => {
    if (!sight.inView) return;
    for (const [name, values] of Object.entries(wanted)) {
      const spec = sources[name];
      const question = questions.get(name);
      const property = spec && valueProperty(spec);
      if (question === undefined || property === undefined || values.length === 0) continue;
      const trigger = JSON.stringify([question.text, changes[name] ?? 0, sight.returns]);
      const asks = asked.get(name) ?? new AskedOnce();
      asked.set(name, asks);
      const byKey = new Map(values.map((value) => [optionKey(value), value]));
      const due = asks.next(trigger, [...byKey.keys()]);
      const answered = (rows: (held: Known) => Known) =>
        setKnown((current) => ({ ...current, [name]: { question: question.text, rows: rows(current[name]?.question === question.text ? current[name].rows : NO_ROWS) } }));
      for (let start = 0; start < due.length; start += spec.pageSize) {
        const batch = due.slice(start, start + spec.pageSize);
        const params: Param[] = [["limit", String(spec.pageSize)], ...question.filters, ...batch.map((key) => filterParam(property, "in", String(byKey.get(key))))];
        fetchRequest(host, prefix, { path: question.basePath, params }).then(
          (page) => {
            if (!asks.standsAt(trigger)) return;
            answered((held) => {
              const next = new Map(held);
              for (const key of batch) next.set(key, null);
              for (const row of page.rows) {
                const value = optionValue(spec, row, roots);
                if (value !== undefined) next.set(optionKey(value), row);
              }
              return next;
            });
            setFailures(({ [name]: _over, ...rest }) => rest);
          },
          (error) => {
            if (!asks.standsAt(trigger)) return;
            const failure = errorSpec(error, "ERR_UI_REQUEST_FAILED");
            if (withdraws(failure.status)) answered(() => NO_ROWS);
            setFailures((current) => ({ ...current, [name]: failure }));
          },
        );
      }
    }
  });

  return useMemo(
    () => ({
      label: (source, value) => {
        const spec = given[source];
        if (spec?.type === "endpoint") return { value, label: labelOver(spec, value, roots) };
        const held = known[source];
        const row = held !== undefined && held.question === questions.get(source)?.text ? held.rows.get(optionKey(value)) : undefined;
        return row && sources[source] ? optionOf(sources[source], row, say, roots) : undefined;
      },
      drawn: (source) => [given[source]?.label, given[source]?.hint, given[source]?.to],
      roots,
      failures,
    }),
    [known, questionsKey, failures, given, sources, say, roots],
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
