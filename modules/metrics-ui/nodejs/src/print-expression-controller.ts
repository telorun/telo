import { printPromql } from "@telorun/metrics";

/** Writes a tree as canonical PromQL text. */
export async function create() {
  return {
    async invoke(inputs: { expr: unknown }) {
      return { text: printPromql(inputs.expr) };
    },
  };
}
