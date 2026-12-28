import { type ResourceInstance, RuntimeError } from "@telorun/sdk";
import { OutlinesError, readOutlines } from "./geographic-outlines.js";

interface GeographicShapesResource {
  metadata: { name: string };
  data: string;
  key: string;
}

/** What `provide()` answers of a `GeographicShapes`: the file to serve once, and the property that names an outline in it. */
export interface PublishedShapes {
  /** The SHA-256 of `bytes` in hexadecimal, the same for the same outlines wherever they are declared. */
  digest: string;
  mediaType: "application/geo+json";
  bytes: Uint8Array;
  key: string;
}

class GeographicShapes implements ResourceInstance {
  constructor(private readonly published: PublishedShapes) {}

  async provide(): Promise<PublishedShapes> {
    return this.published;
  }
}

export async function create(resource: GeographicShapesResource): Promise<ResourceInstance> {
  const { data, key, metadata } = resource;
  try {
    readOutlines(data, key);
  } catch (error) {
    if (!(error instanceof OutlinesError)) throw error;
    throw new RuntimeError("ERR_VISUALIZATION_SHAPES_INVALID", `'${metadata.name}': ${error.message}.`);
  }
  const bytes = new TextEncoder().encode(data);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return new GeographicShapes({ digest, mediaType: "application/geo+json", bytes, key });
}
