import { defineConfig } from "vitest/config";

export default defineConfig({
  // Workspace siblings are resolved from source, as the controller bundler resolves them.
  resolve: { conditions: ["source"] },
});
