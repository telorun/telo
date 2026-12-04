import { InvokeError } from "@telorun/sdk";
import { parsePromql, PromqlSyntaxError } from "@telorun/metrics";

export const ERR_METRICS_UI_PROMQL_SYNTAX = "ERR_METRICS_UI_PROMQL_SYNTAX";

/** Reads PromQL text into the tree `Metrics.Expression` describes. */
export function parseExpression(text: string) {
  try {
    return parsePromql(text);
  } catch (error) {
    if (error instanceof PromqlSyntaxError) {
      throw new InvokeError(ERR_METRICS_UI_PROMQL_SYNTAX, error.message, { message: error.message, position: error.pos }, { cause: error });
    }
    throw error;
  }
}

export async function create() {
  return {
    async invoke(inputs: { text: string }) {
      return { expr: parseExpression(inputs.text) };
    },
  };
}
