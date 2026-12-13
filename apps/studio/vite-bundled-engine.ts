import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

/** The module the app imports the bundled engine's file name from. */
const MODULE_ID = "virtual:telo-bundled-engine";
const RESOLVED_ID = `\0${MODULE_ID}`;
const ENGINE_PATH = /^\/engine\/language-server-[0-9a-f]+\.mjs$/;

/**
 * Ships `@telorun/language-server`'s built `dist/language-server.mjs` — the
 * same file every other telo version is downloaded as, never compiled from
 * source here — as a static asset named by its content,
 * `engine/language-server-<sha256 prefix>.mjs`, and tells the app that name
 * through `virtual:telo-bundled-engine`. Nothing stamps a version: the engine
 * names itself in its handshake. The dev server serves the same file at the
 * same path.
 */
export function bundledEnginePlugin(options: { engineFile?: string } = {}): Plugin {
  const engineDir = dirname(createRequire(import.meta.url).resolve("@telorun/language-server/package.json"));
  const engineFile = options.engineFile ?? join(engineDir, "dist", "language-server.mjs");
  const engine = () => {
    if (!existsSync(engineFile)) {
      throw new Error(
        `studio bundles the telo engine from ${engineFile}, which is not built: run pnpm --filter "@telorun/language-server..." build.`,
      );
    }
    const source = readFileSync(engineFile);
    return { source, fileName: `engine/language-server-${createHash("sha256").update(source).digest("hex").slice(0, 16)}.mjs` };
  };
  return {
    name: "telo-bundled-engine",
    resolveId: (id) => (id === MODULE_ID ? RESOLVED_ID : undefined),
    load: (id) => (id === RESOLVED_ID ? `export default ${JSON.stringify(engine().fileName)};` : undefined),
    configureServer(server) {
      // A rebuilt engine is a new name: drop the old one and reload the page.
      server.watcher.add(engineFile);
      const rebuilt = (changed: string) => {
        if (changed !== engineFile) return;
        const module = server.moduleGraph.getModuleById(RESOLVED_ID);
        if (module) server.moduleGraph.invalidateModule(module);
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("change", rebuilt);
      server.watcher.on("add", rebuilt);
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split("?")[0] ?? "";
        if (!ENGINE_PATH.test(path)) return next();
        const current = engine();
        if (path !== `/${current.fileName}`) {
          response.statusCode = 404;
          response.setHeader("content-type", "text/plain");
          response.end(`${path} is not the bundled engine; the current one is /${current.fileName}.`);
          return;
        }
        response.setHeader("content-type", "text/javascript");
        response.end(current.source);
      });
    },
    generateBundle() {
      const { source, fileName } = engine();
      this.emitFile({ type: "asset", fileName, source });
    },
  };
}
