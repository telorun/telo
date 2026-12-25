import { ManifestSourceFailure } from "../src/sources/source-failure.js";
import type { ManifestSource } from "../src/types.js";

/** Manifests keyed by the path or ref they are read at. A relative import resolves
 *  against its importer, and a path naming no file reads that directory's `telo.yaml`. */
export function inMemorySource(files: Readonly<Record<string, string>>): ManifestSource {
  return {
    supports: () => true,
    async read(url) {
      const text = files[url];
      if (text === undefined) throw new ManifestSourceFailure("not-found", url);
      return { text, source: url };
    },
    resolveRelative(base, relative) {
      const from = relative.startsWith("/") ? relative : base.slice(0, base.lastIndexOf("/") + 1) + relative;
      const segments: string[] = [];
      for (const segment of from.split("/")) {
        if (segment === "" || segment === ".") continue;
        if (segment === "..") segments.pop();
        else segments.push(segment);
      }
      const path = `/${segments.join("/")}`;
      return /\.[^/]+$/.test(path) ? path : `${path}/telo.yaml`;
    },
  };
}
