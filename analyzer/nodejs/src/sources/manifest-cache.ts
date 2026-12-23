import type { ManifestSource } from "../types.js";
import { DEFAULT_MANIFEST_FILENAME } from "../types.js";
import { ManifestNotFoundError, splitIntegrity, verifiedFetch } from "./integrity.js";
import { trimTrailingSlashes } from "./trailing-slash.js";
import { OCI_SCHEME, isDigestSpelledTag, isOciRef, parseOciRef } from "./oci-ref.js";

/** The location identity of one cached module version. Mirrors what the hub
 *  stores per version — `{ transport, host, path, version }` — so the tracker's
 *  write key and the editor's read key come from the same function and never
 *  drift. `path` is the slash-separated repo/module path (multi-segment OCI
 *  repos nest as prefixes), empty for a module addressed at a host's root. */
export interface ManifestCacheCoords {
  transport: string;
  host: string;
  path: string;
  /** Omit only when the ref carries no version to key by — a direct `https://`
   *  URL addresses exactly one file, so its path alone is already unambiguous.
   *  Every ref whose grammar has a version segment must supply it, or two
   *  versions of one module would collide on a single key. */
  version?: string;
  /** File within the version directory, `/`-separated. Defaults to the module
   *  manifest, which is the only file the hub's bucket stores; the local install
   *  cache also holds each `include:` partial, and each nested module's manifest
   *  at its path inside the artifact, which are named here. */
  file?: string;
}

/** True for a segment that would corrupt or escape the cache key space. */
function invalidSegment(segment: string): boolean {
  return segment === "" || segment === "." || segment === ".." || segment.includes("\\");
}

/** An OCI manifest digest, `sha256:<64 lowercase hex>`. */
const OCI_DIGEST = /^sha256:([0-9a-f]{64})$/;

/** The ONE rendering of a version segment into a path: a digest `sha256:<hex>`
 *  becomes `sha256-<hex>` (`:` cannot be written on Windows); a tag is itself.
 *  `null` for a tag spelled like a digest folder. The digest is never parsed
 *  back out of a path — it is read from the identity or a record. */
export function versionDirectoryName(version: string): string | null {
  const digest = OCI_DIGEST.exec(version);
  if (digest) return `sha256-${digest[1]}`;
  return isDigestSpelledTag(version) ? null : version;
}

/** Deterministic cache key for one module version:
 *  `<transport>/<host>/<path…>/<version>/<file…>`, where `version` is omitted
 *  when the coordinates carry none and `file` defaults to the module manifest.
 *  Returns `null` when any coordinate is empty or would traverse out of the key
 *  space. */
export function manifestCacheKey(coords: ManifestCacheCoords): string | null {
  const { transport, host, path, version, file } = coords;
  const segments = [transport, host, ...(path ? path.split("/") : [])];
  if (version !== undefined) {
    const directory = versionDirectoryName(version);
    if (directory === null) return null;
    segments.push(directory);
  }
  segments.push(...(file ?? DEFAULT_MANIFEST_FILENAME).split("/"));
  if (
    segments.some(invalidSegment) ||
    transport.includes("/") ||
    host.includes("/") ||
    (version !== undefined && version.includes("/"))
  ) {
    return null;
  }
  return segments.join("/");
}

/** Cache coordinates for an `oci://host/repo@tag` ref. Returns `null` when the
 *  ref carries no explicit tag (a defaulted `latest` or a `sha256:` digest is
 *  not addressable — the cache is keyed by the human version tag the tracker
 *  enumerated). The inline `#sha256-…` fragment is tolerated and ignored. */
export function ociManifestCacheCoords(ref: string): ManifestCacheCoords | null {
  if (!isOciRef(ref)) return null;
  let parsed: ParsedOciRefShape;
  try {
    parsed = parseOciRef(ref);
  } catch {
    return null;
  }
  const { base } = splitIntegrity(ref);
  const explicitTag = base.endsWith(`@${parsed.reference}`) && !parsed.reference.includes(":");
  if (!explicitTag) return null;
  return { transport: "oci", host: parsed.host, path: parsed.repo, version: parsed.reference };
}

type ParsedOciRefShape = ReturnType<typeof parseOciRef>;

/** True for a direct `https://` module manifest ref. Plaintext `http://` is
 *  deliberately excluded — the hub serves cached third-party manifests onward,
 *  so it never ingests over an unauthenticated channel. */
export function isHttpsModuleRef(ref: string): boolean {
  return splitIntegrity(ref).base.startsWith("https://");
}

/** Cache coordinates for a direct `https://host/path/telo.yaml` ref.
 *
 *  Unlike OCI, a URL carries no version — a URL addresses one file whose
 *  version lives *inside* it (`metadata.version`) — so the caller passes the
 *  version it read from the manifest. Returns `null` for a non-https ref, a
 *  URL that carries a query or userinfo (both would let two distinct URLs
 *  collide onto one key, or smuggle a host), or an unparseable URL.
 *
 *  A trailing `telo.yaml` segment is dropped: the key appends the manifest
 *  filename itself, so carrying it in `path` would duplicate it. */
export function urlManifestCacheCoords(ref: string, version: string): ManifestCacheCoords | null {
  const { base } = splitIntegrity(ref);
  if (!isHttpsModuleRef(base)) return null;
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    return null;
  }
  // `username`/`password` would mean the authority is not what it looks like
  // (`https://evil.com@internal/…`); a query would make the key ambiguous.
  if (parsed.search !== "" || parsed.username !== "" || parsed.password !== "") return null;

  const segments = parsed.pathname.split("/").filter((s) => s !== "");
  if (segments[segments.length - 1] === DEFAULT_MANIFEST_FILENAME) segments.pop();
  if (segments.length === 0 || parsed.hostname === "") return null;

  return {
    transport: "url",
    host: parsed.host,
    path: segments.map((s) => decodeURIComponent(s)).join("/"),
    version,
  };
}

/** Full cache URL for a ref or coordinates under `baseUrl`, or `null` when not
 *  addressable. */
export function manifestCacheUrl(
  refOrCoords: string | ManifestCacheCoords,
  baseUrl: string,
): string | null {
  const coords = typeof refOrCoords === "string" ? ociManifestCacheCoords(refOrCoords) : refOrCoords;
  if (!coords) return null;
  const key = manifestCacheKey(coords);
  return key ? `${trimTrailingSlashes(baseUrl)}/${key}` : null;
}

/** Resolves `oci://` module refs against the hub's static manifest caches (the
 *  bases the hub announces, in order) with a plain CORS GET — a browser can't speak the OCI protocol, so this is the
 *  browser-safe read path for OCI imports. A pinned ref (`#sha256-…`) is
 *  verified against the fetched bytes, so a compromised cache can't mislead
 *  analysis; an unpinned ref is analyzed on trust — the security boundary is
 *  install/run (origin-direct, re-verified), not edit time.
 *
 *  The next cache is asked only after a 404 / 410; a transport failure, any
 *  other status or an integrity mismatch fails at once, so an outage of one
 *  cache is never masked by another. */
export class ManifestCacheSource implements ManifestSource {
  private readonly baseUrls: readonly string[];

  constructor(baseUrls: readonly string[]) {
    if (baseUrls.length === 0) throw new Error("a manifest cache source needs at least one base");
    this.baseUrls = [...baseUrls];
  }

  supports(url: string): boolean {
    // Claim every oci:// ref, addressable or not — nothing else browser-safe
    // can ever resolve one, so an untagged/digest ref must reach `read()`'s
    // actionable error instead of falling through to a file-not-found from a
    // local/HTTP source.
    return isOciRef(url);
  }

  async read(ref: string): Promise<{ text: string; source: string }> {
    const { integrity } = splitIntegrity(ref);
    const coords = ociManifestCacheCoords(ref);
    const fetchUrls = coords ? this.baseUrls.flatMap((base) => manifestCacheUrl(coords, base) ?? []) : [];
    if (!coords || fetchUrls.length === 0) {
      throw new Error(
        `Cannot resolve '${ref}' from the manifest cache — an oci:// import needs an explicit version tag (oci://host/repo@version)`,
      );
    }
    const notFound: ManifestNotFoundError[] = [];
    for (const fetchUrl of fetchUrls) {
      try {
        const { text } = await verifiedFetch(fetchUrl, integrity, ref);
        return { text, source: `${OCI_SCHEME}${coords.host}/${coords.path}@${coords.version}` };
      } catch (error) {
        if (!(error instanceof ManifestNotFoundError)) throw error;
        notFound.push(error);
      }
    }
    const [first] = notFound;
    if (notFound.length === 1) throw first;
    throw new ManifestNotFoundError(
      `Failed to fetch manifest ${ref}: not found in any manifest cache (${notFound
        .map((e) => `${e.status} ${e.url}`)
        .join(", ")})`,
      first.url,
      first.status,
      notFound.map(({ url, status }) => ({ url, status })),
    );
  }

  /** Mirror of the kernel OCI transport's resolution: normalize the repo to a
   *  directory base so `../lib` under `oci://ghcr.io/aws/my-app` →
   *  `oci://ghcr.io/aws/lib`. The tag is dropped — the caller re-pins from the
   *  sibling's own version. Non-relative refs pass through. */
  resolveRelative(base: string, relative: string): string {
    if (!relative.startsWith(".") && !relative.startsWith("/")) return relative;
    const { host, repo } = parseOciRef(base);
    const resolved = new URL(relative, `https://${host}/${repo}/`);
    const newRepo = resolved.pathname.replace(/^\/+/, "");
    return `${OCI_SCHEME}${host}/${newRepo}`;
  }
}
