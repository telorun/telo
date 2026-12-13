import path from "path";
import type { PluginOption, UserConfig } from "vite";
import { checkoutFilesPlugin } from "../vite-checkout-files";
import base from "../vite.config";

const isCheckoutPlugin = (plugin: PluginOption) =>
  !!plugin && "name" in plugin && plugin.name === "telo-checkout-files";

/** Studio's build, reading files under the directory `capture.mjs` names. */
export default {
  ...(base as UserConfig),
  root: path.resolve(__dirname, ".."),
  cacheDir: path.resolve(__dirname, "../node_modules/.vite-canvas-image"),
  plugins: [
    ...((base as UserConfig).plugins ?? []).filter((plugin) => !isCheckoutPlugin(plugin)),
    checkoutFilesPlugin(process.env.TELO_CANVAS_ROOT!),
  ],
  optimizeDeps: { entries: ["canvas-image/index.html"] },
} satisfies UserConfig;
