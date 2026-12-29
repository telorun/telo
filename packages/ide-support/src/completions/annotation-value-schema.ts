import { TELO_SCHEMA_ANNOTATIONS } from "@telorun/analyzer";

/** Annotations whose value is a mapping with keys of its own, read from the
 *  analyzer's keyword schemas — the one source of both completion and hover. */
const STRUCTURED = ["x-telo-ref", "x-telo-resource-rules", "x-telo-referrer-rules"] as const;

const isObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The schema of the mapping at `yamlPath` when that mapping is the value of a
 * structured annotation (or an entry of one) inside a kind's own `schema:`;
 * `undefined` anywhere else. A `properties` map holding the annotation's name
 * as a property is data, not the annotation.
 */
export function annotationValueSchema(
  kind: string,
  yamlPath: string[],
): Record<string, any> | undefined {
  if ((kind !== "Telo.Definition" && kind !== "Telo.Abstract") || yamlPath[0] !== "schema") {
    return undefined;
  }
  for (let i = yamlPath.length - 1; i >= 1; i--) {
    const segment = yamlPath[i] as (typeof STRUCTURED)[number];
    if (!STRUCTURED.includes(segment) || yamlPath[i - 1] === "properties") continue;
    const tail = yamlPath.slice(i + 1);
    const entry = TELO_SCHEMA_ANNOTATIONS[segment] as Record<string, any>;
    if (segment === "x-telo-ref") {
      if (tail.length > 0) return undefined;
      const branches: unknown[] = Array.isArray(entry.anyOf) ? entry.anyOf : [entry];
      return branches.find((b): b is Record<string, any> => isObject(b) && isObject(b.properties));
    }
    // A rules list: the entry itself, whether or not the path names its index.
    if (tail.length > 1 || (tail.length === 1 && !/^\d+$/.test(tail[0]!))) return undefined;
    return isObject(entry.items) ? entry.items : undefined;
  }
  return undefined;
}
