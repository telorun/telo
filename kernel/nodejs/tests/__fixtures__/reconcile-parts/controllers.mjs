import { createServer } from "node:http";
import { REF_IDENTITY, Stream } from "@telorun/sdk";

const record = (entry) => globalThis.__acme.log.push(entry);
/** Wait at the gate `name`, where the test holds one. */
const pass = async (name) => {
  const gate = name && globalThis.__acme.gates[name];
  if (!gate) return;
  gate.arrive();
  await gate.opened;
};
/** What a resource does as it initializes, undone as it unwinds. */
const open = (ctx, label, { startsAt, fails }) =>
  ctx.effect("open", async () => {
    await pass(startsAt);
    if (fails) throw new Error(`${label} does not open`);
    record(`+${label}`);
    return { result: undefined, inverse: () => record(`-${label}`) };
  });

export const Store = {
  create: (resource, ctx) => ({ init: () => open(ctx, resource.file, resource), file: () => resource.file }),
};

export const Greeter = {
  create: (resource, ctx) => ({
    note: resource.text,
    init: () => open(ctx, resource.text, resource),
    async invoke(_inputs, invocation) {
      if (resource.reads) void resource.next[resource.reads];
      await pass(resource.waits);
      if (resource.opens) {
        const opener = resource.opens === "module" ? ctx.moduleContext : resource.opens === "nested" ? ctx.spawnChildContext() : ctx;
        const child = opener.spawnChildContext();
        child.registerManifest({ kind: "Acme.Greeter", metadata: { name: "inner" }, text: "inner", asks: resource.asks });
        await child.initializeResources();
        await child.invoke("Acme.Greeter", "inner", {});
        await child.teardownResources();
      } else if (resource.asks) ctx.resolveDeclaredManifest(...resource.asks.split(".").reverse());
      if (resource.keeps) ctx.resolveDeclaredManifest(resource.keeps);
      const text = resource.store ? `${resource.text} from ${resource.store.file()}` : resource.text;
      if (resource.reports) await ctx.setStatus({ text });
      if (resource.next) {
        const { kind, name } = resource.next[REF_IDENTITY];
        const { text: more } = resource.direct
          ? await resource.next.invoke({}, invocation)
          : await ctx.invokeResolved(kind, name, resource.next, {}, invocation);
        return { text: `${text}, ${more}` };
      }
      if (!resource.streams) return { text };
      const items = async function* () {
        yield text;
        await pass("item");
        yield `${text} again`;
      };
      return { items: new Stream(items()) };
    },
  }),
};

export const Router = {
  create: (resource, ctx) => ({
    init: () => open(ctx, resource.label ?? "router", {}),
    async handle(path) {
      const route = resource.routes.find((each) => each.path === path);
      const { kind, name } = route.handler[REF_IDENTITY];
      const result = await ctx.invokeResolved(kind, name, route.handler, {});
      return route.reply === undefined ? result.text : ctx.expandValue(route.reply, { result });
    },
  }),
};

export const Server = {
  create: (resource, ctx) => ({
    run: () =>
      ctx
        .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("acme server") }))
        .effect("listen", async () => {
          const server = createServer((request, response) => {
            resource.router.handle(request.url).then(
              (body) => response.end(String(body)),
              (error) => {
                response.statusCode = 503;
                response.end(error.code);
              },
            );
          });
          await new Promise((resolve, reject) => server.once("error", reject).listen(Number(resource.port), "127.0.0.1", resolve));
          record("run server");
          return {
            result: undefined,
            inverse: async () => {
              server.closeAllConnections();
              await new Promise((resolve) => server.close(resolve));
              record("stop server");
            },
          };
        }),
  }),
};

export const Beacon = {
  create: ({ label, port }, ctx) => ({
    run: () =>
      ctx
        .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold(label) }))
        .effect("listen", async () => {
          const server = port && createServer((_request, response) => response.end(label));
          if (server) await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
          record(`run ${label}`);
          return {
            result: undefined,
            inverse: async () => {
              server?.closeAllConnections();
              if (server) await new Promise((resolve) => server.close(resolve));
              record(`stop ${label}`);
            },
          };
        }),
  }),
};

export const Chore = {
  create: ({ label }, ctx) => ({
    run: () =>
      ctx.effect("chore", async () => {
        record(`run ${label}`);
        return { result: undefined, inverse: () => record(`undo ${label}`) };
      }),
  }),
};
