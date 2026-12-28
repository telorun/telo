import { analyzeLoadedGraph, Loader, type ManifestSource } from "@telorun/analyzer";
import type { Palette } from "@telorun/dashboard";
import type { ResourceContext } from "@telorun/sdk";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readPalette } from "../../../dashboard/nodejs/src/catalog-palette.js";
import { DashboardPermission } from "../../../dashboard/nodejs/src/dashboard-permission.js";

const files: ManifestSource = {
  supports: (url) => url.startsWith("file://"),
  async read(url) {
    const path = fileURLToPath(url);
    const file = existsSync(path) && statSync(path).isDirectory() ? join(path, "telo.yaml") : path;
    return { text: readFileSync(file, "utf8"), source: pathToFileURL(file).href };
  },
  resolveRelative: (base, relative) => pathToFileURL(resolve(dirname(fileURLToPath(base)), relative)).href,
};
const MODULES = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** A module of the standard library as it is loaded. */
export const loadModule = (module: string) => new Loader([files]).loadGraph(pathToFileURL(join(MODULES, module, "telo.yaml")).href, { desugarImports: true, migrate: true });

/** The kinds a saved dashboard may hold, as its catalog's palette answers them. It analyses the whole of `dashboard`. */
export async function kindsOfDashboards(): Promise<Palette["kinds"]> {
  const { registry } = await analyzeLoadedGraph(await loadModule("dashboard"));
  const ctx = { resolveDeclarationKinds: (kind: string) => registry.preparedDocumentKinds(registry.resolveKind(kind)!) } as unknown as ResourceContext;
  return (await readPalette({ permission: new DashboardPermission(null, ctx, "the test"), entries: () => ({}), ctx, describe: "the test" }, null)).kinds;
}
