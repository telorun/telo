import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { REF_IDENTITY } from "@telorun/sdk";

const record = (file, line) => appendFileSync(file, `${line}\n`);
const present = async (file) => {
  while (!existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 10));
};
/** What a resource does as it initializes, undone as it unwinds. */
const open = (ctx, { log }, label, before = async () => {}) =>
  ctx.effect("open", async () => {
    await before();
    record(log, `+${label}`);
    return { result: undefined, inverse: () => record(log, `-${label}`) };
  });

export const Runner = {
  create: (resource, ctx) => ({
    run: () =>
      ctx
        .effect("kernel hold", async () => {
          const release = ctx.acquireHold(`application ${resource.metadata.name}`);
          return { result: release, inverse: release };
        })
        .effect("running application", async (release) => {
          const at = await ctx.resolveModuleFile(resource.source);
          const run = await ctx.runtime.run(fileURLToPath(at), { isolation: resource.isolation });
          record(resource.log, `run ${resource.metadata.name}`);
          const forward = async (stream, to) => {
            for await (const chunk of stream) to.write(chunk);
          };
          void forward(run.stdout, ctx.stdout);
          void forward(run.stderr, ctx.stderr);
          void run.exitCode.then((code) => {
            record(resource.log, `exit ${resource.metadata.name} ${code}`);
            release();
          });
          if (resource.awaitStart !== false) await run.started;
          return { result: undefined, inverse: () => run.cancel("stopped") };
        }),
  }),
};

export const Server = {
  create: (resource, ctx) => {
    const id = randomUUID();
    return {
      run: () =>
        ctx
          .effect("kernel hold", async () => ({ result: undefined, inverse: ctx.acquireHold("acme server") }))
          .effect("listen", async () => {
            const server = createServer(async (request, response) => {
              const { kind, name } = resource.handler[REF_IDENTITY];
              const { text } = await ctx.invokeResolved(kind, name, resource.handler, {});
              response.end(JSON.stringify({ text, id, generation: ctx.watchGeneration }));
            });
            await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
            writeFileSync(resource.portFile, String(server.address().port));
            return {
              result: undefined,
              inverse: async () => {
                server.closeAllConnections();
                await new Promise((resolve) => server.close(resolve));
              },
            };
          }),
    };
  },
};

export const Greeter = {
  create: (resource, ctx) => ({
    init: () =>
      open(ctx, resource, resource.text, async () => {
        if (resource.opensAt) {
          record(resource.log, `?${resource.text}`);
          await present(resource.opensAt);
        }
        if (resource.fails) throw new Error(`${resource.text} does not open`);
      }),
    invoke: async () => ({ text: resource.store ? `${resource.text} from ${resource.store.name()}` : resource.text }),
  }),
};

export const Store = {
  create: (resource, ctx) => ({
    init: () =>
      open(ctx, resource, resource.name, async () => {
        const file = resource.failsFirstAt;
        if (!file) return;
        if (!existsSync(file)) writeFileSync(file, ctx.kernelInstanceId);
        else if (readFileSync(file, "utf8") !== ctx.kernelInstanceId) return;
        throw new Error(`${resource.name} is busy`);
      }),
    name: () => resource.name,
  }),
};

export const Once = {
  create: (resource) => ({ run: async () => record(resource.log, `once ${resource.text}`) }),
};

export const Latch = {
  create: (resource, ctx) => ({
    run: (runCtx) =>
      ctx.effect("kernel hold", async () => {
        const release = ctx.acquireHold("acme latch");
        const opened = present(resource.until).then(release);
        if (resource.starting) {
          await Promise.race([opened, new Promise((resolve) => runCtx.cancellation.onCancelled(resolve))]);
        }
        return { result: undefined, inverse: release };
      }),
  }),
};
