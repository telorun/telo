import { readRefSlot } from "@telorun/analyzer";
import { inlineResourceKind, refValueText, type RefResolver } from "./ref-candidates";
import type { JsonSchemaProperty, ResolvedResourceOption } from "./types";

/** A field typed by the contract of what a sibling reference calls. */
export interface CallInputsShape {
  prop: JsonSchemaProperty;
  /** The contract's own document: its `#/…` references resolve against it. */
  root: Record<string, unknown>;
}

/**
 * The shape of the argument map `name` holds when a sibling reference slot
 * declares it carries the call's arguments (`x-telo-ref`'s `inputs`) and the
 * value there names a resource whose kind declares an input contract — the
 * contract `telo check` judges the site against, so the form and the checker
 * cannot disagree. Undefined where nothing types it.
 */
export function callInputsShape(
  name: string,
  written: JsonSchemaProperty,
  properties: Record<string, JsonSchemaProperty>,
  holder: Record<string, unknown>,
  resolvedResources: ResolvedResourceOption[],
  registry: RefResolver | null | undefined,
): CallInputsShape | undefined {
  if (!registry?.inputTypeForKind) return undefined;
  for (const [siblingName, sibling] of Object.entries(properties)) {
    const slot = readRefSlot(sibling as Record<string, unknown>);
    if (slot?.inputs !== `/${name}`) continue;
    const value = holder[siblingName];
    const kind = inlineResourceKind(value) ?? kindOfReferenced(value, resolvedResources, registry);
    const contract = kind ? registry.inputTypeForKind(kind) : undefined;
    if (!contract) return undefined;
    const { title, description } = written;
    return {
      root: contract,
      prop: {
        ...contract,
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        // Where the arguments are evaluated belongs to the call site, not the contract.
        ...(written["x-telo-context"] !== undefined ? { "x-telo-context": written["x-telo-context"] } : {}),
      },
    };
  }
  return undefined;
}

function kindOfReferenced(
  value: unknown,
  resolvedResources: ResolvedResourceOption[],
  registry: RefResolver,
): string | undefined {
  const name = refValueText(value);
  if (!name) return undefined;
  const pool = [...resolvedResources, ...(registry.importedInstances?.() ?? [])];
  return pool.find((resource) => resource.name === name)?.kind;
}

/** Whether a sibling reference slot names `name` as the map of its call's arguments. */
export function isCallArguments(name: string, properties: Record<string, JsonSchemaProperty>): boolean {
  return Object.values(properties).some(
    (sibling) => readRefSlot(sibling as Record<string, unknown>)?.inputs === `/${name}`,
  );
}
