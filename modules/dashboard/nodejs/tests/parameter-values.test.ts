import { celTimestampFromMillis } from "@telorun/sdk";
import { expect, it } from "vitest";
import { DashboardParameters, type ParameterSchema } from "../src/parameter-values.js";

const schemas: Record<string, ParameterSchema> = {
  region: { type: "string", enum: ["North", "South"] },
  top: { type: "integer", default: 5 },
  target: { type: "number", default: 0.5 },
  detailed: { type: "boolean", default: false },
  since: { type: "string", format: "date-time" },
};
/** Judges an `enum` alone, the one keyword these schemas write beside their types. */
const parameters = new DashboardParameters({ parameters: schemas }, ({ enum: values }, value) => !Array.isArray(values) || values.includes(value));
const calendar = { timeZone: "UTC", weekStart: "monday", now: 0 } as const;
const defaults = { region: null, top: 5n, target: 0.5, detailed: false, since: null };

it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
  ["nothing given is each default, or nothing", {}, {}],
  ["texts of an address are read as their parameters' types", { region: "North", top: "7", target: "1.5", detailed: "true" }, { region: "North", top: 7n, target: 1.5, detailed: true }],
  ["values already typed are taken", { top: 7, target: 2, detailed: true, since: celTimestampFromMillis(0) }, { top: 7n, target: 2, detailed: true, since: "1970-01-01T00:00:00Z" }],
  ["an empty or null one is cleared", { top: "", target: null }, { top: null, target: null }],
  ["one of the wrong type is as absent", { region: 4, top: "7.5", target: "much", detailed: "yes" }, {}],
  ["one its schema refuses is as absent", { region: "West" }, {}],
  ["an integer past int64 is as absent", { top: "9223372036854775808" }, {}],
])("%s", (_name, given, expected) => {
  expect(parameters.resolve(given, calendar)).toEqual({ ...defaults, ...expected });
});

it("refuses a parameter the dashboard does not have, at its name", () => {
  expect(() => parameters.resolve({ regoin: "North" }, calendar)).toThrow(
    expect.objectContaining({ code: "ERR_INPUT_INVALID", data: { issues: [expect.objectContaining({ pointer: "/parameters/regoin" })] } }),
  );
});

const instant = { type: "string", format: "date-time" } as const;
const listed = { items: [{ name: "lastYear" }, { name: "thisYear" }, { name: "thisMonth" }], default: "lastYear" };
/** One period over parameters whose own defaults are given, with what its control and its list say. */
const period = (from: string | undefined, to: string | undefined, control: Record<string, unknown>) =>
  new DashboardParameters(
    { parameters: { from: { ...instant, ...(from && { default: from }) }, to: { ...instant, ...(to && { default: to }) } }, controls: [{ from: "from", to: "to", ...control }] },
    () => true,
  ).controls(calendar)[0]!.default;

it.each<[string, unknown, unknown]>([
  ["a period starts at its control's own default first", period("thisYear", "thisYear", { default: "thisMonth", presets: listed }), "thisMonth"],
  ["then at its parameters'", period("thisYear", "thisYear", { presets: listed }), "thisYear"],
  ["then at its presets'", period(undefined, undefined, { presets: listed }), "lastYear"],
  ["and else at nothing", period(undefined, undefined, {}), null],
  ["one instant at both ends is no period", period("2026-05-04T10:00:00Z", "2026-05-04T10:00:00Z", {}), { from: "2026-05-04T10:00:00Z", to: "2026-05-04T10:00:00Z" }],
  ["ends that start at different periods are the instants they hold now", period("2026-05-04T10:00:00Z", undefined, {}), { from: "2026-05-04T10:00:00Z", to: null }],
])("%s", (_name, start, expected) => {
  expect(start).toEqual(expected);
});

it("answers each control with its parameters and what it starts at, a value as plain JSON", () => {
  const controls = [{ parameter: "top" }, { parameter: "region", label: "Where" }];
  expect(new DashboardParameters({ parameters: schemas, controls }, () => true).controls(calendar)).toEqual([
    { declaration: controls[0], parameters: [{ name: "top", schema: schemas.top }], default: 5, presets: [] },
    { declaration: controls[1], parameters: [{ name: "region", schema: schemas.region }], default: null, presets: [] },
  ]);
});
