import { isDashboardCatalog } from "@telorun/dashboard";
import { type ResourceContext, type ResourceInstance, type TextRecord } from "@telorun/sdk";
import type { AssetFile, Binding, ElementInstance, ElementRequest } from "@telorun/ui";
import type { SpecNode } from "./answer-nodes.js";

interface EditingPartResource {
  kind: string;
  metadata: { name: string };
  component: unknown;
  catalog: unknown;
  basePath: string;
  dashboard?: Binding | null;
  copy?: boolean | null;
  texts: Readonly<Record<string, TextRecord>>;
}

/** A published browser component, recognised by what it answers. */
interface PublishedComponent {
  provide(): Promise<{ assets: AssetFile[]; export: string }>;
}
const isPublishedComponent = (value: unknown): value is PublishedComponent => typeof (value as Partial<PublishedComponent> | null)?.provide === "function";

/** Places the editor with its words in the viewer's language, and the files whatever it previews is drawn with. */
export const EditingPart = {
  create: async ({ kind, metadata, component, catalog: named, basePath, dashboard, copy, texts }: EditingPartResource, ctx: ResourceContext): Promise<ResourceInstance & ElementInstance> => {
    const owner = `${kind} "${metadata.name}"`;
    const catalog = ctx.resolveRef(named, isDashboardCatalog, () => `${owner}: 'catalog'`, "Dashboards.Catalog");
    const exported = ctx.resolveRef(component, isPublishedComponent, () => `${owner}: 'component'`, "Ui.ComponentExport");
    /** Patterns as they are written, whose placeholders the component fills. */
    const worded = (lang: string | undefined) =>
      Object.fromEntries(
        Object.entries(texts).map(([key, text]) => {
          const { text: pattern } = lang === undefined ? text : ctx.translations.translate(lang, text);
          if (typeof pattern !== "string") throw new Error(`${owner}: '${key}' is no plain text.`);
          return [key, pattern];
        }),
      );
    const answer = async (inputs?: unknown): Promise<{ node: SpecNode; assets: AssetFile[]; delivery: "dynamic" }> => {
      const { request } = (inputs ?? {}) as { request?: ElementRequest & { lang?: string } };
      const { assets, ...entry } = await exported.provide();
      const props = { basePath: { value: basePath }, ...(dashboard != null && { dashboard }), ...(copy === true && { copy: { value: true } }), texts: { value: worded(request?.lang) } };
      return { node: { type: "component", ...entry, props, fill: false }, assets: [...assets, ...(await catalog.assets())], delivery: "dynamic" };
    };
    return { invoke: answer };
  },
};
