const SUFFIX = ".localhost";

/** The loopback addresses `host` resolves to, in order of preference, or `undefined` when a
 *  resolver answers it: `localhost`, or a name ending `.localhost` with a label before it, ASCII
 *  case-insensitive, one trailing dot tolerated (RFC 6761 §6.3). */
export function localhostAddresses(host: string): readonly string[] | undefined {
  const name = host.replace(/\.$/, "").replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const loopback = name === "localhost" || (name.length > SUFFIX.length && name.endsWith(SUFFIX));
  return loopback ? ["127.0.0.1", "::1"] : undefined;
}
