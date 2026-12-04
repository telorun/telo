import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Workspace siblings resolve through their `source` export condition, as the
// kernel's bundle builder resolves them, so no sibling must be built first;
// `@telorun/metrics` is a module's code, reached by path as tsconfig.json does.
export default defineConfig({
  resolve: {
    conditions: ["source"],
    alias: { "@telorun/metrics": fileURLToPath(new URL("../../metrics/nodejs/src/index.ts", import.meta.url)) },
  },
});
