import { describe, expect, it } from "vitest";
import type { ResourceContext } from "@telorun/sdk";
import { drawnNavigation } from "../src/navigation.js";
import { prepareEntries } from "../src/prepared-entries.js";
import { NavigationGroupController, NavigationPageController } from "../src/navigation-entries.js";

const text = (value: string) => ({ text: value });

describe("a navigation held by a pane", () => {
  /** A context reading the pages it declares by name, each declaration's handle its name. */
  const declaring = (pages: Record<string, { path: string; title?: unknown }>) =>
    ({
      resolveDeclaredManifest: (name: string) => pages[name] && { kind: "Ui.Page", metadata: { name }, ...pages[name] },
      declarationHandle: (declaration: { metadata: { name: string } }) => `handle:${declaration.metadata.name}`,
    }) as unknown as ResourceContext;
  const named = (name: string) => ({ __ref: true, kind: "Ui.Page", name });

  /** The entry kind prepared where a pane places it, its page named by reference. */
  const prepared = async (ctx: ResourceContext, entry: Record<string, unknown>) => {
    const instance = (await NavigationPageController.create({ metadata: { name: "entry" }, ...entry } as never, ctx)) as unknown as {
      prepareEntry(placement: { where: string }): Promise<unknown>;
    };
    return instance.prepareEntry({ where: "the app navigation.items[0]" });
  };

  it("refuses an entry naming a page with no title and no text of its own", async () => {
    const ctx = declaring({ chat: { path: "/chat" } });
    await expect(prepared(ctx, { page: named("chat") })).rejects.toMatchObject({ code: "ERR_UI_NAVIGATION_PAGE_UNTITLED" });
  });

  it("refuses an entry naming a page with a variable in its path", async () => {
    const ctx = declaring({ plan: { path: "/plans/{id}", title: "Plan" } });
    await expect(prepared(ctx, { page: named("plan") })).rejects.toMatchObject({ code: "ERR_UI_NAVIGATION_PAGE_HAS_PARAMETERS" });
  });

  it("prepares an entry called through `invoke` again after a preparation that failed", async () => {
    let failures = 1;
    const link = { type: "link", to: {}, text: text("Help") };
    const held = {
      invoke: async () => {
        if (failures-- > 0) throw new Error("not reachable yet");
        return { entry: link };
      },
    };
    const ctx = { resolveRef: (value: unknown) => value, resolveContract: () => ({}), expandValue: (value: unknown) => value } as unknown as ResourceContext;
    const group = await NavigationGroupController.create({ metadata: { name: "group" }, text: text("More"), items: [held] } as never, ctx);
    const invoke = group.invoke as (inputs: object) => Promise<unknown>;
    await expect(invoke({})).rejects.toThrow();
    expect(await invoke({})).toMatchObject({ entry: { type: "group", items: [{ ...link, key: "help" }] } });
  });

  it("refuses an entry answering a file for a request that it did not when called with none", async () => {
    const asset = (name: string) => ({ digest: "d", name, file: `/${name}`, mediaType: "image/svg+xml" });
    const held = { invoke: async ({ request }: { request?: object }) => ({ assets: [asset(request ? "late.svg" : "first.svg")] }) };
    const ctx = {
      resolveRef: (value: unknown) => value,
      resolveContract: () => ({ inputType: { type: "object", properties: { request: { type: "object" } } } }),
      lookupSchema: () => undefined,
    } as unknown as ResourceContext;
    const entries = await prepareEntries([held], { at: "/items", where: "the menu" }, ctx);
    expect(entries.assets).toEqual([asset("first.svg")]);
    await expect(entries.deliver({ request: { headers: {} } })).rejects.toMatchObject({ code: "ERR_OUTPUT_INVALID", message: expect.stringContaining("'late.svg'") });
  });

  it("keeps an entry answered for every request, and leaves out and logs one deferred for a request", async () => {
    const logged: unknown[] = [];
    const ctx = {
      resolveRef: (value: unknown) => value,
      resolveContract: () => ({ inputType: { type: "object", properties: { request: { type: "object" } } } }),
      lookupSchema: () => undefined,
      log: { error: (_message: string, attributes: unknown) => logged.push(attributes) },
    } as unknown as ResourceContext;
    const link = (words: string) => ({ type: "link", to: {}, text: text(words) });
    let calls = 0;
    const standing = { invoke: async () => ({ entry: link(`Help ${++calls}`), delivery: "static" }) };
    const losing = { invoke: async () => ({ delivery: "deferred", reason: "nobody is signed in" }) };
    const entries = await prepareEntries([standing, losing], { at: "/items", where: "the menu" }, ctx);
    for (let request = 0; request < 2; request++) expect(await entries.deliver({ request: { headers: {} } })).toMatchObject([link("Help 1")]);
    expect(logged).toMatchObject([{ code: "ERR_UI_DELIVERY_DEFERRED" }, { code: "ERR_UI_DELIVERY_DEFERRED" }]);
    await expect(entries.deliver({ request: null })).rejects.toMatchObject({ code: "ERR_UI_DELIVERY_DEFERRED" });
  });

  it("asks the router a menu names with the invocation context the pane received", async () => {
    const received: unknown[] = [];
    const router = { invoke: async (_inputs: unknown, context?: unknown) => (received.push(context), { navigation: { items: [] } }) };
    const context = { signal: "the caller's" } as never;
    const ctx = { log: { error: () => {} } } as unknown as ResourceContext;
    const menu = { type: "menu" as const, key: "m", text: text("Menu") as never, router: router as never };
    await drawnNavigation([menu], { headers: {} }, ctx, "the app", context);
    expect(received).toEqual([context]);
  });

  it("leaves out a menu whose router offers no navigation, logging ERR_UI_ROUTER_NAVIGATION_MISSING", async () => {
    const logged: { message: string; attributes: unknown }[] = [];
    const ctx = { log: { error: (message: string, attributes: unknown) => logged.push({ message, attributes }) } } as unknown as ResourceContext;
    const menu = { type: "menu" as const, key: "m", text: text("Account") as never, router: { invoke: async () => ({}) } as never };
    expect(await drawnNavigation([menu], { headers: {} }, ctx, "Ui.Navbar 'bar'")).toEqual([]);
    expect(logged).toMatchObject([{ attributes: { code: "ERR_UI_ROUTER_NAVIGATION_MISSING", message: "Ui.Navbar 'bar': the menu entry 'Account' names a router, which offers no navigation." } }]);
  });
});
