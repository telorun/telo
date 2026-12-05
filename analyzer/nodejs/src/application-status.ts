import { portValueSchema, readApplicationPorts } from "./application-ports.js";
import { readApplicationSourceSlot, valueAtKeys } from "./application-source-slot.js";
import type { ApplicationSourceRecords } from "./child-application.js";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * The observed state a resource of an annotated kind reports, the field its
 * annotation's `status.ports` names typed from the child the loader loaded: a
 * closed object of exactly the child's declared ports, each branded by its
 * transport and carrying its protocol — nullable unless the child is certain to
 * resolve it (supplied in the resource's fed `ports:` map, or one the child
 * resolves whatever its parent supplies). `status` unchanged otherwise. `file`
 * is where the resource's source is resolved against.
 */
export function applicationStatusSchema(
  resource: Record<string, unknown>,
  file: string | undefined,
  authorSchema: Record<string, any> | undefined,
  status: Record<string, any> | undefined,
  records: ApplicationSourceRecords,
): Record<string, any> | undefined {
  const slot = authorSchema ? readApplicationSourceSlot(authorSchema) : undefined;
  const at = slot?.status.ports;
  if (!slot || !at || !status || file === undefined) return status;
  const source = resource[slot.field];
  const record = typeof source === "string" ? records[file]?.[source] : undefined;
  if (!record || !("application" in record)) return status;
  const child = record.application;
  const fed = slot.feeds.ports ? valueAtKeys(resource, slot.feeds.ports) : undefined;
  const supplied = new Set(isPlainObject(fed) ? Object.keys(fed) : []);
  const certain = new Set([...child.alwaysResolved, ...supplied]);
  const properties: Record<string, unknown> = {};
  for (const port of readApplicationPorts({ ports: child.ports })) {
    const value = { type: "integer", ...portValueSchema(port) };
    properties[port.name] = certain.has(port.name) ? value : { anyOf: [value, { type: "null" }] };
  }
  return replacedAt(status, at, { type: "object", additionalProperties: false, properties });
}

/** `schema` with the property at `keys`, through `properties`, replaced by `inner`;
 *  `schema` itself when it declares none there. */
function replacedAt(schema: Record<string, any>, keys: readonly string[], inner: Record<string, unknown>): Record<string, any> {
  const [key, ...rest] = keys;
  const current = schema.properties?.[key!];
  if (!isPlainObject(current)) return schema;
  return {
    ...schema,
    properties: { ...schema.properties, [key!]: rest.length === 0 ? { ...current, ...inner } : replacedAt(current, rest, inner) },
  };
}
