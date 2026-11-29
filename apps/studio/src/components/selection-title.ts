import { isModuleRootKind } from "../application-adapter";
import { parsePointer } from "../lib/json-pointer";
import { isRecord } from "../lib/utils";
import { resolveRef } from "../schema-utils";
import { BOOT_FIELD, bootEntries } from "./views/topology/boot-targets";

const BOOT_POINTER = new RegExp(`^/${BOOT_FIELD}/(\\d+)(/inputs)?$`);

/** What a module root's name-keyed blocks call one of their entries. */
const ROOT_ENTRY_WORDS: Record<string, string> = {
  variables: "Variable",
  secrets: "Secret",
  ports: "Port",
  imports: "Import",
};

/** The detail header's first words: `resource` is the resource the selection
 *  sits in, which the header offers as the way back to its whole form (null
 *  where the selection is the module root's own), `text` what is selected. */
export interface SelectionHeading {
  resource: string | null;
  text: string;
}

/** The path of a pointer in words: each property by its schema title, a list
 *  item by its item title and position (`Mount 1`). */
function trailOf(pointer: string, kindSchema: Record<string, unknown> | undefined): string[] {
  const parts: string[] = [];
  let node: unknown = kindSchema;
  let fromList = false;
  for (const segment of parsePointer(pointer)) {
    const here = resolveRef(node, kindSchema);
    if (typeof segment === "number") {
      const items = isRecord(here) ? resolveRef(here.items, kindSchema) : undefined;
      const title = isRecord(items) && typeof items.title === "string" ? items.title : "Item";
      if (fromList) parts.pop();
      parts.push(`${title} ${segment + 1}`);
      node = items;
      fromList = false;
      continue;
    }
    const properties = isRecord(here) && isRecord(here.properties) ? here.properties : {};
    const declared = resolveRef(
      properties[segment] ?? (isRecord(here) ? here.additionalProperties : undefined),
      kindSchema,
    );
    parts.push(isRecord(declared) && typeof declared.title === "string" ? declared.title : segment);
    node = declared;
    fromList = isRecord(declared) && declared.type === "array";
  }
  return parts;
}

/**
 * The detail header for a selection, in words: a module root's entry reads as
 * `Port · http`, a boot step as `Boot step 1 · Console.writeLine · arguments`,
 * and a path inside a resource as `Mount 1` beneath the resource that holds it.
 */
export function selectionTitle(
  resource: { kind: string; name: string; fields: Record<string, unknown> },
  pointer: string,
  kindSchema?: Record<string, unknown>,
): SelectionHeading {
  if (!pointer) return { resource: null, text: resource.name };
  if (isModuleRootKind(resource.kind)) {
    const boot = BOOT_POINTER.exec(pointer);
    if (boot) {
      const index = Number(boot[1]);
      const target = bootEntries(resource.fields[BOOT_FIELD]).find((e) => e.index === index)?.target;
      const text = [`Boot step ${index + 1}`, target, boot[2] ? "arguments" : undefined]
        .filter((part) => part !== undefined)
        .join(" · ");
      return { resource: null, text };
    }
    const [block, name, ...rest] = parsePointer(pointer).map(String);
    const word = ROOT_ENTRY_WORDS[block];
    if (word && name) {
      return { resource: null, text: [`${word} · ${name}`, ...rest].join(" › ") };
    }
    return { resource: null, text: [resource.name, block, name, ...rest].filter(Boolean).join(" › ") };
  }
  return { resource: resource.name, text: trailOf(pointer, kindSchema).join(" › ") };
}
