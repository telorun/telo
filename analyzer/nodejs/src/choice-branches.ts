import type { ExpansionSentinel } from "@telorun/templating";

/** Each branch an `!if` / `!switch` writes, with its keys inside the tag:
 *  `then`, `else`, `default`, `case:<key>`. */
export function branchesOf(choice: { readonly sentinel: ExpansionSentinel; readonly tag: "if" | "switch" }): [string, (string | number)[]][] {
  const body = choice.sentinel as Record<string, unknown>;
  const out: [string, (string | number)[]][] = [];
  if (choice.tag === "if") {
    if ("then" in body) out.push(["then", ["then"]]);
    if ("else" in body) out.push(["else", ["else"]]);
    return out;
  }
  const cases = body.cases;
  if (cases && typeof cases === "object" && !Array.isArray(cases)) {
    for (const key of Object.keys(cases)) out.push([`case:${key}`, ["cases", key]]);
  }
  if ("default" in body) out.push(["default", ["default"]]);
  return out;
}
