/** Which macro a parsed CEL body writes under the cursor, described for hover. */
import type { CelNode, CelScope } from "@telorun/analyzer";
import type { MacroDefinition } from "@telorun/cel";
import { walkCel } from "../cel-chain.js";
import {
  globalMacros,
  macroReceiversOf,
  macroSignatures,
  namespaceMacros,
  receiverMacros,
} from "./macros.js";
import { nameRangeOf } from "./module-calls.js";

/** The hover text of the macro whose name `offset` is on. */
export function macroAt(
  text: string,
  ast: CelNode,
  offset: number,
  scope: CelScope,
): string | undefined {
  const within = (range: [number, number] | undefined) =>
    range !== undefined && offset >= range[0] && offset <= range[1];
  let hit: string | undefined;
  walkCel(ast, (node) => {
    let forms: MacroDefinition[];
    let receiver: string | undefined;
    if (node.kind === "call") {
      if (!within([node.range[0], node.range[0] + node.name.length])) return;
      forms = globalMacros(scope);
    } else if (node.kind === "methodCall") {
      if (!within(nameRangeOf(text, node))) return;
      const target = node.receiver;
      if (target.kind === "ident" && scope.moduleNames.has(target.name)) return;
      forms = target.kind === "ident" ? namespaceMacros(scope, target.name) : [];
      if (forms.length === 0) {
        receiver = text.slice(target.range[0], target.range[1]);
        forms = receiverMacros(scope, ["list", "map", "optional"]);
      }
    } else {
      return;
    }
    const named = forms.filter((macro) => macro.name === node.name);
    // A call still being written may take no form's argument count yet.
    const exact = named.filter((macro) => macro.arity === node.args.length);
    const shown = exact.length > 0 ? exact : named;
    if (shown.length === 0) return;
    const receivers = receiver === undefined ? [] : macroReceiversOf(scope, receiver);
    const signatures = shown.flatMap((macro) =>
      macroSignatures(macro, receivers.length > 0 ? receivers : undefined),
    );
    hit = `\`\`\`\n${signatures.join("\n")}\n\`\`\`\n\n${shown[0]!.summary}`;
  });
  return hit;
}
