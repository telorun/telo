import { defineConfig } from "vitest/config";

// The SDK resolves through its `source` export condition, as the kernel's bundle builder
// resolves it, so it need not be built first.
export default defineConfig({
  resolve: { conditions: ["source"] },
});
