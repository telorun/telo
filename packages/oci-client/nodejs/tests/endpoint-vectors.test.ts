import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { directEndpoint, endpointPermitsRedirect } from "../src/oci-endpoint.js";

interface Vectors {
  schemes: { registry: string; origin: string }[];
  redirects: { id: string; registry: string; mirror?: string; location: string; followed: boolean }[];
}

const vectors: Vectors = JSON.parse(readFileSync(new URL("../../vectors.json", import.meta.url), "utf8"));

describe("endpoint vectors", () => {
  it.each(vectors.schemes)("asks $registry at $origin", ({ registry, origin }) => {
    expect(directEndpoint(registry).origin).toBe(origin);
  });

  it.each(vectors.redirects)("$id", ({ registry, mirror, location, followed }) => {
    const endpoint = mirror ? { origin: mirror, namespace: registry } : directEndpoint(registry);
    expect(endpointPermitsRedirect(endpoint, registry, location)).toBe(followed);
  });
});
