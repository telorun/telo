import { defineConfig } from "vitest/config";

/** The half of the tests that needs a container engine: the registry contract run
 *  against CNCF distribution. */
export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    include: ["tests/integration/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 300_000,
  },
});
