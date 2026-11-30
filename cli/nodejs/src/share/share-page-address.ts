import { openUrlPort } from "@telorun/runner-protocol";

/**
 * The share's own address for a page the application asked to open, or
 * `undefined` when the page opens as asked: it is not on a shared port of this
 * machine, it carries credentials (which would reach the relay), or it is
 * `https:` — a share forwards plain HTTP/1.1, which a TLS port does not answer.
 */
export function sharePageAddress(
  asked: string,
  sharedPorts: ReadonlySet<number>,
  publicUrlTemplate: string,
): string | undefined {
  if (!URL.canParse(asked)) return undefined;
  const url = new URL(asked);
  if (url.protocol !== "http:" || url.username !== "" || url.password !== "") return undefined;
  const port = openUrlPort(url);
  if (port === undefined || !sharedPorts.has(port)) return undefined;
  const base = publicUrlTemplate.replaceAll("{port}", String(port)).replace(/\/+$/, "");
  return `${base}${url.pathname}${url.search}${url.hash}`;
}

/**
 * The page as written when it is an `https:` address without credentials on one
 * of the share's own hosts, which the tunnel serves once connected; else
 * `undefined`.
 */
export function shareOwnAddress(asked: string, shareHosts: ReadonlySet<string>): string | undefined {
  if (!URL.canParse(asked)) return undefined;
  const url = new URL(asked);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
  return shareHosts.has(url.host) ? asked : undefined;
}
