import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { AddressUnresolvedError, expandAddress, isCurrentAddress, refreshCovers, resolveRefresh, type AddressWire } from "../src/browser/address-wire.js";
import { evaluate, type Binding } from "../src/browser/delegated.js";
import { rootsOf } from "./delegated-support.js";

interface Row {
  name: string;
  address: AddressWire;
  roots?: Record<string, unknown>;
  schemas?: Record<string, unknown>;
  url?: string;
  unresolved?: string;
}

/** `ui`'s conformance rows: what each address resolves to, or the parameter it fails on. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/addresses.json", import.meta.url), "utf8")) as { rows: Row[] };

const reading = (roots: Record<string, unknown>, schemas?: Record<string, unknown>) => {
  const scope = rootsOf(roots, schemas);
  return (binding: Binding) => evaluate(binding, scope);
};

describe("addresses.json", () => {
  it.each(rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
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

interface CurrentRow {
  name: string;
  address: string;
  location: { path: string; search: string };
  current: boolean;
}

/** `ui`'s conformance rows: whether a link to an address is the current location. */
const current = JSON.parse(readFileSync(new URL("../../../ui/conformance/current-location.json", import.meta.url), "utf8")) as { rows: CurrentRow[] };

describe("current-location.json", () => {
  it.each(current.rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    expect(isCurrentAddress(row.address, row.location)).toBe(row.current);
  });
});

interface RefreshRow {
  name: string;
  address: AddressWire;
  roots?: Record<string, unknown>;
  schemas?: Record<string, unknown>;
  path: string;
  match: boolean;
}

/** `ui`'s conformance rows: which readers a refresh entry reads again. */
const refreshRows = (JSON.parse(readFileSync(new URL("../../../ui/conformance/invalidations.json", import.meta.url), "utf8")) as { rows: RefreshRow[] }).rows;

describe("invalidations.json", () => {
  it.each(refreshRows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refresh = resolveRefresh(row.address, rootsOf(row.roots, row.schemas), "test");
    // An entry that does not resolve is skipped: it covers nothing.
    expect(refresh !== undefined && refreshCovers(refresh, row.path)).toBe(row.match);
  });
});
