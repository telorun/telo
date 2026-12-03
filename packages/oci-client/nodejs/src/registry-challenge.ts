/** What a registry's `WWW-Authenticate` header asks for. */
export interface RegistryChallenge {
  scheme: "bearer" | "basic";
  params: Record<string, string>;
}

/** Read a `WWW-Authenticate` header, preferring a bearer challenge where a
 *  registry offers both. */
export function parseRegistryChallenge(header: string): RegistryChallenge {
  const bearer = /(?:^|,\s*)Bearer\s/i.exec(header);
  if (!bearer && /(?:^|,\s*)Basic(?:\s|$)/i.test(header)) return { scheme: "basic", params: {} };
  const params: Record<string, string> = {};
  for (const m of header.slice(bearer?.index ?? 0).matchAll(/([a-z]+)="([^"]*)"/gi)) {
    params[m[1].toLowerCase()] = m[2];
  }
  return { scheme: "bearer", params };
}
