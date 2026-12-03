import { registryReplyOf, type OciEndpoint, type OciManifest } from "@telorun/oci-client";

import { OciClient } from "./oci-client.js";
import type { OciMirrors } from "./oci-mirrors.js";

/** One place a pull is asked. */
export interface PullPlace<C = OciClient> {
  client: C;
  /** How failure text names it. */
  address: string;
  mirror: boolean;
}

/** What a pull answered, and the mirror that answered it. */
export interface Pulled<T> {
  value: T;
  mirror?: string;
}

/** A pull that went through mirrors and failed: what was asked, in order, and the
 *  failure of the last one asked. */
export class MirroredPullError extends Error {
  readonly code?: string;

  constructor(
    cause: unknown,
    readonly askedOf: readonly string[],
    /** The mirror that failed; absent when the registry itself did. */
    readonly mirror?: string,
  ) {
    const message = cause instanceof Error ? cause.message : String(cause);
    super(askedOf.length > 1 ? `${message} (asked of ${askedOf.join(", then ")})` : message, { cause });
    this.name = "MirroredPullError";
    const code = (cause as { code?: unknown } | undefined)?.code;
    if (typeof code === "string") this.code = code;
  }
}

/** A reply saying the place holds none of what was asked — the only one after
 *  which the next place is. */
function isAbsentReply(error: unknown): boolean {
  const status = registryReplyOf(error)?.status;
  return status === 404 || status === 410;
}

/** Ask each place in order until one answers with anything but an absence. A
 *  registry asked with no mirrors fails with its own error unchanged. */
export async function pullInOrder<T, C>(
  places: readonly PullPlace<C>[],
  attempt: (client: C) => Promise<T>,
  isAbsent: (value: T) => boolean = () => false,
): Promise<Pulled<T>> {
  const askedOf: string[] = [];
  for (const [index, place] of places.entries()) {
    const last = index === places.length - 1;
    askedOf.push(place.address);
    try {
      const value = await attempt(place.client);
      if (last || !isAbsent(value)) return { value, ...(place.mirror ? { mirror: place.address } : {}) };
    } catch (error) {
      if (!last && isAbsentReply(error)) continue;
      if (!places.some(({ mirror }) => mirror)) throw error;
      throw new MirroredPullError(error, askedOf, place.mirror ? place.address : undefined);
    }
  }
  throw new Error("a pull was given no place to ask");
}

function addressOf({ origin, prefix }: OciEndpoint): string {
  return prefix ? `${origin}/${prefix}` : origin;
}

/** Reads one repository from the places `TELO_OCI_MIRRORS` gives its registry. */
export class OciPullClient {
  private readonly places: readonly PullPlace[];

  constructor(registry: string, repository: string, mirrors: OciMirrors) {
    this.places = mirrors.endpointsOf(registry).map((endpoint) => ({
      client: new OciClient(registry, repository, endpoint),
      address: addressOf(endpoint),
      mirror: endpoint.namespace !== undefined,
    }));
  }

  pullManifestDigested(reference: string): Promise<Pulled<{ manifest: OciManifest; digest: string }>> {
    return pullInOrder(this.places, (client) => client.pullManifestDigested(reference));
  }

  pullBlob(digest: string): Promise<Pulled<Buffer>> {
    return pullInOrder(this.places, (client) => client.pullBlob(digest));
  }

  /** `null` when no place has the reference. */
  async headManifest(reference: string): Promise<string | null> {
    const isAbsent = (digest: string | null) => digest === null;
    return (await pullInOrder(this.places, (client) => client.headManifest(reference), isAbsent)).value;
  }

  /** The tags of the first place that has the repository; empty when none has. */
  async listTags(): Promise<string[]> {
    const isAbsent = (tags: string[] | null) => tags === null;
    return (await pullInOrder(this.places, (client) => client.findTags(), isAbsent)).value ?? [];
  }
}
