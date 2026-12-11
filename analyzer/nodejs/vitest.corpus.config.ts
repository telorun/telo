import { defineConfig } from "vitest/config";

/** The whole-corpus oracle tests, run in their own CI job; see `vitest.config.ts`
 *  for why siblings resolve through `source`. */
export default defineConfig({
  resolve: { conditions: ["source"] },
  test: { include: ["tests/**/*.corpus.test.ts"] },
});
