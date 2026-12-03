import { OCI_MANIFEST_MEDIA_TYPE, OciClient, OciUnreachableError, registryReplyOf, type OciManifest } from "@telorun/oci-client";
import { RELEASE_KEYS_PAYLOAD_TYPE, RELEASE_PAYLOAD_TYPE, type ReleaseFile } from "@telorun/release-signature";

/** The two signed envelopes of a release, unverified. */
export interface ReleaseEnvelopes {
  readonly release: Uint8Array;
  readonly keys: Uint8Array;
}

/** A place does not answer for a release, or cannot be reached: the next one is asked. */
export class PlaceUnanswered extends Error {
  constructor(
    message: string,
    /** The release exists there and carries no signature. */
    readonly unsigned = false,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** Somewhere a telo release is published. What it serves is trusted only once verified. */
export interface ReleasePlace {
  /** How a failure names it. */
  readonly name: string;
  envelopes(version: string): Promise<ReleaseEnvelopes>;
  /** A file the signed release lists, as bytes arriving. */
  file(version: string, file: ReleaseFile): Promise<AsyncIterable<Uint8Array>>;
}

/** Far past any real envelope; a place cannot make a client hold more. */
const MAX_ENVELOPE_BYTES = 1024 * 1024;

async function bounded(source: AsyncIterable<Uint8Array>, what: string): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of source) {
    length += chunk.length;
    if (length > MAX_ENVELOPE_BYTES) throw new PlaceUnanswered(`${what} is larger than ${MAX_ENVELOPE_BYTES} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function causeOf(err: unknown): string {
  const cause = (err as { cause?: unknown } | undefined)?.cause;
  if (cause instanceof Error && cause.message) return cause.message;
  return err instanceof Error ? err.message : String(err);
}

async function* bodyOf(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  yield* response.body as unknown as AsyncIterable<Uint8Array>;
}

/** Assets of the GitHub release `v<version>`. */
export function githubReleases(
  base = "https://github.com/telorun/telo/releases/download",
  fetchImpl: typeof globalThis.fetch = (...args) => globalThis.fetch(...args),
): ReleasePlace {
  const get = async (version: string, name: string): Promise<Response> => {
    const url = `${base}/v${version}/${name}`;
    try {
      return await fetchImpl(url);
    } catch (err) {
      throw new PlaceUnanswered(`${url} cannot be reached: ${causeOf(err)}`, false, { cause: err });
    }
  };
  const asset = async (version: string, name: string): Promise<Response> => {
    const response = await get(version, name);
    if (response.ok) return response;
    await response.body?.cancel();
    throw new PlaceUnanswered(`HTTP ${response.status} at ${response.url || `${base}/v${version}/${name}`}`);
  };
  return {
    name: base,
    async envelopes(version) {
      const response = await get(version, "release.dsse.json");
      if (!response.ok) {
        await response.body?.cancel();
        // Every release publishes its checksums; one with no envelope beside them predates signing.
        const released = response.status === 404 && (await existing(await get(version, "checksums.txt")));
        throw new PlaceUnanswered(
          released ? `the release ${version} carries no signature` : `HTTP ${response.status} for the release ${version}`,
          released,
        );
      }
      return {
        release: await bounded(bodyOf(response), "release.dsse.json"),
        keys: await bounded(bodyOf(await asset(version, "release-keys.dsse.json")), "release-keys.dsse.json"),
      };
    },
    async file(version, file) {
      return bodyOf(await asset(version, file.name));
    },
  };
}

async function existing(response: Response): Promise<boolean> {
  await response.body?.cancel();
  return response.ok;
}

/** A control plane's copy of what Telo publishes, read through its registry API. */
export interface ReleaseMirror {
  /** The control plane's address; its `/v2` is asked. */
  readonly url: string;
  /** The credential headers of a request to it, sent nowhere else. */
  readonly headers: () => Record<string, string> | Promise<Record<string, string>>;
  readonly fetch?: typeof globalThis.fetch;
}

const RELEASE_REGISTRY = "ghcr.io";
const RELEASE_REPOSITORY = "telorun/releases/telo";

/** The release as the OCI artifact `ghcr.io/telorun/releases/telo:<version>` at a mirror. */
export function mirroredReleases(mirror: ReleaseMirror): ReleasePlace {
  const { origin } = new URL(mirror.url);
  const fetchImpl = mirror.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const client = new OciClient(RELEASE_REGISTRY, RELEASE_REPOSITORY, {
    endpoint: { origin, namespace: RELEASE_REGISTRY },
    credentials: async () => null,
    // The address is the user's own choice, private networks included.
    egress: async () => {},
    request: async (url, init) => {
      const headers = new Headers(init.headers);
      if (new URL(url).origin === origin) {
        for (const [name, value] of Object.entries(await mirror.headers())) headers.set(name, value);
      }
      try {
        // Never followed: a redirect would carry the credential along, or the request off the control plane.
        return await fetchImpl(url, { ...init, headers, redirect: "error" });
      } catch (err) {
        throw new OciUnreachableError(url, err);
      }
    },
  });
  const asked = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      const reply = registryReplyOf(err);
      if (reply) throw new PlaceUnanswered(`HTTP ${reply.status} for the release`, false, { cause: err });
      if (err instanceof OciUnreachableError) throw new PlaceUnanswered(err.message, false, { cause: err });
      throw err;
    }
  };
  const blob = async (digest: string): Promise<AsyncIterable<Uint8Array>> =>
    (await asked(() => client.openBlob(digest))).stream as unknown as AsyncIterable<Uint8Array>;
  return {
    name: `${origin}/v2/${RELEASE_REPOSITORY}`,
    async envelopes(version) {
      const manifest: OciManifest = await asked(() => client.pullManifest(version));
      if (manifest.artifactType !== RELEASE_PAYLOAD_TYPE || !Array.isArray(manifest.layers)) {
        throw new PlaceUnanswered(`what it serves as ${version} is no telo release (expected an ${OCI_MANIFEST_MEDIA_TYPE} of ${RELEASE_PAYLOAD_TYPE})`);
      }
      // The two envelopes lead the layers; which is which is what each says it is.
      const found = new Map<unknown, Uint8Array>();
      for (const layer of manifest.layers.slice(0, 2)) {
        const bytes = await bounded(await blob(layer.digest), "an envelope");
        found.set(payloadTypeOf(bytes), bytes);
      }
      const release = found.get(RELEASE_PAYLOAD_TYPE);
      const keys = found.get(RELEASE_KEYS_PAYLOAD_TYPE);
      if (!release || !keys) throw new PlaceUnanswered(`what it serves as ${version} holds no signed release`);
      return { release, keys };
    },
    // A layer is addressed by the very hash the signature states.
    file: (_version, file) => blob(`sha256:${file.sha256}`),
  };
}

function payloadTypeOf(bytes: Uint8Array): unknown {
  try {
    return (JSON.parse(new TextDecoder().decode(bytes)) as { payloadType?: unknown } | null)?.payloadType;
  } catch {
    return undefined;
  }
}
