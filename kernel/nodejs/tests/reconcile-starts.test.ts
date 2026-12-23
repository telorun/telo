import { describe, expect, it } from "vitest";
import { freePort, holdAt, probe, request, running } from "./reconciled-app.js";

/**
 * What runs once an edit changed who starts what: exactly what a boot of the
 * edited manifest would start, whatever goes on running left as it is.
 */
const beacon = (name: string, port?: number) =>
  `---\nkind: Acme.Beacon\nmetadata: { name: ${name} }\nlabel: ${name}\n${port ? `port: ${port}\n` : ""}`;
const target = (name: string, entries: string) => `---\nkind: Telo.Target\nmetadata: { name: ${name} }\ntargets: ${entries}\n`;
const app = (...documents: string[]) => documents.join("").slice(4);
const TARGETS = (entries: string) => `targets: ${entries}\n`;

/** What answers at `port`; undefined where nothing listens. */
const at = async (port: number) => (await request(port, "/").catch(() => undefined))?.body;

describe("a service its target no longer starts", () => {
  it("goes down with the target's new list, and what the list keeps stays up", async () => {
    const port = await freePort();
    const { reconcile, instance } = await running(app(beacon("web", port), beacon("jobs"), target("stack", "[!ref web, !ref jobs]")), TARGETS("[!ref stack]"));
    const jobs = instance("jobs");
    expect(await at(port)).toBe("web");
    const outcome = await reconcile(["[!ref web, !ref jobs]", "[!ref jobs]"]);
    expect([...outcome.reinitialized].sort()).toEqual(["Acme.Beacon/web", "Telo.Target/stack"]);
    expect([probe().log, await at(port), instance("jobs") === jobs]).toEqual([["stop web"], undefined, true]);
  }, 60_000);

  it.each([
    ["turned false", "1 == 2", ["stop web"], undefined],
    ["still true", "2 == 2", ["stop web", "run web"], "web"],
  ])("goes down behind a condition that changed, and is started again where it holds: %s", async (_, condition, log, answer) => {
    const port = await freePort();
    const { reconcile } = await running(app(beacon("web", port), target("stack", `[{ ref: !ref web, when: !cel "1 == 1" }]`)), TARGETS("[!ref stack]"));
    await reconcile(["1 == 1", condition]);
    expect([probe().log, await at(port)]).toEqual([log, answer]);
  }, 60_000);

  it("stays up while another target that stands reached it, and goes down once both drop it", async () => {
    const port = await freePort();
    const { reconcile, instance } = await running(
      app(beacon("web", port), beacon("jobs"), target("one", "[!ref web, !ref jobs]"), target("two", "[!ref web]")),
      TARGETS("[!ref one, !ref two]"),
    );
    const web = instance("web");
    expect((await reconcile(["name: one }\ntargets: [!ref web, !ref jobs]", "name: one }\ntargets: [!ref jobs]"])).reinitialized).toEqual(["Telo.Target/one"]);
    expect([probe().log, await at(port), instance("web") === web]).toEqual([[], "web", true]);
    await reconcile(["name: two }\ntargets: [!ref web]", "name: two }\ntargets: []"]);
    expect([probe().log, await at(port)]).toEqual([["stop web"], undefined]);
  }, 60_000);

  it("goes down with the nested targets only the dropped one started, at any depth", async () => {
    const port = await freePort();
    const { reconcile } = await running(
      app(beacon("web", port), beacon("jobs"), target("deep", "[!ref web]"), target("inner", "[!ref deep, !ref jobs]"), target("outer", "[!ref inner, !ref jobs]")),
      TARGETS("[!ref outer]"),
    );
    const outcome = await reconcile(["[!ref inner, !ref jobs]", "[!ref jobs]"]);
    expect([...outcome.reinitialized].sort()).toEqual(["Acme.Beacon/web", "Telo.Target/deep", "Telo.Target/inner", "Telo.Target/outer"]);
    expect([probe().log, await at(port)]).toEqual([["stop web"], undefined]);
  }, 60_000);

  it("is not started where the same edit changes it", async () => {
    const port = await freePort();
    const { reconcile } = await running(app(beacon("web", port), beacon("jobs"), target("stack", "[!ref web, !ref jobs]")), TARGETS("[!ref stack]"));
    await reconcile(["label: web", "label: changed"], ["[!ref web, !ref jobs]", "[!ref jobs]"]);
    expect([probe().log, await at(port)]).toEqual([["stop web"], undefined]);
  }, 60_000);

  it("frees its port before another one entered in its place binds it", async () => {
    const port = await freePort();
    const { reconcile } = await running(app(beacon("web", port), beacon("next", port), target("stack", "[!ref web]")), TARGETS("[!ref stack]"));
    await reconcile(["[!ref web]", "[!ref next]"]);
    expect([probe().log, await at(port)]).toEqual([["stop web", "run next"], "next"]);
  }, 60_000);

  it("ends the application where nothing else runs", async () => {
    const { reconcile, kernel } = await running(app(beacon("web"), target("stack", "[!ref web]")), TARGETS("[!ref stack]"));
    await reconcile(["[!ref web]", "[]"]);
    await kernel.waitForIdle();
    expect(probe().log).toEqual(["stop web"]);
  }, 60_000);

  it("ends as the ending it is, not as a degraded kernel, when the application finishes before the new start", async () => {
    const { reconcile, kernel } = await running(
      app("---\nkind: Telo.Import\nmetadata: { name: Own }\nsource: ./own\n", "---\nkind: Own.Boss\nmetadata: { name: boss }\n", beacon("next"), target("stack", "[!ref boss]")),
      TARGETS("[!ref stack]"),
      {
        "own/telo.yaml": `kind: Telo.Library
metadata: { name: Own }
exports: { kinds: [Boss] }
---
kind: Telo.Definition
metadata: { name: Boss }
extends: Telo.Service
controllers: ["pkg:telo/local/js?path=./boss.mjs#Boss"]
schema: { type: object, additionalProperties: false }
`,
        "own/boss.mjs": `export const Boss = {
  create: (_resource, ctx) => ({
    run: () =>
      ctx.effect("boss", async () => {
        const hold = ctx.acquireHold("boss");
        return {
          result: undefined,
          inverse: async () => {
            hold();
            const gate = globalThis.__acme.gates.boss;
            if (gate) { gate.arrive(); await gate.opened; }
          },
        };
      }),
  }),
};
`,
      },
    );
    const gate = holdAt("boss");
    const reconciled = reconcile(["targets: [!ref boss]", "targets: [!ref next]"]).then(
      () => undefined,
      (error: { code?: string }) => error,
    );
    await gate.arrived;
    const down = kernel.teardown();
    gate.open();

    expect(((await reconciled) as { code?: string } | undefined)?.code).not.toBe("ERR_RECONCILE_FAILED");
    await down;
  }, 60_000);

  it("goes down with the start its controller asked for itself", async () => {
    const { reconcile } = await running(
      app("---\nkind: Telo.Import\nmetadata: { name: Own }\nsource: ./own\n", "---\nkind: Own.Boss\nmetadata: { name: boss }\nstarts: jobs\n", beacon("jobs")),
      TARGETS("[!ref boss]"),
      {
        "own/telo.yaml": `kind: Telo.Library
metadata: { name: Own }
exports: { kinds: [Boss] }
---
kind: Telo.Definition
metadata: { name: Boss }
extends: Telo.Service
controllers: ["pkg:telo/local/js?path=./boss.mjs#Boss"]
schema: { type: object, additionalProperties: false, properties: { starts: { type: string } } }
`,
        "own/boss.mjs": `export const Boss = {
  create: ({ starts }, ctx) => ({
    run: () =>
      ctx.effect("boss", async () => {
        if (starts) await ctx.run(starts);
        return { result: undefined, inverse: ctx.acquireHold("boss") };
      }),
  }),
};
`,
      },
    );
    await reconcile(["starts: jobs\n", ""]);
    expect(probe().log).toEqual(["stop jobs"]);
  }, 60_000);

  it.each(["isolated", "shared"])("goes down in the library exporting it, one that is %s", async (lifecycle) => {
    const port = await freePort();
    const library = `kind: Telo.Library\nmetadata: { name: Stack }\nlifecycle: ${lifecycle}\nimports: { Acme: ../acme }\nexports: { resources: [web] }\n${beacon("web", port)}`;
    const { reconcile, instance } = await running(
      app(beacon("jobs"), target("stack", "[!ref Lib.web]"), "---\nkind: Telo.Import\nmetadata: { name: Lib }\nsource: ./stack\n"),
      TARGETS("[!ref stack]"),
      { "stack/telo.yaml": library },
    );
    const lib = instance("Lib");
    expect((await reconcile(["[!ref Lib.web]", "[!ref Lib.web, !ref jobs]"])).reinitialized).toEqual(["Telo.Target/stack"]);
    expect([probe().log, await at(port), instance("Lib") === lib]).toEqual([["run jobs"], "web", true]);
    const outcome = await reconcile(["[!ref Lib.web, !ref jobs]", "[!ref jobs]"]);
    expect(outcome.reinitialized).toEqual(["Acme.Beacon/Lib.web", "Telo.Target/stack"]);
    expect([probe().log, await at(port), instance("Lib") === lib]).toEqual([["run jobs", "stop web"], undefined, true]);
    await reconcile(["targets: [!ref jobs]", "targets: [!ref jobs, !ref Lib.web]"]);
    expect(await at(port)).toBe("web");
  }, 60_000);
});

it("no longer runs a service of a shared library once the library whose own import started it is no longer imported", async () => {
  const library = (name: string, rest: string) => `kind: Telo.Library\nmetadata: { name: ${name} }\n${rest}`;
  const outer = "---\nkind: Telo.Import\nmetadata: { name: Outer }\nsource: ./outer\n";
  const { edit, kernel } = await running(
    `${target("boot", "[!ref Outer.stack]")}${outer}`,
    TARGETS("[!ref boot]"),
    {
      "pool/telo.yaml": library("Pool", `lifecycle: shared\nimports: { Acme: ../acme }\nexports: { resources: [svc] }\n${beacon("svc")}`),
      "outer/telo.yaml": library("Outer", `imports: { Mid: ../mid }\nexports: { resources: [Mid.stack] }\n`),
      "mid/telo.yaml": library("Mid", `imports: { Pool: ../pool }\nexports: { resources: [stack] }\n${target("stack", "[!ref Pool.svc]")}`),
    },
    {},
    "{ Pool: ./pool }",
  );
  await edit([outer, ""], ["[!ref Outer.stack]", "[]"]);
  expect(await kernel.reconcile()).toEqual({ reinitialized: ["Acme.Beacon/Pool.svc", "Telo.Target/boot"], removed: ["Telo.Import/Outer"] });
  expect(probe().log).toEqual(["stop svc"]);
}, 60_000);

describe("a service of a library imported twice", () => {
  const KIT = `kind: Telo.Library
metadata: { name: Kit }
imports: { Acme: ../acme }
variables: { word: { type: string } }
exports: { resources: [boot] }
---
kind: Acme.Greeter
metadata: { name: marks }
text: !cel "variables.word"
${beacon("svc")}${target("boot", "[!ref svc]")}`;
  const taken = (alias: string) => `${alias}: { source: ./kit, variables: { word: ${alias.toLowerCase()} } }`;
  const written = (alias: string) => `---\nkind: Telo.Import\nmetadata: { name: ${alias} }\nsource: ./kit\nvariables: { word: ${alias.toLowerCase()} }\n`;
  const STACK = target("stack", "[!ref One.boot, !ref Two.boot]");
  const forms = {
    "in the `imports:` map": () =>
      running(app(beacon("stays"), STACK), TARGETS("[!ref stays, !ref stack]"), { "kit/telo.yaml": KIT }, {}, `{ Acme: ./acme, ${taken("One")}, ${taken("Two")} }`),
    "as documents": () =>
      running(app(beacon("stays"), STACK, written("One"), written("Two")), TARGETS("[!ref stays, !ref stack]"), { "kit/telo.yaml": KIT }),
  };

  it.each(
    Object.keys(forms).flatMap((form) => [
      [form, "Two", "[!ref One.boot]"],
      [form, "One", "[!ref Two.boot]"],
    ]),
  )("goes down alone once nothing starts it in one of them, imported %s: %s", async (form, dropped, kept) => {
    const { reconcile } = await forms[form as keyof typeof forms]();
    expect((await reconcile(["[!ref One.boot, !ref Two.boot]", kept])).reinitialized).toEqual([
      `Acme.Beacon/${dropped}.svc`,
      `Telo.Target/${dropped}.boot`,
      "Telo.Target/stack",
    ]);
    expect(probe().log).toEqual(["stop svc"]);
  }, 60_000);

  it("goes down alone where another library starts them", async () => {
    const { editFile, kernel } = await running(app(beacon("stays")), TARGETS("[!ref stays, !ref Outer.stack]"), {
      "kit/telo.yaml": KIT,
      "outer/telo.yaml":
        `kind: Telo.Library\nmetadata: { name: Outer }\nexports: { resources: [stack] }\nimports: { ${taken("One")}, ${taken("Two")} }\n${STACK}`.replaceAll("./kit", "../kit"),
    }, {}, "{ Acme: ./acme, Outer: ./outer }");
    await editFile("outer/telo.yaml", ["[!ref One.boot, !ref Two.boot]", "[!ref One.boot]"]);
    expect((await kernel.reconcile()).reinitialized).toEqual(["Acme.Beacon/Outer.Two.svc", "Telo.Target/Outer.Two.boot", "Telo.Target/Outer.stack"]);
    expect(probe().log).toEqual(["stop svc"]);
  }, 60_000);
});

describe("a target's changed list", () => {
  it("starts what it adds and leaves what it keeps, a target started behind a condition included", async () => {
    const { reconcile, instance } = await running(
      app(beacon("web"), beacon("jobs"), target("inner", "[!ref web]"), target("outer", "[!ref inner]")),
      TARGETS(`[{ ref: !ref outer, when: !cel "1 == 1" }]`),
    );
    const kept = [instance("web"), instance("inner")];
    expect((await reconcile(["targets: [!ref inner]", "targets: [!ref inner, !ref jobs]"])).reinitialized).toEqual(["Telo.Target/outer"]);
    expect(probe().log).toEqual(["run jobs"]);
    expect([instance("web"), instance("inner")]).toEqual(kept);
  }, 60_000);

  it("undoes a task it drops and leaves it to run again, and does nothing about an operation", async () => {
    const { reconcile, instance } = await running(
      app(
        beacon("web"),
        "---\nkind: Acme.Chore\nmetadata: { name: chore }\nlabel: chore\n",
        "---\nkind: Acme.Greeter\nmetadata: { name: greet }\ntext: Hello\n",
        target("stack", "[!ref chore, !ref greet, !ref web]"),
      ),
      TARGETS("[!ref stack]"),
    );
    const greet = instance("greet");
    const outcome = await reconcile(["[!ref chore, !ref greet, !ref web]", "[!ref web]"]);
    expect([...outcome.reinitialized].sort()).toEqual(["Acme.Chore/chore", "Telo.Target/stack"]);
    expect([probe().log, instance("greet") === greet]).toEqual([["undo chore"], true]);
    await reconcile(["targets: [!ref web]", "targets: [!ref web, !ref chore]"]);
    expect(probe().log).toEqual(["undo chore", "run chore"]);
  }, 60_000);
});

it("starts what changed again in the order a boot does, whichever edit rebuilt a starter before", async () => {
  const { reconcile } = await running(
    app(beacon("first"), beacon("second"), beacon("last"), target("stack", "[!ref first]")),
    TARGETS("[!ref stack, !ref last]"),
  );
  await reconcile(["targets: [!ref first]", "targets: [!ref first, !ref second]"]);
  probe().log.length = 0;
  await reconcile(["label: last", "label: last2"], ["label: second", "label: second2"], ["label: first", "label: first2"]);
  expect(probe().log.slice(3)).toEqual(["run first2", "run second2", "run last2"]);
}, 60_000);

it("moves to the watch generation it is handed once everything runs, and only for an edit that replaced something", async () => {
  const { kernel, edit } = await running(app(beacon("web")), TARGETS("[!ref web]"));
  const moved: string[] = [];
  kernel.watchGenerations.subscribe((generation) => moved.push(`${generation} after ${probe().log.join(", ")}`), () => undefined as never);
  await edit(["label: web", "label: web # as it was"]);
  await kernel.reconcile({ watchGeneration: "g2" });
  expect(kernel.watchGeneration).toBe("g1");
  await edit(["label: web # as it was", "label: other"]);
  await kernel.reconcile({ watchGeneration: "g3" });
  expect([kernel.watchGeneration, moved]).toEqual(["g3", ["g3 after stop web, run other"]]);
}, 60_000);
