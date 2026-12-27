import { literalAddress } from "./address.js";

/** A connection refused because of the address it would have reached. */
export class EgressDeniedError extends Error {
  constructor(
    /** The host as the caller named it. */
    readonly host: string,
    /** The address that is not admitted: one `host` resolves to, or the one it is written as. */
    readonly address: string,
  ) {
    super(
      literalAddress(host) === undefined
        ? `Connection to '${host}' refused: it resolves to ${address}, which the egress policy does not admit.`
        : `Connection to ${address} refused: the egress policy does not admit this address.`,
    );
    this.name = "EgressDeniedError";
  }
}

/** The refusal in an error's cause chain, where `fetch` puts it. Recognised by its name, so one
 *  raised by another copy of this package is found too. */
export function egressDenialOf(err: unknown): EgressDeniedError | undefined {
  const seen = new Set<unknown>();
  for (let at = err; at instanceof Error && !seen.has(at); at = at.cause) {
    if (at.name === "EgressDeniedError") return at as EgressDeniedError;
    seen.add(at);
  }
  return undefined;
}
