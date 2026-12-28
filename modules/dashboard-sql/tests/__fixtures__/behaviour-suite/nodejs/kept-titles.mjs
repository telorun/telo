/** Saves a dashboard under each title in turn, and answers what the store reads back of each, alone and in its listing. */
export const KeptTitles = {
  create: async (resource, ctx) => ({
    async invoke({ titles }, invokeCtx) {
      const store = ctx.resolveRef(resource.store, (value) => typeof value?.saveVersion === "function", () => "KeptTitles: 'store'", "Dashboards.Store");
      const kept = [];
      for (const [index, title] of titles.entries()) {
        const digest = `kept-${index}`;
        await store.saveVersion({ name: "kept", expectedVersion: index === 0 ? null : index, digest, document: digest, title, tags: [], actor: null, at: index }, invokeCtx);
        const read = await store.readDashboard({ name: "kept" }, invokeCtx);
        const { dashboards } = await store.listDashboards({ limit: 100 }, invokeCtx);
        kept.push([read.dashboard.title, dashboards.find(({ name }) => name === "kept").title]);
      }
      return { kept };
    },
  }),
};
