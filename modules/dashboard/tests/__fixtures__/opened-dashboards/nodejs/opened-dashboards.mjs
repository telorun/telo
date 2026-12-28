/** Opens a dashboard through the catalog's one entry, reads it and releases it. */
export const Open = {
  create: async (resource, ctx) => {
    const isCatalog = (value) => typeof value?.open === "function";
    const catalog = ctx.resolveRef(resource.catalog, isCatalog, () => "'catalog'", "Dashboards.Catalog");
    return {
      async invoke({ dashboard, version, principal, held }, invokeCtx) {
        const asked = version === undefined ? {} : { version: Number(version) };
        const opened = await catalog.open({ dashboard, principal, ...asked }, invokeCtx);
        try {
          const { title, cells } = opened.declaration;
          const live = [];
          for (const pointer of held) {
            // A refusal by its code; a live dataset is no reference.
            const at = await opened.held(pointer, invokeCtx).catch((error) => error);
            live.push(at.code ?? ("__ref" in at ? "reference" : "dataset"));
          }
          return {
            version: opened.version,
            declared: opened.declared,
            title: title.text,
            panels: cells.map(({ panel }) => `${panel.kind.split(".")[1]} ${panel.name}`),
            failing: opened.failing.map(({ pointer, issues }) => [pointer, ...issues.map(({ code }) => code)].join(" ")),
            held: live,
          };
        } finally {
          await opened.release();
        }
      },
    };
  },
};

/** Answers a failure as its code and message, as a page shows it in place of what failed. */
const settled = async (read) => {
  try {
    return await read();
  } catch (error) {
    return { code: error.code ?? null, message: error.message, ...(error.data && { data: error.data }) };
  }
};

/** Opens a dashboard and makes the reads a page makes of it, each on its own. */
export const Read = {
  create: async (resource, ctx) => {
    const catalog = ctx.resolveRef(resource.catalog, (value) => typeof value?.open === "function", () => "'catalog'", "Dashboards.Catalog");
    return {
      async invoke({ dashboard, document, principal, parameters, timeZone, reads }, invokeCtx) {
        const opened = await (document === undefined ? catalog.open({ dashboard, principal }, invokeCtx) : catalog.openDraft({ document, principal }, invokeCtx));
        try {
          const reading = opened.read({ parameters, timeZone });
          const place = (path) => opened.outline.panels.find((panel) => panel.path === path);
          const made = {
            rows: ({ panel, repeat }) => reading.rows(panel, repeat, invokeCtx),
            repeated: ({ panel, repeat }) => reading.repeated(panel, repeat, invokeCtx),
            choices: ({ parameter, search, limit, cursor }) => reading.choices(parameter, { search, limit, cursor }, invokeCtx),
            parameters: () => reading.parameters,
            follows: () => ({
              texts: opened.outline.textParameters(),
              rows: Object.fromEntries(opened.outline.panels.filter(({ kind }) => kind === "Dashboards.ChartPanel").map((panel) => [panel.path, [opened.outline.rowParameters(panel), opened.outline.drawingParameters(panel)]])),
              repeated: Object.fromEntries(opened.outline.panels.filter(({ kind }) => kind === "Dashboards.RepeatPanel").map((panel) => [panel.path, opened.outline.repeatedParameters(panel)])),
            }),
            choiceParameters: ({ parameter }) => opened.outline.choiceParameters(parameter),
            place: ({ panel }) => ({ pointer: place(panel).pointer, kind: place(panel).kind, repeats: place(panel).repeats.map(({ path }) => path) }),
          };
          return { answers: await Promise.all(reads.map(({ read, ...request }) => settled(async () => made[read](request)))) };
        } finally {
          await opened.release();
        }
      },
    };
  },
};

/** Answers what a caller may build a dashboard from, and which they may change. */
export const Offer = {
  create: async (resource, ctx) => {
    const catalog = ctx.resolveRef(resource.catalog, (value) => typeof value?.palette === "function", () => "'catalog'", "Dashboards.Catalog");
    return {
      async invoke({ principal, dashboards }, invokeCtx) {
        const { kinds, datasets, marks } = await catalog.palette(principal, invokeCtx);
        const mayEdit = { "a new one": await catalog.mayEdit({ principal }, invokeCtx) };
        for (const dashboard of dashboards) mayEdit[dashboard] = await catalog.mayEdit({ dashboard, principal }, invokeCtx);
        return { kinds: kinds.map(({ kind }) => kind), datasets, marks, mayEdit };
      },
    };
  },
};
