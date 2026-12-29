import { integerInput, InvokeError } from "@telorun/sdk";

/**
 * The version an input names, undefined where it names none. One no dashboard
 * could have is refused at its pointer: passed on as none, it would ask for
 * another change than the one written.
 */
export function versionInput(value: unknown, pointer: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const version = integerInput(value);
  if (version !== undefined && Number.isSafeInteger(version) && version >= 1) return version;
  throw new InvokeError("ERR_INPUT_INVALID", `A version is a whole number from 1 to ${Number.MAX_SAFE_INTEGER}.`, {
    issues: [{ pointer, keyword: "maximum", params: { limit: Number.MAX_SAFE_INTEGER } }],
  });
}
