import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Workspace siblings resolve through their `source` export condition, as the
// kernel's bundle builder resolves them, so no sibling must be built first. The
// module's own `exports.code` specifier resolves to its source, as it does for a
// store fixture under the kernel.
export default defineConfig({
  resolve: {
    conditions: ["source"],
    alias: { "@telorun/alerting": fileURLToPath(new URL("./src/index.ts", import.meta.url)) },
  },
});
