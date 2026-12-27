import type { ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { resolvedPageWidth } from "../src/application-defaults.js";
import * as PageController from "../src/page-controller.js";

const ctx = {
  resolveRef: (value: unknown) => value,
  lookupSchema: () => undefined,
  createTypeValidator: () => ({ validate: () => {}, isValid: () => true }),
  expandValue: (value: unknown) => value,
} as unknown as ResourceContext;
const page = async (width?: "contained" | "full") => {
  const created = await PageController.create({ kind: "Ui.Page", metadata: { name: "home" }, path: "/", title: { text: "Home" } as never, width, children: [] } as never, ctx);
  await created.init!(ctx);
  return created;
};
const request = { headers: {} };
const contained = { elements: { page: { width: "contained" as const } } };

describe("a page's width", () => {
  it("is its own, else the application's, else full", async () => {
    expect((await (await page("full")).invoke({ request, defaults: contained })).width).toBe("full");
    expect((await (await page()).invoke({ request, defaults: contained })).width).toBe("contained");
    expect((await (await page()).invoke({ request })).width).toBe("full");
    expect([resolvedPageWidth(null, contained), resolvedPageWidth("full", contained), resolvedPageWidth(undefined, undefined)]).toEqual([
      "contained",
      "full",
      "full",
    ]);
  });
});
