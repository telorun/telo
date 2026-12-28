/** Judges a document as whoever stores dashboards would, each finding as `<code> [<rule>] <pointer>`. */
export const Judge = {
  create: async (resource, ctx) => ({
    async invoke({ text, references }) {
      const { diagnostics, declaration } = await ctx.prepareDeclaration(text, { references });
      const name = declaration?.manifest.name ?? null;
      await declaration?.release();
      const findings = diagnostics.map(({ code, rule, pointer }) => [code, rule, pointer].filter((part) => part !== undefined).join(" "));
      return { findings, name };
    },
  }),
};

/** The kinds a dashboard written as text may hold. */
export const HeldKinds = {
  create: async (resource, ctx) => ({
    async invoke() {
      return { kinds: ctx.resolveDeclarationKinds("Dashboards.Dashboard").map(({ kind }) => kind) };
    },
  }),
};
