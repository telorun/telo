import { configDefaults, defineConfig } from "vitest/config";

/**
 * Workspace siblings resolve through their `source` export condition, matching
 * `tsconfig.json`'s `customConditions`. Without it they resolve to a `dist` that
 * nothing rebuilds, and a test passes or fails against code the tree no longer holds.
 */
export default defineConfig({
  resolve: { conditions: ["source"] },
  test: {
    // A process has the call stack a host's main thread has, which the deep-chain tests are about; a worker thread's is its own.
    pool: "forks",
    exclude: [...configDefaults.exclude, "**/*.corpus.test.ts"],
  },
});
