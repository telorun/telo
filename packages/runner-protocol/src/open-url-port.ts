/**
 * The port of the app's own machine a parsed `http:` / `https:` URL names — its
 * explicit port, else 443 or 80 — or `undefined` when the host is not that
 * machine: `localhost`, `*.localhost`, 127.0.0.0/8, `[::1]` and the unspecified
 * addresses `0.0.0.0` and `[::]` are.
 *
 * It answers what a page address reaches, never whether binding an address is
 * private: a socket bound to `0.0.0.0` is not.
 */
export function openUrlPort(url: { protocol: string; hostname: string; port: string }): number | undefined {
  if (!namesOwnMachine(url.hostname)) return undefined;
  if (url.port !== "") return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/** On the host as WHATWG URL parsing normalizes it. */
function namesOwnMachine(hostname: string): boolean {
  const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host === "0.0.0.0" ||
    host === "[::1]" ||
    host === "[::]"
  );
}
