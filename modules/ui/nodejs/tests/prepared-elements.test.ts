import { describe, expect, it } from "vitest";
import { ERR_DURABLE_SUSPENDED, ERR_INVOKE_CANCELLED, InvokeError, stampRefIdentity } from "@telorun/sdk";
import { BarController, BoxController, LinkController, MenuController, PlacementController, StackController, TabsController, TextController, ViewController } from "../src/index.js";
import type { SpecNode } from "../src/composite.js";
import type { ElementAnswer, ElementInputs, ElementInstance } from "../src/element.js";
import { prepareElements } from "../src/prepared-elements.js";
import { elementHost, fixed, perRequest } from "./element-host.js";

type Host = ReturnType<typeof elementHost>;
type Controller = { create(resource: never, ctx: Host["ctx"]): Promise<ElementInstance> };

const request = (role = "admin") => ({ headers: { "x-role": role } });
const role = (is: string) => perRequest(({ headers }) => headers["x-role"] === is, `request.headers['x-role'] == '${is}'`);
const element = (host: Host, controller: Controller, fields: Record<string, unknown>) =>
  controller.create({ kind: "Acme.Element", metadata: { name: "element" }, ...fields } as never, host.ctx);
const slot = (host: Host, value: unknown) => prepareElements(value, { at: "/children", roots: {}, where: "the page" }, host.ctx);

/** An element implementing `invoke` alone, answering `node`. */
const invokeOnly = (answer: (inputs: ElementInputs) => ElementAnswer) => {
  const asked: ElementInputs[] = [];
  return { asked, instance: { invoke: async (inputs: ElementInputs) => (asked.push(inputs), answer(inputs)) } };
};
const asset = (name: string) => ({ digest: "d", name, file: `/${name}`, mediaType: "image/svg+xml" });
const takingRequest = { type: "object", properties: { request: { type: "object" }, roots: { type: "object" } } };
const destination = { provide: async () => ({ type: "navigate", href: "/x" }) };
const INVALID = expect.objectContaining({ type: "error", code: "ERR_UI_NODE_INVALID" });

/** `depth` boxes around a text. */
async function nested(host: Host, depth: number, text: unknown): Promise<ElementInstance> {
  let inner = await element(host, TextController, { text });
  for (let level = 0; level < depth; level++) inner = await element(host, BoxController, { children: [await element(host, TextController, { text: "beside" }), inner] });
  return inner;
}

describe("the elements of a slot", () => {
  it.each([3, 30])("nested %i deep are each judged once per request, on their own members, and only where the request reaches them", async (depth) => {
    const host = elementHost();
    const elements = await slot(host, [await nested(host, depth, perRequest(({ headers }) => headers["x-role"]))]);
    for (const each of ["admin", "guest"]) {
      host.forget();
      const [node] = await elements.deliver({ request: request(each) });
      let deepest = node as SpecNode;
      for (let level = 0; level < depth; level++) deepest = (deepest.children as SpecNode[])[1]!;
      expect(deepest).toEqual({ type: "text", text: each, fill: false });
      // The boxes around the text and the text itself, never the texts beside them.
      expect(host.judged).toHaveLength(depth + 1);
      const beneath = host.judged.flatMap((judged) => (judged.children as SpecNode[] | undefined) ?? []);
      expect(beneath.flatMap((child) => (child.children as SpecNode[] | undefined) ?? [])).toEqual([]);
      expect(host.evaluated()).toBe(1);
    }
  });

  it.each([3, 30])("nested %i deep evaluate and judge nothing for a request none of them reads", async (depth) => {
    const host = elementHost();
    const elements = await slot(host, [await nested(host, depth, fixed("Hello"))]);
    const first = await elements.deliver({ request: request() });
    host.forget();
    expect(await elements.deliver({ request: request("guest") })).toEqual(first);
    expect([host.judged.length, host.evaluated(), elements.perRequest, elements.headerReads]).toEqual([0, 0, false, new Set()]);
  });

  it("replace a node that is not valid, itself and not what holds it, and leave out an element whose `when` does not hold", async () => {
    const host = elementHost();
    const link = await element(host, LinkController, { text: "Nowhere", to: { provide: async () => null } });
    const hidden = await element(host, TextController, { text: "hidden", when: role("admin") });
    const shown = await element(host, TextController, { text: "shown" });
    const elements = await slot(host, [await element(host, StackController, { children: [shown, link, hidden] })]);
    expect(await elements.deliver({ request: request("guest") })).toEqual([
      { type: "stack", children: [{ type: "text", text: "shown", fill: false }, INVALID], press: null, fill: false },
    ]);
    expect(host.refused).toEqual([expect.objectContaining({ code: "ERR_UI_NODE_INVALID", type: "link" })]);
  });

  it("read the headers their own expressions name, and every header beside an element called per request", async () => {
    const host = elementHost({ "/children/1": takingRequest });
    const text = await element(host, TextController, { text: "a", when: role("admin") });
    expect((await slot(host, [text])).headerReads).toEqual(new Set(["x-role"]));
    // The guard an element nothing places needs names no header.
    const guarded = await element(host, TextController, { text: "a", when: perRequest(() => true, "request != null && 'x-role' in request.headers") });
    expect((await slot(host, [guarded])).headerReads).toEqual(new Set(["x-role"]));
    expect((await slot(host, [text, invokeOnly(() => ({})).instance])).headerReads).toBe("*");
  });
});

describe("an element implementing `invoke` alone", () => {
  it("is called once where its answer is the same on every delivery, and its node judged once however often it is placed", async () => {
    const host = elementHost({ "/children/0": takingRequest });
    const table = invokeOnly(() => ({ node: { type: "table", columns: [] }, assets: [asset("table.svg")], delivery: "static" }));
    const placed = await element(host, PlacementController, { element: table.instance, style: "muted" });
    const elements = await slot(host, [table.instance, placed]);
    for (let deliveries = 0; deliveries < 3; deliveries++) {
      expect(await elements.deliver({ request: request() })).toEqual([
        { type: "table", columns: [], fill: false },
        { type: "table", columns: [], fill: false, style: "muted" },
      ]);
    }
    expect([elements.assets, elements.headerReads]).toEqual([[asset("table.svg")], new Set()]);
    // Once for each of its two placements.
    expect([table.asked.length, host.judged.filter(({ type }) => type === "table").length]).toEqual([2, 2]);
  });

  it("is called once with no request for its files and then with each request, never for one a holder is switched off for", async () => {
    const host = elementHost({ "/children": takingRequest, "/children/0": takingRequest });
    const bar = invokeOnly(({ request }) => ({ ...(request ? { node: { type: "text", text: request.headers["x-role"] } } : {}), assets: [asset("bar.svg")] }));
    const hidden = invokeOnly(() => ({ node: { type: "text", text: "hidden" }, assets: [asset("hidden.svg")] }));
    const holder = await element(host, StackController, { children: [hidden.instance], when: role("nobody") });
    const elements = await slot(host, [bar.instance, holder]);
    expect(elements.assets.map(({ name }) => name)).toEqual(["bar.svg", "hidden.svg"]);
    expect(await elements.deliver({ request: request() })).toEqual([{ type: "text", text: "admin", fill: false }]);
    expect([bar.asked, hidden.asked]).toEqual([[{ roots: {} }, { request: request(), roots: {} }], [{ roots: {} }]]);
  });

  it("is called again for each request where its contract takes none, and the document then varies by no header", async () => {
    const host = elementHost();
    let calls = 0;
    const clock = invokeOnly(() => ({ node: { type: "text", text: `call ${++calls}` } }));
    const elements = await slot(host, [clock.instance]);
    for (const text of ["call 2", "call 3"]) expect(await elements.deliver({ request: request() })).toEqual([{ type: "text", text, fill: false }]);
    expect([clock.asked, elements.headerReads]).toEqual([[{}, {}, {}], new Set()]);
  });

  it("is handed the request its contract takes through `allOf`, by reference or in place", async () => {
    const host = elementHost({ "/children/0": { allOf: [{ $ref: "#/$defs/In" }], $defs: { In: { type: "object", allOf: [takingRequest] } } } });
    const bar = invokeOnly(() => ({ node: { type: "text", text: "a" } }));
    await (await slot(host, [bar.instance])).deliver({ request: request() });
    expect(bar.asked).toEqual([{ roots: {} }, { request: request(), roots: {} }]);
  });

  it("is called once in a tree resolved once, though its contract takes the request", async () => {
    const host = elementHost({ "/children/0": takingRequest });
    const bar = invokeOnly(() => ({ node: { type: "text", text: "a" } }));
    expect(await (await slot(host, [bar.instance])).deliver({ request: null })).toEqual([{ type: "text", text: "a", fill: false }]);
    expect(bar.asked).toEqual([{ roots: {} }]);
  });

  it("is refused where it answers a file for a request that it did not when called with none", async () => {
    const host = elementHost({ "/children/0": takingRequest });
    const elements = await slot(host, [invokeOnly(({ request }) => ({ node: { type: "text", text: "a" }, assets: [asset(request ? "late.svg" : "bar.svg")] })).instance]);
    await expect(elements.deliver({ request: request() })).rejects.toMatchObject({ code: "ERR_OUTPUT_INVALID", message: expect.stringContaining("'late.svg'") });
  });
});

describe("what an element answers of other deliveries", () => {
  /** One that cannot be drawn before a request: its files alone, and why. */
  const account = () =>
    invokeOnly(({ request }) => ({ assets: [asset("bar.svg")], ...(request ? { node: { type: "text", text: request.headers["x-role"] } } : { delivery: "deferred", reason: "nobody is signed in" }) }));

  it("is ignored but for its files where it is deferred, and the element called for each request", async () => {
    const deferred = account();
    const elements = await slot(elementHost({ "/children/0": takingRequest }), [deferred.instance]);
    expect([elements.assets, elements.headerReads]).toEqual([[asset("bar.svg")], "*"]);
    expect(await elements.deliver({ request: request() })).toEqual([{ type: "text", text: "admin", fill: false }]);
    expect(deferred.asked).toHaveLength(2);
  });

  it.each<[string, (host: Host) => Promise<ElementInstance>, string]>([
    ["by a controller", async () => account().instance, "nobody is signed in"],
    ["over an unguarded read of the request", (host) => element(host, TextController, { text: perRequest((given) => given.headers["x-role"]) }), "Cannot read properties of null \\(reading 'headers'\\)"],
  ])("fails what is resolved once where it is deferred %s, naming both and the reason", async (_by, create, reason) => {
    const host = elementHost({ "/content": takingRequest });
    const deferred = await create(host);
    stampRefIdentity(deferred, "Acme.Account", "account");
    const view = (await ViewController.create({ kind: "Ui.View", metadata: { name: "summary" }, content: deferred } as never, host.ctx)) as unknown as ElementInstance;
    await expect(view.invoke({})).rejects.toMatchObject({
      code: "ERR_UI_DELIVERY_DEFERRED",
      message: expect.stringMatching(new RegExp(`^Acme\\.Account 'account' at Ui\\.View 'summary' content cannot be drawn.*: ${reason}\\. Place it`)),
    });
  });

  it("is an error in its place, with no style of its placement, where it is deferred for a request", async () => {
    const host = elementHost({ "/children/0": takingRequest, "/element": takingRequest });
    const losing = invokeOnly(() => ({ delivery: "deferred", reason: "nobody is signed in" })).instance;
    const elements = await slot(host, [losing, await element(host, PlacementController, { element: losing, style: "muted" })]);
    const lost = { type: "error", code: "ERR_UI_DELIVERY_DEFERRED", message: expect.not.stringContaining("signed in"), fill: false };
    expect(await elements.deliver({ request: request() })).toEqual([lost, lost]);
    expect(host.refused).toEqual([1, 2].map(() => expect.objectContaining({ code: "ERR_UI_DELIVERY_DEFERRED", reason: "nobody is signed in" })));
  });

  const never = (source: string, refs: string[]) => ({
    ...perRequest(() => {
      throw new Error(`no ${source}`);
    }, source),
    refs,
  });
  const status = never("resources.sales.status.total", ["resources"]);

  it("is deferred where an expression over anything that may change fails, in what it holds too, and dynamic where one is computed", async () => {
    const host = elementHost();
    const text = (value: unknown, when?: unknown) => element(host, TextController, { text: value, when });
    const answered = async (held: ElementInstance) => {
      const { delivery, reason } = await (await element(host, StackController, { children: [held] })).invoke({});
      return [delivery, reason];
    };
    const guarded = perRequest((given) => given?.headers["x-role"] ?? "nobody", "request == null ? 'nobody' : request.headers['x-role']");
    expect(await answered(await text("a"))).toEqual(["static", undefined]);
    expect(await answered(await text(guarded))).toEqual(["dynamic", undefined]);
    expect(await answered(await text(never("request.lang", ["request"])))).toEqual(["deferred", "no request.lang"]);
    expect(await answered(await text(status))).toEqual(["deferred", "no resources.sales.status.total"]);
    expect(await answered(await text({ ...status, refs: undefined }))).toEqual(["deferred", "no resources.sales.status.total"]);
    expect(await answered(await text({ ...fixed("a"), calls: ["Self.greeting"] }))).toEqual(["dynamic", undefined]);
  });

  const broken = never("variables.greeting", ["variables"]);
  it.each<[string, (host: Host) => Promise<ElementInstance>]>([
    ["in one element", (host) => element(host, LinkController, { text: { status, broken }, to: destination })],
    ["under a condition", (host) => element(host, TextController, { text: { broken, status }, when: status })],
    ["in another region", async (host) => element(host, BarController, { start: [await element(host, TextController, { text: status })], end: [await element(host, TextController, { text: { broken, status } })] })],
  ])("is a failure where an expression over what never changes fails beside one deferred, %s", async (_place, create) => {
    await expect((await create(elementHost())).invoke({})).rejects.toThrow("no variables.greeting");
  });

  it.each([ERR_INVOKE_CANCELLED, ERR_DURABLE_SUSPENDED])("passes %s on, though the expression it leaves may change", async (code) => {
    const host = elementHost();
    const text = perRequest(() => {
      throw new InvokeError(code, "stopped");
    });
    await expect((await element(host, TextController, { text })).invoke({})).rejects.toMatchObject({ code });
  });
});

describe("an element called through `invoke`", () => {
  it("is prepared again by the call after one whose preparation failed", async () => {
    const host = elementHost();
    let failures = 1;
    const flaky = invokeOnly(() => {
      if (failures-- > 0) throw new Error("not reachable yet");
      return { node: { type: "text", text: "a" } };
    });
    const stack = await element(host, StackController, { children: [flaky.instance] });
    await expect(stack.invoke({})).rejects.toThrow();
    expect((await stack.invoke({})).node).toMatchObject({ type: "stack", children: [{ type: "text", text: "a" }] });
  });
});

describe("a placement", () => {
  const placing = async (host: Host, node: SpecNode, keys: Record<string, unknown>) => {
    const placed = await element(host, PlacementController, { element: invokeOnly(() => ({ node })).instance, ...keys });
    return (await (await slot(host, [placed])).deliver({ request: request() }))[0];
  };

  it("replaces an element placed with a style that is not valid", async () => {
    const host = elementHost();
    expect(await placing(host, { type: "table", columns: [], style: "muted" }, { style: "neon" })).toEqual(INVALID);
  });

  it("puts its condition on the node, around it where the node has one of its own", async () => {
    const condition = (root: string) => ({ expression: `${root}.flag`, chain: { root, path: ["flag"] } });
    const gated = { type: "text", text: "gated", visible: condition("data") };
    const visible = condition("query");
    expect(await placing(elementHost(), { type: "text", text: "plain" }, { visible })).toEqual({ type: "text", text: "plain", visible, fill: false });
    expect(await placing(elementHost(), gated, { visible })).toEqual({ type: "box", children: [{ ...gated, fill: false }], press: null, visible, fill: false });
  });
});

describe("a menu and a row of tabs", () => {
  it("hold what is delivered for the request, are left out with nothing to hold, and a menu holding an item not valid is replaced", async () => {
    const host = elementHost();
    const item = (text: string, when?: unknown) => ({ text, to: destination, ...(when === undefined ? {} : { when }) });
    const menu = async (items: unknown[]) => (await slot(host, [await element(host, MenuController, { text: "Theme", items })])).deliver({ request: request() });
    const link = (text: string) => ({ type: "link", text, to: { type: "navigate", href: "/x" }, button: null, fill: false });
    expect(await menu([item("Default", role("admin")), item("Brand", role("guest")), item("Radix")])).toEqual([
      { type: "menu", text: "Theme", items: [link("Default"), link("Radix")], size: null, fill: false },
    ]);
    expect(await menu([item("Brand", role("guest"))])).toEqual([]);
    // One item that is not valid is not left out: the menu is replaced.
    expect(await menu([item("Default"), { text: "Nowhere", to: { provide: async () => null } }])).toEqual([INVALID]);

    const text = await element(host, TextController, { text: "a" });
    const tabs = async (written: unknown[]) => (await slot(host, [await element(host, TabsController, { tabs: written, address: { name: "section" } })])).deliver({ request: request() });
    expect(await tabs([{ text: "One", children: [text], when: role("admin") }, { text: "Two", children: [], when: role("guest") }, { text: "Three", children: [text] }])).toEqual([
      {
        type: "tabs",
        tabs: [
          { key: "one", text: "One", children: [{ type: "text", text: "a", fill: false }] },
          { key: "three", text: "Three", children: [{ type: "text", text: "a", fill: false }] },
        ],
        address: { name: "section" },
        size: null,
        fill: false,
      },
    ]);
    expect(await tabs([{ text: "Two", children: [], when: role("guest") }])).toEqual([]);
  });
});
