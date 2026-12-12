import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { conditions: ["source"] },
  test: { exclude: [...configDefaults.exclude, "tests/integration/**"] },
});
