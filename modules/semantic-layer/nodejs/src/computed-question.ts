import { InvokeError, integerInput, isCelUint } from "@telorun/sdk";
import type { DatasetQuestion } from "./ask-dataset.js";
import { GRAINS, type Grain } from "./calendar.js";

const GRAIN_NAMES: readonly string[] = [...GRAINS, "auto"];

/**
 * A question whose `grains` and `limit`, which an expression may have answered, fit it: one that is
 * null is as one left out, and one that fits no question is refused by name. The rows of the
 * question answered are typed by what it holds. `askDataset` reads every question through it.
 */
export function computedQuestion(question: DatasetQuestion): DatasetQuestion {
  const { grains, limit, ...rest } = question;
  const written = Object.entries(grains ?? {}).filter(([, grain]) => grain != null);
  for (const [name, grain] of written) {
    if (GRAIN_NAMES.includes(grain)) continue;
    const segment = name.replace(/~/g, "~0").replace(/\//g, "~1");
    throw misfit(`The grain of '${name}' is ${shown(grain)}, which is none of ${GRAIN_NAMES.join(", ")}.`, "enum", `/grains/${segment}`);
  }
  const rows = limit == null ? undefined : integerInput(limit);
  if (limit != null && (rows === undefined || rows < 1)) {
    throw misfit(`The limit is ${shown(limit)}, and at least one row is asked for.`, "minimum", "/limit");
  }
  return {
    ...rest,
    ...(written.length > 0 && { grains: Object.fromEntries(written) as Record<string, Grain | "auto"> }),
    ...(rows !== undefined && { limit: rows }),
  };
}

const misfit = (message: string, keyword: string, pointer: string) =>
  new InvokeError("ERR_INPUT_INVALID", message, { issues: [{ pointer, keyword, params: {} }] });

function shown(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value.slice(0, 64));
  if (isCelUint(value)) return String(value.value);
  return typeof value === "object" ? (Array.isArray(value) ? "a list" : "an object") : String(value);
}
