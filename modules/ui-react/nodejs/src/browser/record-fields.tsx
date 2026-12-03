import { useContext, useMemo, type ReactNode } from "react";
import { useClockPlace } from "./clock-site.js";
import type { Option, Semantics } from "../contract/ui-react-controls.js";
import { holds, type Binding } from "./delegated.js";
import { extendRoots, type Roots } from "./scope.js";
import { MultiSelectList, SelectList } from "./choice-lists.js";
import { DateRangeControl, pageToday } from "./date-range-control.js";
import { daysOf, presetNames, type PresetsSpec, type RangeEntrySpec } from "./date-range-entry.js";
import { isDay, rangeLongerThan, readKeptRange, type DayRange, type HeldRange, type LengthUnit, type RangeLength, type RequiredEnds } from "./date-ranges.js";
import { useStep } from "./control-size.js";
import { useControls } from "./effective-controls.js";
import { optionKey, useChosenOptions, useOptionPages, type OptionSourceSpec } from "./option-source.js";
import { Picker } from "./picker.js";
import { issuePlace, issueText, problemOf } from "./problem-details.js";
import { RendererContext } from "./renderer-context.js";
import type { SurfaceSpec } from "./surface.js";
import { findingText, labelFor, useSay, useText, type Say, type ValueLabel, type WireText } from "./texts.js";
import type { ChangeKind } from "./typing-pause.js";
import { plainTypes, validate, type JsonSchema } from "./validation.js";

/** The text warning of a range longer than its limit, by unit. */
export const LONGER_THAN: Record<LengthUnit, string> = {
  day: "rangeLongerThanDays",
  week: "rangeLongerThanWeeks",
  month: "rangeLongerThanMonths",
  quarter: "rangeLongerThanQuarters",
  year: "rangeLongerThanYears",
};

/** One field of a record being entered, as the page document says: tagged by
 *  `type`, drawn while `visible` holds, in the group it names. */
export interface Field {
  type: "input" | "choice" | "picker" | "dateRange";
  property: string;
  label: WireText;
  /** Drawn under the control as its hint. */
  description?: WireText | null;
  /** What each value the model labels is shown as. */
  labels?: ValueLabel[];
  group?: string;
  visible?: Binding;
  control?: "auto" | "select" | "options" | "toggle" | "slider" | "tags";
  options?: OptionSourceSpec;
  surface?: SurfaceSpec;
  /** A date range's presets, or null where it names none. */
  presets?: PresetsSpec | null;
  /** The preset a date range starts at, written by its author; null where none is. */
  default?: string | null;
  maximumLength?: RangeLength;
  warnLongerThan?: RangeLength;
  weekNumbers?: boolean;
}

/** A date range field's entry, every member filled. */
export const rangeEntry = (field: Field): RangeEntrySpec => ({
  presets: field.presets ?? null,
  default: field.default ?? null,
  ...(field.maximumLength ? { maximumLength: field.maximumLength } : {}),
  ...(field.warnLongerThan ? { warnLongerThan: field.warnLongerThan } : {}),
  weekNumbers: field.weekNumbers ?? false,
  // The page document fills a range's surface.
  surface: field.surface!,
});

/** What a date range field holds while values are entered: what it was chosen
 *  as — a preset's name, or two days — and the days that comes to, resolved
 *  when the form starts and when it is chosen, `""` for an open end. */
export interface RangeValue {
  held: HeldRange | null;
  from: string;
  to: string;
}

/** Which members of the range the property requires. */
export const requiredEnds = (schema: JsonSchema): RequiredEnds => {
  const required = Array.isArray(schema.required) ? schema.required : [];
  return { from: required.includes("from"), to: required.includes("to") };
};

/** A date range as a form keeps it: the name, or `{ from, to }` with each day it holds. */
function keptRange(value: RangeValue): unknown {
  if (value.held === null) return undefined;
  if (typeof value.held === "string") return value.held;
  return { ...(value.held.from !== null ? { from: value.held.from } : {}), ...(value.held.to !== null ? { to: value.held.to } : {}) };
}

/** A stored range ending before it starts, held as it is so the field shows it
 *  invalid and a save is refused, never silently cleared; a kept value read
 *  back is held to `keepable` before it gets here. */
function reversedRange(value: unknown): DayRange | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const { from, to, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || !isDay(from) || !isDay(to) || from <= to) return null;
  return { from, to };
}

/** What a date range field shows for a value kept or edited: a preset's name
 *  resolved today, or two days as they are. */
function enteredRange(value: unknown, field: Field): RangeValue {
  const entry = rangeEntry(field);
  const held = readKeptRange(value, presetNames(entry)) ?? reversedRange(value);
  const days: DayRange | undefined = held === null ? undefined : daysOf(entry, held, pageToday());
  return { held, from: days?.from ?? "", to: days?.to ?? "" };
}

/** A labelled section of a form, drawn while `visible` holds. */
export interface Group {
  name: string;
  label: WireText;
  description?: WireText;
  visible?: Binding;
}

type Widget =
  | "checkbox"
  | "switch"
  | "select"
  | "multiselect"
  | "single-options"
  | "options"
  | "slider"
  | "number"
  | "date"
  | "datetime-local"
  | "time"
  | "textarea"
  | "text"
  | "tags";

const itemsOf = (schema: JsonSchema): JsonSchema =>
  schema.items !== null && typeof schema.items === "object" && !Array.isArray(schema.items) ? schema.items : {};

const isList = (schema: JsonSchema) => plainTypes(schema).join() === "array";

/** The control a property is entered with, from what the model says it is. */
export function controlFor(schema: JsonSchema): Widget {
  const types = plainTypes(schema);
  // A list is entered whole: chosen from its items' values, or typed one item at a time.
  if (types.includes("array")) return Array.isArray(itemsOf(schema).enum) ? "options" : "tags";
  if (types.includes("boolean")) return "checkbox";
  if (Array.isArray(schema.enum)) return "select";
  if (types.includes("number") || types.includes("integer")) return "number";
  if (schema.format === "date") return "date";
  if (schema.format === "date-time") return "datetime-local";
  if (schema.format === "time") return "time";
  // Multi-line only where the model says the text is a document.
  if (typeof schema.contentMediaType === "string" && schema.contentMediaType.startsWith("text/")) return "textarea";
  return "text";
}

/** The control an input field is drawn with: the one it names, or the one the model calls for. */
function widgetOf(field: Field, schema: JsonSchema): Widget {
  const many = isList(schema);
  switch (field.control) {
    case "select":
      return many ? "multiselect" : "select";
    case "options":
      return many ? "options" : "single-options";
    case "toggle":
      return "switch";
    case "slider":
      return "slider";
    case "tags":
      return "tags";
    default:
      return controlFor(schema);
  }
}

/** What a list or a single value is chosen from: the listed values, or yes and no. */
function listedValues(element: JsonSchema): unknown[] {
  return Array.isArray(element.enum) ? element.enum : plainTypes(element).includes("boolean") ? [true, false] : [];
}

/** What a value is shown as among the options: its label, yes or no, or its text. */
export type ShowValue = (value: unknown) => string;

/** The options a list or a single value is chosen from, each shown as `show` says. */
function listedOptions(element: JsonSchema, show: ShowValue = String): { value: unknown; option: Option }[] {
  return listedValues(element).map((value) => ({ value, option: { key: String(value), label: show(value) } }));
}

/** How a field shows a value of its property: the label the model gives it,
 *  yes or no, or its text. */
export function useShowValue(labels: readonly ValueLabel[] | undefined): ShowValue {
  useClockPlace([labels]);
  const text = useText();
  const say = useSay();
  return (value) => {
    const label = labelFor(labels, value);
    if (label) return text(label);
    return typeof value === "boolean" ? say(value ? "yes" : "no") : String(value);
  };
}

/** What the controls hold, by property. */
export type EnteredValues = Record<string, unknown>;

const pad = (value: number) => String(value).padStart(2, "0");

const chosenOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]);

/** What a control shows for a stored value. */
function entered(value: unknown, field: Field, schema: JsonSchema): unknown {
  if (field.type === "choice" || field.type === "picker") return chosenOf(value);
  if (field.type === "dateRange") return enteredRange(value, field);
  const widget = widgetOf(field, schema);
  if (widget === "options" || widget === "tags" || widget === "multiselect") {
    const items = itemsOf(schema);
    // A boolean item has no control of its own: it is typed as its text.
    const text = (item: unknown) => (item === null || item === undefined ? "" : typeof item === "boolean" ? String(item) : (entered(item, { ...field, control: "auto" }, items) as string));
    return Array.isArray(value) ? value.map(text) : [];
  }
  if (widget === "checkbox" || widget === "switch") return value === true;
  if (value === null || value === undefined) return "";
  if (widget === "datetime-local") {
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  return String(value);
}

/** One typed item of a list, as the type its `items` declare. Text that is no
 *  value of that type is kept as typed, for validation to refuse. */
function storedItem(text: string, items: JsonSchema): unknown {
  const widget = controlFor(items);
  if (widget === "checkbox") return text === "true" ? true : text === "false" ? false : text;
  if (widget === "number") return Number.isNaN(Number(text)) ? text : Number(text);
  // The field stands for the item's type alone; its label is never read.
  return stored(text, { type: "input", property: "", label: { message: [], lang: "und" }, control: "auto" }, items);
}

/** The value sent for what a control holds; `undefined` leaves the property out. */
function stored(value: unknown, field: Field, schema: JsonSchema): unknown {
  if (field.type === "choice" || field.type === "picker") {
    const chosen = value as unknown[];
    if (isList(schema)) return chosen.length > 0 ? chosen : undefined;
    return chosen[0];
  }
  if (field.type === "dateRange") {
    const range = value as RangeValue;
    if (range.from === "" && range.to === "") return undefined;
    return { ...(range.from !== "" ? { from: range.from } : {}), ...(range.to !== "" ? { to: range.to } : {}) };
  }
  const widget = widgetOf(field, schema);
  if (widget === "options" || widget === "tags" || widget === "multiselect") {
    const items = itemsOf(schema);
    const held = value as string[];
    const listed = listedOptions(items);
    // Chosen options are sent in the order the model lists them.
    const list =
      widget !== "tags" && listed.length > 0
        ? listed.filter(({ option }) => held.includes(option.key)).map(({ value: chosen }) => chosen)
        : held.map((text) => storedItem(text, items));
    return list.length > 0 ? list : undefined;
  }
  if (widget === "checkbox" || widget === "switch") return value === true;
  if (value === "") return undefined;
  if (widget === "number" || widget === "slider") return Number(value);
  if (widget === "datetime-local") return new Date(String(value)).toISOString();
  if (widget === "select" || widget === "single-options") return listedOptions(schema).find(({ option }) => option.key === value)?.value;
  return value;
}

const propertyOf = (schema: JsonSchema, field: Field): JsonSchema => schema.properties?.[field.property] ?? {};

/** What each field's control holds over a record, or over none. */
export function enteredValues(schema: JsonSchema, fields: Field[], record?: Record<string, unknown>): EnteredValues {
  return Object.fromEntries(fields.map((field) => [field.property, entered(record?.[field.property], field, propertyOf(schema, field))]));
}

/** The values a form keeps — in the address or a store — for what the fields
 *  hold: as the record sends them, but a date range as it was chosen. */
export function keptRecord(schema: JsonSchema, fields: Field[], values: EnteredValues): Record<string, unknown> {
  const record = enteredRecord(schema, fields, values);
  for (const field of fields) {
    if (field.type !== "dateRange") continue;
    const kept = keptRange(values[field.property] as RangeValue);
    if (kept === undefined) delete record[field.property];
    else record[field.property] = kept;
  }
  return record;
}

/** Whether two sets of entered values hold the same in every field. */
export function sameValues(fields: Field[], a: EnteredValues, b: EnteredValues): boolean {
  return fields.every((field) => JSON.stringify(a[field.property]) === JSON.stringify(b[field.property]));
}

/**
 * The record sent for what the fields hold: each field that has a value, in
 * the type the model declares, over `held`. A field with no value — an empty
 * control, a list with nothing in it — is left out.
 */
export function enteredRecord(schema: JsonSchema, fields: Field[], values: EnteredValues, held: Record<string, unknown> = {}): Record<string, unknown> {
  const record = { ...held };
  for (const field of fields) {
    const value = stored(values[field.property], field, propertyOf(schema, field));
    if (value === undefined) delete record[field.property];
    else record[field.property] = value;
  }
  return record;
}

/**
 * The fields drawn now: those whose condition — and whose group's — holds over
 * the form's current `values`, every field's value in the type the model
 * declares, beside the roots in scope. A hidden field keeps what it holds.
 */
export function shownFields(
  schema: JsonSchema,
  fields: Field[],
  values: EnteredValues,
  roots: Roots = {},
  groups: Group[] = [],
): Field[] {
  const scope = extendRoots(roots, { values: enteredRecord(schema, fields, values) }, { values: schema });
  const hiddenGroups = new Set(groups.filter((group) => !holds(group.visible, scope)).map((group) => group.name));
  return fields.filter((field) => holds(field.visible, scope) && (field.group === undefined || !hiddenGroups.has(field.group)));
}

/** What the model refuses of a hidden field's property — its value is neither
 *  sent nor checked, so a property it requires — read for under the form. */
export function hiddenFindings(
  schema: JsonSchema,
  hidden: Field[],
  record: Record<string, unknown>,
  say: Say,
  text: (label: WireText) => string,
): string[] {
  const labels = new Map(hidden.map((field) => [field.property, field.label]));
  return validate(schema, record)
    .filter((finding) => labels.has(finding.path[0]))
    .map((finding) => `${text(labels.get(finding.path[0])!)}: ${say(finding.text.key, finding.text.values)}`);
}

/** What is wrong with a record, by shown field: what the model refuses of its
 *  property, and a date range that starts after it ends. A property no field
 *  shows is the API's to judge. */
export function fieldFindings(
  schema: JsonSchema,
  fields: Field[],
  record: Record<string, unknown>,
  values: EnteredValues,
  say: Say,
): Record<string, string> {
  const shown = new Set(fields.map((field) => field.property));
  const invalid: Record<string, string> = {};
  for (const field of fields) {
    const range = field.type === "dateRange" ? (values[field.property] as RangeValue | undefined) : undefined;
    if (range && range.from !== "" && range.to !== "" && range.from > range.to) invalid[field.property] = say("rangeStartsAfterEnd");
  }
  for (const finding of validate(schema, record)) {
    if (shown.has(finding.path[0])) invalid[finding.path[0]] ??= say(finding.text.key, finding.text.values);
  }
  return invalid;
}

/** A 400's problem, read for a set of fields. */
export interface Refusal {
  /** What each issue within the body at a shown field's property says. */
  byField: Record<string, string>;
  /** Every other issue, or the problem's `detail` when it carries none. */
  other: string[];
}

/** Each issue lands on the field its pointer's first segment after `/body`
 *  names — `period` for `/body/period/from` — worded as the browser's own
 *  validation words it; the rest are said under the form, by their path. */
export function refusalOf(body: unknown, fields: Field[], say: Say): Refusal {
  const shown = new Set(fields.map((field) => field.property));
  const problem = problemOf(body);
  const byField: Record<string, string> = {};
  const other: string[] = [];
  for (const issue of problem.issues) {
    const { inBody, path } = issuePlace(issue);
    const text = issueText(issue);
    if (inBody && shown.has(path[0])) byField[path[0]] ??= say(text.key, text.values);
    else other.push(findingText({ path, text }, say));
  }
  if (problem.issues.length === 0) other.push(problem.detail ?? say("recordRefused"));
  return { byField, other };
}

interface FieldsProps {
  /** What makes the controls' ids unique in the document. */
  id: string;
  schema: JsonSchema;
  fields: Field[];
  groups?: Group[];
  values: EnteredValues;
  /** The roots in scope, `values` among them: what option sources read. */
  roots: Roots;
  /** What is wrong with a field, by property. */
  errors: Record<string, string>;
  /** A field's value changed: by a choice, which is whole when it is made, or by typing. */
  onChange: (property: string, value: unknown, how: ChangeKind) => void;
  /** Typed text is meant: Enter, leaving a field, releasing a slider. */
  onCommit?: () => void;
}

const TYPED = ["number", "date", "datetime-local", "time"] as const;

/** A choice from what a source offers: a list, or options side by side. */
function Choice({ semantics, field, schema, roots, value, onChange }: ControlProps) {
  const step = useStep();
  useClockPlace([field.label]);
  const text = useText();
  const say = useSay();
  const control = useControls();
  const source = field.options!;
  const many = isList(schema);
  const pages = useOptionPages(source, roots);
  const chosen = value as unknown[];
  const shown = useChosenOptions(source, roots, chosen, pages.options, onChange);
  // The chosen ones stay listed, labelled, while their page is not read.
  const all = [...pages.options, ...shown.filter((option) => !pages.options.some((offered) => optionKey(offered.value) === optionKey(option.value)))];
  const options: Option[] = all.map((option) => ({ key: optionKey(option.value), label: option.label }));
  const valueOf = (key: string) => all.find((option) => optionKey(option.value) === key)?.value;
  const keys = chosen.map(optionKey);
  const set = (next: string[]) => onChange(next.map(valueOf).filter((each) => each !== undefined));
  if (field.control === "options") {
    const OptionGroup = control("OptionGroup");
    return (
      <>
        <OptionGroup {...semantics} label={text(field.label)} parts={{ root: "options", option: "option" }} multiple={many} options={options} value={keys} onChange={set} />
        {pages.more && (
          <button data-telo-part="options-more" data-size={step} type="button" disabled={pages.loading} onClick={pages.next}>
            {say("more")}
          </button>
        )}
      </>
    );
  }
  const list = { ...semantics, part: "select" as const, options, loading: pages.loading, hasMore: pages.more, onEndReached: pages.next };
  return many ? (
    <MultiSelectList {...list} value={keys} placeholder={say("select")} onChange={set} />
  ) : (
    <SelectList {...list} value={keys[0] ?? ""} placeholder={say("select")} noneLabel={say("none")} onChange={(next) => set(next === "" ? [] : [next])} />
  );
}

interface ControlProps {
  /** What the control forwards to the element a person focuses. */
  semantics: Semantics;
  field: Field;
  schema: JsonSchema;
  roots: Roots;
  value: unknown;
  /** A choice: whole when it is made. */
  onChange: (next: any) => void;
  /** Typed text, whole once committed or when typing pauses. */
  onType: (next: any) => void;
  onCommit: () => void;
}

/** An input field's control, as it names it or as its property calls for. */
function Input({ semantics, field, schema, value, onChange, onType, onCommit }: ControlProps) {
  useClockPlace([field.label]);
  const text = useText();
  const say = useSay();
  const show = useShowValue(field.labels);
  const { lang } = useContext(RendererContext);
  const name = text(field.label);
  const widget = widgetOf(field, schema);
  const element = isList(schema) ? itemsOf(schema) : schema;
  const options = listedOptions(element, show).map(({ option }) => option);
  const control = useControls();
  const entry = { ...semantics, name: field.property, value: String(value), onChange: onType };
  switch (widget) {
    case "checkbox": {
      const Checkbox = control("Checkbox");
      return <Checkbox {...semantics} name={field.property} checked={value === true} onChange={onChange} />;
    }
    case "switch": {
      const Switch = control("Switch");
      return <Switch {...semantics} part="switch" checked={value === true} onChange={onChange} />;
    }
    case "select":
      return <SelectList {...semantics} part="select" options={options} value={String(value)} placeholder={say("select")} noneLabel={say("none")} onChange={onChange} />;
    case "multiselect":
      return <MultiSelectList {...semantics} part="select" options={options} value={value as string[]} placeholder={say("select")} onChange={onChange} />;
    case "options":
    case "single-options": {
      const OptionGroup = control("OptionGroup");
      const many = widget === "options";
      return (
        <OptionGroup
          {...semantics}
          label={name}
          parts={{ root: "options", option: "option" }}
          multiple={many}
          options={options}
          value={many ? (value as string[]) : value === "" ? [] : [String(value)]}
          onChange={(next) => onChange(many ? next : (next[0] ?? ""))}
        />
      );
    }
    case "slider": {
      const Slider = control("Slider");
      const { minimum, maximum, multipleOf } = schema;
      return (
        <Slider
          {...semantics}
          label={name}
          part="slider"
          min={minimum}
          max={maximum}
          step={multipleOf ?? (plainTypes(schema).includes("integer") ? 1 : (maximum - minimum) / 100)}
          value={value === "" ? String(minimum) : String(value)}
          valueText={value === "" ? undefined : String(value)}
          onChange={onType}
          // Letting go is the position meant.
          onCommit={onCommit}
        />
      );
    }
    case "tags": {
      const TagsInput = control("TagsInput");
      const values = value as string[];
      return (
        <TagsInput
          {...semantics}
          parts={{ root: "tags", tag: "tag", remove: "tag-remove", input: "input" }}
          type={TYPED.find((type) => type === controlFor(itemsOf(schema))) ?? "text"}
          values={values}
          removeLabels={values.map((each) => say("remove", { label: each }))}
          onChange={onChange}
        />
      );
    }
    case "textarea": {
      const TextArea = control("TextArea");
      return <TextArea {...entry} />;
    }
    case "number": {
      const NumberInput = control("NumberInput");
      return <NumberInput {...entry} part="input" integer={plainTypes(schema).includes("integer")} onCommit={onCommit} />;
    }
    case "date": {
      const DateInput = control("DateInput");
      return <DateInput {...entry} part="input" lang={lang} onCommit={onCommit} />;
    }
    case "datetime-local": {
      const DateTimeInput = control("DateTimeInput");
      return <DateTimeInput {...entry} lang={lang} />;
    }
    case "time": {
      const TimeInput = control("TimeInput");
      return <TimeInput {...entry} lang={lang} />;
    }
    default: {
      const TextInput = control("TextInput");
      return <TextInput {...entry} part="input" type="text" onCommit={onCommit} />;
    }
  }
}

/** A date range field's control: its arrows and the trigger opening its presets
 *  and calendar. A choice resolves the days at once, which then stay as they
 *  are until the next choice, so the clock never moves what is entered. */
function DateRangeField({ semantics, field, schema, value, onChange }: ControlProps) {
  useClockPlace([field.label]);
  const text = useText();
  const entry = rangeEntry(field);
  const range = value as RangeValue;
  return (
    <DateRangeControl
      id={semantics.id}
      label={text(field.label)}
      entry={entry}
      owner={semantics.id}
      held={range.held}
      days={range.from === "" && range.to === "" ? null : { from: range.from || null, to: range.to || null }}
      requires={requiredEnds(schema)}
      invalid={semantics.invalid}
      describedBy={semantics.describedBy}
      onChange={(held) => {
        const days = held === null ? undefined : daysOf(entry, held, pageToday());
        onChange({ held, from: days?.from ?? "", to: days?.to ?? "" } satisfies RangeValue);
      }}
    />
  );
}

/** One labelled field. */
function FieldControl({ id, schema, field, values, roots, errors, onChange, onCommit }: Omit<FieldsProps, "fields" | "groups"> & { field: Field }) {
  useClockPlace([field.label, field.description]);
  const text = useText();
  const say = useSay();
  const name = text(field.label);
  const property = propertyOf(schema, field);
  const error = errors[field.property];
  const controlId = `${id}-${field.property}`;
  const value = values[field.property];
  const set = (next: unknown) => onChange(field.property, next, "choice");
  const type = (next: unknown) => onChange(field.property, next, "typed");
  const commit = () => onCommit?.();
  const range = field.type === "dateRange" ? (value as RangeValue) : undefined;
  const longer = range && range.from !== "" && range.to !== "" && field.warnLongerThan && rangeLongerThan({ from: range.from, to: range.to }, field.warnLongerThan);
  const described = field.description != null;
  const semantics: Semantics = {
    size: useStep(),
    id: controlId,
    describedBy: [described && `${controlId}-description`, error !== undefined && `${controlId}-error`].filter(Boolean).join(" ") || undefined,
    invalid: error !== undefined,
    required: Array.isArray(schema.required) && schema.required.includes(field.property),
    disabled: false,
  };
  const props: ControlProps = { semantics, field, schema: property, roots, value, onChange: set, onType: type, onCommit: commit };
  const ownLabel = field.type === "input" && ["checkbox", "switch"].includes(widgetOf(field, property));
  const label = (
    <label data-telo-part="label" htmlFor={controlId}>
      {name}
    </label>
  );
  return (
    // Leaving a field commits what was typed in it.
    <div data-telo-part="field" data-invalid={error ? "true" : undefined} onBlur={commit}>
      {!ownLabel && field.type !== "dateRange" && label}
      {field.type === "choice" ? (
        <Choice {...props} />
      ) : field.type === "picker" ? (
        <Picker
          id={controlId}
          label={name}
          source={field.options!}
          surface={field.surface!}
          many={isList(property)}
          roots={roots}
          chosen={value as unknown[]}
          invalid={error !== undefined}
          onChange={set}
        />
      ) : field.type === "dateRange" ? (
        <DateRangeField {...props} />
      ) : (
        <Input {...props} />
      )}
      {ownLabel && label}
      {described && (
        <span data-telo-part="field-description" id={`${controlId}-description`}>
          {text(field.description!)}
        </span>
      )}
      {error && (
        <span data-telo-part="field-error" id={`${controlId}-error`}>
          {error}
        </span>
      )}
      {!error && longer && (
        <span data-telo-part="field-warning">
          {say(LONGER_THAN[field.warnLongerThan!.unit], { count: field.warnLongerThan!.count })}
        </span>
      )}
    </div>
  );
}

/** A labelled control per field, each in the group it names; a group is drawn
 *  where its fields are, under its label. */
export function Fields({ groups = [], fields, ...shared }: FieldsProps) {
  const groupTexts = useMemo(() => groups.map((group) => [group.label, group.description]), [groups]);
  useClockPlace([groupTexts]);
  const text = useText();
  const drawn: ReactNode[] = [];
  for (let at = 0; at < fields.length; ) {
    const group = groups.find((each) => each.name === fields[at].group);
    if (!group) {
      drawn.push(<FieldControl key={fields[at].property} {...shared} field={fields[at]} />);
      at++;
      continue;
    }
    const members: Field[] = [];
    while (at < fields.length && fields[at].group === group.name) members.push(fields[at++]);
    drawn.push(
      <fieldset key={`group-${group.name}`} data-telo-part="field-group">
        <legend data-telo-part="field-group-label">{text(group.label)}</legend>
        {group.description !== undefined && <p data-telo-part="field-group-description">{text(group.description)}</p>}
        {members.map((field) => (
          <FieldControl key={field.property} {...shared} field={field} />
        ))}
      </fieldset>,
    );
  }
  return drawn;
}
