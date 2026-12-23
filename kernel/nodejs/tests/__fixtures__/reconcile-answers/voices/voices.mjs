import { InvokeError, isCelRecord, isCompiledValue, REF_IDENTITY } from "@telorun/sdk";

/** A value as a test compares it: what a settled one is, told apart from what a
 *  declaration holds before it was. */
function shown(value) {
  if (value === undefined || value === null || typeof value !== "object") return typeof value === "function" ? "function" : value;
  if (value[REF_IDENTITY]) return `${value[REF_IDENTITY].kind}/${value[REF_IDENTITY].name}`;
  if (value.__tagged) return `unread !${value.engine} ${value.source}`;
  if (isCompiledValue(value)) return `unevaluated ${value.source}`;
  if (value instanceof Uint8Array) return `bytes ${new TextDecoder().decode(value)}`;
  if (Array.isArray(value)) return value.map(shown);
  const members = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "metadata").map(([key, member]) => [key, shown(member)]));
  const type = Object.getPrototypeOf(value) === Object.prototype || isCelRecord(value) ? undefined : value.constructor?.name;
  return type ? { [type]: members } : members;
}

/** Answers everything it holds, was passed and may ask for. */
export const Say = {
  create: (resource, ctx) => ({
    snapshot: () => ({ note: resource.note }),
    async invoke(inputs, invocation) {
      if (inputs?.said === "nothing") throw new InvokeError("SPEECHLESS", "nothing to say", { times: 2 });
      const { kind: _kind, metadata: _metadata, each, to, asks, prepares, ...holds } = resource;
      return {
        holds: shown(holds),
        inputs: shown(inputs),
        texts: shown(ctx.translations.keyed()),
        ...(each === undefined ? {} : { each: shown(ctx.expandValue(each, {})) }),
        ...(asks ? { asked: shown(ctx.resolveDeclaredManifest(...asks.split(".").reverse())) } : {}),
        ...(to && !prepares ? { contract: shown(ctx.resolveContract("/to")), to: await ctx.invokeResolved(to[REF_IDENTITY].kind, to[REF_IDENTITY].name, to, inputs ?? {}, invocation) } : {}),
        ...(prepares ? { prepared: await prepared(ctx, prepares) } : {}),
      };
    },
  }),
};

async function prepared(ctx, document) {
  const { diagnostics, declaration, release } = await ctx.prepareDeclaration(document, { references: { "/to": "/to" } });
  const found = { diagnostics: diagnostics.map(({ code, message }) => `${code} ${message}`), holds: shown(declaration?.manifest) };
  await release?.();
  return found;
}

export const Tell = {
  create: ({ of }) => ({ call: () => JSON.stringify(shown(of), (_, value) => (typeof value === "bigint" ? Number(value) : value)) }),
};

export const Hall = {
  create: (resource, ctx) => ({
    invoke: (inputs, invocation) =>
      ctx.withZone("performs", (zoned) => ctx.invokeResolved(resource.performs[REF_IDENTITY].kind, resource.performs[REF_IDENTITY].name, resource.performs, inputs, zoned), invocation),
  }),
};

export const Sing = {
  create: (_, ctx) => ({
    invoke: async (_inputs, invocation) => ({ zone: ctx.requireZone("hall", invocation).keys.map(({ ref }) => ref.name) }),
  }),
};
