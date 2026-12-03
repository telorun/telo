/** Bytes that are not what the digest they were asked by names. */
export class OciDigestMismatchError extends Error {
  constructor(
    readonly read: "manifest" | "blob",
    readonly expected: string,
    readonly received: string,
    where: string,
  ) {
    super(
      `OCI ${read} digest mismatch reading from ${where}: requested ${expected}, received ${received}. ` +
        `Different bytes were returned than the digest names.`,
    );
    this.name = "OciDigestMismatchError";
  }
}
