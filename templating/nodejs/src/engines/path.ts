import { parseExpression, plainMemberChain, type PlainMemberChain } from "@telorun/cel";
import type { TemplatingEngine } from "../engine.js";
import { PATH_ENGINE, makeTaggedSentinel } from "../sentinel.js";

/**
 * The member chain a `!path` source names — `row.id` is `{ root: "row", path: ["id"] }` —
 * or undefined when the text does not read or is anything but a root and plain member reads.
 * The one reader of the tag's grammar: the analyzer's and the kernel's judgement of a
 * source that is not a chain is theirs, asked of this answer.
 */
export function pathChainOfSource(source: string): PlainMemberChain | undefined {
  const parsed = parseExpression(source);
  return parsed.diagnostics.length > 0 ? undefined : plainMemberChain(parsed.root);
}

/**
 * The `!path` engine — a field that names a place rather than computing a value: a plain
 * member chain in CEL's member syntax, handed to whoever resolves it as `{ root, path }`.
 *
 * It only reads the chain. `compile` leaves the marker, as the other tags that are
 * resolved later do, and `analyze` reports nothing itself: where a `!path` may stand and
 * whether its text is a chain are judged by the analyzer and the kernel, which ask
 * {@link pathChainOfSource}.
 */
export const pathEngine: TemplatingEngine = {
  name: PATH_ENGINE,

  compile(source) {
    return makeTaggedSentinel(PATH_ENGINE, source);
  },

  analyze() {
    return { diagnostics: [], calls: [] };
  },
};
