import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { makeTaggedSentinel } from "@telorun/templating";
import {
  deliverDelegated,
  forwardDelegated,
  judgeDelegatedFields,
  refuseMisplacedPaths,
  type DelegatedHost,
} from "../src/delegated-bindings.js";

const SITES = {
  compile: [],
  runtime: [],
  regions: [],
  delegated: [{ path: "body.title", environment: "Acme.Painter" }],
  contexts: [],
};

const host = (over: Partial<DelegatedHost> = {}): DelegatedHost => ({
  environment: () => ({ name: "Acme.Painter", libraries: {}, context: {} }),
  variables: { limit: 5n, config: { a: 1n, b: "secret" } },
  declaredVariables: new Set(["limit", "config", "unset"]),
  moduleNames: new Set(["Self", "Acme"]),
  module: "Acme",
  moduleSource: pathToFileURL(path.resolve("/work/acme/telo.yaml")).href,
  position: () => ({ file: pathToFileURL(path.resolve("/work/acme/pages/home.yaml")).href, line: 7, column: 9 }),
  ...over,
});

const resource = (source: string) =>
  ({ kind: "Acme.Card", metadata: { name: "card" }, body: { title: makeTaggedSentinel("cel", source) } }) as Record<string, any>;

describe("a delegated field at creation", () => {
  it("is delivered as the canonical expression with variables written in, never folded, where it was written", () => {
    const value = resource("variables.limit + 1");
    const { fields, writing } = judgeDelegatedFields("Acme.Card/card", value, SITES, host());
    expect(deliverDelegated(value, fields, writing).body.title).toEqual({
      expression: "5 + 1",
      location: { module: "Acme", file: "pages/home.yaml", line: 7, column: 9 },
    });
  });

  it("names only the last segment of a location this host cannot read as a path", () => {
    const value = resource("1 + 1");
    const at = host({ position: () => ({ file: "file://%zz/work/secret/home.yaml", line: 7, column: 9 }) });
    const { fields, writing } = judgeDelegatedFields("Acme.Card/card", value, SITES, at);
    expect(deliverDelegated(value, fields, writing).body.title.location.file).toBe("home.yaml");
  });

  it("hands a forwarded expression on with its location, written as the CEL it means", () => {
    const value = resource("variables.limit");
    const { fields, writing } = judgeDelegatedFields("Acme.Card/card", value, SITES, host());
    const forwarded = forwardDelegated(value, fields, writing);
    const again = judgeDelegatedFields("Other.Entry/entry", forwarded, SITES, host({ variables: {}, module: "Other", position: () => undefined }));
    expect(deliverDelegated(forwarded, again.fields, again.writing).body.title).toMatchObject({
      expression: "5",
      location: { module: "Acme", file: "pages/home.yaml", line: 7 },
    });
  });

  it("refuses a read of kernel state without naming a value of it", () => {
    // The host hands the judgement `variables` alone: a secret has no way in.
    const attempt = () => judgeDelegatedFields("Acme.Card/card", resource("secrets.key"), SITES, host());
    expect(attempt).toThrow(expect.objectContaining({ code: "ERR_CEL_UNKNOWN_IDENTIFIER" }));
    expect(() => attempt()).toThrow(expect.objectContaining({ message: expect.stringContaining("'secrets'") }));
  });

  it("refuses a variable the module does not hold", () => {
    expect(() => judgeDelegatedFields("Acme.Card/card", resource("variables.nothing"), SITES, host())).toThrow(
      expect.objectContaining({ code: "ERR_CEL_UNKNOWN_IDENTIFIER" }),
    );
  });

  it("writes in what each read reaches and no more, a declared name holding nothing included", () => {
    for (const [source, expression] of [
      ["variables.config.a", "1"],
      ["variables.config['a' + '']", '{"a": 1, "b": "secret"}["a" + ""]'],
      ["has(variables.unset) ? variables.unset : 'd'", 'false ? {}.unset : "d"'],
    ] as const) {
      const value = resource(source);
      const { fields, writing } = judgeDelegatedFields("Acme.Card/card", value, SITES, host());
      expect(deliverDelegated(value, fields, writing).body.title, source).toMatchObject({ expression });
    }
  });

  it("refuses a read of `variables` as a whole", () => {
    for (const source of ["variables", "variables['a' + '']", "size(variables) > 0"]) {
      expect(() => judgeDelegatedFields("Acme.Card/card", resource(source), SITES, host()), source).toThrow(
        expect.objectContaining({ code: "ERR_CEL_UNKNOWN_IDENTIFIER", message: expect.stringContaining("as a whole") }),
      );
    }
  });

  it("refuses an environment nothing registers", () => {
    expect(() =>
      judgeDelegatedFields("Acme.Card/card", resource("1"), SITES, host({ environment: () => undefined })),
    ).toThrow(expect.objectContaining({ code: "ERR_EVAL_ENVIRONMENT_INVALID" }));
  });
});

describe("a path outside an accessor field", () => {
  it("is refused at creation", () => {
    expect(() =>
      refuseMisplacedPaths("Acme.Card/card", { kind: "Acme.Card", metadata: { name: "card" }, note: makeTaggedSentinel("path", "row.id") }, SITES),
    ).toThrow(expect.objectContaining({ code: "ERR_PATH_OUTSIDE_ACCESSOR" }));
  });
});
