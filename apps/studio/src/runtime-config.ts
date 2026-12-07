/**
 * The web build's runtime configuration, `/config.json`, which the image's
 * nginx renders at start so one image serves every environment:
 * `{ "controlPlaneUrl": <address or null>, "accountsUrl": <origin or null> }`.
 * Where the file is absent or not JSON (`vite dev` answers every path with the
 * page) it is null, and so it always is on the desktop, which reads none.
 */
export type RuntimeConfig = Record<string, unknown>;

export async function readRuntimeConfig(fetchImpl: typeof fetch): Promise<RuntimeConfig | null> {
  let response: Response;
  try {
    response = await fetchImpl("/config.json", {
      credentials: "same-origin",
      cache: "no-cache",
      headers: { accept: "application/json" },
    });
  } catch (err) {
    console.warn("Studio's /config.json could not be read", err);
    return null;
  }
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return null;
  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    console.warn("Studio's /config.json is not JSON", err);
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    console.warn("Studio's /config.json is not an object");
    return null;
  }
  return body as RuntimeConfig;
}

let pageConfig: Promise<RuntimeConfig | null> | null = null;

/** `/config.json`, read once per page load; null on the desktop. */
export function runtimeConfigForThisPage(desktop: boolean): Promise<RuntimeConfig | null> {
  if (desktop) return Promise.resolve(null);
  pageConfig ??= readRuntimeConfig(globalThis.fetch.bind(globalThis));
  return pageConfig;
}
