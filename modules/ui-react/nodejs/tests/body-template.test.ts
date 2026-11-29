import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { resolveBody, type BodyTemplate } from "../src/browser/body-template.js";
import { rootsOf } from "./delegated-support.js";

/** `ui`'s rows: the body a query's template resolves to from the roots it reads. */
const { rows } = JSON.parse(readFileSync(new URL("../../../ui/conformance/template-bindings.json", import.meta.url), "utf8")) as {
  rows: { name: string; template: BodyTemplate; roots: Record<string, unknown>; schemas?: Record<string, unknown>; body?: unknown; omitted?: true; failure?: true }[];
};

describe("template-bindings.json", () => {
  it.each(rows.map((row) => [row.name, row] as const))("%s", (name, row) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const resolved = resolveBody(row.template, rootsOf(row.roots, row.schemas));
    // A body that fails is not sent, and says why.
    if (row.failure) return expect(resolved).toEqual({ present: false, failure: expect.any(String) });
    expect(resolved).toEqual(row.omitted ? { present: false } : { present: true, value: row.body });
  });
});
