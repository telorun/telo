import { InvokeError, isCelTimestamp, isCelUint, type ResourceContext } from "@telorun/sdk";
import type { DateRangePreset } from "@telorun/ui";
import { isMapping } from "./document-text.js";
import { pointerOf } from "./json-pointer.js";
import { plainValue } from "./plain-value.js";
import { COMMON_PERIODS, isPeriodName, periodEnd, type Calendar } from "./period-presets.js";

/** What a parameter holds; an integer is a bigint, as an expression reads one, and null is nothing. */
export type ParameterValue = string | number | bigint | boolean | null;

/** A parameter's JSON Schema, as the dashboard writes it. */
export interface ParameterSchema {
  readonly type: "string" | "integer" | "number" | "boolean";
  readonly default?: unknown;
  readonly [keyword: string]: unknown;
}

/** The end of a period a control writes to a parameter, and the periods it knows by name. */
interface PeriodEnd {
  readonly end: "from" | "to";
  readonly presets: readonly DateRangePreset[];
  /** The period shown at first, as the control names it, and as its shared list does. */
  readonly default: string | null;
  readonly listDefault: string | null;
}

/** A control as a page offers it. */
export interface PageControl {
  /** As the dashboard declares it. */
  readonly declaration: Readonly<Record<string, unknown>>;
  /** The parameters it writes: one, or a period's `from` and `to`. */
  readonly parameters: readonly { readonly name: string; readonly schema: ParameterSchema }[];
  /**
   * What it starts at: a value, null for nothing, or of a period the name of a
   * preset — or the instants of its two ends, where they start at different ones.
   */
  readonly default: string | number | boolean | null | { readonly from: string | null; readonly to: string | null };
  /** The periods it offers by name; none on a control of another kind. */
  readonly presets: readonly DateRangePreset[];
}

/** Something no rule could see, being computed, by the place and the code its rule reports. */
export interface UnmetRule {
  readonly pointer: string;
  readonly rule: "UI_DATE_RANGE_PRESET_UNKNOWN" | "DASHBOARD_PARAMETER_CONTROL_DUPLICATE" | "DASHBOARD_PARAMETER_DEFAULT_INVALID" | "DASHBOARD_PARAMETER_UNKNOWN";
  readonly message: string;
}

/**
 * The parameters of one dashboard, and the one place a request's are resolved:
 * an absent one is its default, an empty one is cleared, and one that does not
 * fit its declaration, or names a period nobody offers, counts as absent.
 */
export class DashboardParameters {
  readonly schemas: Readonly<Record<string, ParameterSchema>>;
  private readonly periods = new Map<string, PeriodEnd>();
  private readonly written: readonly { readonly declaration: Readonly<Record<string, unknown>>; readonly names: readonly string[] }[];
  private readonly periodControls: { readonly pointer: string; readonly presets: readonly DateRangePreset[]; readonly default: string | null }[] = [];

  constructor(
    declaration: Readonly<Record<string, unknown>>,
    /** Whether a value, as plain JSON, satisfies a schema. */
    private readonly fits: (schema: ParameterSchema, value: unknown) => boolean,
  ) {
    this.schemas = (declaration.parameters ?? {}) as Record<string, ParameterSchema>;
    const controls = (declaration.controls ?? []) as Record<string, unknown>[];
    this.written = controls.map((control) => ({ declaration: control, names: [control.parameter, control.from, control.to].filter((name): name is string => typeof name === "string") }));
    for (const [index, control] of controls.entries()) {
      if (typeof control.from !== "string" || typeof control.to !== "string") continue;
      const offered = isMapping(control.presets) ? (control.presets as { items: DateRangePreset[]; default?: string | null }) : undefined;
      const presets = offered?.items ?? COMMON_PERIODS;
      const chosen = (control.default ?? null) as string | null;
      this.periodControls.push({ pointer: `/controls/${index}`, presets, default: chosen });
      for (const end of ["from", "to"] as const) {
        if (this.periods.has(control[end] as string)) continue;
        this.periods.set(control[end] as string, { end, presets, default: chosen, listDefault: offered?.default ?? null });
      }
    }
  }

  /** Each control in order, with what it starts at in a request's days. */
  controls(calendar: Calendar): PageControl[] {
    return this.written.map(({ declaration, names }) => {
      const parameters = names.map((name) => ({ name, schema: this.schemas[name]! }));
      const period = this.periods.get(names[0]!);
      if (!period || names.length !== 2) return { declaration, parameters, default: plainValue(this.valueOf(names[0]!, undefined, calendar)) as PageControl["default"], presets: [] };
      const [from, to] = names.map((name) => this.startOf(name, calendar)) as [unknown, unknown];
      const { presets } = period;
      if (from === to && (from === undefined || isPeriodName(from as string))) return { declaration, parameters, default: (from ?? null) as string | null, presets };
      const end = (name: string) => plainValue(this.valueOf(name, undefined, calendar)) as string | null;
      return { declaration, parameters, default: { from: end(names[0]!), to: end(names[1]!) }, presets };
    });
  }

  /** What no rule could see, being computed, or a default held to a keyword no rule reads. */
  unmet(): UnmetRule[] {
    const unmet: UnmetRule[] = [];
    const written = this.written.flatMap(({ names }) => names);
    for (const [index, { names }] of this.written.entries()) {
      const pointer = `/controls/${index}`;
      if (!names.every((name) => Object.hasOwn(this.schemas, name))) {
        const declared = Object.keys(this.schemas).join(", ");
        unmet.push({ pointer, rule: "DASHBOARD_PARAMETER_UNKNOWN", message: `This part names a parameter the dashboard does not declare. It declares ${declared}.` });
      }
      if (names.every((name) => written.indexOf(name) === written.lastIndexOf(name))) continue;
      unmet.push({
        pointer,
        rule: "DASHBOARD_PARAMETER_CONTROL_DUPLICATE",
        message: "The control writes a parameter another control writes too. Give each control a parameter of its own.",
      });
    }
    for (const { pointer, presets, default: chosen } of this.periodControls) {
      if (chosen === null || presets.some(({ name }) => name === chosen)) continue;
      unmet.push({
        pointer,
        rule: "UI_DATE_RANGE_PRESET_UNKNOWN",
        message: `The control starts at the period '${chosen}', which it does not offer. It offers ${presets.map(({ name }) => name).join(", ")}. Name one of these, or remove \`default\`.`,
      });
    }
    for (const [name, schema] of Object.entries(this.schemas)) {
      const { default: written } = schema;
      if (written == null || this.offered(name, written) || this.fits(schema, plainValue(written))) continue;
      unmet.push({
        pointer: pointerOf(["parameters", name]),
        rule: "DASHBOARD_PARAMETER_DEFAULT_INVALID",
        message: `The parameter '${name}' has the default ${JSON.stringify(plainValue(written))}, which does not fit it. Write a value its schema takes, or a period its \`DateRangeControl\` offers.`,
      });
    }
    return unmet;
  }

  /** Every parameter's value for one request, whose `given` are texts as an address holds them or values already typed. */
  resolve(given: Readonly<Record<string, unknown>>, calendar: Calendar): Record<string, ParameterValue> {
    const unknown = Object.keys(given).filter((name) => !Object.hasOwn(this.schemas, name));
    if (unknown.length > 0) {
      const known = Object.keys(this.schemas);
      throw new InvokeError(
        "ERR_INPUT_INVALID",
        `The dashboard has no parameter ${unknown.join(", ")}. It has ${known.join(", ") || "none"}.`,
        { issues: unknown.map((name) => ({ pointer: pointerOf(["parameters", name]), keyword: "additionalProperties", params: { additionalProperty: name } })) },
      );
    }
    return Object.fromEntries(Object.keys(this.schemas).map((name) => [name, this.valueOf(name, given[name], calendar)]));
  }

  private valueOf(name: string, given: unknown, calendar: Calendar): ParameterValue {
    if (given === null || given === "") return null;
    const read = given === undefined ? undefined : this.read(name, given, calendar);
    if (read !== undefined) return read;
    const start = this.startOf(name, calendar);
    return start === undefined ? null : this.read(name, start, calendar)!;
  }

  /** What a parameter starts at, as it is written: the nearest to its own control first, a list many controls share last. */
  private startOf(name: string, calendar: Calendar): unknown {
    const period = this.periods.get(name);
    return [period?.default, this.schemas[name]!.default, period?.listDefault].find((each) => each != null && this.read(name, each, calendar) !== undefined);
  }

  /** The value as its parameter holds it; undefined where it does not fit. */
  private read(name: string, given: unknown, calendar: Calendar): ParameterValue | undefined {
    const schema = this.schemas[name]!;
    const period = this.periods.get(name);
    if (period && typeof given === "string" && isPeriodName(given)) {
      const preset = this.offered(name, given);
      return preset && periodEnd(preset, period.end, calendar);
    }
    const value = typed(schema, given);
    return value !== undefined && this.fits(schema, plainValue(value)) ? value : undefined;
  }

  private offered(name: string, given: unknown): DateRangePreset | undefined {
    return this.periods.get(name)?.presets.find((preset) => preset.name === given);
  }
}

/** The parameters of a dashboard assembled, each held to its schema by the runtime's own validator. */
export const parametersOf = (declaration: Readonly<Record<string, unknown>>, ctx: Pick<ResourceContext, "createSchemaValidator">): DashboardParameters =>
  new DashboardParameters(declaration, (schema, value) => ctx.createSchemaValidator(schema).isValid(value));

const INTEGER = /^[+-]?\d+$/;
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const INT64 = 2n ** 63n;

/** A value of a parameter's type out of one given as that, or as text. */
function typed({ type }: ParameterSchema, given: unknown): Exclude<ParameterValue, null> | undefined {
  const value = isCelUint(given) ? given.value : given;
  switch (type) {
    case "boolean":
      return value === true || value === "true" ? true : value === false || value === "false" ? false : undefined;
    case "integer": {
      const whole = typeof value === "bigint" ? value : typeof value === "string" ? INTEGER.test(value) : Number.isInteger(value);
      if (whole === false) return undefined;
      const integer = BigInt(value as string | number | bigint);
      return integer >= -INT64 && integer < INT64 ? integer : undefined;
    }
    case "number": {
      const number = typeof value === "bigint" || (typeof value === "string" && NUMBER.test(value)) ? Number(value) : value;
      return typeof number === "number" && Number.isFinite(number) ? number : undefined;
    }
    default:
      return isCelTimestamp(value) ? (plainValue(value) as string) : typeof value === "string" ? value : undefined;
  }
}

/** The schema an expression reads a parameter by: any may be cleared. */
export function nullableParameterSchema({ default: _default, ...schema }: ParameterSchema): Record<string, unknown> {
  return { ...schema, type: [schema.type, "null"], ...(Array.isArray(schema.enum) && { enum: [...schema.enum, null] }) };
}
