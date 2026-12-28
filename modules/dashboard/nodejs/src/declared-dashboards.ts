import { plainScalar, type ResourceContext, type ResourceManifest, type TextRecord } from "@telorun/sdk";
import { wholeText } from "./bound-text.js";
import { CATALOG_SECTIONS, type CatalogSection } from "./catalog-keys.js";
import { isDeclaredPart, writtenDeclaration, type DeclaredPart, type Reference } from "./declared-parts.js";
import { isMapping, isTagged, tagged, writeDocumentText, type DocumentValue } from "./document-text.js";

/** A dashboard the application declares. */
export interface DeclaredDashboard {
  readonly name: string;
  readonly tags: readonly string[];
  readonly title: TextRecord;
  readonly part: DeclaredPart;
  /** Its text as a user would save it: every entry of the catalog by its key. */
  document(): string;
}

/** The dashboards of a catalog's `dashboards`, by name in code-point order, each read as it stands now. */
export function declaredDashboards(
  references: readonly unknown[],
  ctx: ResourceContext,
  describe: string,
  entries: (section: CatalogSection) => Readonly<Record<string, unknown>>,
): DeclaredDashboard[] {
  return references
    .map((reference, index) => {
      const part = ctx.resolveRef(reference, isDeclaredPart, () => `${describe}: 'dashboards[${index}]'`, "Dashboards.Dashboard");
      return {
        name: part.fields.name as string,
        tags: (part.fields.tags ?? []) as string[],
        title: wholeText(part.fields.title),
        part,
        document: () => documentOf(reference as Reference, ctx, entries),
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

function documentOf(reference: Reference, ctx: ResourceContext, entries: (section: CatalogSection) => Readonly<Record<string, unknown>>): string {
  const keys = new Map<string, string>();
  for (const section of CATALOG_SECTIONS) {
    for (const [key, live] of Object.entries(entries(section))) keys.set(ctx.declarationHandle!(live as object), key);
  }
  // What the catalog has no entry for keeps its `!ref`, which a save refuses at its place.
  const named = (target: ResourceManifest, { alias, name }: Reference) =>
    keys.get(ctx.declarationHandle!(target)) ?? tagged("ref", alias ? `${alias}.${name}` : name);
  return writeDocumentText(asWritten(writtenDeclaration(reference, ctx, named)) as DocumentValue);
}

/** Every value as its author writes it: an expression as its tag and text, a duration or another typed value as its text. */
function asWritten(value: unknown): unknown {
  if (isTagged(value)) return value;
  if (typeof value === "string") return value.includes("${{") ? tagged("literal", value) : value;
  if (Array.isArray(value)) return value.map(asWritten);
  if (typeof value !== "object" || value === null) return value;
  const typed = plainScalar(value);
  if (typed !== undefined) return typed;
  if (!isMapping(value)) throw new Error(`A declared dashboard holds a value that has no text: ${String(value)}`);
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, asWritten(member)]));
}
