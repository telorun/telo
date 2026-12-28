import { InvokeError, type ResourceContext, type ResourceInstance } from "@telorun/sdk";

/** The number format a measure is written in. */
type NumberFormat = Readonly<Record<string, unknown>>;

/** A measure the dataset computes itself. `empty` is what a group with no records has, and
 *  `additive` says that its values over several groups may be added up. A backend's own kind
 *  answers the members it needs beside these. */
export interface SourceMeasure {
  computed: "source";
  empty: 0 | null;
  additive: boolean;
  format?: NumberFormat;
}

export type Aggregate = "count" | "sum" | "avg" | "min" | "max";

/** What `AggregateMeasure` declares; `field` is a name, or an expression of the source's language. */
export interface AggregateMeasure extends SourceMeasure {
  aggregate: Aggregate;
  field?: unknown;
}

export type MeasureDeclaration =
  | SourceMeasure
  | { computed: "ratio"; numerator: string; denominator: string; format?: NumberFormat }
  | { computed: "cumulative"; measure: string; over: string; format?: NumberFormat };

/** A measure as its instance answers it, recognised by this method alone. */
export interface Measure {
  measure(): MeasureDeclaration;
}

export const isMeasure = (value: unknown): value is Measure =>
  typeof value === "object" && value !== null && typeof (value as Partial<Measure>).measure === "function";

export const isAggregateMeasure = (declaration: MeasureDeclaration): declaration is AggregateMeasure =>
  declaration.computed === "source" && "aggregate" in declaration;

/** What may be added up is listed, so an aggregate that is added here is refused until admitted. */
const ADDITIVE: readonly Aggregate[] = ["count", "sum"];

const declared = <D extends MeasureDeclaration>(declaration: D): ResourceInstance & Measure => ({ measure: () => declaration });

const formatOf = ({ format }: { format?: NumberFormat }) => (format == null ? {} : { format });

export const AggregateMeasure = {
  create: async (resource: { aggregate: Aggregate; field?: unknown; format?: NumberFormat }, ctx: ResourceContext) =>
    declared<AggregateMeasure>({
      computed: "source",
      empty: resource.aggregate === "count" ? 0 : null,
      additive: ADDITIVE.includes(resource.aggregate),
      aggregate: resource.aggregate,
      ...(resource.field == null ? {} : { field: ctx.expandValue(resource.field, {}) as unknown }),
      ...formatOf(resource),
    }),
};

export const RatioMeasure = {
  create: async (resource: { numerator: string; denominator: string; format?: NumberFormat }) =>
    declared({ computed: "ratio", numerator: resource.numerator, denominator: resource.denominator, ...formatOf(resource) }),
};

export const CumulativeMeasure = {
  create: async (resource: { measure: string; over: string; format?: NumberFormat }) =>
    declared({ computed: "cumulative", measure: resource.measure, over: resource.over, ...formatOf(resource) }),
};

/** The twin of `SEMANTIC_LAYER_MEASURE_BASIS_INVALID`, for what no rule sees, and of the names the rules refuse. */
export function assertMeasureBasis(
  measures: Readonly<Record<string, MeasureDeclaration>>,
  isTime: (dimension: string) => boolean,
  owner: string,
): void {
  const basis = (name: string, of: string): MeasureDeclaration => {
    if (Object.hasOwn(measures, of)) return measures[of];
    throw new InvokeError("ERR_INVALID_VALUE", `${owner}: the measure '${name}' rests on '${of}', which it does not declare.`);
  };
  const refuse = (message: string) => {
    throw new InvokeError("ERR_SEMANTIC_LAYER_MEASURE_BASIS_INVALID", `${owner}: ${message}`);
  };
  for (const [name, declaration] of Object.entries(measures)) {
    if (declaration.computed === "ratio") {
      for (const of of [declaration.numerator, declaration.denominator]) {
        if (basis(name, of).computed === "ratio") {
          refuse(`the ratio '${name}' rests on '${of}', a ratio itself. Name measures that are none.`);
        }
      }
    } else if (declaration.computed === "cumulative") {
      const of = basis(name, declaration.measure);
      if (of.computed !== "source" || !of.additive) {
        refuse(`the cumulative measure '${name}' adds up '${declaration.measure}', which has no sum. Name a count, a sum or an increase over the window.`);
      }
      if (!isTime(declaration.over)) {
        throw new InvokeError(
          "ERR_SEMANTIC_LAYER_TIME_DIMENSION_INVALID",
          `${owner}: the cumulative measure '${name}' adds up along '${declaration.over}', which is no date or time.`,
        );
      }
    }
  }
}
