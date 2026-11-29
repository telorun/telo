import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { misplacedPaths } from "../src/accessor-binding.js";
import { celEvalSites } from "../src/eval-paths.js";

/** Where a `!path` stands that no field resolves, as a host refuses it at creation. */
describe("a path outside an accessor field", () => {
  const path = makeTaggedSentinel("path", "row.id");
  const sites = celEvalSites({ type: "object", properties: { key: { "x-telo-eval": "accessor" } } });

  it("is every one but an accessor field's, at its place", () => {
    const found = misplacedPaths({ kind: "Acme.Cell", key: path, label: path, list: [{ a: path }], skipped: path }, sites, (at) => at === "skipped");
    expect(found.map((each) => each.path)).toEqual(["label", "list[0].a"]);
  });
});
