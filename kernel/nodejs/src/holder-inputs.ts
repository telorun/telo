/**
 * The arguments a reference slot's holder passes its target itself (the slot's
 * `x-telo-ref` `inputType`), merged with the author's `inputs:` map before a
 * dispatch. A member both write is refused: the call would carry it twice, and
 * neither side's value could be chosen without hiding the other's.
 */
import { ERR_INPUT_INVALID, InvokeError, valueIssue } from "@telorun/sdk";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const pointerOf = (key: string): string => `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;

/** `authored` with `holder`'s members added, for a dispatch of `kind` `name`. */
export function withHolderInputs(
  authored: unknown,
  holder: Readonly<Record<string, unknown>>,
  kind: string,
  name: string,
): Record<string, unknown> {
  if (authored !== undefined && authored !== null && !isPlainObject(authored)) {
    throw new InvokeError(
      ERR_INPUT_INVALID,
      `${kind}/${name}: the call's inputs are not a map, so the arguments its holder passes cannot be added to them.`,
      { issues: [valueIssue("", undefined)] },
    );
  }
  const own = authored ?? {};
  const both = Object.keys(holder).filter((key) => Object.hasOwn(own, key));
  if (both.length > 0) {
    throw new InvokeError(
      ERR_INPUT_INVALID,
      `${kind}/${name}: ${both.map((key) => `'${key}'`).join(", ")} ${both.length === 1 ? "is" : "are"} passed by the ` +
        `slot's holder itself and written in the call's inputs too. Remove ${both.length === 1 ? "it" : "them"} from the inputs.`,
      { issues: both.map((key) => valueIssue(pointerOf(key), undefined)) },
    );
  }
  return { ...own, ...holder };
}
