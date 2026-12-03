/** A `host[:port]` as a setting writes it, lowercased; `undefined` when it is none.
 *  An IPv6 host is bracketed. */
export function hostAndPort(text: string): string | undefined {
  const m = /^(\[[0-9A-Fa-f:.]+\]|[^:\[\]]+)(?::(\d{1,5}))?$/.exec(text);
  if (!m) return undefined;
  const [, host, port] = m;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return undefined;
  const named = host.startsWith("[")
    ? host.includes(":")
    : host.split(".").every((label) => /^[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?$/.test(label));
  return named ? text.toLowerCase() : undefined;
}
