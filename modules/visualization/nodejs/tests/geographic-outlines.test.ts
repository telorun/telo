import { expect, it } from "vitest";
import { readOutlines } from "../src/index.js";

const polygon = (coordinates: unknown): object => ({ type: "Polygon", coordinates });
const ring = [[0, 0], [1, 0], [1, 1], [0, 0]];
const collection = (geometry: unknown, properties: unknown = { iso: "PL" }): string =>
  JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties, geometry }] });

it.each([
  ["a text that is no JSON", "<svg/>", "the text is no JSON"],
  ["another document", "{}", "the text is no GeoJSON feature collection"],
  ["an outline without its name", collection(polygon([ring]), null), "/features/0/properties: there is no `iso`"],
  ["a name that is none", collection(polygon([ring]), { iso: null }), "/features/0/properties: `iso` is null"],
  ["a place without an outline", collection({ type: "Point", coordinates: [0, 0] }), '/features/0/geometry: an outline is a Polygon or a MultiPolygon, not "Point"'],
  ["positions in metres", collection(polygon([[[500000, 5700000], ...ring]])), "/features/0/geometry/coordinates/0/0: [500000,5700000] is not in degrees"],
  ["a ring left open", collection(polygon([ring.slice(0, 3)])), "/features/0/geometry/coordinates/0: a ring has four positions or more and ends where it began"],
])("refuses %s, naming the place", (_what, text, message) => {
  expect(() => readOutlines(text, "iso")).toThrow(message);
});

it("reads features under one key as one outline, and one without a place as none", () => {
  const { features } = JSON.parse(collection(polygon([ring]))) as { features: object[] };
  const text = JSON.stringify({ type: "FeatureCollection", features: [...features, ...features, { type: "Feature", properties: { iso: 7 }, geometry: null }] });
  expect([...readOutlines(text, "iso")].map(([key, { polygons }]) => [key, polygons.length])).toEqual([["PL", 2], ["7", 0]]);
});
