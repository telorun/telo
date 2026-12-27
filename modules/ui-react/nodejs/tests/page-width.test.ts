import type { ResourceContext } from "@telorun/sdk";
import { PageController } from "@telorun/ui";
import { describe, expect, it } from "vitest";

const ctx = {
  resolveRef: (value: unknown) => value,
  lookupSchema: () => undefined,
  createTypeValidator: () => ({ validate: () => {}, isValid: () => true }),
  expandValue: (value: unknown) => value,
} as unknown as ResourceContext;

describe("the width of a page the application gives defaults to", () => {
  it("is full with none, and the application's page width with one", async () => {
    const page = await PageController.create({ kind: "Ui.Page", metadata: { name: "home" }, path: "/", title: { text: "Home" }, children: [] } as never, ctx);
    await page.init!(ctx);
    expect((await page.invoke({ request: { headers: {} } })).width).toBe("full");
    expect((await page.invoke({ request: { headers: {} }, defaults: { elements: { page: { width: "contained" } } } })).width).toBe("contained");
  });
});
