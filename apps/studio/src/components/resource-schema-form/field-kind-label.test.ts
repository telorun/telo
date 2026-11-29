import { expect, it } from "vitest";
import { fieldKindLabel } from "./field-control";
import type { JsonSchemaProperty } from "./types";

it("reads a type list as its members joined, never run together", () => {
  const prop = { type: ["object", "boolean"] } as unknown as JsonSchemaProperty;
  expect(fieldKindLabel({ prop, root: undefined })).toBe("object | boolean");
});
