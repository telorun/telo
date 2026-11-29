import { describe, expect, it } from "vitest";
import { separateLocations } from "../src/delivered-locations.js";

const at = (file: string, line: number, column = 3) => ({ module: "Acme", file, line, column });

describe("the locations of a served spec", () => {
  it("are taken from delivered leaves alone, leaving a data property named location", () => {
    const spec = {
      type: "text",
      text: { expression: "row.title", chain: { root: "row", path: ["title"] }, location: at("telo.yaml", 4) },
      record: { value: { location: "Paris", expression: 7 } },
      place: { location: { module: "Acme", file: "x", line: 1, column: 1 } },
      children: [{ visible: { expression: "!data.signedIn", location: at("pages/a.yaml", 9) } }],
    };
    const { spec: served, locations } = separateLocations(spec);
    expect(served).toEqual({
      type: "text",
      text: { expression: "row.title", chain: { root: "row", path: ["title"] } },
      record: { value: { location: "Paris", expression: 7 } },
      place: spec.place,
      children: [{ visible: { expression: "!data.signedIn" } }],
    });
    expect(locations).toEqual([
      { expression: "!data.signedIn", location: at("pages/a.yaml", 9) },
      { expression: "row.title", location: at("telo.yaml", 4) },
    ]);
  });

  it("are taken from a provider's leaf, whose positions are CEL integers", () => {
    const written = { module: "Acme", file: "pages/a.yaml", line: 9n, column: 4n };
    const { spec, locations } = separateLocations({ label: { expression: "row.name", chain: { root: "row", path: ["name"] }, location: written } });
    expect(spec).toEqual({ label: { expression: "row.name", chain: { root: "row", path: ["name"] } } });
    expect(locations).toEqual([{ expression: "row.name", location: at("pages/a.yaml", 9, 4) }]);
  });

  it("are distinct and sorted by expression, module, file, line and column", () => {
    const leaf = (expression: string, file: string, line: number, column: number) => ({ expression, location: at(file, line, column) });
    const { locations } = separateLocations([
      leaf("b", "x.yaml", 2, 1),
      leaf("a", "y.yaml", 1, 1),
      leaf("a", "x.yaml", 10, 1),
      leaf("a", "x.yaml", 2, 5),
      leaf("a", "x.yaml", 2, 1),
      leaf("a", "x.yaml", 2, 1),
    ]);
    expect(locations.map(({ expression, location }) => [expression, location.file, location.line, location.column])).toEqual([
      ["a", "x.yaml", 2, 1],
      ["a", "x.yaml", 2, 5],
      ["a", "x.yaml", 10, 1],
      ["a", "y.yaml", 1, 1],
      ["b", "x.yaml", 2, 1],
    ]);
  });

  it("leave an expression with no location out of the list", () => {
    const { spec, locations } = separateLocations({ column: { expression: "row.a", chain: { root: "row", path: ["a"] } } });
    expect(spec).toEqual({ column: { expression: "row.a", chain: { root: "row", path: ["a"] } } });
    expect(locations).toEqual([]);
  });

  it("leave a literal's own location member, however the literal is placed", () => {
    const literal = { value: { expression: "a+b", location: "Warsaw" } };
    const spec = {
      type: "chart",
      props: { map: { chart: literal } },
      query: { body: literal },
      toast: { text: literal },
      shown: { expression: "x", location: at("telo.yaml", 2) },
    };
    const { spec: served, locations } = separateLocations(spec);
    expect(served).toEqual({ ...spec, shown: { expression: "x" } });
    expect(locations).toEqual([{ expression: "x", location: at("telo.yaml", 2) }]);
  });

  it("leave no location in any binding position, a map entry named value included", () => {
    const bound = (expression: string, line: number) => ({ expression, chain: { root: "row", path: ["a"] }, location: at("telo.yaml", line) });
    const spec = {
      type: "value",
      value: bound("row.a", 1),
      columns: [{ header: { text: "A" }, value: bound("row.b", 2), visible: bound("true", 3), style: { by: bound("row.c", 4), cases: {} } }],
      props: { map: { value: bound("row.d", 5), other: { list: [bound("row.e", 6), { map: { value: bound("row.f", 7) } }] } } },
      press: { path: bound("row.g", 8) },
    };
    const { spec: served, locations } = separateLocations(spec);
    expect(JSON.stringify(served)).not.toContain('"location"');
    expect(locations.map(({ expression }) => expression)).toEqual(["row.a", "row.b", "row.c", "row.d", "row.e", "row.f", "true", "row.g"].sort());
  });
});
