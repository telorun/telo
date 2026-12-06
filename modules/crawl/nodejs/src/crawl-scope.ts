import { RE2JS } from "re2js";
import { writeUrlText, type UrlValue } from "@telorun/sdk";

/** A `scope.hosts` entry: a host, optionally a port, or every subdomain of one. */
interface HostRule {
  readonly host: string;
  readonly port?: string;
  readonly subdomains: boolean;
}

const DEFAULT_PORTS: Readonly<Record<string, string>> = { http: "80", https: "443" };

/** Which URLs a crawl may fetch. */
export class CrawlScope {
  private constructor(
    private readonly hosts: readonly HostRule[],
    private readonly include: readonly RE2JS[] | undefined,
    private readonly exclude: readonly RE2JS[],
  ) {}

  /** The scope `scope:` declares; with no `hosts`, the seeds' hosts. */
  static of(
    scope: { hosts?: readonly string[]; include?: readonly string[]; exclude?: readonly string[] } | undefined,
    seeds: readonly UrlValue[],
  ): CrawlScope {
    const hosts = scope?.hosts?.length
      ? scope.hosts.map(parseHostRule)
      : seeds.map((seed) => ({
          host: (seed.host ?? "").toLowerCase(),
          ...(seed.port === undefined ? {} : { port: String(seed.port) }),
          subdomains: false,
        }));
    return new CrawlScope(
      hosts,
      scope?.include ? scope.include.map((pattern) => RE2JS.compile(pattern)) : undefined,
      (scope?.exclude ?? []).map((pattern) => RE2JS.compile(pattern)),
    );
  }

  /** Whether the crawl may fetch `url`; a refusal names why. */
  refusal(url: UrlValue): string | undefined {
    if (url.scheme !== "http" && url.scheme !== "https") return `its scheme is ${url.scheme}`;
    const host = (url.host ?? "").toLowerCase();
    const port = url.port === undefined ? DEFAULT_PORTS[url.scheme] : String(url.port);
    if (!this.hosts.some((rule) => hostMatches(rule, host, port, url.scheme))) return `its host ${host} is out of scope`;
    const text = writeUrlText(url);
    if (this.include && !this.include.some((pattern) => pattern.matcher(text).find())) {
      return "it matches no include pattern";
    }
    if (this.exclude.some((pattern) => pattern.matcher(text).find())) return "it matches an exclude pattern";
    return undefined;
  }
}

function hostMatches(rule: HostRule, host: string, port: string, scheme: string): boolean {
  const named = rule.subdomains ? host.endsWith(`.${rule.host}`) : host === rule.host;
  if (!named) return false;
  if (rule.port === undefined) return true;
  return rule.port === port || (rule.port === DEFAULT_PORTS[scheme] && port === DEFAULT_PORTS[scheme]);
}

/** `acme.example`, `acme.example:8080`, `*.acme.example`, `[::1]:8080`. */
export function parseHostRule(text: string): HostRule {
  let rest = text.trim().toLowerCase();
  const subdomains = rest.startsWith("*.");
  if (subdomains) rest = rest.slice(2);
  let host = rest;
  let port: string | undefined;
  if (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    host = rest.slice(0, end + 1);
    if (rest[end + 1] === ":") port = rest.slice(end + 2);
  } else {
    const colon = rest.lastIndexOf(":");
    if (colon > 0) {
      host = rest.slice(0, colon);
      port = rest.slice(colon + 1);
    }
  }
  return { host, ...(port ? { port } : {}), subdomains };
}

/** `scheme://host[:port]` — what one robots.txt covers. */
export function originOf(url: UrlValue): string {
  return `${url.scheme}://${url.host ?? ""}${url.port === undefined ? "" : `:${url.port}`}`;
}

/** The lower-cased host name, whatever the scheme or port — what one politeness budget covers. */
export function hostOf(url: UrlValue): string {
  return (url.host ?? "").toLowerCase();
}
