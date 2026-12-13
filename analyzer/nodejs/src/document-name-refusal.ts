import { expansionTagOf, isExpansionSentinel } from "@telorun/templating";
import { describeValue } from "./document-kind-refusal.js";
import { isImportDocument } from "./loader-expansion-refusals.js";
import type { ParseError } from "./loaded-types.js";
import { isModuleKind } from "./module-kinds.js";
import type { DocumentPosition } from "./position-metadata.js";

/**
 * `SCHEMA_VIOLATION` at the `metadata.name` of each document whose name is
 * written but is not text — a number, a boolean, a list, a mapping, a tagged
 * value, an expansion construct. Every reader keys a declaration by its name, so
 * the loader holds the document back as it holds back one whose `kind:` is not
 * text. A construct at a module document's or an import's name is
 * `loaderExpansionRefusals`'.
 */
export function documentNameRefusals(
  manifests: Array<unknown>,
  positions: readonly DocumentPosition[],
): ParseError[] {
  const errors: ParseError[] = [];
  manifests.forEach((manifest, documentIndex) => {
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return;
    const record = manifest as Record<string, unknown>;
    const metadata = record.metadata;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || isExpansionSentinel(metadata)) return;
    const name = (metadata as { name?: unknown }).name;
    if (name === undefined || name === null || typeof name === "string") return;
    const tag = expansionTagOf(name);
    if (tag && (isImportDocument(record) || (typeof record.kind === "string" && isModuleKind(record.kind)))) return;
    const range = positions[documentIndex]?.positionIndex.get("metadata.name");
    errors.push({
      documentIndex,
      code: "SCHEMA_VIOLATION",
      message:
        `'metadata.name' must be the document's name written as text, such as 'orders'; ` +
        (tag
          ? `this document's name is written behind '!${tag}', so the document is not loaded. ` +
            `To choose a declaration, write the whole document behind the tag.`
          : `this document's name is ${describeValue(name)}, so the document is not loaded.`),
      path: "metadata.name",
      ...(range ? { range } : {}),
    });
    manifests[documentIndex] = null;
  });
  return errors;
}
