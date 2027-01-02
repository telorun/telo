import { RuntimeError, type ResourceContext } from "@telorun/sdk";
import { isNeverKept } from "./file-property.js";
import type { JsonSchema } from "./model-schema.js";
import { isStateStore, memoryStore, type StateStoreSpec } from "./state-store.js";

/** A `Ui.StateRecord` as written. A member holding nothing is one left out. */
export interface StateConfig {
  key: string;
  address?: boolean | null;
  store?: unknown;
  fields?: string[] | null;
}

/** Where kept values live, as a renderer receives it. */
export interface StateSpec {
  key?: string;
  address: boolean;
  store: StateStoreSpec;
  fields: string[];
}

/**
 * The state record a renderer receives: the properties kept — the ones
 * listed, which must be shown and kept, or every one shown but those never
 * kept (a `writeOnly` property, a password, a file, a list of files, one `addressed`
 * keeps in the page's own parameters) — the address, and
 * the store (`memory` when none is named).
 * `at` names the record's place in the owner.
 */
export async function stateSpec(
  state: StateConfig | undefined | null,
  shown: string[],
  schema: JsonSchema,
  ctx: ResourceContext,
  owner: string,
  at: string,
  shows: string,
  addressed: readonly string[] = [],
): Promise<StateSpec> {
  const listed = state?.fields ?? undefined;
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  listed?.forEach((property, index) => {
    if (!shown.includes(property)) {
      throw new RuntimeError(
        "ERR_UI_STATE_FIELD_UNKNOWN",
        `${owner}: '${at}.fields[${index}]' keeps a property no ${shows} shows ('${property}'). Name only properties the ${shows}s enter, or leave '${at}.fields' out to keep every one.`,
      );
    }
    if (addressed.includes(property)) {
      throw new RuntimeError(
        "ERR_UI_STATE_FIELD_NOT_KEPT",
        `${owner}: '${at}.fields[${index}]' names '${property}', which 'parameters' keeps in the page's address, so it is not kept here as well. Remove it from '${at}.fields'.`,
      );
    }
    if (Object.hasOwn(properties, property) && isNeverKept(properties[property])) {
      throw new RuntimeError(
        "ERR_UI_STATE_FIELD_NOT_KEPT",
        `${owner}: '${at}.fields[${index}]' names '${property}', which is never kept, so it cannot be named in ${at}.fields. A file, a list of files, a password and a 'writeOnly' property stay out of the address and the store: remove it from '${at}.fields'.`,
      );
    }
  });
  const fields = listed ?? shown.filter((property) => !addressed.includes(property) && (!Object.hasOwn(properties, property) || !isNeverKept(properties[property])));
  const store =
    state?.store == null
      ? memoryStore()
      : await ctx.resolveRef(state.store, isStateStore, () => `'${at}.store' of ${owner}`, "Ui.StateStore").provide();
  return {
    ...(state != null ? { key: state.key } : {}),
    address: state?.address ?? false,
    store,
    fields: [...new Set(fields)],
  };
}
