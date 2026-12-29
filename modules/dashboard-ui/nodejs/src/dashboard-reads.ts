import {
  documentName,
  DrawingBudget,
  isDashboardCatalog,
  partFailure,
  type DashboardCatalog,
  type DashboardReading,
  type OpenDashboard,
  type Palette,
  type PanelPlace,
  type Principal,
} from "@telorun/dashboard";
import { formatMessage, integerInput, InvokeError, readMessage, type InvokeContext, type ResourceContext, type ResourceInstance, type TextRecord } from "@telorun/sdk";
import { appRelativePath, MOUNT_PATH_HEADER, type ElementRequest } from "@telorun/ui";
import { DashboardNodes, markdownNode, repeatNotes } from "./dashboard-nodes.js";
import { wordedEntries, wordedKinds, wordingIn, type DeclaredWords } from "./form-words.js";
import type { ControlWords } from "./page-controls.js";
import { atItsKey, inTheBody, readKeys, type ReadKeys } from "./read-request.js";

interface ReadResource {
  kind: string;
  metadata: { name: string };
  catalog: unknown;
  leftOut?: TextRecord;
  placeholder?: TextRecord;
  controlWords?: ControlWords;
}

/** A request for something of one dashboard, as a route hands it on. */
interface ReadInputs {
  dashboard: string;
  query: Record<string, unknown>;
  principal: Principal;
  timeZone: string;
  panel?: string;
  parameter?: string;
  /** Where the request was sent, which the addresses answered are written under. */
  path?: string;
  request?: ElementRequest & { lang: string };
}

interface Read {
  readonly open: OpenDashboard;
  readonly reading: DashboardReading;
  readonly keys: ReadKeys;
  readonly inputs: ReadInputs;
  readonly catalog: DashboardCatalog;
  readonly resource: ReadResource;
  readonly ctx: ResourceContext;
  readonly invokeCtx: InvokeContext | undefined;
}

const catalogOf = (resource: ReadResource, ctx: ResourceContext): DashboardCatalog =>
  ctx.resolveRef(resource.catalog, isDashboardCatalog, () => `${resource.kind} "${resource.metadata.name}": 'catalog'`, "Dashboards.Catalog");

/** The controller of a read: the dashboard is open while it is answered, and a refusal names the key of the address it is about. */
const read = (answer: (read: Read) => Promise<unknown>) => ({
  create: async (resource: ReadResource, ctx: ResourceContext): Promise<ResourceInstance> => {
    const catalog = catalogOf(resource, ctx);
    return {
      invoke: async (given, invokeCtx) => {
        const inputs = given as ReadInputs;
        try {
          const keys = readKeys(inputs.query);
          const open = await catalog.open({ dashboard: inputs.dashboard, version: keys.version, principal: inputs.principal }, invokeCtx);
          try {
            const reading = open.read({ parameters: keys.parameters, timeZone: inputs.timeZone });
            return await answer({ open, reading, keys, inputs, catalog, resource, ctx, invokeCtx });
          } finally {
            await open.release();
          }
        } catch (error) {
          throw atItsKey(error);
        }
      },
    };
  },
});

/** The nodes of a dashboard, addressed under the path the request came by as its application writes one, of which the last `tail` segments are the route's own. */
const nodesOf = ({ open, reading, inputs, catalog, resource, ctx, invokeCtx }: Read, tail: number) =>
  new DashboardNodes({
    open,
    reading,
    path: appRelativePath(inputs.path!.split("?")[0]!, inputs.request!.headers[MOUNT_PATH_HEADER] as string | undefined).split("/").slice(0, -tail).join("/"),
    id: `${catalog.id}/${open.name}`,
    request: inputs.request!,
    words: resource.controlWords,
    ctx,
    invokeCtx,
  });

export const ReadView = read(async (at) => ({ version: at.open.version, children: await nodesOf(at, 1).dashboard() }));

export const ReadPanelView = read(async (at) => {
  const { open, reading, keys, inputs, invokeCtx, ctx, resource } = at;
  const { lang } = inputs.request!;
  const place = open.outline.panels.find(({ path }) => path === inputs.panel);
  if (place?.kind === "Dashboards.TextPanel") return { children: [markdownNode(await shown(at, `The panel ${place.path}`, async () => reading.note(place.path, lang, keys.repeat)))] };
  const { values, truncated } = await shown(at, `The panel ${inputs.panel}`, () => reading.repeated(inputs.panel!, keys.repeat, invokeCtx));
  const nodes = await nodesOf(at, 3).repeated(place as PanelPlace, keys.repeat, values);
  return { children: [...nodes, ...repeatNotes(values.length, truncated, worded(resource.leftOut!, lang, ctx, { count: values.length }))] };
});

/** A text of this module in the viewer's language. */
function worded(text: TextRecord, lang: string, ctx: ResourceContext, values: Record<string, number> = {}): string {
  const record = ctx.translations.translate(lang, text);
  const message = readMessage(record.text);
  if (!message.ok) throw new Error(`${JSON.stringify(record.text)} is no message.`);
  return formatMessage(message.message, record.lang, values);
}

/** What a read answers one part of a dashboard with. Its failure is told as that part's own would be beside others. */
async function shown<T>({ open, ctx }: Read, part: string, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    throw partFailure(error, { what: `${part} of the dashboard ${open.name}`, log: ctx.log });
  }
}

export const ReadRows = read(async (at) => {
  const { reading, keys, inputs, invokeCtx } = at;
  const { timeZone, domains, rows, previous, overlays, roots } = await shown(at, `The panel ${inputs.panel}`, () => reading.rows(inputs.panel!, keys.repeat, invokeCtx));
  const answered = (answer: Pick<typeof overlays[number], "rows" | "previous">) => ({ rows: answer.rows, ...(answer.previous && { previous: answer.previous }) });
  return { timeZone, parameters: roots.parameters.value, ...(domains && { domains }), ...answered({ rows, previous }), overlays: overlays.map(answered) };
});

export const ReadParameters = read(async ({ open, reading }) => ({
  parameters: Object.fromEntries(open.outline.textParameters().map((name) => [name, reading.parameters[name] ?? null])),
}));

export const ReadChoices = read(async (at) => {
  const { reading, inputs, invokeCtx } = at;
  const { search, limit, cursor } = inputs.query as { search?: string; limit?: unknown; cursor?: string };
  return shown(at, `The control of ${inputs.parameter}`, () => reading.choices(inputs.parameter!, { search, limit: integerInput(limit), cursor }, invokeCtx));
});

/** Which dashboard a document creates: the name it gives itself. */
export const ReadDocumentName = {
  create: async (resource: unknown, ctx: ResourceContext): Promise<ResourceInstance> => ({
    invoke: async (inputs) => {
      const dashboard = await documentName((inputs as { document: string }).document, ctx);
      if (dashboard !== undefined) return { dashboard };
      throw new InvokeError("ERR_INPUT_INVALID", "The document gives its dashboard no `name`.", {
        issues: [{ pointer: "/body/document", keyword: "required", params: { missingProperty: "name" } }],
      });
    },
  }),
};

/** What a caller may build a dashboard from, in their language. */
export const ReadKinds = {
  create: async (resource: ReadResource & DeclaredWords, ctx: ResourceContext): Promise<ResourceInstance> => {
    const catalog = catalogOf(resource, ctx);
    // The kinds are the same for every caller; what each may use of the catalog is judged per request.
    const kinds = new Map<string, Palette["kinds"]>();
    return {
      invoke: async (inputs, invokeCtx) => {
        const { principal, lang } = inputs as { principal: Principal; lang: string };
        const palette = await catalog.palette(principal, invokeCtx);
        const wording = wordingIn(lang, resource, (language, text) => ctx.translations.translate(language, text));
        if (!kinds.has(lang)) kinds.set(lang, wordedKinds(palette.kinds, wording));
        return { ...palette, kinds: kinds.get(lang), ...wordedEntries(palette, wording) };
      },
    };
  },
};

/** What a page may offer the caller: to create a dashboard, and to change the one named. */
export const ReadPermission = {
  create: async (resource: ReadResource, ctx: ResourceContext): Promise<ResourceInstance> => {
    const catalog = catalogOf(resource, ctx);
    return {
      invoke: async (inputs, invokeCtx) => {
        const { dashboard, principal } = inputs as { dashboard?: string | null; principal: Principal };
        const [create, edit] = await Promise.all([catalog.mayEdit({ principal }, invokeCtx), dashboard == null ? undefined : catalog.mayEdit({ dashboard, principal }, invokeCtx)]);
        return { create, ...(edit !== undefined && { edit }) };
      },
    };
  },
};

interface PreviewInputs {
  document: string;
  parameters: Record<string, unknown>;
  principal: Principal;
  timeZone: string;
  request: ElementRequest & { lang: string };
}

/** A document drawn without being stored, its nodes holding everything they show. */
export const ReadPreview = {
  create: async (resource: ReadResource, ctx: ResourceContext): Promise<ResourceInstance> => {
    const catalog = catalogOf(resource, ctx);
    return {
      invoke: async (given, invokeCtx) => {
        const { document, parameters, principal, timeZone, request } = given as PreviewInputs;
        const open = await catalog.openDraft({ document, principal }, invokeCtx);
        let budget: DrawingBudget | undefined;
        try {
          const { lang } = request;
          const reading = open.read({ parameters, timeZone });
          budget = await DrawingBudget.of(open, reading, ctx, invokeCtx);
          const nodes = new DashboardNodes({
            open,
            reading,
            path: "",
            id: `${catalog.id}/preview`,
            request,
            words: resource.controlWords,
            ctx,
            invokeCtx,
            preview: { budget, placeholder: worded(resource.placeholder!, lang, ctx), leftOut: (count) => worded(resource.leftOut!, lang, ctx, { count }) },
          });
          const issues = open.failing.flatMap((panel) => panel.issues);
          return { children: await nodes.dashboard(), ...(issues.length > 0 && { issues }) };
        } catch (error) {
          throw inTheBody(error);
        } finally {
          await budget?.close();
          await open.release();
        }
      },
    };
  },
};
