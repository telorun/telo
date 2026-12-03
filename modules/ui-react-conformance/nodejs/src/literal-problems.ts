import type { Problem } from "./problem.js";
import type { ReadStylesheet } from "./style-coverage.js";

/**
 * Each literal length and colour a rule of the theme declares outside a
 * token's default: what a brand's tokens cannot move. A token's default is a
 * declaration of a design token's custom property (`tokenProperties`) in a
 * `:root` rule; any other `--telo-*` declaration is held to the rules like a
 * private property. One problem per rule, property and literal.
 */
export function literalProblems(sheets: readonly ReadStylesheet[], tokenProperties: ReadonlySet<string> = new Set()): Problem[] {
  const problems: Problem[] = [];
  const reported = new Set<string>();
  for (const { path, reading } of sheets) {
    for (const rule of reading.rules) {
      for (const { property, literal } of rule.literals) {
        if (rule.root && tokenProperties.has(property)) continue;
        const key = `${path}\n${rule.written}\n${property}\n${literal.text}`;
        if (reported.has(key)) continue;
        reported.add(key);
        problems.push(
          literal.kind === "length"
            ? {
                check: "length-literal",
                subject: `${property}: ${literal.text}`,
                message: `'${rule.written}' in ${path} sets '${property}' to the literal length '${literal.text}'. Derive it from a token — 'var(--telo-control-height-<step>)', a space or font size, or a 'calc()' over them — so a brand's tokens move it.`,
              }
            : {
                check: "color-literal",
                subject: `${property}: ${literal.text}`,
                message: `'${rule.written}' in ${path} sets '${property}' to the literal colour '${literal.text}'. Read a colour token with 'var(--telo-color-*)', or give a token the colour.`,
              },
        );
      }
    }
  }
  return problems;
}
