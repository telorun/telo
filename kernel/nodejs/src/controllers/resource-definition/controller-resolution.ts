import type { Logger } from "@telorun/sdk";
import { RuntimeError } from "@telorun/sdk";
import type { ModuleArtifact } from "../../bundle/module-artifact.js";
import type { ArchiveReader } from "../../bundle/source-staging.js";
import { ControllerLoader, type ControllerLoaderEvent, type ResolvedController } from "../../controller-loader.js";
import type { BundlePreparations } from "../../controller-loaders/bundle-preparations.js";
import type { SiblingLibraryMap } from "../../controller-loaders/sibling-libraries.js";
import type { NativeFileModule } from "../../module-file-resolution.js";
import type { ControllerPolicy } from "../../runtime-registry.js";

/** Where one load finds the controllers of its modules. */
export interface ControllerSources {
  readonly entryUrl: string | undefined;
  readonly installRoot: string | undefined;
  readonly cacheRoot: string | undefined;
  readonly bundlePreparations: BundlePreparations;
  readonly archives: ArchiveReader;
  /** The artifact of the module that DECLARED a kind — a bundled controller ships
   *  in its own module's payload, not the consumer's. It owns the pinned ref and
   *  the verified layer index, so the loader picks a candidate and asks it for
   *  that selector's directory rather than fetching anything itself. */
  artifactOf(source: string | undefined): ModuleArtifact | undefined;
  /** The libraries of the module that declared a kind, for the same reason: a
   *  bundle's bare `@telorun/acme` means whatever THAT module's imports say it
   *  means, never the consumer's. */
  librariesOf(source: string | undefined): SiblingLibraryMap | undefined;
  /** A module's `sources:` block, so a staged prebuilt candidate is checked
   *  against its pin before it loads from a source checkout. */
  moduleOf(source: string | undefined): NativeFileModule | undefined;
  moduleNameOf(identity: string): string;
}

/** A kind's document as it names its controllers. */
export interface ControlledKind {
  readonly metadata: { readonly name: string; readonly module?: string; readonly source?: string };
  readonly controllers?: readonly string[];
}

/** Resolves the controller a kind names under `policy`, as often as asked,
 *  in the load `sources` was read from; a failure names the kind. */
export function controllerResolver(
  { metadata: { name, module, source }, controllers = [] }: ControlledKind,
  policy: ControllerPolicy | undefined,
  sources: ControllerSources,
  reporting: { readonly log?: Logger; readonly emit?: (event: ControllerLoaderEvent) => void | Promise<void> } = {},
): () => Promise<ResolvedController> {
  const loader = new ControllerLoader({
    entryUrl: sources.entryUrl,
    installRoot: sources.installRoot,
    cacheRoot: sources.cacheRoot,
    bundlePreparations: sources.bundlePreparations,
    archives: sources.archives,
    ...reporting,
  });
  const artifact = sources.artifactOf(source);
  const libraries = sources.librariesOf(source);
  const staged = sources.moduleOf(source)?.sources;
  return () =>
    loader.resolve([...controllers], source as string, policy, artifact, libraries, staged).catch((err) => {
      if (err instanceof RuntimeError) {
        throw new RuntimeError(err.code, `kind '${sources.moduleNameOf(module ?? "")}.${name}': ${err.message}`);
      }
      throw err;
    });
}
