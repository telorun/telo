import { blobDigest } from "./content-digest.js";
import { OciDigestMismatchError } from "./digest-mismatch.js";
import { dockerCredentials, type RegistryCredentials } from "./docker-credentials.js";
import { egressFetch } from "./egress-guard.js";
import {
  directEndpoint,
  endpointAuthority,
  endpointNextPage,
  endpointPermitsRedirect,
  endpointRepository,
  endpointUrl,
  type OciEndpoint,
} from "./oci-endpoint.js";
import { fetchRequest, OciUnreachableError, type OciRequest } from "./oci-request.js";
import { parseRegistryChallenge } from "./registry-challenge.js";
import { registryReplyError } from "./registry-reply.js";
import { verifiedBlobStream } from "./verified-blob.js";

export const OCI_MANIFEST_MEDIA_TYPE = "application/vnd.oci.image.manifest.v1+json";
export const OCI_EMPTY_CONFIG_MEDIA_TYPE = "application/vnd.oci.empty.v1+json";

/** The standard OCI empty descriptor — config `{}` (2 bytes). */
const EMPTY_CONFIG = Buffer.from("{}", "utf-8");
const EMPTY_CONFIG_DIGEST = "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a";

/** Redirect hops followed before giving up. */
const MAX_REDIRECTS = 10;

const MANIFEST_ACCEPT = [
  OCI_MANIFEST_MEDIA_TYPE,
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
].join(", ");

export interface OciDescriptor {
  mediaType: string;
  digest: string;
  size: number;
  data?: string;
  artifactType?: string;
  /** Descriptive per-descriptor metadata. */
  annotations?: Record<string, string>;
}

export interface OciManifest {
  schemaVersion: number;
  mediaType?: string;
  artifactType?: string;
  config: OciDescriptor;
  layers: OciDescriptor[];
  /** Descriptive metadata on the manifest. */
  annotations?: Record<string, string>;
}

/** One blob as a registry serves it: its bytes in order, failing instead of
 *  ending when they are not what the digest names. A stream nobody reads to the
 *  end is cancelled by its holder. */
export interface OciBlob {
  stream: ReadableStream<Uint8Array>;
  /** The `Content-Length` the registry stated, where it stated one. */
  size?: number;
}

export interface OciClientOptions {
  /** Where the registry is asked; the registry itself when absent. */
  endpoint?: OciEndpoint;
  /** Sends one request, a redirect's hop being one of its own; `fetch` under the process's
   *  `TELO_EGRESS` when absent. */
  request?: OciRequest;
  /** The process's Docker configuration when absent. */
  credentials?: RegistryCredentials;
}

/**
 * An OCI distribution (registry v2) client for one repository at one endpoint:
 * read and push manifests and blobs, list tags, with the `WWW-Authenticate`
 * handshake answered from the credentials of the endpoint's own host.
 * Authorizations are kept per scope for the instance's lifetime.
 */
export class OciClient {
  private readonly endpoint: OciEndpoint;
  private readonly request: OciRequest;
  private readonly credentials: RegistryCredentials;
  private readonly authorizationByScope = new Map<string, string>();

  constructor(
    private readonly registry: string,
    private readonly repository: string,
    options: OciClientOptions = {},
  ) {
    this.endpoint = options.endpoint ?? directEndpoint(registry);
    this.request = options.request ?? fetchRequest(egressFetch(() => process.env));
    this.credentials = options.credentials ?? dockerCredentials(() => process.env);
  }

  /** The registry as failure text names it, with the endpoint when it is not itself. */
  private get where(): string {
    const { origin, prefix } = this.endpoint;
    if (origin === directEndpoint(this.registry).origin && !prefix) return this.registry;
    return `${this.registry} through ${prefix ? `${origin}/${prefix}` : origin}`;
  }

  private url(path: string): string {
    return endpointUrl(this.endpoint, this.repository, path);
  }

  private pullScope(): string {
    return `repository:${endpointRepository(this.endpoint, this.repository)}:pull`;
  }

  private pushScope(): string {
    return `repository:${endpointRepository(this.endpoint, this.repository)}:pull,push`;
  }

  /** One request, its redirects followed here so each hop is held to the scheme rule:
   *  HTTPS, or plain HTTP only on a loopback host or from a mirror named over plain HTTP.
   *  A hop carries no authorization, as it leaves the host it was obtained for. */
  private async send(url: string, init: RequestInit, purpose: "registry" | "token"): Promise<Response> {
    let current = url;
    let next: RequestInit = { ...init, redirect: "manual" };
    for (let hops = 0; ; hops++) {
      const res = await this.request(current, next, purpose);
      const location = res.headers.get("location");
      if (location === null || ![301, 302, 303, 307, 308].includes(res.status)) return res;
      await res.body?.cancel();
      const target = new URL(location, current).href;
      if (!endpointPermitsRedirect(this.endpoint, this.registry, target)) {
        throw new Error(
          `OCI request to ${current} was redirected to ${target}, which is not HTTPS. A registry hop may use plain HTTP only on a loopback host, so it is not followed.`,
        );
      }
      if (hops === MAX_REDIRECTS) {
        throw new OciUnreachableError(url, new Error(`more than ${MAX_REDIRECTS} redirects, the last to ${target}`));
      }
      const headers = new Headers(next.headers);
      headers.delete("authorization");
      const method = (next.method ?? "GET").toUpperCase();
      const asGet = (res.status === 303 && method !== "HEAD") || ((res.status === 301 || res.status === 302) && method === "POST");
      next = asGet ? { headers, redirect: "manual" } : { ...next, headers };
      current = target;
    }
  }

  /** Send a request, answering a 401's challenge and retrying once. A token
   *  service that is busy or failing (429, 5xx) is the reply, so the failure
   *  reads as temporary rather than as the registry's 401. */
  private async authedFetch(url: string, init: RequestInit, scope: string): Promise<Response> {
    const authorized = (authorization?: string): RequestInit => {
      const headers = new Headers(init.headers);
      if (authorization) headers.set("authorization", authorization);
      return { ...init, headers };
    };

    const res = await this.send(url, authorized(this.authorizationByScope.get(scope)), "registry");
    if (res.status !== 401) return res;

    const challenge = res.headers.get("www-authenticate");
    if (!challenge) return res;
    const authorization = await this.authorize(challenge, scope);
    if (!authorization) return res;
    if (typeof authorization !== "string") {
      await res.body?.cancel();
      return authorization;
    }
    this.authorizationByScope.set(scope, authorization);
    // Drain the 401 body so the connection can be reused.
    await res.text().catch(() => {});
    return this.send(url, authorized(authorization), "registry");
  }

  /** The `Authorization` answering a challenge: the host's own credentials for a
   *  basic one, a token for a bearer one; `null` when neither can be had, and the
   *  token service's reply when it could not say. */
  private async authorize(header: string, scope: string): Promise<string | Response | null> {
    const challenge = parseRegistryChallenge(header);
    if (challenge.scheme === "basic") return this.basicAuthorization();
    const token = await this.fetchToken(challenge.params, scope);
    return typeof token === "string" ? `Bearer ${token}` : token;
  }

  private async basicAuthorization(): Promise<string | null> {
    const cred = await this.credentials(endpointAuthority(this.endpoint));
    return cred && `Basic ${Buffer.from(`${cred.username}:${cred.password}`).toString("base64")}`;
  }

  /** Exchange a bearer challenge for a token, authenticating to the token
   *  service with the endpoint host's credentials when available (else anonymous). */
  private async fetchToken(params: Record<string, string>, scope: string): Promise<string | Response | null> {
    if (!params.realm) return null;
    const tokenUrl = new URL(params.realm);
    if (params.service) tokenUrl.searchParams.set("service", params.service);
    tokenUrl.searchParams.set("scope", params.scope || scope);

    const headers = new Headers();
    const basic = await this.basicAuthorization();
    if (basic) headers.set("authorization", basic);
    const res = await this.send(tokenUrl.href, { headers }, "token");
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel();
      const service = `${tokenUrl.origin}${tokenUrl.pathname}`;
      return new Response(null, { status: res.status, statusText: `${res.statusText} from the token service at ${service}` });
    }
    if (!res.ok) return null;
    const body = (await res.json()) as { token?: string; access_token?: string };
    return body.token ?? body.access_token ?? null;
  }

  async pullManifest(reference: string): Promise<OciManifest> {
    return (await this.pullManifestDigested(reference)).manifest;
  }

  /** The OCI manifest `reference` resolves to, with its content digest — the
   *  SHA-256 of the exact bytes served, which is what a digest reference to it
   *  names. Pulled in one request, so the digest is of the manifest returned
   *  even while a tag is being moved. A digest reference answered with another
   *  manifest is refused ({@link OciDigestMismatchError}). */
  async pullManifestDigested(reference: string): Promise<{ manifest: OciManifest; digest: string }> {
    const { bytes, digest } = await this.pullManifestBytes(reference);
    return { manifest: JSON.parse(new TextDecoder().decode(bytes)) as OciManifest, digest };
  }

  /** The manifest `reference` resolves to exactly as served — an image's manifest or its
   *  index — with its media type and content digest, held to a digest reference as
   *  {@link pullManifestDigested} is. What copies a manifest elsewhere reads, since parsing
   *  and writing it again would change its digest. */
  async pullManifestBytes(reference: string): Promise<{ bytes: Uint8Array; digest: string; mediaType: string | null }> {
    const res = await this.authedFetch(
      this.url(`manifests/${reference}`),
      { headers: { accept: MANIFEST_ACCEPT } },
      this.pullScope(),
    );
    if (!res.ok) {
      await res.body?.cancel();
      throw registryReplyError(
        `OCI pull manifest ${this.repository}:${reference} on ${this.where} failed: ${res.status} ${res.statusText}`,
        { status: res.status, read: "manifest" },
      );
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const digest = blobDigest(bytes);
    if (reference.startsWith("sha256:") && digest !== reference) {
      throw new OciDigestMismatchError("manifest", reference, digest, this.where);
    }
    const mediaType = res.headers.get("content-type")?.split(";")[0]?.trim() || null;
    return { bytes, digest, mediaType };
  }

  /** One blob, streamed and held to its digest as it arrives. */
  async openBlob(digest: string): Promise<OciBlob> {
    const res = await this.authedFetch(this.url(`blobs/${digest}`), {}, this.pullScope());
    if (!res.ok) {
      await res.body?.cancel();
      throw registryReplyError(
        `OCI pull blob ${digest} from ${this.repository} on ${this.where} failed: ${res.status} ${res.statusText}`,
        { status: res.status, read: "blob" },
      );
    }
    const length = res.headers.get("content-length");
    return {
      stream: verifiedBlobStream(
        res.body as ReadableStream<Uint8Array> | null,
        digest,
        (received) => new OciDigestMismatchError("blob", digest, received, this.where),
      ),
      ...(length !== null && /^\d+$/.test(length) && !res.headers.has("content-encoding")
        ? { size: Number(length) }
        : {}),
    };
  }

  /** One blob whole, verified against its digest. */
  async pullBlob(digest: string): Promise<Buffer> {
    const { stream } = await this.openBlob(digest);
    const chunks: Uint8Array[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks);
      chunks.push(value);
    }
  }

  /** Content-identity digest of the manifest a reference resolves to, via a
   *  HEAD request — no blob download. Falls back to hashing the manifest body
   *  when the registry omits `Docker-Content-Digest`. `null` when the
   *  reference does not exist. */
  async headManifest(reference: string): Promise<string | null> {
    const url = this.url(`manifests/${reference}`);
    const accept = { accept: MANIFEST_ACCEPT };
    const head = await this.authedFetch(url, { method: "HEAD", headers: accept }, this.pullScope());
    await head.text().catch(() => {});
    if (head.status === 404) return null;
    if (!head.ok) {
      throw registryReplyError(
        `OCI head manifest ${this.repository}:${reference} on ${this.where} failed: ${head.status} ${head.statusText}`,
        { status: head.status, read: "manifest" },
      );
    }
    const digest = head.headers.get("docker-content-digest");
    if (digest) return digest;

    const res = await this.authedFetch(url, { headers: accept }, this.pullScope());
    if (res.status === 404) return null;
    if (!res.ok) {
      throw registryReplyError(
        `OCI pull manifest ${this.repository}:${reference} on ${this.where} failed: ${res.status} ${res.statusText}`,
        { status: res.status, read: "manifest" },
      );
    }
    return blobDigest(new Uint8Array(await res.arrayBuffer()));
  }

  /** All tags, following the distribution spec's pagination (`Link: …;
   *  rel="next"` with `last=` cursors) so a many-versioned repo enumerates
   *  fully — registries cap a single page (Docker Hub at 100). Empty when the
   *  repository does not exist. */
  async listTags(): Promise<string[]> {
    return (await this.findTags()) ?? [];
  }

  /** {@link listTags}, with `null` when the repository does not exist. */
  async findTags(): Promise<string[] | null> {
    let tags: string[] | null = null;
    let url: string | null = this.url("tags/list?n=1000");
    const seen = new Set<string>();
    while (url && !seen.has(url)) {
      seen.add(url);
      const res: Response = await this.authedFetch(url, {}, this.pullScope());
      if (!res.ok) await res.body?.cancel();
      if (res.status === 404) return tags;
      if (!res.ok) {
        throw registryReplyError(
          `OCI list tags for ${this.repository} on ${this.where} failed: ${res.status} ${res.statusText}`,
          { status: res.status, read: "tags" },
        );
      }
      const body = (await res.json()) as { tags?: string[] | null };
      tags ??= [];
      if (Array.isArray(body.tags)) tags.push(...body.tags);
      url = endpointNextPage(this.endpoint, res.headers.get("link"));
    }
    return tags;
  }

  /** Upload `bytes` as a blob (skipped when already present), returning its
   *  `sha256:<hex>` digest. Two-step upload: obtain a session, then PUT with
   *  the digest. */
  async pushBlob(bytes: Uint8Array): Promise<string> {
    const digest = blobDigest(bytes);

    const head = await this.authedFetch(
      this.url(`blobs/${digest}`),
      { method: "HEAD" },
      this.pushScope(),
    );
    if (head.ok) return digest; // already present
    await head.text().catch(() => {});

    const start = await this.authedFetch(
      this.url("blobs/uploads/"),
      { method: "POST" },
      this.pushScope(),
    );
    if (start.status !== 202) {
      throw new Error(
        `OCI blob upload start for ${this.repository} on ${this.where} failed: ${start.status} ${start.statusText}`,
      );
    }
    const location = start.headers.get("location");
    await start.text().catch(() => {});
    if (!location) {
      throw new Error(`OCI blob upload for ${this.repository} returned no Location header`);
    }
    const uploadUrl = new URL(location, this.endpoint.origin);
    uploadUrl.searchParams.set("digest", digest);

    const put = await this.authedFetch(
      uploadUrl.href,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: bytes as Uint8Array<ArrayBuffer>,
      },
      this.pushScope(),
    );
    if (put.status !== 201) {
      const detail = await put.text().catch(() => "");
      throw new Error(
        `OCI blob PUT for ${this.repository} on ${this.where} failed: ${put.status} ${put.statusText} ${detail}`,
      );
    }
    return digest;
  }

  /** Pushes the manifest and answers its digest — of the bytes sent, which is
   *  what a registry addresses it by. */
  async pushManifest(reference: string, manifest: OciManifest): Promise<string> {
    const body = Buffer.from(JSON.stringify(manifest), "utf-8");
    const res = await this.authedFetch(
      this.url(`manifests/${reference}`),
      { method: "PUT", headers: { "content-type": OCI_MANIFEST_MEDIA_TYPE }, body },
      this.pushScope(),
    );
    if (res.status !== 201) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `OCI push manifest ${this.repository}:${reference} on ${this.where} failed: ${res.status} ${res.statusText} ${detail}`,
      );
    }
    return blobDigest(body);
  }

  /** Push the standard empty config blob and return its descriptor. */
  async pushEmptyConfig(): Promise<OciDescriptor> {
    await this.pushBlob(EMPTY_CONFIG);
    return {
      mediaType: OCI_EMPTY_CONFIG_MEDIA_TYPE,
      digest: EMPTY_CONFIG_DIGEST,
      size: EMPTY_CONFIG.length,
      data: EMPTY_CONFIG.toString("base64"),
    };
  }
}
