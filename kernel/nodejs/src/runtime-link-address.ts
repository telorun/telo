/** Set by a parent in its child's environment: where the child connects its runtime link (`kernel/specs/runtime-seam.md` §2). */
export const CHILD_LINK_ADDRESS_ENV = "TELO_CHILD_LINK_ADDRESS";
/** The 32 random bytes, as 64 lowercase hex, a child presents first on its link. */
export const CHILD_LINK_TOKEN_ENV = "TELO_CHILD_LINK_TOKEN";
/** The token's length in bytes. */
export const LINK_TOKEN_BYTES = 32;

/**
 * The `node:net` path a link address names, by its scheme alone: `npipe:` a
 * Windows named pipe, `unix-abstract:` a Linux abstract socket (a leading NUL),
 * `unix:` a socket file. Anything else is refused naming the variable.
 */
export function linkAddressPath(address: string | undefined): string {
  const scheme = address === undefined ? undefined : /^([a-z-]+):(.+)$/.exec(address);
  if (scheme) {
    const [, name, rest] = scheme;
    if (name === "npipe") return rest!;
    if (name === "unix-abstract") return `\0${rest}`;
    if (name === "unix") return rest!;
  }
  throw new Error(
    `${CHILD_LINK_ADDRESS_ENV} must be an npipe:, unix-abstract: or unix: address, not ${JSON.stringify(address)}.`,
  );
}

/** The bytes a child presents for its `TELO_CHILD_LINK_TOKEN`; anything but 64 lowercase hex is refused naming the variable. */
export function linkTokenBytes(token: string | undefined): Uint8Array {
  if (token === undefined || !/^[0-9a-f]{64}$/.test(token)) {
    throw new Error(`${CHILD_LINK_TOKEN_ENV} must be 64 lowercase hexadecimal characters.`);
  }
  return new Uint8Array(Buffer.from(token, "hex"));
}
