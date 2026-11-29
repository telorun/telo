import {
  HttpSource,
  ManifestCacheSource,
  ManifestNotFoundError,
  type ManifestSource,
} from "@telorun/analyzer";
import type { RemoteReader } from "@telorun/language-host";

/** A remote reader that remembers what the origin definitively does not hold. */
export interface RemoteManifestReader extends RemoteReader {
  /** Forgets every remembered miss, so the next read asks the origin again. */
  forgetMisses(): void;
}

/**
 * Every non-`file:` read the engine asks for, through the transports studio's
 * own loader uses: `oci://` against the hub's manifest cache (a browser cannot
 * speak OCI; a pinned ref is verified against the fetched bytes), `https://`
 * directly. `settingsSources` is read per request, so a changed manifest-cache
 * setting applies to the next read.
 *
 * A 404 / 410 is remembered for the reader's life — a session's — and
 * re-raised as it was, so the module stays unresolved without being asked for
 * again after every edit. A transport failure is never remembered.
 */
export function remoteManifestReader(settingsSources: () => ManifestSource[]): RemoteManifestReader {
  const builtIn: ManifestSource[] = [new ManifestCacheSource(), new HttpSource()];
  const misses = new Map<string, ManifestNotFoundError>();
  const read: RemoteReader = async (uri) => {
    const known = misses.get(uri);
    if (known) throw known;
    const source = [...settingsSources(), ...builtIn].find((s) => s.supports(uri));
    if (!source) throw new Error(`studio has no transport for '${uri}'.`);
    try {
      const { text, source: resolved } = await source.read(uri);
      return { uri: resolved, text };
    } catch (error) {
      if (error instanceof ManifestNotFoundError) misses.set(uri, error);
      throw error;
    }
  };
  return Object.assign(read, { forgetMisses: () => misses.clear() });
}
