import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Workspace siblings resolve through their `source` export condition, as the
// kernel's bundle builder resolves them, so no sibling must be built first.
export default defineConfig({
  resolve: {
    conditions: ["source"],
    // Reached through the metrics module's `exports.code`, so no package dependency names it.
    alias: { "@telorun/metrics": fileURLToPath(new URL("../../metrics/nodejs/src/index.ts", import.meta.url)) },
  },
});
