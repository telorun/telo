/**
 * AN EXPRESSION A TEMPLATE BODY WROTE, as a forward view holds it: the
 * expression, the module that wrote it and — where it reads nothing but the
 * template's own `self` — the value it has for the view's consumer. The kernel
 * evaluates such an expression while it expands the body, before the entry
 * exists, so what the entry receives there is that value.
 *
 * Browser-safe.
 */
import {
  CEL_ENGINE,
  interpolateEngine,
  isTaggedSentinel,
  literalFragments,
  readInterpolationHoles,
  type TaggedSentinel,
} from "@telorun/templating";
import { readDecisionExpression } from "./decision-reads.js";

export interface TemplateExpression extends TaggedSentinel {
  readonly template: {
    /** The module whose body wrote it; absent for a set nothing stamped. */
    readonly module?: string;
    /** What it evaluates to for the view's consumer, where that is decided and
     *  a scalar: plain data, a CEL integer as its digits. */
    readonly computed?: { readonly value: string | number | boolean | null } | { readonly integer: string };
  };
}

/** `expression`, written in a body of `module`, as a view holds it. */
export function templateExpression(
  expression: TaggedSentinel,
  module: string | undefined,
  computed?: { readonly value: unknown },
): TemplateExpression {
  const scalar = computed && scalarOf(computed.value);
  return { ...expression, template: { ...(module !== undefined ? { module } : {}), ...(scalar ? { computed: scalar } : {}) } };
}

function scalarOf(value: unknown): TemplateExpression["template"]["computed"] {
  if (typeof value === "bigint") return { integer: String(value) };
  if (value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
    return { value };
  }
  return undefined;
}

/** What `expression` evaluates to for its view's consumer, as CEL holds it. */
export function computedValueOf(expression: unknown): { readonly value: string | number | bigint | boolean | null } | undefined {
  const computed = templateExpressionOf(expression)?.computed;
  return computed && ("integer" in computed ? { value: BigInt(computed.integer) } : computed);
}

/** What a view recorded of an expression its body wrote, or undefined. */
export function templateExpressionOf(value: unknown): TemplateExpression["template"] | undefined {
  return isTaggedSentinel(value) ? (value as Partial<TemplateExpression>).template : undefined;
}

/** The CEL `expression` means — an `!interpolate` its text joined with
 *  `string(<hole>)` for each hole — where it reads `self` and nothing else. */
export function selfExpressionSource(expression: unknown): string | undefined {
  const source = celOf(expression);
  if (source === undefined) return undefined;
  const { reads, parseError } = readDecisionExpression(source);
  if (parseError !== undefined || reads.length === 0) return undefined;
  return reads.every((read) => read.class === "open" && /^self\b/.test(read.chain)) ? source : undefined;
}

function celOf(expression: unknown): string | undefined {
  if (!isTaggedSentinel(expression)) return undefined;
  if (expression.engine === CEL_ENGINE) return expression.source;
  if (expression.engine !== interpolateEngine.name) return undefined;
  const reading = readInterpolationHoles(expression.source);
  if (!reading.ok) return undefined;
  const fragments = literalFragments(expression.source, reading.holes).map((text) => JSON.stringify(text));
  return [fragments[0], ...reading.holes.flatMap((hole, i) => [`string(${hole.expr})`, fragments[i + 1]])].join(" + ");
}
