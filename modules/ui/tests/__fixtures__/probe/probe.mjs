const isLocation = (value) =>
  value !== null && typeof value === "object" && ["module", "file", "line", "column"].every((key) => key in value);

/** The value without the `location` of every delegated expression in it, so an expectation
 *  is written over what an expression is, not the line it sits on. */
export function withoutLocations(value) {
  if (Array.isArray(value)) return value.map(withoutLocations);
  if (value === null || typeof value !== "object") return value;
  const kept = {};
  for (const [key, member] of Object.entries(value)) if (!(key === "location" && isLocation(member))) kept[key] = withoutLocations(member);
  return kept;
}

// Reads a provider or a component, so a manifest test can assert on what it
// provides or draws, its expressions' locations left out unless `locations`
// asks for them.
export const Read = {
  async create(resource) {
    return {
      invoke: async () => {
        const { source } = resource;
        // `invoke` first: a part is read through the method its holders call.
        const provided = await (typeof source.invoke === "function" ? source.invoke({}) : source.provide());
        return resource.locations === true ? provided : withoutLocations(provided);
      },
    };
  },
};

// Invokes an operation or a component and returns its answer, expression locations left out
// unless `locations` asks for them.
export const Invoke = {
  async create(resource) {
    return {
      invoke: async (inputs) => {
        const answered = await resource.target.invoke(inputs);
        return resource.locations === true ? answered : withoutLocations(answered);
      },
    };
  },
};

// Checks a manifest, so a test can assert on exactly what was reported — a
// warning that must be absent included.
export const Diagnostics = {
  async create(resource, ctx) {
    return {
      async invoke() {
        const checked = await ctx.runtime.check(await ctx.resolveModuleFile(resource.source), { desugarImports: true });
        const lines = (keep) =>
          checked.diagnostics.filter(keep).map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`);
        return {
          loadError: checked.loadError ?? null,
          reported: lines((diagnostic) => diagnostic.severity !== "information"),
          noted: lines((diagnostic) => diagnostic.severity === "info" || diagnostic.severity === "hint"),
        };
      },
    };
  },
};
