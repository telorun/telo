import type { PlatformTarget } from "@telorun/analyzer";
import type { Logger } from "@telorun/sdk";
import type { ModuleArtifact } from "../bundle/module-artifact.js";
import { BundleControllerLoader } from "./bundle-loader.js";
import type { SiblingLibraryMap } from "./sibling-libraries.js";

/** One definition's controller candidates and what resolving them reads. */
export interface ControllerToPrepare {
  readonly purls: readonly string[];
  /** The declaring module's canonical source. */
  readonly baseUri: string;
  readonly artifact?: ModuleArtifact;
  readonly libraries?: SiblingLibraryMap;
}

export interface PreparedController {
  /** The bundled candidates a run on the platform can load. */
  readonly ready: readonly string[];
  /** Why each other bundled candidate cannot load there. */
  readonly reasons: readonly { readonly purl: string; readonly reason: string }[];
}

/** How many candidates are resolved at once. */
const PREPARE_LIMIT = 4;

/**
 * Make a tree's bundled controllers loadable on `platform` with nothing left to write: each
 * candidate is resolved as a run resolves it — its layer materialized, the packages it imports
 * generated beside it — and none is imported, so no module code runs. A candidate only a package
 * manager or a crate build delivers is not a file, and is not looked at. Up to
 * {@link PREPARE_LIMIT} candidates resolve at once; the result is in the order of `controllers`.
 */
export async function prepareControllers(
  controllers: readonly ControllerToPrepare[],
  options: { cacheRoot: string; platform: PlatformTarget; log?: Logger },
): Promise<PreparedController[]> {
  const loader = new BundleControllerLoader(
    options.cacheRoot,
    options.log,
    undefined,
    undefined,
    () => options.platform,
  );
  const candidates = controllers.flatMap(({ purls, baseUri, artifact, libraries }) =>
    purls
      .filter((purl) => purl.startsWith("pkg:telo/"))
      .map((purl) => ({ purl, resolve: () => loader.resolve(purl, baseUri, artifact, libraries) })),
  );
  const outcomes = new Array<string | undefined>(candidates.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < candidates.length) {
      const index = next++;
      try {
        await candidates[index]!.resolve();
      } catch (err) {
        outcomes[index] = err instanceof Error ? err.message : String(err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PREPARE_LIMIT, candidates.length) }, worker));
  let at = 0;
  return controllers.map(({ purls }) => {
    const ready: string[] = [];
    const reasons: { purl: string; reason: string }[] = [];
    for (const purl of purls) {
      if (!purl.startsWith("pkg:telo/")) continue;
      const reason = outcomes[at++];
      if (reason === undefined) ready.push(purl);
      else reasons.push({ purl, reason });
    }
    return { ready, reasons };
  });
}
