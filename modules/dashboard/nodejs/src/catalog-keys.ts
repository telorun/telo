import type { Issue } from "./dashboard-refusals.js";
import { isMapping, type DocumentValue } from "./document-text.js";
import { pointerOf } from "./json-pointer.js";

/** The maps of a catalog a saved document names entries of. */
export const CATALOG_SECTIONS = ["datasets", "composites", "marks", "charts", "shapes"] as const;
export type CatalogSection = (typeof CATALOG_SECTIONS)[number];

/** An entry of a catalog. */
export interface CatalogKey {
  readonly section: CatalogSection;
  readonly key: string;
}

/** Where the kinds of a document reach something of the application: in a saved one, by its key in the catalog. */
const KEYED_SLOTS: Readonly<Record<string, readonly { readonly at: string; readonly section: CatalogSection }[]>> = {
  "Dashboards.Dashboard": [{ at: "/filters/*/dataset", section: "datasets" }],
  "Dashboards.ChartPanel": [
    { at: "/query/dataset", section: "datasets" },
    { at: "/overlays/*/query/dataset", section: "datasets" },
  ],
  "Dashboards.CompositePanel": [{ at: "/composite", section: "composites" }],
  "Dashboards.RepeatPanel": [{ at: "/dataset", section: "datasets" }],
  "Dashboards.ChoiceControl": [{ at: "/dataset", section: "datasets" }],
  "Visualization.CustomMark": [{ at: "/mark", section: "marks" }],
  "Visualization.CustomChart": [{ at: "/chart", section: "charts" }],
  "Visualization.ShapeMark": [{ at: "/shapes", section: "shapes" }],
};

/** Where a kind of drawing holds what another module publishes: a drawing function, or the outlines of a map. */
export const publishedSlot = (kind: unknown): string | undefined =>
  typeof kind === "string" && kind.startsWith("Visualization.") ? KEYED_SLOTS[kind]?.[0]?.at.slice(1) : undefined;

/** Slots over kinds of the interface, and the kinds a saved document may hold there: pages, and what a browser keeps, are the application's. */
const INTERFACE_SLOTS: Readonly<Record<string, readonly { readonly at: string; readonly kinds: readonly string[] }[]>> = {
  "Dashboards.ChartPanel": [{ at: "/to", kinds: ["Ui.Navigate"] }],
  "Dashboards.DateRangeControl": [{ at: "/presets", kinds: ["Ui.DateRangePresets"] }],
  "Ui.Navigate": [{ at: "/href/path", kinds: [] }],
  "Ui.DateRangePresets": [{ at: "/state/store", kinds: [] }],
};

const PUBLISHED: readonly string[] = ["Visualization.MarkExport", "Visualization.ChartExport", "Visualization.GeographicShapes"];

/** Whether a dashboard holds a declaration of this kind itself, saved or declared. */
export const isDocumentKind = (kind: string): boolean =>
  kind.startsWith("Dashboards.") || (kind.startsWith("Visualization.") && !PUBLISHED.includes(kind)) || kind === "Ui.Navigate" || kind === "Ui.DateRangePresets";

/** A mistake, which may be followed by the entries of a section its reader may use. */
export interface FoundIssue extends Issue {
  readonly offers?: CatalogSection;
}

/** What fills the slots of a document from its catalog. */
export interface KeyedDocument {
  /** The entry each slot names, by the slot's pointer. */
  readonly keys: ReadonlyMap<string, CatalogKey>;
  readonly issues: readonly FoundIssue[];
}

/** Reads what a document names of the catalog, and refuses anything else where only a key may stand. */
export function readCatalogKeys(document: DocumentValue, entries: (section: CatalogSection) => Readonly<Record<string, unknown>>): KeyedDocument {
  const keys = new Map<string, CatalogKey>();
  const issues: FoundIssue[] = [];
  const visit = (value: unknown, at: readonly (string | number)[]): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, [...at, index]));
      return;
    }
    if (!isMapping(value)) return;
    const kind = typeof value.kind === "string" ? value.kind.replace(/^Self\./, "Dashboards.") : "";
    for (const slot of Object.hasOwn(KEYED_SLOTS, kind) ? KEYED_SLOTS[kind]! : []) {
      for (const { segments, held } of valuesAt(value, slot.at)) {
        const pointer = pointerOf([...at, ...segments]);
        if (typeof held !== "string") {
          issues.push({
            pointer,
            code: "INVALID_REFERENCE",
            message: `A saved dashboard names an entry of the catalog's \`${slot.section}\` here, by its key, and declares none itself.`,
          });
        } else if (!Object.hasOwn(entries(slot.section), held)) {
          issues.push({
            pointer,
            code: "UNRESOLVED_REFERENCE",
            message: `\`${held}\` is no key of the catalog's \`${slot.section}\`.`,
            offers: slot.section,
          });
        } else keys.set(pointer, { section: slot.section, key: held });
      }
    }
    for (const slot of Object.hasOwn(INTERFACE_SLOTS, kind) ? INTERFACE_SLOTS[kind]! : []) {
      for (const { segments, held } of valuesAt(value, slot.at)) {
        if (!isMapping(held) || typeof held.kind !== "string" || slot.kinds.includes(held.kind)) continue;
        issues.push({
          pointer: pointerOf([...at, ...segments]),
          code: "INVALID_REFERENCE",
          message:
            slot.kinds.length > 0
              ? `A saved dashboard holds a ${slot.kinds.join(" or ")} here, and no ${held.kind}.`
              : `A saved dashboard holds no ${held.kind} here.`,
        });
      }
    }
    for (const [key, member] of Object.entries(value)) visit(member, [...at, key]);
  };
  visit(document, []);
  return { keys, issues };
}

/** Every value written at a path below `root`, `*` standing for each item of a list. */
function valuesAt(root: unknown, path: string): { segments: (string | number)[]; held: unknown }[] {
  let found: { segments: (string | number)[]; held: unknown }[] = [{ segments: [], held: root }];
  for (const step of path.split("/").slice(1)) {
    found = found.flatMap(({ segments, held }) => {
      if (step === "*") return Array.isArray(held) ? held.map((item, index) => ({ segments: [...segments, index], held: item as unknown })) : [];
      return isMapping(held) && Object.hasOwn(held, step) && held[step] !== undefined ? [{ segments: [...segments, step], held: held[step] }] : [];
    });
  }
  return found;
}
