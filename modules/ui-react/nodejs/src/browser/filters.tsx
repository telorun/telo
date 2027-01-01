import { useClockPlace } from "./clock-site.js";
import { anchorRef } from "./node-anchors.js";
import { Settling } from "./typing-pause.js";
import { Fragment, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useStep } from "./control-size.js";
import { useControl, useControls } from "./effective-controls.js";
import { fillAttribute, styleAttribute } from "./bindings.js";
import type { Operator } from "./collection.js";
import { typedValue } from "./filter-choices.js";
import { FilterControl } from "./filter-control.js";
import { readMoment } from "./ambient-roots.js";
import { appliedRange } from "./bar-params.js";
import { readHeld, spanOf, startingPreset } from "./date-range-entry.js";
import { DateRangeControl, pageMoment, rangeText, shownDays } from "./date-range-control.js";
import { rangeEmpty, rangeLongerThan, writeHeldRange } from "./date-ranges.js";
import { LONGER_THAN } from "./record-fields.js";
import {
  activeCount,
  activePreset,
  barFilterKey,
  browserStorage,
  declaredDefaults,
  heldRange,
  isDrawn,
  isSearch,
  paramsOf,
  readAddress,
  readStore,
  sameValues,
  searchFilter,
  storageKey,
  withPreset,
  writeAddress,
  writeStore,
  type BarField,
  type FilterField,
  type FilterPreset,
  type RangeFilterField,
  type Values,
} from "./filter-state.js";
import { currentPreferences } from "./range-preferences.js";
import { useHost, useHostStore } from "./host.js";
import type { OptionSourceSpec } from "./option-source.js";
import { useRelatedLabels, type RelatedLabels } from "./related-labels.js";
import { SearchBox } from "./search-box.js";
import { Node, type SpecNode } from "./nodes.js";
import { openValue } from "./open-address.js";
import { addressFailure, resolveBasePath, type BasePath } from "./base-path.js";
import { FilterContext, ListingToolbarContext, RendererContext, RootsContext } from "./renderer-context.js";
import { Surface, useHeldInside, type SurfaceSpec } from "./surface.js";
import { labelFor, TextsContext, useSay, useText, type Say, type WireText } from "./texts.js";
import { plainTypes } from "./validation.js";

/** Where a bar's controls sit, as the page document says it. The four placements
 *  that draw controls carry what they show; the others carry none of it. */
interface Placement {
  type: "above" | "aside" | "collapsible" | "overlay" | "searchBox";
  show?: "all" | "chosen";
  controls?: "direct" | "chips";
  summary?: "none" | "chips";
  side?: "start" | "end";
  open?: boolean;
  surface?: SurfaceSpec;
  /** The placement used instead on a narrow viewport. */
  compact?: Placement;
  /** What the box shows where nothing is typed. */
  placeholder?: WireText;
}

/** The bar's search as the node carries it. */
interface BarSearch {
  pinned: boolean;
  default: string | null;
}

/** The placements this renderer draws. */
const DRAWN: ReadonlySet<string> = new Set(["above", "aside", "collapsible", "overlay", "searchBox"]);

interface BarState {
  /** Present when the bar keeps its state anywhere but memory. */
  key?: string;
  address: boolean;
  store: { type: "memory" | "local" | "session" };
  /** The properties whose filters are kept. */
  fields: string[];
}

/** The word telling two filters on one property apart, where they share its label. */
export const CAPTIONS: Record<Operator, string> = {
  eq: "operatorEq",
  contains: "operatorContains",
  gt: "operatorGt",
  gte: "operatorGte",
  lt: "operatorLt",
  lte: "operatorLte",
  in: "operatorIn",
  absent: "operatorAbsent",
};

/** How long typed text rests before it applies, under `apply: typing`. */

interface Group {
  label: WireText;
  /** Positions in the node's `fields`. */
  members: number[];
}

/** The fields by property, each property where it first appears: two bounds on
 *  one property are shown as one. A range of days is a group of its own. */
function groupsOf(fields: BarField[]): Group[] {
  const byProperty = new Map<string, Group>();
  fields.forEach((field, index) => {
    // A filter with no control is set by a preset or a default, and drawn nowhere.
    if (!isDrawn(field)) return;
    const key = field.type === "dateRange" ? barFilterKey(field) : field.property;
    const group = byProperty.get(key);
    if (group) group.members.push(index);
    else byProperty.set(key, { label: field.label, members: [index] });
  });
  return [...byProperty.values()];
}

/** Whether a range is never applied: it holds no day, or more than the filter allows. */
const rangeInvalid = (field: RangeFilterField, values: string[]): boolean => {
  const held = heldRange(field, values);
  if (held === null) return false;
  if (typeof held !== "string" && rangeEmpty(held)) return true;
  return appliedRange(field, writeHeldRange(held), readMoment()) === undefined;
};

/** What a filter holds, as a chip says it: a range's preset or days, each
 *  related record's label, each value's label, yes or no, or the value. */
function shownValue(field: BarField, values: string[], say: Say, text: (label: WireText) => string, labels: RelatedLabels, lang: string): string {
  if (field.type === "dateRange") {
    const held = heldRange(field, values);
    return rangeText(field, held, shownDays(field, held, pageMoment()), pageMoment(), lang, say, text);
  }
  return values
    .map((value) => {
      const related = field.options ? labels.label(barFilterKey(field), typedValue(field.schema, value)) : undefined;
      if (related) return related.label;
      if (field.operator === "absent" || plainTypes(field.schema).includes("boolean")) return say(value === "true" ? "yes" : "no");
      const label = labelFor(field.labels, value);
      return label ? text(label) : value;
    })
    .join(", ");
}

/**
 * A filter chip and the popover holding its filters. The chip is the
 * renderer's: it opens and closes the popover, and a press on it is never one
 * outside the popover, so it is what closes an open one.
 */
function FilterChip({ active, label, children }: { active?: string; label: string; children: ReactNode }) {
  const control = useControls();
  const step = useStep();
  const [open, setOpen] = useState(false);
  const Popover = open ? control("Popover") : undefined;
  const chip = useRef<HTMLButtonElement | null>(null);
  const onChip = useHeldInside();
  return (
    <>
      <button
        data-telo-part="filter-chip"
        data-size={step}
        type="button"
        ref={chip}
        data-active={active}
        data-state={open ? "open" : "closed"}
        // A theme may cut a long chip short; hovering shows it whole.
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onPointerDownCapture={onChip.mark}
        onFocusCapture={onChip.mark}
        onClick={() => setOpen(!open)}
      >
        {label}
      </button>
      {Popover && (
        <Popover
          open
          anchor={chip.current}
          side="bottom"
          align="start"
          attributes={{ "data-surface": "popover" }}
          onOpenChange={(next, reason) => {
            // A press on the chip is the chip's own: its click is what closes the popover.
            if (!next && !(reason === "outside" && onChip.inside())) setOpen(false);
          }}
        >
          {children}
        </Popover>
      )}
    </>
  );
}

/** The list of the filters a bar can add, opened from its button. */
function AddFilter({ items, onAdd }: { items: { key: string; label: string }[]; onAdd: (key: string) => void }) {
  const say = useSay();
  const Menu = useControl("Menu");
  const Icon = useControl("Icon");
  const step = useStep();
  const [open, setOpen] = useState(false);
  return (
    <Menu size={step} open={open} items={items} onOpenChange={setOpen} onChange={onAdd}>
      <button data-telo-part="filters-add" data-size={step} type="button">
        <Icon name="add" />
        {say("addFilter")}
      </button>
    </Menu>
  );
}

/** A filter bar: every listing inside it obeys what is applied here. */
export function Filters({ node }: { node: SpecNode }) {
  const id = useId();
  const step = useStep();
  const control = useControls();
  const Icon = useControl("Icon");
  const say = useSay();
  const text = useText();
  const caption = (operator: Operator) => say(CAPTIONS[operator]);
  const valuesOf = (field: BarField, values: string[]) => shownValue(field, values, say, (label) => text(label), chosenLabels, environment.lang);
  const host = useHost();
  const store = useHostStore();
  const environment = useContext(RendererContext);
  const outer = useContext(FilterContext);
  const texts = useContext(TextsContext);
  const search = node.search as BarSearch | undefined;
  // The search is the bar's first filter, held under `search` and sent as `search=`.
  const fields = useMemo((): BarField[] => {
    const listed = node.fields as BarField[];
    return search === undefined ? listed : [searchFilter(search, texts.own), ...listed];
  }, [node.fields, search?.pinned, search?.default, texts.own]);
  // Where the present values are read: the source's path as it resolves over the roots in scope.
  const base = resolveBasePath(node.basePath as BasePath, useContext(RootsContext), "'filters' basePath");
  const basePath = base.ok ? base.address : addressFailure(base.error);
  const presets = node.presets as FilterPreset[];
  // The texts of its fields and presets are this bar's: it draws them (its listings and sources are read elsewhere).
  const fieldTexts = useMemo(() => fields.map((field) => [field.label, field.type !== "dateRange" ? field.labels : field.presets?.items.map((item) => item.label)]), [fields]);
  useClockPlace([fieldTexts, presets]);
  const state = node.state as BarState;
  const declared = node.placement as Placement;
  const chosen = environment.compact && declared.compact ? declared.compact : declared;
  // A placement this renderer does not draw is drawn as the bar above the content.
  const placement: Placement = DRAWN.has(chosen.type) ? chosen : { type: "above", show: "all", controls: "direct", summary: "none" };
  const chosenOnly = placement.show === "chosen";
  // A placement that folds keeps the pinned filters and the bar's own buttons
  // outside the fold; over a bar with no filter it could fold, there is no fold.
  const folding = placement.type === "collapsible" || placement.type === "overlay";
  const folds = folding && fields.some((field) => !field.pinned && isDrawn(field));
  // The listing a bar holds puts `create` in the row holding Reset, rather than
  // on a row of its own, under every placement drawing its controls above the
  // content. A folding bar that fills stacks, and content under a condition
  // keeps what it draws.
  const content = node.content as SpecNode;
  const takesToolbar =
    placement.type !== "aside" && !(folding && node.fill === true) && content.type === "listing" && content.create != null && content.visible === undefined;
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  // What a collapsible bar starts as, at whichever width it is one.
  const declaredOpen = [declared, declared.compact].find((each) => each?.type === "collapsible")?.open ?? false;
  /** Whose pins and default a range's are, where its presets keep none of their own. */
  const ownerOf = (field: BarField) => `${id}:${barFilterKey(field)}`;
  /** What the bar holds with nothing kept: each field's default, and each range's
   *  own default, else the viewer's, else its presets', as they stand now. */
  const defaultsNow = (): Values =>
    declaredDefaults(fields, (field) =>
      startingPreset(field, currentPreferences(store, environment.prefix, field.presets, ownerOf(field)).default ?? null, {
        ...pageMoment(),
        maximumLength: field.maximumLength,
      }),
    );
  /** Whether emptying a filter keeps it, holding nothing: one with a default,
   *  so the default stays cleared, and every range, which stays cleared until Reset. */
  const keepsEmpty = (field: BarField) => field.type === "dateRange" || field.default !== undefined;
  // Only the filters of the properties the state keeps are read back and written.
  const keptFields = useMemo(() => fields.filter((field) => state.fields.includes(field.property)), [fields]);
  const keptValues = (values: Values): Values =>
    Object.fromEntries(Object.entries(values).filter(([key]) => keptFields.some((field) => barFilterKey(field) === key)));

  const kept = state.key === undefined || state.store.type === "memory" ? undefined : state.store.type;
  const storage = useMemo(() => (kept === undefined ? undefined : browserStorage(kept)), [kept]);
  const storedAt = state.key === undefined ? undefined : storageKey(environment.prefix, state.key);
  // Where the bar starts: the address when it carries any of the bar's keys,
  // then the store, then the declared defaults.
  const started = useMemo(() => {
    const defaults = defaultsNow();
    const addressed = state.key !== undefined && state.address ? readAddress(host.location.search, state.key, keptFields) : undefined;
    const read = storage && storedAt ? readStore(storage, storedAt, keptFields) : undefined;
    // A filter the state does not keep starts at its default whatever was kept.
    const unkept = Object.fromEntries(Object.entries(defaults).filter(([key]) => !keptFields.some((field) => barFilterKey(field) === key)));
    const kept = addressed?.values ?? read?.stored?.values;
    return {
      values: kept ? { ...unkept, ...kept } : defaults,
      open: read?.stored?.open,
      // What was kept wrongly — a range the presets no longer name — is rewritten at once.
      stale: read?.stale === true || addressed?.dropped === true,
    };
  }, []);

  // What the controls show, and what the tables are asked for.
  const [draft, setDraft] = useState<Values>(started.values);
  const [applied, setApplied] = useState<Values>(started.values);
  // The fold state the user chose; until then, the placement's own.
  const [chosenOpen, setChosenOpen] = useState<boolean | undefined>(started.open);
  const [overlayOpen, setOverlayOpen] = useState(false);
  // The filters taken off show whose declared default was cleared with them:
  // holding nothing is what records the cleared default, so it cannot also
  // say that the filter is on show.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(
    () => new Set(fields.filter((field) => keepsEmpty(field) && started.values[barFilterKey(field)]?.length === 0).map(barFilterKey)),
  );
  const toggle = useRef<HTMLButtonElement | null>(null);
  const latest = useRef(draft);
  latest.current = draft;
  // The settle rule every entered value follows: under `apply: typing` typed text applies after the pause.
  const settling = useMemo(() => new Settling(() => setApplied((current) => (sameValues(current, latest.current) ? current : latest.current))), []);
  useEffect(() => () => settling.cancel(), []);

  const apply = () => settling.now();
  const change = (next: Values, how: "choice" | "typed" | "command") => {
    latest.current = next;
    setDraft(next);
    // A command acts on the whole bar as it then stands, whatever waits in it.
    if (how === "command") return apply();
    if (node.apply === "button") return;
    if (how === "choice" || node.apply === "typing") settling.change(how);
  };
  const commit = () => {
    if (node.apply !== "button") apply();
  };
  const set = (field: BarField, values: string[], how: "choice" | "typed") => change({ ...draft, [barFilterKey(field)]: values }, how);
  /** Empty some filters. One with a declared default is kept, holding nothing —
   *  that is what says the default was cleared; any other is forgotten. */
  const clear = (cleared: BarField[], how: "choice" | "command") => {
    const next = { ...draft };
    for (const field of cleared) {
      if (keepsEmpty(field)) next[barFilterKey(field)] = [];
      else delete next[barFilterKey(field)];
    }
    change(next, how);
  };
  const remove = (members: BarField[]) => {
    setRemoved(new Set([...removed, ...members.map(barFilterKey)]));
    clear(members, "choice");
  };

  // Every change is written to the store; an entry the store held wrongly is
  // rewritten as soon as it was read.
  const written = useRef(false);
  const refused = useRef(false);
  useEffect(() => {
    const first = !written.current;
    written.current = true;
    if (first && !started.stale) return;
    if (!storage || !storedAt || !kept || refused.current) return;
    // A store that takes nothing is left alone from then on: the bar is in memory.
    refused.current = !writeStore(storage, kept, storedAt, { values: keptValues(applied), open: chosenOpen ?? declaredOpen });
  }, [applied, chosenOpen]);
  const params = useMemo(() => [...outer, ...paramsOf(fields, applied)], [outer, fields, applied]);
  const held = (field: BarField) => draft[barFilterKey(field)] ?? [];
  // The chosen records of the fields offering records, labelled for the chips and the controls.
  const valueFields = fields.filter((field): field is FilterField => field.type !== "dateRange");
  const sources = useMemo(
    () => Object.fromEntries(valueFields.flatMap((field) => (field.options ? [[barFilterKey(field), field.options] as [string, OptionSourceSpec]] : []))),
    [fields],
  );
  const chosenLabels = useRelatedLabels(
    sources,
    Object.fromEntries(valueFields.filter((field) => field.options).map((field) => [barFilterKey(field), held(field).map((value) => typedValue(field.schema, value))])),
  );
  /** Where a present field's values are read: the bar's collection, under
   *  every filter applied around and in the bar but the field's own. */
  const facetOf = (field: BarField) => ({
    basePath,
    filters: [...outer, ...paramsOf(fields.filter((other) => barFilterKey(other) !== barFilterKey(field)), applied)],
  });
  const offShow = (field: BarField) => removed.has(barFilterKey(field)) && held(field).length === 0;
  const onShow = (group: Group) =>
    !chosenOnly || group.members.some((index) => fields[index].pinned || (barFilterKey(fields[index]) in draft && !offShow(fields[index])));
  const pinned = (group: Group) => group.members.some((index) => fields[index].pinned);
  const groups = groupsOf(fields);
  const shown = groups.filter(onShow);
  const hidden = groups.filter((group) => !onShow(group));
  const count = activeCount(fields, draft);

  /** A range of days: its arrows and trigger, the trigger being the chip where the bar draws chips. */
  const range = (field: RangeFilterField, index: number, active: string | undefined) => {
    const values = held(field);
    const heldNow = heldRange(field, values);
    const summary = heldNow === null ? text(field.label) : say("filterGroupSummary", { label: text(field.label), summary: valuesOf(field, values) });
    return (
      <DateRangeControl
        id={`${id}-${index}`}
        label={text(field.label)}
        entry={field}
        owner={ownerOf(field)}
        held={heldNow}
        days={shownDays(field, heldNow, pageMoment())}
        invalid={rangeInvalid(field, values)}
        {...(placement.controls === "chips" ? { chip: { text: summary, active } } : {})}
        onChange={(next) => set(field, next === null ? [] : [writeHeldRange(next)], "choice")}
      />
    );
  };
  const filter = (group: Group) => {
    const members = group.members.map((index) => fields[index]);
    const active = members.some((field) => held(field).length > 0) ? "true" : undefined;
    const only = members[0];
    if (only.type === "dateRange") {
      const control = range(only, group.members[0], active);
      // A range longer than `warnLongerThan` is warned of, never refused.
      const chosen = heldRange(only, held(only));
      const at = pageMoment();
      const span = chosen === null ? undefined : spanOf(only, chosen, at);
      const limit = only.warnLongerThan;
      const warning = limit && span?.from && span.to && !rangeInvalid(only, held(only)) && rangeLongerThan(span, limit, at.timeZone) && (
        <span data-telo-part="field-warning">{say(LONGER_THAN[limit.unit], { count: limit.count })}</span>
      );
      if (placement.controls === "chips") {
        return (
          <Fragment key={group.members[0]}>
            {control}
            {warning}
          </Fragment>
        );
      }
      return (
        <div key={group.members[0]} data-telo-part="filter" data-active={active}>
          <label data-telo-part="filter-label" htmlFor={`${id}-${group.members[0]}`}>
            {text(group.label)}
          </label>
          {control}
          {warning}
          {chosenOnly && !only.pinned && (
            <button data-telo-part="filter-remove" data-size={step} type="button" aria-label={say("remove", { label: text(group.label) })} onClick={() => remove(members)}>
              <Icon name="remove" />
            </button>
          )}
        </div>
      );
    }
    const values = members as FilterField[];
    const control = (field: FilterField, index: number, operator?: string) => (
      <FilterControl
        field={field}
        id={`${id}-${index}`}
        name={operator ? say("filterControl", { label: text(field.label), operator }) : undefined}
        values={held(field)}
        onChange={(next, how) => set(field, next, how)}
        onCommit={commit}
        facet={facetOf(field)}
        labels={chosenLabels}
        source={barFilterKey(field)}
      />
    );
    const drawn = (
      <div data-telo-part="filter" data-active={active}>
        <label data-telo-part="filter-label" htmlFor={`${id}-${group.members[0]}`}>
          {text(group.label)}
        </label>
        {values.length === 1 ? (
          control(values[0], group.members[0])
        ) : (
          <div data-telo-part="filter-group">
            {values.map((field, position) => {
              const operator = caption(field.operator);
              return (
                <div key={field.operator} data-telo-part="filter-bound">
                  <span data-telo-part="filter-caption">{operator}</span>
                  {control(field, group.members[position], operator)}
                </div>
              );
            })}
          </div>
        )}
        {chosenOnly && !pinned(group) && (
          <button data-telo-part="filter-remove" data-size={step} type="button" aria-label={say("remove", { label: text(group.label) })} onClick={() => remove(members)}>
            <Icon name="remove" />
          </button>
        )}
      </div>
    );
    if (placement.controls !== "chips") return <Fragment key={group.members[0]}>{drawn}</Fragment>;
    const summary = values
      .filter((field) => held(field).length > 0)
      .map((field) => (values.length > 1 ? `${caption(field.operator)} ` : "") + valuesOf(field, held(field)))
      .join(", ");
    return (
      <FilterChip key={group.members[0]} active={active} label={summary === "" ? text(group.label) : say("filterGroupSummary", { label: text(group.label), summary })}>
        {drawn}
      </FilterChip>
    );
  };
  // What folds, and what stays beside the toggle whatever is folded.
  const inside = folding ? shown.filter((group) => !pinned(group)) : shown;
  const outside = folding ? shown.filter(pinned) : [];
  const bar: ReactNode = (
    <>
      {inside.map(filter)}
      {chosenOnly && hidden.length > 0 && (
        <AddFilter
          items={hidden.map((group) => ({ key: String(group.members[0]), label: text(group.label) }))}
          onAdd={(chosen) => {
            // On show, holding nothing.
            const group = hidden.find((each) => String(each.members[0]) === chosen);
            if (!group) return;
            const keys = group.members.map((index) => barFilterKey(fields[index]));
            setRemoved(new Set([...removed].filter((key) => !keys.includes(key))));
            const next = { ...draft };
            for (const key of keys) next[key] ??= [];
            change(next, "choice");
          }}
        />
      )}
    </>
  );
  // What acts on the whole bar is never folded away: whatever is pending, it is in reach.
  const actions: ReactNode = (
    <>
      {node.apply === "button" && (
        <button data-telo-part="filters-apply" data-size={step} type="button" onClick={apply}>
          {say("apply")}
        </button>
      )}
      <button data-telo-part="filters-reset" data-size={step} type="button" onClick={() => change(defaultsNow(), "command")}>
        {say("reset")}
        <Icon name="reset" />
      </button>
    </>
  );

  // A filter overlay is a surface like any other: its own compact surface and
  // its address are honoured, the address with nothing to name but "open".
  const surface = placement.type === "overlay" ? (placement.surface as SurfaceSpec) : undefined;
  const address = surface?.address?.name;
  const overlayShown = address === undefined ? overlayOpen : openValue(host.location.search, address) === "";
  const openOverlay = () => {
    if (address === undefined) setOverlayOpen(true);
    else store.open(address, "", [address]);
  };
  const closeOverlay = () => {
    if (address === undefined) setOverlayOpen(false);
    else store.close(address);
  };

  // The address says what is applied, in the entry it is in: it is replaced,
  // never pushed. The store carries it through a close and a step in history.
  useEffect(() => {
    if (state.key === undefined || !state.address) return;
    const location = store.snapshot().location;
    const search = writeAddress(location.search, state.key, keptFields, applied);
    if (search.slice(1) !== new URLSearchParams(location.search).toString()) host.navigate(location.path + search + location.hash, { replace: true });
  }, [applied]);

  const folded = folds && (
    <button
      data-telo-part="filters-toggle"
      data-size={step}
      type="button"
      ref={toggle}
      aria-expanded={placement.type === "collapsible" ? (chosenOpen ?? declaredOpen) : undefined}
      aria-controls={placement.type === "collapsible" ? `${id}-bar` : undefined}
      onClick={() => (placement.type === "collapsible" ? setChosenOpen(!(chosenOpen ?? declaredOpen)) : openOverlay())}
    >
      <Icon name="filter" />
      {say("filters")}
      {count > 0 && <span data-telo-part="filters-count">{count}</span>}
    </button>
  );

  const createRow = takesToolbar && <div data-telo-part="listing-toolbar" ref={setToolbar} />;
  const boxed = placement.type === "searchBox";
  const chosenPreset = activePreset(presets, draft);
  const PresetGroup = presets.length > 0 ? control("OptionGroup") : undefined;
  return (
    <div
      ref={anchorRef(node)}
      data-telo-part="filters"
      data-size={step}
      data-state="idle"
      data-placement={placement.type}
      data-side={placement.side}
      data-pending={sameValues(draft, applied) ? undefined : "true"}
      data-fill={fillAttribute(node)}
      data-style={styleAttribute(node.style)}
    >
      {PresetGroup && !boxed && (
        <PresetGroup
          size={step}
          id={`${id}-presets`}
          label={say("presets")}
          invalid={false}
          required={false}
          disabled={false}
          parts={{ root: "filters-presets", option: "filters-preset" }}
          multiple={false}
          options={presets.map((preset, index) => ({ key: String(index), label: text(preset.label) }))}
          value={chosenPreset === -1 ? [] : [String(chosenPreset)]}
          // A preset is a command; choosing the chosen one again leaves the bar as it is.
          onChange={([chosen]) => chosen !== undefined && change(withPreset(presets, presets[Number(chosen)], draft), "command")}
        />
      )}
      {outside.map(filter)}
      {folded}
      {folding && actions}
      {folding && createRow}
      {folding && !folds ? null : placement.type === "collapsible" ? (
        // A disclosure: the toggle shows and hides the bar, which stays mounted with what it holds.
        <div data-telo-part="filters-bar" id={`${id}-bar`} data-state={(chosenOpen ?? declaredOpen) ? "open" : "closed"} hidden={!(chosenOpen ?? declaredOpen)}>
          {bar}
        </div>
      ) : surface ? (
        overlayShown && (
          <Surface spec={environment.compact && surface.compact ? surface.compact : surface} title={say("filters")} anchor={toggle} onClose={closeOverlay}>
            <div data-telo-part="filters-bar">{bar}</div>
            <div data-telo-part="form-actions">
              <button data-telo-part="submit" data-size={step} type="button" onClick={closeOverlay}>
                {say("done")}
              </button>
            </div>
          </Surface>
        )
      ) : boxed ? (
        <div data-telo-part="filters-bar">
          <SearchBox
            id={id}
            fields={fields}
            placeholder={placement.placeholder as WireText}
            presets={presets}
            draft={draft}
            caption={caption}
            valuesOf={valuesOf}
            change={change}
            clear={clear}
            facetOf={facetOf}
            actions={actions}
          />
          {createRow}
        </div>
      ) : (
        <div data-telo-part="filters-bar">
          {bar}
          {actions}
          {createRow}
        </div>
      )}
      {placement.summary === "chips" && (
        <div data-telo-part="filters-summary">
          {fields
            .filter((field) => isDrawn(field) && held(field).length > 0)
            .map((field) => (
              <span key={barFilterKey(field)} data-telo-part="summary-chip">
                {isSearch(field)
                  ? say("searchChip", { text: held(field)[0] })
                  : field.type === "dateRange"
                    ? say("filterGroupSummary", { label: text(field.label), summary: valuesOf(field, held(field)) })
                    : say("filterChip", { label: text(field.label), operator: caption(field.operator), value: valuesOf(field, held(field)) })}
                <button
                  data-telo-part="summary-chip-remove"
                  data-size={step}
                  type="button"
                  aria-label={say("clear", { label: text(field.label) })}
                  onClick={() => clear([field], "command")}
                >
                  <Icon name="remove" />
                </button>
              </span>
            ))}
        </div>
      )}
      <FilterContext.Provider value={params}>
        <div data-telo-part="filters-content">
          <ListingToolbarContext.Provider value={takesToolbar ? toolbar : undefined}>
            <Node node={content} />
          </ListingToolbarContext.Provider>
        </div>
      </FilterContext.Provider>
    </div>
  );
}
