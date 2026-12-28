import { RuntimeError, type DeclarationKind, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { isDataset, type FieldType } from "@telorun/semantic-layer";
import { isPublished } from "@telorun/visualization";
import type { Principal } from "./dashboard-actor.js";
import { CATALOG_SECTIONS, isDocumentKind, type CatalogSection } from "./catalog-keys.js";
import { isMapping } from "./document-text.js";
import type { DashboardPermission } from "./dashboard-permission.js";
import { pointerOf } from "./json-pointer.js";
import { propertiesOf, type JsonSchema } from "./row-shape.js";

/** An entry of the catalog a document names by its `key`. */
export interface PaletteEntry {
  readonly key: string;
}

/** Something a dataset has: the `name` a query asks for it by, and the `title` its model gives it, else that name. */
export interface PaletteField {
  readonly name: string;
  readonly title: string;
}

/** A dataset with what may be asked of it. A dimension of type `date` or `instant` takes a grain. */
export interface PaletteDataset extends PaletteEntry {
  readonly dimensions: readonly (PaletteField & { readonly type: FieldType })[];
  readonly measures: readonly PaletteField[];
}

/** A kind a saved document may hold; `title` is that of its schema, else the words of its name. */
export interface PaletteKind extends DeclarationKind {
  readonly title: string;
}

/** A mark or a chart of another library, with the JSON Schema of its settings. */
export interface PaletteDrawing extends PaletteEntry {
  readonly props: JsonSchema;
}

/** What a caller may build a dashboard from. */
export interface Palette {
  /** The kinds a saved document may hold, as it writes them. */
  readonly kinds: readonly PaletteKind[];
  readonly datasets: readonly PaletteDataset[];
  readonly composites: readonly PaletteEntry[];
  readonly marks: readonly PaletteDrawing[];
  readonly charts: readonly PaletteDrawing[];
  readonly shapes: readonly PaletteEntry[];
}

interface PaletteSource {
  readonly permission: DashboardPermission;
  readonly entries: (section: CatalogSection) => Readonly<Record<string, unknown>>;
  readonly ctx: ResourceContext;
  readonly describe: string;
}

/** The kinds a document may hold, and the entries of the catalog the caller may use. */
export async function readPalette({ permission, entries, ctx, describe }: PaletteSource, principal: Principal, invokeCtx?: InvokeContext): Promise<Palette> {
  if (typeof ctx.resolveDeclarationKinds !== "function") {
    throw new RuntimeError("ERR_CONTROLLER_HOST_INCOMPATIBLE", `${describe}: this runtime cannot say which kinds a dashboard may hold; use a telo that offers ctx.resolveDeclarationKinds.`);
  }
  const kinds = ctx.resolveDeclarationKinds("Self.Dashboard").map(documentSpelling).filter(({ kind }) => isDocumentKind(kind)).map((kind) => ({ ...kind, title: titleOf(kind) }));
  const usable = async (section: CatalogSection) => {
    const all = Object.entries(entries(section));
    const allowed = await Promise.all(all.map(([key]) => permission.mayUse({ section, key }, principal, invokeCtx)));
    return all.filter((_, index) => allowed[index]).sort(([a], [b]) => (a < b ? -1 : 1));
  };
  const [datasets, composites, marks, charts, shapes] = await Promise.all(CATALOG_SECTIONS.map(usable)) as [Listed, Listed, Listed, Listed, Listed];
  const keyed = (list: Listed) => list.map(([key]) => ({ key }));
  const drawings = (list: Listed) =>
    Promise.all(
      list.map(async ([key, entry]) => {
        const provided = isPublished(entry) ? await entry.provide() : undefined;
        if (!provided || !("props" in provided)) throw new Error(`${describe}: '${key}' publishes no drawing.`);
        return { key, props: provided.props as JsonSchema };
      }),
    );
  return { kinds, datasets: datasets.map(([key, dataset]) => datasetEntry(key, dataset, ctx.resolveSynthesizedSchema?.(pointerOf(["datasets", key])), describe)), composites: keyed(composites), marks: await drawings(marks), charts: await drawings(charts), shapes: keyed(shapes) };
}

type Listed = [string, unknown][];

function datasetEntry(key: string, dataset: unknown, model: JsonSchema | undefined, describe: string): PaletteDataset {
  if (!isDataset(dataset)) throw new Error(`${describe}: '${key}' is no dataset.`);
  const { dimensions, measures } = dataset.settings();
  const field = (name: string): PaletteField => {
    const title = propertiesOf(model)?.[name]?.title;
    return { name, title: typeof title === "string" ? title : name };
  };
  return { key, dimensions: Object.entries(dimensions).map(([name, { type }]) => ({ ...field(name), type })), measures: Object.keys(measures).map(field) };
}

/** `Visualization.BarMark` is a "Bar mark" where its schema has no title. */
function titleOf({ kind, schema }: DeclarationKind): string {
  if (typeof schema.title === "string") return schema.title;
  const words = kind.slice(kind.indexOf(".") + 1).replace(/(?<=[a-z])(?=[A-Z])/g, " ");
  return words.charAt(0) + words.slice(1).toLowerCase();
}

/** What a form is made of; the rest of an annotated schema says how the runtime checks and evaluates a declaration. */
const KEPT: readonly string[] = ["x-telo-ref", "x-telo-eval", "x-telo-type", "x-telo-known-values"];

/** A kind as a document writes it, this module's own as `Dashboards.<Name>`, with a schema for forms. */
function documentSpelling({ schema, ...kind }: DeclarationKind): DeclarationKind {
  const spelled = (value: unknown): unknown => {
    if (typeof value === "string") return value.replace(/^Self\./, "Dashboards.");
    if (Array.isArray(value)) return value.map(spelled);
    if (!isMapping(value)) return value;
    return Object.fromEntries(Object.entries(value).filter(([key, member]) => (!key.startsWith("x-telo-") || KEPT.includes(key)) && !(key === "examples" && Array.isArray(member))).map(([key, member]) => [key, spelled(member)]));
  };
  const { $defs, ...rest } = spelled(schema) as { $defs?: Record<string, unknown> };
  const used: Record<string, unknown> = {};
  const reach = (text: string): void => {
    for (const [, name] of text.matchAll(/"#\/\$defs\/([^"/]+)/g)) {
      const key = name!.replaceAll("~1", "/").replaceAll("~0", "~");
      if (used[key] !== undefined || $defs?.[key] === undefined) continue;
      used[key] = $defs[key];
      reach(JSON.stringify($defs[key]));
    }
  };
  reach(JSON.stringify(rest));
  return { ...(spelled(kind) as Omit<DeclarationKind, "schema">), schema: { ...rest, ...(Object.keys(used).length > 0 && { $defs: used }) } };
}
