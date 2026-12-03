// How the release scripts read and write a registry: one `@telorun/oci-client` per
// repository, named the way an image is (`docker.io/telorun/node`, `ghcr.io/telorun/releases/telo`).
// Docker Hub's API answers at `registry-1.docker.io`, and `docker login` keeps its
// credential under `https://index.docker.io/v1/`, so both are spelled here once.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./version-line.mjs";

const { OciClient, dockerCredentials } = await import(
  pathToFileURL(join(ROOT, "packages", "oci-client", "nodejs", "dist", "index.js")).href
);

const DOCKER_HUB = "docker.io";
const DOCKER_HUB_API = "registry-1.docker.io";
const DOCKER_HUB_LOGIN = "https://index.docker.io/v1/";

/** `<registry>/<repository>[:<tag>][@<digest>]` → its parts. A name with no registry is refused. */
export function parseReference(reference) {
  const match = /^([a-z0-9.-]+(?::\d+)?)\/([a-z0-9._/-]+?)(?::([A-Za-z0-9_][A-Za-z0-9_.-]{0,127}))?(?:@(sha256:[0-9a-f]{64}))?$/.exec(
    reference,
  );
  if (!match) throw new Error(`${reference} is no image reference with a registry (<registry>/<repository>[:<tag>][@<digest>]).`);
  const [, registry, repository, tag, digest] = match;
  if (tag === undefined && digest === undefined) throw new Error(`${reference} names neither a tag nor a digest.`);
  return { registry, repository, ...(tag === undefined ? {} : { tag }), ...(digest === undefined ? {} : { digest }) };
}

/** A client of `registry`/`repository`; `endpoints` replaces where a registry is asked (tests). */
export function registryClient(registry, repository, { endpoints = {}, credentials, request } = {}) {
  const ambient = credentials ?? dockerCredentials(() => process.env);
  const endpoint = endpoints[registry] ?? (registry === DOCKER_HUB ? { origin: `https://${DOCKER_HUB_API}` } : undefined);
  return new OciClient(registry, repository, {
    ...(endpoint ? { endpoint } : {}),
    ...(request ? { request } : {}),
    credentials: async (host) => ambient(host === DOCKER_HUB_API ? DOCKER_HUB_LOGIN : host),
  });
}
