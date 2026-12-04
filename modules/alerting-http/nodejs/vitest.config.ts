import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Workspace siblings resolve through their `source` export condition, as the
// kernel's bundle builder resolves them, so no sibling must be built first.
export default defineConfig({
  resolve: {
    conditions: ["source"],
    alias: { "@telorun/alerting": fileURLToPath(new URL("../../alerting/nodejs/src/index.ts", import.meta.url)) },
  },
});
