import { describe, expect, it } from "vitest";
import { portTitlesFor, propertyKeysOf } from "./slot-titles";

describe("what a slot is called", () => {
  // A node of a tree is a union of tagged shapes; a slot in a list's entries is
  // named by that list, whatever its own key is called.
  it("reads through a union's branches, and names a slot in a list's entries by the innermost list", () => {
    const schema = {
      type: "object",
      properties: { children: { title: "Children", type: "array", items: { $ref: "#/$defs/Node" } } },
      $defs: {
        Node: {
          anyOf: [
            { type: "object", properties: { ref: { "x-telo-ref": { kind: "Acme.Part" } } } },
            {
              type: "object",
              properties: {
                query: { title: "Query", "x-telo-ref": { kind: "Acme.Read" } },
                content: { type: "array", items: { $ref: "#/$defs/Node" } },
              },
            },
          ],
        },
      },
    };
    expect(portTitlesFor(schema, ["children[].ref", "children[].query", "children[].content[].ref"])).toEqual({
      "children[].ref": "Children",
      "children[].query": "Children",
      "children[].content[].ref": "Content",
    });
  });

  it("names a slot in a list's entries by the list even where the entry's key has a title of its own", () => {
    const schema = {
      type: "object",
      properties: {
        navigation: {
          title: "Navigation",
          type: "object",
          properties: {
            items: {
              title: "Items",
              type: "array",
              items: { type: "object", properties: { page: { title: "Page", "x-telo-ref": { kind: "Acme.Page" } } } },
            },
          },
        },
      },
    };
    expect(portTitlesFor(schema, ["navigation.items[].page"])).toEqual({ "navigation.items[].page": "Items" });
  });

  it("walks a concrete index before a list wildcard, naming the slot by the innermost list", () => {
    const step = {
      type: "object",
      properties: {
        invoke: { "x-telo-ref": { kind: "Acme.Task" } },
        then: { title: "Then", type: "array", items: { $ref: "#/$defs/Step" } },
      },
    };
    const schema = { type: "object", properties: { steps: { title: "Steps", type: "array", items: { $ref: "#/$defs/Step" } } }, $defs: { Step: step } };
    expect(portTitlesFor(schema, ["steps[0].then[].invoke"])).toEqual({ "steps[0].then[].invoke": "Then" });
  });
});

describe("the order of a kind's properties", () => {
  it("lists its own properties, then those of each allOf part, and nothing for a schema naming none", () => {
    const schema = {
      type: "object",
      properties: { listen: {}, mounts: {} },
      allOf: [{ properties: { mounts: {}, notFoundHandler: {} } }, { $ref: "#/$defs/Extra" }],
      $defs: { Extra: { properties: { logging: {} } } },
    };
    expect(propertyKeysOf(schema)).toEqual(["listen", "mounts", "notFoundHandler", "logging"]);
    expect(propertyKeysOf({ type: "object" })).toBeUndefined();
  });
});
