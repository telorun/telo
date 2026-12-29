import { defineConfig } from "vitest/config";

/**
 * The package's own suite. The conformance replay is deliberately NOT here: it
 * needs a vectors directory handed to it, and this suite must pass with none.
 */
export default defineConfig({
  // A child process has the stack plain Node has; a worker thread's is larger, and the deep-type tests would prove less in one.
  test: { include: ["tests/**/*.test.ts"], pool: "forks" },
});
