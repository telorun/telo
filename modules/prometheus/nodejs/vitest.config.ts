import { defineConfig } from "vitest/config";

// Workspace siblings resolve through their `source` export condition, as the
// kernel's bundle builder resolves them, so no sibling must be built first.
export default defineConfig({
  resolve: { conditions: ["source"], alias: { "@telorun/metrics": new URL("../../metrics/nodejs/src/index.ts", import.meta.url).pathname } },
});
