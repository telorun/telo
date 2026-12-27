import { writeUrlText, type UrlValue } from "@telorun/sdk";

export const ERR_HTTP_CREDENTIAL_ORIGINS_MISSING = "ERR_HTTP_CREDENTIAL_ORIGINS_MISSING";

export const ERR_HTTP_CREDENTIAL_ORIGIN_WILDCARD = "ERR_HTTP_CREDENTIAL_ORIGIN_WILDCARD";

/** The headers of a client that go to any server: they say what is asked for, never who asks. The
 *  same names stand in the client's rules in `telo.yaml`. */
const UNSCOPED_HEADERS = ["accept", "accept-language", "content-language", "content-type", "user-agent"];

/** Whether a client's own header, by its lower-case name, is sent to the client's origins alone. */
export function isScopedHeader(name: string): boolean {
  return !UNSCOPED_HEADERS.includes(name);
}

/** The origins a client's credential and scoped headers are sent to. */
export class CredentialScope {
  private readonly origins: ReadonlySet<string>;
  /** Whether the client names any origin at all. */
  readonly declared: boolean;

  constructor(baseUrl: unknown, credentialOrigins: readonly UrlValue[] = []) {
    const texts = [
      ...(typeof baseUrl === "string" && baseUrl !== "" ? [baseUrl] : []),
      ...credentialOrigins.map((origin) => writeUrlText(origin)),
    ];
    // A base URL that is no http(s) URL names no origin.
    this.origins = new Set(texts.map(httpOrigin).filter((origin) => origin !== undefined));
    this.declared = this.origins.size > 0;
  }

  covers(url: string): boolean {
    const origin = httpOrigin(url);
    return origin !== undefined && this.origins.has(origin);
  }
}

function httpOrigin(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const { protocol, origin } = new URL(url);
  return protocol === "http:" || protocol === "https:" ? origin : undefined;
}

/** The first entry whose parsed host holds a `*`, which a URL admits and no server answers to. */
export function wildcardOrigin(credentialOrigins: readonly UrlValue[] = []): string | undefined {
  return credentialOrigins.map((origin) => writeUrlText(origin)).find((text) => new URL(text).hostname.includes("*"));
}

/** What a refusal says of a `credentialOrigins` entry naming no one server. */
export function credentialOriginWildcard(client: string | null, entry: string): string {
  return (
    `Http.Client${client ? ` "${client}"` : ""}: 'credentialOrigins' holds '${entry}', a wildcard host, which matches no server: ` +
    "an entry is one exact origin. List each server."
  );
}

/** What a refusal says of a `holder` of secret material whose client names no origin to send it to. */
export function credentialOriginsMissing(client: string | null, holder: string): string {
  return (
    `Http.Client${client ? ` "${client}"` : ""}: ${holder} has no origin to be sent to. ` +
    "Set 'baseUrl', or list the servers under 'credentialOrigins'."
  );
}
