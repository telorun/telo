/**
 * Where a build finds a package its installed tree does not hold.
 *
 * A bundle's bare imports resolve through `node_modules` as installed. A caller
 * building a tree that has none (a source tree whose packages are fixed by a
 * lockfile and fetched on demand) hands the build a supply: an import the
 * installed tree cannot resolve is asked of it, and resolved from the directory it
 * answers as if that directory's `node_modules` were on the importer's path.
 * What it answers is never a path the bundle names — every dependency is spelled
 * by package, version and path (`portable-bundle-text.ts`).
 */
export interface PackageSupply {
  /**
   * A directory holding `node_modules/<name>` for the bare import of `name` from
   * `importer` (absolute), which the installed tree does not resolve. Throws,
   * naming what is missing and the file that should fix it, when nothing does.
   */
  locate(name: string, importer: string): Promise<string>;
}

/** Marks a plugin's resolution of what the installed tree alone answers: no plugin hook answers it. */
export const RESOLUTION_PROBE = Symbol("telo-resolution-probe");
/** Marks this plugin's resolution from a supplied directory, which other plugins still see. */
const SUPPLIED = Symbol("telo-package-supplied");

/** `@acme/x/sub` → `@acme/x`, `x/sub` → `x`. */
export function packageNameOf(specifier: string): string {
  const segments = specifier.split("/");
  return segments.slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
}

/** Resolves through `supply` what the installed tree cannot; everything else is untouched. */
export function packageSupplyPlugin(supply: PackageSupply): import("esbuild").Plugin {
  return {
    name: "telo-package-supply",
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, async (args) => {
        // A scheme (`node:`, `data:`) or a drive letter names no package.
        if (args.pluginData === RESOLUTION_PROBE || args.pluginData === SUPPLIED || args.path.includes(":")) return null;
        const installed = await build.resolve(args.path, {
          kind: args.kind,
          resolveDir: args.resolveDir,
          importer: args.importer,
          pluginData: RESOLUTION_PROBE,
        });
        if (installed.errors.length === 0) return null;
        let directory: string;
        try {
          directory = await supply.locate(packageNameOf(args.path), args.importer);
        } catch (err) {
          return { errors: [{ text: err instanceof Error ? err.message : String(err) }] };
        }
        const supplied = await build.resolve(args.path, {
          kind: args.kind,
          resolveDir: directory,
          importer: args.importer,
          pluginData: SUPPLIED,
        });
        if (supplied.errors.length > 0) return { errors: supplied.errors };
        return {
          path: supplied.path,
          external: supplied.external,
          namespace: supplied.namespace,
          sideEffects: supplied.sideEffects,
          suffix: supplied.suffix,
        };
      });
    },
  };
}
