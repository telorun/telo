import type { DashboardReading, OpenDashboard, PageControl } from "@telorun/dashboard";
import { serializePattern, type TextRecord } from "@telorun/sdk";
import { rangeSurface, type DateRangePreset, type DateRangePresetsSpec } from "@telorun/ui";
import type { SpecNode } from "./answer-nodes.js";

/** The words of the controls no dashboard writes itself. */
export interface ControlWords {
  /** What a period control without a `label` says. */
  readonly period: TextRecord;
  /** What each period of the common list is called, by its name. */
  readonly periods: Readonly<Record<string, TextRecord>>;
}

export interface ControlSource {
  readonly open: OpenDashboard;
  readonly reading: DashboardReading;
  /** The form's id: one page may show several dashboards. */
  readonly id: string;
  readonly words: ControlWords;
  /** The address of the choices of a parameter, with the parameters it is read with. */
  choicesUrl(parameter: string, read: readonly string[]): unknown;
  /** The choices themselves, for a document no address can name; none where they cannot be read. */
  readonly choices?: (parameter: string) => Promise<readonly unknown[]>;
}

/** How many choices a page of a picker holds, and how many a preview offers. */
export const CHOICES_SHOWN = 20;

/** How many controls of a preview ask for their choices at once. */
const ASKED_AT_ONCE = 4;

type Mapping = Readonly<Record<string, unknown>>;
/** A property of the form with the field entering it. */
interface Entered {
  readonly property: string;
  readonly schema: Mapping;
  readonly field: Mapping;
  readonly writes: string | Readonly<Record<string, string>>;
}

/** The form writing a dashboard's parameters to the page's own address, a field for each control in order. */
export async function controlsForm(source: ControlSource): Promise<SpecNode> {
  const fields = source.reading.pageControls().map((control) => new PageField(source, control));
  const entered: Entered[] = [];
  for (let first = 0; first < fields.length; first += ASKED_AT_ONCE) entered.push(...(await Promise.all(fields.slice(first, first + ASKED_AT_ONCE).map((field) => field.entered()))));
  const byProperty = <T>(value: (each: Entered) => T) => Object.fromEntries(entered.map((each) => [each.property, value(each)]));
  return {
    type: "form",
    fill: false,
    id: source.id,
    parameters: byProperty(({ writes }) => writes),
    schema: { type: "object", additionalProperties: false, properties: byProperty(({ schema }) => schema) },
    record: null,
    initialValues: null,
    unsaved: "discard",
    afterSubmit: "keep",
    onSubmit: null,
    autosave: null,
    onSuccess: [],
    onFailure: [],
    clearAnswerOn: [],
    state: { address: false, store: { type: "memory" }, fields: [] },
    groups: [],
    size: null,
    fields: entered.map(({ field }) => field),
  };
}

class PageField {
  private readonly first: PageControl["parameters"][number];

  constructor(
    private readonly source: ControlSource,
    private readonly control: PageControl,
  ) {
    this.first = control.parameters[0]!;
  }

  async entered(): Promise<Entered> {
    const { kind } = this.control.declaration;
    if (kind === "Dashboards.DateRangeControl") return this.period();
    if (kind === "Dashboards.ChoiceControl") return this.source.choices ? this.offered(await this.source.choices(this.first.name)) : this.choice();
    return this.value(kind === "Dashboards.ToggleControl" ? "toggle" : "auto");
  }

  private period(): Entered {
    const { declaration, parameters, default: start } = this.control;
    const [from, to] = parameters.map(({ name }) => name) as [string, string];
    const { timeZone } = this.source.open.declaration;
    const ends = typeof start === "object" && start !== null ? Object.fromEntries(Object.entries(start).filter(([, end]) => end !== null)) : {};
    return {
      property: from,
      writes: { from, to },
      schema: {
        type: "object",
        properties: { from: shapeOf(parameters[0]!.schema), to: shapeOf(parameters[1]!.schema) },
        ...(Object.keys(ends).length > 0 && { default: ends }),
      },
      field: {
        ...this.head("dateRange"),
        presets: (declaration.presets as DateRangePresetsSpec | undefined) ?? this.commonPeriods(),
        default: typeof start === "string" ? start : null,
        weekNumbers: false,
        surface: rangeSurface(),
        ...(typeof timeZone === "string" && { timeZone }),
      },
    };
  }

  private commonPeriods(): DateRangePresetsSpec {
    const { reading, words } = this.source;
    const items = this.control.presets.map(({ name, from, to }) => ({ name, label: words.periods[name]!, from: filled(from), to: filled(to) }));
    return { items, default: null, initialPins: items.map(({ name }) => name), weekStart: reading.weekStart, state: null } as DateRangePresetsSpec;
  }

  private choice(): Entered {
    const { name, schema } = this.first;
    const read = this.source.open.outline.choiceParameters(name);
    return this.single({
      ...this.head("picker"),
      surface: rangeSurface(),
      options: {
        type: "endpoint",
        schema: { type: "object", required: ["value"], properties: { value: shapeOf(schema) } },
        value: { root: "row", path: ["value"] },
        label: { expression: "row.value", chain: { root: "row", path: ["value"] } },
        query: Object.fromEntries(read.map((each) => [each, { type: "string" }])),
        url: this.source.choicesUrl(name, read),
        pageSize: CHOICES_SHOWN,
      },
    });
  }

  private offered(choices: readonly unknown[]): Entered {
    return this.single({ ...this.head("input"), control: "auto" }, choices.length === 0 ? {} : { enum: choices });
  }

  private value(control: "auto" | "toggle"): Entered {
    const values = this.first.schema.enum;
    const labels = Array.isArray(values) ? values.filter((value) => typeof value === "string").map((value) => ({ value, label: this.words(value) })) : [];
    return this.single({ ...this.head("input"), labels, control });
  }

  private single(field: Mapping, more: Mapping = {}): Entered {
    const { name, schema } = this.first;
    const { default: start } = this.control;
    return { property: name, writes: name, schema: { ...shapeOf(schema), ...(start !== null && { default: start }), ...more }, field };
  }

  private head(type: string): Mapping {
    const { declaration, parameters } = this.control;
    const { name, schema } = this.first;
    const titled = typeof schema.title === "string" ? this.words(schema.title) : wordsOf(name, "und");
    const described = parameters.length === 1 && typeof schema.description === "string" ? this.words(schema.description) : null;
    return { type, property: name, label: declaration.label ?? (type === "dateRange" ? this.source.words.period : titled), description: described, labels: [] };
  }

  /** Words of a parameter's schema, in the language the dashboard is written in. */
  private words(text: string): TextRecord {
    return wordsOf(text, (this.source.open.declaration as { title: TextRecord }).title.lang);
  }
}

/** A bound with its offset said, as a page is sent one. */
const filled = (bound: DateRangePreset["from"]) => (typeof bound === "object" && bound !== null ? { ...bound, offset: Number(bound.offset ?? 0) } : bound);

const wordsOf = (text: string, lang: string): TextRecord => ({ text: serializePattern(text === "" ? [] : [text]), context: null, lang, computed: false });

/** What a value of a parameter is, without the words shown beside it and what it starts at. */
export const shapeOf = ({ title: _title, description: _description, default: _default, ...schema }: Mapping): Mapping => schema;
