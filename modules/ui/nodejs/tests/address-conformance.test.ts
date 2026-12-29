import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AddressUnresolvedError, expandAddress, type AddressSpec } from "../src/address-expansion.js";
import { addressProperties, componentProps, type ComponentProps } from "../src/component-props.js";
import type { JsonSchema } from "../src/model-schema.js";
import type { Binding } from "../src/row-binding.js";
import { evaluateDelegated } from "./delegated-reference.js";

interface Row {
  name: string;
  address: AddressSpec;
  roots?: Record<string, unknown>;
  schemas?: Record<string, unknown>;
  url?: string;
  unresolved?: string;
}

interface PropsRow {
  name: string;
  schema: JsonSchema;
  written: Record<string, Binding>;
  carried: ComponentProps;
}

const { rows, props } = JSON.parse(readFileSync(new URL("../../conformance/addresses.json", import.meta.url), "utf8")) as { rows: Row[]; props: PropsRow[] };

const reading = (roots: Record<string, unknown>, schemas?: Record<string, unknown>) => (binding: Binding) => {
  if ("value" in binding) return binding.value;
  if (!("expression" in binding)) throw new Error("a map or list is no address member");
  const answer = evaluateDelegated(binding.expression, roots, schemas);
  if (answer.outcome === "failure") throw new Error(`the expression failed (${answer.code ?? "error"})`);
  return answer.outcome === "value" ? answer.value : undefined;
};

describe("addresses.json", () => {
  it.each(rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const read = reading(row.roots ?? {}, row.schemas);
    if (row.unresolved === undefined) {
      expect(expandAddress(row.address, read)).toBe(row.url);
      return;
    }
    try {
      expandAddress(row.address, read);
    } catch (error) {
      expect(error).toBeInstanceOf(AddressUnresolvedError);
      expect((error as AddressUnresolvedError).code).toBe("ERR_UI_ADDRESS_UNRESOLVED");
      expect((error as AddressUnresolvedError).data.parameter).toBe(row.unresolved);
      return;
    }
    throw new Error("the address resolved");
  });
});

describe("addresses.json props", () => {
  it.each(props.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    expect(componentProps(row.written, addressProperties(row.schema))).toEqual(row.carried);
  });
});
