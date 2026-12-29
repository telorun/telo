/**
 * What `type(…)` answers in a rule for a tagged value: the type its tag fixes,
 * where the tag alone fixes one. `!interpolate` and `!include-text` are text and
 * `!sql` is a map whatever they hold, so a rule asking only for the type is
 * judged before the value exists. A `!cel` value is of its expression's type, and
 * a host path is a string to a controller but a type of its own in CEL: neither
 * is answered.
 *
 * Read off the engine, never a tag's name: its declared produced type, or — for
 * one that declares none, since a slot typed `string` takes its value — what its
 * empty text yields, the holes of a template changing no type.
 *
 * Browser-safe: no Node built-ins.
 */
import { isCompiledValue } from "@telorun/sdk";
import { defaultRegistry, isRefSentinel, isTaggedSentinel, producedTypeOf } from "@telorun/templating";
import { buildCelEnvironment } from "./cel-environment.js";

/** A value of the type a tag fixes; any one does, since only its type is asked. */
interface TagSample {
  readonly value: unknown;
}

const samples = new Map<string, TagSample | undefined>();

/** A value of the type `value`'s tag fixes, or nothing for a value with no tag
 *  or a tag whose type is not known from it alone. */
export function tagSampleOf(value: unknown): TagSample | undefined {
  if (isRefSentinel(value) || (!isTaggedSentinel(value) && !isCompiledValue(value))) return undefined;
  const { engine } = value as { engine?: unknown };
  if (typeof engine !== "string") return undefined;
  if (!samples.has(engine)) samples.set(engine, sampleOf(engine));
  return samples.get(engine);
}

function sampleOf(engineName: string): TagSample | undefined {
  const produced = producedTypeOf(engineName);
  if (produced) {
    if (produced["x-telo-type"] === "Telo.Bytes") return { value: new Uint8Array() };
    return produced.type === "string" && produced["x-telo-type"] === undefined ? { value: "" } : undefined;
  }
  const engine = defaultRegistry().get(engineName);
  // A tag whose whole text is an expression has one even where the text is empty.
  if (!engine?.expressionRegions || engine.expressionRegions("").length > 0) return undefined;
  const empty = engine.compile("", { celEnv: buildCelEnvironment() });
  return isCompiledValue(empty) ? { value: empty.call({}) } : undefined;
}
