/**
 * What a token parameter's argument (`protocol` on a port type) stands for, read from the
 * parameter's `token` role: a token or a list of them is a set, and a token holding the
 * role's `suffixSeparator` also stands for what follows it.
 *
 * Browser-safe: no Node built-ins.
 */
import { re2Pattern } from "@telorun/cel";
import type { ValueTypeToken } from "@telorun/sdk";

/** A token argument as the set it names: a token is a set of one. */
function tokensOf(argument: unknown): string[] {
  return Array.isArray(argument) ? argument.filter((t): t is string => typeof t === "string") : typeof argument === "string" ? [argument] : [];
}

/** Whether `token` fully matches the role's RE2 pattern. */
function tokenMatches({ pattern }: ValueTypeToken, token: string): boolean {
  const compiled = re2Pattern(`^(?:${pattern})$`);
  if ("refused" in compiled) {
    throw new Error(`value-type token pattern '${pattern}' is not an RE2 pattern: ${compiled.refused.message}`);
  }
  return compiled.pattern.matcher(token).find();
}

/** Whether `written` is a token, or a non-empty list of tokens, each matching the role's pattern. */
export function isTokenSet(written: unknown, role: ValueTypeToken): boolean {
  const tokens = Array.isArray(written) ? written : [written];
  return tokens.length > 0 && tokens.every((token) => typeof token === "string" && tokenMatches(role, token));
}

function suffixOf(token: string, separator: string | undefined): string | undefined {
  const at = separator === undefined ? -1 : token.indexOf(separator);
  return at < 0 ? undefined : token.slice(at + separator!.length);
}

function describeTokenSet(argument: unknown): string {
  const tokens = tokensOf(argument);
  return tokens.length === 1 ? `a ${JSON.stringify(tokens[0])}` : `one of ${JSON.stringify(tokens)}`;
}

/** Why the tokens `source` names do not all fit the set `target` names, whole or by their
 *  suffix — ending with the spelling that would fit, where one is a token — or undefined
 *  when they do. */
export function tokenSetRefusal(
  parameter: { readonly name: string; readonly token: ValueTypeToken },
  source: unknown,
  target: unknown,
  roles: { readonly source: string; readonly target: string },
): string | undefined {
  const separator = parameter.token.suffixSeparator;
  const allowed = new Set(tokensOf(target));
  const refused = tokensOf(source).filter((token) => {
    const suffix = suffixOf(token, separator);
    return !allowed.has(token) && (suffix === undefined || !allowed.has(suffix));
  });
  if (refused.length === 0) return undefined;
  const repairs = refused.flatMap((token) =>
    separator === undefined || suffixOf(token, separator) !== undefined
      ? []
      : [...allowed].flatMap((carrier) => {
          const carried = `${token}${separator}${carrier}`;
          return tokenMatches(parameter.token, carried)
            ? [`a ${parameter.name} carried over ${carrier} is declared ${JSON.stringify(carried)}`]
            : [];
        }),
  );
  return [
    `${roles.source} names ${describeTokenSet(source)}, ${roles.target} expects ${describeTokenSet(target)}`,
    ...repairs,
  ].join("; ");
}
