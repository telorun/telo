import { RuntimeError } from "./types.js";

/**
 * A connection admitted on a held socket and handed over (`Listener.Accept`,
 * `kernel/specs/controller-protocol.md` §9.4): two one-way byte channels, never
 * an OS handle.
 */
export interface HandedConnection {
  /** The connection's remote end, in {@link PEER_PATTERN}'s grammar. */
  readonly peer: string;
  /** What the peer sends, beginning with the bytes already read while admitting
   *  the connection. Its end is the peer's end of the connection. */
  readonly inbound: AsyncIterable<Uint8Array>;
  /** Sends bytes to the peer; resolves once they are taken. */
  write(chunk: Uint8Array): Promise<void>;
  /** Ends the connection once what was written is delivered — or, with an
   *  `error`, resets it at once. */
  close(error?: { code: string; message: string }): Promise<void>;
}

/** Who holds a socket a server claims: the process embedding the kernel, or a
 *  kernel that bound it for a port supplied `0`. */
export type ListenerSupplier = "host" | "kernel";

/** A held socket a server claimed (`Listener.Claim`). */
export interface ClaimedListener {
  /** The address the held socket is bound to. */
  readonly address: string;
  /** Who holds the socket. */
  readonly suppliedBy: ListenerSupplier;
  /** The claim's inverse (`Listener.Release`): no connection is handed over
   *  after it resolves, and connections already handed over are untouched.
   *  Idempotent. */
  release(): Promise<void>;
}

/** One datagram received on a held `udp` socket and handed over (§9.4's
 *  datagram form): its bytes, never an OS handle. */
export interface HandedDatagram {
  /** The sender, in {@link PEER_PATTERN}'s grammar. */
  readonly peer: string;
  /** The datagram, whole. */
  readonly data: Uint8Array;
}

/** A held `udp` socket a server claimed (`Listener.Claim`, datagram form). */
export interface ClaimedDatagramListener extends ClaimedListener {
  /** Sends one datagram from the held socket to `peer` ({@link PEER_PATTERN});
   *  resolves once the datagram is taken. Rejects only for what is refused
   *  before it reaches the socket: after the release, a `peer` outside the
   *  grammar, or more than {@link MAX_DATAGRAM_BYTES}. The socket's own refusal
   *  is dropped and logged by the kernel (`telo.listener.send_refused`). */
  send(data: Uint8Array, peer: string): Promise<void>;
}

/** The largest datagram a `datagram` channel carries and a claim sends: a UDP
 *  payload's 16-bit length. */
export const MAX_DATAGRAM_BYTES = 65535;

const HEX = "[0-9A-Fa-f]{1,4}";
const OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";
const IPV4 = `${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}`;
const LS32 = `(?:${HEX}:${HEX}|${IPV4})`;
const groups = (n: number) => (n === 1 ? `${HEX}:` : `(?:${HEX}:){${n}}`);
const head = (n: number) => `(?:${n === 0 ? HEX : `(?:${HEX}:){0,${n}}${HEX}`})?`;
// RFC 3986's IPv6address, one alternative per position of `::`.
const IPV6 = `(?:${[
  `${groups(6)}${LS32}`,
  `::${groups(5)}${LS32}`,
  `${head(0)}::${groups(4)}${LS32}`,
  `${head(1)}::${groups(3)}${LS32}`,
  `${head(2)}::${groups(2)}${LS32}`,
  `${head(3)}::${groups(1)}${LS32}`,
  `${head(4)}::${LS32}`,
  `${head(5)}::${HEX}`,
  `${head(6)}::`,
].join("|")})`;
const PORT = "(?:[1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5])";

/** The grammar of a `peer` (`Listener.Accept`, a `datagram` chunk): a numeric
 *  IPv4 address, or a numeric IPv6 address in brackets with an optional
 *  `%zone`, then `:` and a port 1–65535. Never a name, so nothing resolves one.
 *  The `pattern` both message schemas carry. */
export const PEER_PATTERN = `^(?:${IPV4}|\\[${IPV6}(?:%[0-9A-Za-z.-]+)?\\]):${PORT}$`;

const PEER = new RegExp(PEER_PATTERN, "u");

/** The address (an IPv6 one unbracketed, its zone kept) and port a `peer`
 *  names; a text outside {@link PEER_PATTERN} is a `TypeError`. */
export function readPeer(peer: string): { address: string; port: number } {
  if (!PEER.test(peer)) {
    throw new TypeError(
      `a peer is a numeric \`<IPv4 address>:<port>\` or \`[<IPv6 address>]:<port>\`, never a name, not ${JSON.stringify(peer)}`,
    );
  }
  const at = peer.lastIndexOf(":");
  const host = peer.slice(0, at);
  return { address: host.startsWith("[") ? host.slice(1, -1) : host, port: Number(peer.slice(at + 1)) };
}

/** The form of a `Listener.Claim` answer's `ok` member. */
export type ListenerClaimAnswer =
  | { listener: null }
  | { listener: string; address: string; suppliedBy: ListenerSupplier; inbound?: string; outbound?: string };

/** Which form a `Listener.Claim` answer takes — `none`, `stream` or `datagram`
 *  — held to the claim's `transport` (absent, `tcp`): a datagram-form answer to
 *  a `tcp` claim, or a stream-form one to a `udp` claim, is
 *  `ERR_CONTROLLER_PROTOCOL_VIOLATION`. */
export function listenerClaimAnswerForm(
  transport: "tcp" | "udp" | undefined,
  answer: ListenerClaimAnswer,
): "none" | "stream" | "datagram" {
  if (answer.listener === null) return "none";
  const form = answer.inbound !== undefined || answer.outbound !== undefined ? "datagram" : "stream";
  const claimed = transport ?? "tcp";
  if ((form === "datagram") !== (claimed === "udp")) {
    throw new RuntimeError(
      "ERR_CONTROLLER_PROTOCOL_VIOLATION",
      `a ${claimed} Listener.Claim was answered in the ${form} form; a ${claimed} claim is answered in the ` +
        `${claimed === "udp" ? "datagram" : "stream"} form`,
    );
  }
  return form;
}
