/** PromQL's value types and the signature of every function, as Prometheus declares them. */

export type ValueType = "scalar" | "vector" | "matrix" | "string";

export interface FunctionSignature {
  args: ValueType[];
  /** 0: exactly `args`; n > 0: the last argument may be omitted or repeated up to n times; -1: unbounded. */
  variadic: number;
  returns: ValueType;
}

const V: ValueType = "vector";
const S: ValueType = "scalar";
const M: ValueType = "matrix";
const STR: ValueType = "string";

const sig = (args: ValueType[], returns: ValueType = V, variadic = 0): FunctionSignature => ({ args, variadic, returns });

const vectorMath = [
  "abs", "acos", "acosh", "asin", "asinh", "atan", "atanh", "ceil", "cos", "cosh", "deg", "exp",
  "floor", "ln", "log10", "log2", "rad", "sgn", "sin", "sinh", "sqrt", "tan", "tanh",
  "absent", "timestamp", "sort", "sort_desc",
  "histogram_avg", "histogram_count", "histogram_sum", "histogram_stddev", "histogram_stdvar",
];
const overTime = [
  "absent_over_time", "avg_over_time", "changes", "count_over_time", "delta", "deriv", "idelta",
  "increase", "irate", "last_over_time", "mad_over_time", "max_over_time", "min_over_time",
  "present_over_time", "rate", "resets", "stddev_over_time", "stdvar_over_time", "sum_over_time",
  "ts_of_last_over_time", "ts_of_max_over_time", "ts_of_min_over_time",
];
const calendar = ["day_of_month", "day_of_week", "day_of_year", "days_in_month", "hour", "minute", "month", "year"];

export const FUNCTION_SIGNATURES: ReadonlyMap<string, FunctionSignature> = new Map<string, FunctionSignature>([
  ...vectorMath.map((name) => [name, sig([V])] as const),
  ...overTime.map((name) => [name, sig([M])] as const),
  ...calendar.map((name) => [name, sig([V], V, 1)] as const),
  ["clamp", sig([V, S, S])],
  ["clamp_max", sig([V, S])],
  ["clamp_min", sig([V, S])],
  ["histogram_fraction", sig([S, S, V])],
  ["histogram_quantile", sig([S, V])],
  ["double_exponential_smoothing", sig([M, S, S])],
  ["holt_winters", sig([M, S, S])],
  ["info", sig([V, V], V, 1)],
  ["label_replace", sig([V, STR, STR, STR, STR])],
  ["label_join", sig([V, STR, STR, STR], V, -1)],
  ["pi", sig([], S)],
  ["predict_linear", sig([M, S])],
  ["quantile_over_time", sig([S, M])],
  ["round", sig([V, S], V, 1)],
  ["scalar", sig([V], S)],
  ["sort_by_label", sig([V, STR], V, -1)],
  ["sort_by_label_desc", sig([V, STR], V, -1)],
  ["time", sig([], S)],
  ["vector", sig([S])],
]);
