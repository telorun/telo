import { BrowserFailure } from "@telorun/playwright";
import { RuntimeError } from "@telorun/sdk";

const HEX = "[0-9A-Fa-f]{1,4}";
const OCTET = "(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])";
const IPV4 = `(${OCTET}\\.){3}${OCTET}`;
/** ASCII only: an international name is written in its `xn--` form, since what one may mix
 *  is beyond a pattern. */
const LABEL = "[A-Za-z0-9_-]";
/** The last label begins with a letter: a name ending in a number is read as an IPv4 address. */
const NAME = `(${LABEL}+\\.)*[A-Za-z_]${LABEL}*\\.?`;
const PORT = "0*(6553[0-5]|655[0-2][0-9]|65[0-4][0-9]{2}|6[0-4][0-9]{3}|[1-5][0-9]{4}|[0-9]{1,4})";

/** What `OriginPattern` in the manifest holds an entry to, held here again for the values
 *  only the running host sees. */
const ORIGIN = new RegExp(`^https?://((\\*\\.)?${NAME}|${IPV4}\\.?|\\[(${ipv6Forms().join("|")})\\])(:${PORT})?$`, "u");

/** Every spelling of an IPv6 address: all eight groups, or `::` for a run of zero ones,
 *  the last two groups optionally as an IPv4 address. */
function ipv6Forms(): string[] {
  const forms = [`(${HEX}:){7}${HEX}`, `(${HEX}:){6}${IPV4}`];
  for (let before = 0; before < 8; before++) {
    const head = before === 0 ? "" : before === 1 ? HEX : `(${HEX}:){${before - 1}}${HEX}`;
    const tails: string[] = [];
    if (before <= 5) tails.push(before === 5 ? IPV4 : `(${HEX}:){0,${5 - before}}${IPV4}`);
    if (before <= 6) tails.push(before === 6 ? HEX : `${HEX}(:${HEX}){0,${6 - before}}`);
    forms.push(`${head}::${tails.length > 0 ? `(${tails.join("|")})?` : ""}`);
  }
  return forms;
}

/** One `allowedOrigins` / `blockedOrigins` entry: `https://shop.example`, or
 *  `https://*.example` for every subdomain at any depth. */
interface OriginPattern {
  scheme: string;
  /** With a leading dot for a subdomain pattern. */
  host: string;
  port: string;
}

const DEFAULT_PORTS: Record<string, string> = { http: "80", https: "443" };
/** A WebSocket is judged as the origin its handshake is sent to. */
const HTTP_SCHEMES: Record<string, string> = { "http:": "http", "https:": "https", "ws:": "http", "wss:": "https" };

/** Which origins the pages of a host may reach. */
export class OriginRules {
  private readonly allowed: OriginPattern[] | undefined;
  private readonly blocked: OriginPattern[];

  constructor(allowed: readonly string[] | undefined, blocked: readonly string[] | undefined) {
    this.allowed = allowed?.map((entry, at) => parsePattern(entry, `allowedOrigins[${at}]`));
    this.blocked = (blocked ?? []).map((entry, at) => parsePattern(entry, `blockedOrigins[${at}]`));
  }

  /** Whether any origin is refused at all. */
  get restrict(): boolean {
    return this.allowed !== undefined || this.blocked.length > 0;
  }

  /** Whether `url` may be loaded. An address that is not http(s) reaches no network and
   *  is not judged here. */
  permits(url: string): boolean {
    const { protocol, hostname, port } = new URL(url);
    const scheme = HTTP_SCHEMES[protocol];
    return scheme === undefined || this.permitsAny([scheme], hostname, port || DEFAULT_PORTS[scheme]!);
  }

  /** Whether a tunnel to `host` may be opened. It does not say whether it carries TLS,
   *  so it is refused when either scheme is blocked there. */
  permitsTunnel(host: string, port: string): boolean {
    return this.permitsAny(["https", "http"], host, port);
  }

  private permitsAny(schemes: readonly string[], hostname: string, port: string): boolean {
    const host = canonicalHost(hostname);
    const matches = (patterns: readonly OriginPattern[]): boolean =>
      patterns.some(
        (pattern) =>
          schemes.includes(pattern.scheme) &&
          pattern.port === port &&
          (pattern.host.startsWith(".") ? host.endsWith(pattern.host) : host === pattern.host),
      );
    return !matches(this.blocked) && (this.allowed === undefined || matches(this.allowed));
  }
}

/** Names the origin of `url`; one with no origin of its own (`file:///x`) by its scheme. */
export function originRefusal(url: string): BrowserFailure {
  const { origin: own, protocol } = new URL(url);
  const origin = own === "null" ? protocol : own;
  return new BrowserFailure({ type: "originRefused", origin }, `${origin} is not allowed.`);
}

export function isHttpUrl(url: string): boolean {
  return /^https?:$/.test(new URL(url).protocol);
}

function parsePattern(text: string, at: string): OriginPattern {
  const subdomains = text.includes("://*.");
  const address = text.replace("://*.", "://");
  if (!ORIGIN.test(text) || !URL.canParse(address)) {
    throw new RuntimeError(
      "ERR_INVALID_VALUE",
      `'${at}' "${text}" is not an origin: write \`http://\` or \`https://\`, a host (\`*.\` before a name covers its subdomains) and optionally a port up to 65535, as in https://*.example.com:8443; write an international name in its \`xn--\` form.`,
    );
  }
  const { protocol, hostname, port } = new URL(address);
  const scheme = protocol.slice(0, -1);
  const host = canonicalHost(hostname);
  return { scheme, host: subdomains ? `.${host}` : host, port: port || DEFAULT_PORTS[scheme]! };
}

/** `shop.example.` names the same host as `shop.example`. */
function canonicalHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "");
}
