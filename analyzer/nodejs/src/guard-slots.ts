/**
 * Which slots of a kind guard what they hold: the reading the repeat check
 * (`repeat-check.ts`) and a runtime settling an attempt record share.
 *
 * A slot declaring `idempotent` and not `repeated` is a guard: once its holder
 * completed, a repeat replays what it recorded. A holder that requires an
 * `atomic` zone records its key inside its caller's, so it has completed only
 * once the call that opened that zone returns.
 *
 * It names no kind. Browser-safe.
 */
import type { ZoneAttributes } from "@telorun/sdk";
import { providingSlots } from "./resolve-zone-containment.js";
import { requirementSlotsOf } from "./resolve-zone-requirements.js";
import { readProvidesZone } from "./zone-slot.js";

type Schema = Record<string, any>;

/** Whether a slot whose zone declares `attributes` guards what it holds. */
export const guardsContents = (attributes: ZoneAttributes): boolean =>
  attributes.idempotent !== undefined && attributes.repeated === undefined;

/** What the zone each providing slot of a kind opens declares. */
export const zonesProvided = (schema: Schema): ZoneAttributes[] =>
  providingSlots(schema).map(([, node]) => readProvidesZone(node)?.attributes ?? {});

/** The requirements of a kind only an `atomic` zone satisfies, by name or by the
 *  kind that provides it. */
export const atomicRequirements = (
  schema: Schema,
  schemaOf: (zoneKind: string) => Schema | undefined,
): ReturnType<typeof requirementSlotsOf> =>
  requirementSlotsOf(schema).filter(
    ({ requires: { zone, attributes } }) =>
      attributes.includes("atomic") ||
      (zone !== undefined && zonesProvided(schemaOf(zone) ?? {}).some((provided) => provided.atomic !== undefined)),
  );
