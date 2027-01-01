/**
 * What the CEL root `needs` holds in a module: exactly the entries of the
 * module's own `needs:` block, each read as the fields of its need type — closed,
 * and null as well for an optional one. Read off the module document, so it is
 * in scope wherever `variables` is, and no declaration changes it.
 *
 * Browser-safe.
 */
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { moduleScopedDefResolver, type ModuleScopes } from "./alias-resolver.js";
import { moduleIdentityOfDocument } from "./module-identity.js";
import { needReadingSchema, needTypeOf, readNeeds } from "./need-type.js";

type Schema = Record<string, any>;

/** The `needs` record of a module's document, as a closed schema. */
export type NeedReadings = (moduleDoc: ResourceManifest) => Schema;

/** {@link NeedReadings} over the kinds `defs` holds, each need type resolved in
 *  the scope of the module declaring the need. One whose type does not resolve
 *  reads open: the need table reports it. */
export function needReadingsOf(
  defs: { resolve(kind: string): ResourceDefinition | undefined },
  aliases: { resolveKind(kind: string): string | undefined } | undefined,
  scopes: ModuleScopes | undefined,
): NeedReadings {
  const resolve = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, scopes);
  const known = new WeakMap<object, Schema>();
  return (moduleDoc) => {
    let schema = known.get(moduleDoc);
    if (!schema) {
      const module = moduleIdentityOfDocument(moduleDoc);
      const properties: Schema = {};
      for (const need of readNeeds(moduleDoc)) {
        const type = needTypeOf(resolve.in(need.kind, module));
        properties[need.name] = type ? needReadingSchema(type, need.optional) : { type: "object", additionalProperties: true };
      }
      known.set(moduleDoc, (schema = { type: "object", properties, additionalProperties: false }));
    }
    return schema;
  };
}
