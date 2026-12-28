import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Workspace siblings resolve through their `source` export condition, as the
// kernel's bundle builder resolves them, so no sibling must be built first.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: {
    // What the page around a component hands it, which a test holds.
    alias: { "@telorun/ui-react": fileURLToPath(new URL("./tests/page-host.ts", import.meta.url)) },
    conditions: ["source"],
  },
  // A whole editor is drawn in a simulated document, which a slow runner takes several times longer over.
  test: { testTimeout: 30_000 },
});
