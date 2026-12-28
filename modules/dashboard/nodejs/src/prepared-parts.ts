import type { ResourceContext } from "@telorun/sdk";
import { addressSpec, type AddressConfig, type DateRangePresetsSpec } from "@telorun/ui";
import { readDeclaration } from "@telorun/visualization";
import { publishedSlot } from "./catalog-keys.js";
import { filledSlots } from "./declaration-slots.js";
import { isMapping } from "./document-text.js";

/** A declaration a saved document writes out where a declared one names a resource. */
type Written = Record<string, unknown> & { readonly kind: string };

const ownName = (kind: string): string => kind.slice(kind.lastIndexOf(".") + 1);

/** Assembles a saved dashboard in the form a declared one is read in. */
export class DocumentAssembly {
  constructor(
    private readonly ctx: ResourceContext,
    private readonly owner: string,
    /** What the slot at a pointer into the document names in the catalog. */
    private readonly named: (pointer: string) => unknown,
  ) {}

  async assembled(manifest: Written, at = ""): Promise<Record<string, unknown>> {
    const { ctx, owner } = this;
    const kind = ownName(manifest.kind);
    const { metadata: _metadata, ...fields } = manifest;
    const declaration = await filledSlots(kind, fields, async (holds, value, pointer) => {
      const written = value as Written;
      if (holds === "declaration") return this.assembled(written, at + pointer);
      if (holds === "destination") return { type: "navigate", href: addressSpec(written.href as AddressConfig, ctx, `${owner}: '${at}${pointer}/href'`) };
      if (holds === "presets") return presetsOf(value as Partial<DateRangePresetsSpec>);
      return readDeclaration(this.published(value, at + pointer), at + pointer, ctx, owner);
    });
    return { ...declaration, kind: `Dashboards.${kind}` };
  }

  /** A drawing with what other modules publish live in its place, as a declared one holds it. */
  private published(part: unknown, pointer: string): unknown {
    if (Array.isArray(part)) return part.map((item, index) => this.published(item, `${pointer}/${index}`));
    if (!isMapping(part)) return part;
    const slot = publishedSlot(part.kind);
    return Object.fromEntries(Object.entries(part).map(([key, member]) => [key, key === slot ? this.named(`${pointer}/${key}`) : this.published(member, `${pointer}/${key}`)]));
  }
}

/** `Ui.DateRangePresets` written out, every default filled; a document names no store its pins are kept in. */
function presetsOf({ items, default: chosen, initialPins, weekStart }: Partial<DateRangePresetsSpec>): DateRangePresetsSpec {
  const spec = (items ?? []).map(({ name, label, from, to }) => ({ name, label, from: from ?? null, to: to ?? null }));
  return { items: spec, default: chosen ?? null, initialPins: initialPins ?? spec.map(({ name }) => name), weekStart: weekStart ?? "monday", state: null };
}
