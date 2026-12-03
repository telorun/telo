import * as csstree from "css-tree/dist/csstree.esm";
import type { CssNode, Selector } from "css-tree";
import type { Problem } from "./problem.js";
import type { ReadStylesheet } from "./style-coverage.js";

/** The control steps, which a theme styles through `data-size`. */
export const SIZE_STEPS = ["xs", "sm", "md", "lg", "xl"] as const;

/** The steps a selector names with `[data-size="<step>"]`, not under a negation. */
export function stepsSelected(selector: Selector): Set<string> {
  const steps = new Set<string>();
  csstree.walk(selector, {
    enter(node: CssNode) {
      if (node.type === "PseudoClassSelector" && node.name.toLowerCase() === "not") return csstree.walk.skip;
      if (node.type !== "AttributeSelector" || node.name.name !== "data-size" || node.matcher !== "=" || !node.value) return;
      steps.add(node.value.type === "String" ? node.value.value : node.value.name);
    },
  });
  return steps;
}

/** One problem per step no rule of the theme selects through `data-size`. */
export function sizeProblems(sheets: readonly ReadStylesheet[]): Problem[] {
  const selected = new Set(sheets.flatMap(({ reading }) => reading.rules.flatMap((rule) => [...rule.sizeSteps])));
  return SIZE_STEPS.filter((step) => !selected.has(step)).map((step) => ({
    check: "size-unstyled" as const,
    subject: step,
    message: `No rule of the theme selects the '${step}' step through '[data-size="${step}"]', so a control drawn at it looks like the default. Style every step, deriving its metrics from 'var(--telo-control-height-${step})'.`,
  }));
}
