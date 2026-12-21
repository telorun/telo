/**
 * **The macros** — constructs written as calls that are not functions, so no
 * function listing holds them. Completion, hover and signature help all read the
 * environment's own macro listing, so a macro an environment does not expand is
 * never described.
 */
import { CelParseError, type CelScope } from "@telorun/analyzer";
import type { CelType, MacroDefinition, MacroReceiver } from "@telorun/cel";

const RECEIVERS: readonly MacroReceiver[] = ["list", "map", "optional"];

/** The macro receivers a value of `type` can be. A record declaring fields is
 *  read by its members, so only one declaring none counts as a map. */
function receiversOfType(type: CelType): readonly MacroReceiver[] {
  switch (type.kind) {
    case "list":
    case "map":
    case "optional":
      return [type.kind];
    case "record":
      return type.fields.size === 0 ? ["map"] : [];
    case "union": {
      const members = type.members.map(receiversOfType);
      return members.every((m) => m.length > 0) ? [...new Set(members.flat())] : [];
    }
    default:
      return [];
  }
}

/** The macro receivers the expression `source` can be at this site; none where
 *  the checker cannot type it. */
export function macroReceiversOf(scope: CelScope, source: string): readonly MacroReceiver[] {
  try {
    const assumptions = scope.assumptions;
    return receiversOfType(scope.env.check(source, assumptions ? { assumptions } : {}).type);
  } catch (error) {
    if (!(error instanceof CelParseError)) throw error;
    return [];
  }
}

/** The entries written on a value of one of `receivers`. */
export function receiverMacros(
  scope: CelScope,
  receivers: readonly MacroReceiver[],
): MacroDefinition[] {
  return scope.env
    .definitions()
    .macros.filter((m) => m.form === "receiver" && m.receivers.some((r) => receivers.includes(r)));
}

export function globalMacros(scope: CelScope): MacroDefinition[] {
  return scope.env.definitions().macros.filter((m) => m.form === "global");
}

export function namespaceMacros(scope: CelScope, namespace: string): MacroDefinition[] {
  return scope.env
    .definitions()
    .macros.filter((m) => m.form === "namespace" && m.namespace === namespace);
}

/** The signatures of `macro` that read on one of `receivers` — all of them where
 *  the receiver is unknown or the macro is written on none. */
export function macroSignatures(
  macro: MacroDefinition,
  receivers: readonly MacroReceiver[] = RECEIVERS,
): readonly string[] {
  const matching = macro.signatures.filter((signature) =>
    receivers.some((r) => signature.startsWith(`${r}<`)),
  );
  return matching.length > 0 ? matching : macro.signatures;
}

/** A signature as signature help reads it, with each parameter's span inside the
 *  label. A display text's parameters hold no commas or parentheses. */
export function macroSignatureInfo(label: string): {
  label: string;
  parameters: Array<{ label: [number, number] }>;
} {
  const open = label.indexOf("(");
  const close = label.indexOf(")", open);
  const parameters: Array<{ label: [number, number] }> = [];
  let at = open + 1;
  for (const parameter of label.slice(open + 1, close).split(", ")) {
    parameters.push({ label: [at, at + parameter.length] });
    at += parameter.length + 2;
  }
  return { label, parameters };
}
