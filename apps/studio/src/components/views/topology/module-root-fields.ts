import { isTaggedSentinel } from "@telorun/templating";
import { isRecord } from "../../../lib/utils";
import { resolveRef } from "../../../schema-utils";
import { summarizeValue } from "./value-summary";

/** What the module bar lists for one property of the module root's schema. */
export interface RootFieldSection {
  field: string;
  title: string;
  /** The property's schema as written, which the detail panel's form is typed by. */
  schema: Record<string, unknown>;
  /** What is written, or the default marked as one, or "None". */
  summary: string;
  isSet: boolean;
  /** Written by tooling (`readOnly`): shown, never edited. */
  readOnly: boolean;
}

/** Humanises a property key: `timeZone` -> `Time zone`. */
export function humanizeKey(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function isScalarName(value: unknown): value is string {
  return typeof value === "string" || (isTaggedSentinel(value) && typeof value.source === "string");
}

function itemName(item: unknown): string | undefined {
  if (isScalarName(item)) return summarizeValue(item);
  if (isRecord(item) && typeof item.name === "string") return item.name;
  return undefined;
}

/** A list's items' names when every item has one, else a count. */
function summarizeList(items: unknown[]): string {
  if (items.length === 0) return "empty";
  const names = items.map(itemName);
  return names.every((name) => name !== undefined) ? names.join(", ") : summarizeValue(items);
}

function summarize(value: unknown): string {
  return Array.isArray(value) ? summarizeList(value) : summarizeValue(value);
}

/**
 * One section per top-level property of the module root's schema, in schema
 * order, minus the properties in `skip` (the list the canvas draws as a node,
 * `kind`, and any a dedicated section already renders). A property the schema
 * marks `readOnly` (written by release tooling) or `deprecated` (read by nothing
 * on this kind) is listed only once it is set, and a `readOnly` one is not editable.
 */
export function rootFieldSections(
  moduleSchema: Record<string, unknown> | undefined,
  fields: Record<string, unknown>,
  skip: ReadonlySet<string>,
): RootFieldSection[] {
  const properties = moduleSchema?.properties;
  if (!isRecord(properties)) return [];
  const sections: RootFieldSection[] = [];
  for (const [field, written] of Object.entries(properties)) {
    if (skip.has(field) || field === "kind" || !isRecord(written)) continue;
    const resolved = resolveRef(written, moduleSchema);
    const target = isRecord(resolved) ? resolved : written;
    const title = [written.title, target.title].find(
      (candidate): candidate is string => typeof candidate === "string" && candidate !== "",
    );
    const value = fields[field];
    const isSet = value !== undefined;
    const readOnly = written.readOnly === true;
    if (!isSet && (readOnly || written.deprecated === true)) continue;
    sections.push({
      field,
      title: title ?? humanizeKey(field),
      schema: written,
      isSet,
      readOnly,
      summary: isSet
        ? summarize(value)
        : target.default !== undefined
          ? `${summarize(target.default)} (default)`
          : "None",
    });
  }
  return sections;
}
