import { defineConfig } from "vitest/config";

export default defineConfig({
  // Many cases boot a kernel or spawn git, and passed 5s on a Windows runner shared with every package's suite.
  test: { testTimeout: 30_000 },
});
