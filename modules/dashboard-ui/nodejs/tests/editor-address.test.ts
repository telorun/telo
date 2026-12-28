import { expect, it } from "vitest";
import { editedAt, madeAddress, parametersIn } from "../src/editor/editor-address.js";

it("goes on with the dashboard a page has made, before the one it changes or copies", () => {
  const made = madeAddress("sales-copy");
  expect(editedAt("", "sales", true)).toEqual({ copyOf: "sales" });
  expect(editedAt(made, "sales", true)).toEqual({ name: "sales-copy" });
  expect(editedAt("", undefined, false)).toEqual({});
  expect(editedAt(made, undefined, false)).toEqual({ name: "sales-copy" });
  expect(editedAt("", "sales", false)).toEqual({ name: "sales" });
  // One removed by somebody else is saved again, under another name where its own is taken.
  expect(editedAt(made, "sales", false)).toEqual({ name: "sales-copy" });
});

it("tells a parameter named as its own key from that key", () => {
  const search = `${madeAddress("edit")}&dashboard=east&copy=2`;
  expect(editedAt(search, undefined, false)).toEqual({ name: "edit" });
  expect(parametersIn(search, { dashboard: { type: "string" }, copy: { type: "integer" } })).toEqual({ dashboard: "east", copy: "2" });
});
