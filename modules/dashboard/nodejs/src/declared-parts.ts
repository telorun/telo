import { getRefIdentity, type ResourceContext, type ResourceInstance, type ResourceManifest } from "@telorun/sdk";
import { destinationAt, isDateRangePresets, prepareElements, type PreparedElements } from "@telorun/ui";
import { readDeclaration } from "@telorun/visualization";
import { isDocumentKind } from "./catalog-keys.js";
import { filledSlots } from "./declaration-slots.js";
import { isMapping } from "./document-text.js";

/** A declaration whole, and the resource that wrote each part of it, by the pointer of the part. */
export interface AssembledDeclaration {
  readonly declaration: Record<string, unknown>;
  readonly parts: ReadonlyMap<string, DeclaredPart>;
}

/** A resource that only declares: a dashboard, a panel, a control. */
export interface DeclaredPart extends ResourceInstance {
  /** Its own fields; a declaration it holds is a reference here. */
  readonly fields: Readonly<Record<string, unknown>>;
  /**
   * What it declares, with every declaration it holds in its place. It is of the
   * kind this module gives it, whatever kind of a library's own it was written as.
   */
  assembled(): Promise<AssembledDeclaration>;
  /** Evaluates an expression of its own fields. */
  expandValue(value: unknown, bindings: Record<string, unknown>): unknown;
  /** The resource a slot of its own holds. */
  live(value: unknown, pointer: string): object;
  /** The element a slot of its own holds, prepared to be delivered. */
  element(value: unknown, pointer: string): Promise<PreparedElements>;
  /** What a value of its own stands for, under its kind's `x-telo-synthesized-schema`. */
  schemaAt(pointer: string): Record<string, unknown> | undefined;
}

export const isDeclaredPart = (value: unknown): value is DeclaredPart => typeof (value as Partial<DeclaredPart> | null)?.assembled === "function";

/** A resolved `!ref`, as a slot that only reads holds one. */
export interface Reference {
  readonly __ref: true;
  readonly name: string;
  readonly alias?: string;
}

const isReference = (value: unknown): value is Reference => isMapping(value) && value.__ref === true;

const isLive = (value: unknown): value is object => typeof value === "object" && value !== null && !!getRefIdentity(value);

/** The controller of a kind that only declares. Each has one, which knows its name even under a library's own. */
export const declares = (kind: string) => ({
  create: async (resource: ResourceManifest, ctx: ResourceContext): Promise<DeclaredPart> => {
    const owner = `Dashboards.${kind} '${String(resource.name ?? resource.metadata.name)}'`;
    const at = (pointer: string) => () => `${owner}: '${pointer}'`;
    const { metadata: _metadata, ...fields } = resource as Record<string, unknown>;
    const part: DeclaredPart = {
      fields: resource,
      expandValue: (value, bindings) => ctx.expandValue(value, bindings),
      live: (value, pointer) => ctx.resolveRef(value, isLive, at(pointer)),
      element: (value, pointer) => prepareElements(value, { at: pointer, roots: {}, where: at(pointer)() }, ctx),
      schemaAt: (pointer) => ctx.resolveSynthesizedSchema!(pointer),
      assembled: async () => {
        const parts = new Map<string, DeclaredPart>([["", part]]);
        const declaration = await filledSlots(kind, fields, async (holds, value, pointer) => {
          if (holds === "drawing") return readDeclaration(value, pointer, ctx, owner);
          if (holds === "destination") return destinationAt(value, ctx, at(pointer));
          if (holds === "presets") return ctx.resolveRef(value, isDateRangePresets, at(pointer), "Ui.DateRangePresets").provide();
          const held = await ctx.resolveRef(value, isDeclaredPart, at(pointer)).assembled();
          for (const [inner, innerPart] of held.parts) parts.set(pointer + inner, innerPart);
          return held.declaration;
        });
        return { declaration: { ...declaration, kind: `Dashboards.${kind}` }, parts };
      },
    };
    return part;
  },
});

/** A declaration as its manifest writes it, with those a document holds itself in their place; `other` answers what stands for any other. */
export function writtenDeclaration(
  reference: Reference,
  ctx: ResourceContext,
  other: (target: ResourceManifest, reference: Reference) => unknown,
  holder?: ResourceManifest,
): unknown {
  const target = ctx.resolveDeclaredManifest?.(reference.name, reference.alias, holder);
  if (!target) throw new Error(`'${reference.name}' names no declaration.`);
  if (!isDocumentKind(target.kind)) return other(target, reference);
  const written = Object.fromEntries(Object.entries(target).filter(([key]) => key !== "metadata"));
  return mapReferences(written, (inner) => writtenDeclaration(inner, ctx, other, target));
}

/** A copy of plain data with each reference in it replaced; expressions, live values and typed ones, such as a duration, stay as they are. */
function mapReferences(value: unknown, at: (reference: Reference) => unknown): unknown {
  if (isReference(value)) return at(value);
  if (Array.isArray(value)) return value.map((item) => mapReferences(item, at));
  if (!isMapping(value) || value.__tagged === true || isLive(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, mapReferences(member, at)]));
}
