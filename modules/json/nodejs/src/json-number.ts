/** A JSON number literal read exactly as an int64. */

const LITERAL = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const INT64_DIGITS = 19;

/** The literal's value when it is a whole number an int64 holds, else undefined. */
export function int64Of(literal: string): bigint | undefined {
  const [, sign, whole, fraction = "", exponent = "0"] = LITERAL.exec(literal)!;
  const digits = (whole! + fraction).replace(/^0+/, "");
  if (digits === "") return 0n;
  // Scanned, since a pattern anchored at the end retries every run of zeros inside.
  let end = digits.length;
  while (digits[end - 1] === "0") end--;
  const significant = digits.slice(0, end);
  // How many zeros follow the significant digits once the point is where the exponent puts it.
  const zeros = Number(exponent) - fraction.length + (digits.length - significant.length);
  if (zeros < 0 || significant.length + zeros > INT64_DIGITS) return undefined;
  const value = BigInt(sign + significant) * 10n ** BigInt(zeros);
  return value >= INT64_MIN && value <= INT64_MAX ? value : undefined;
}

/** An int64 as a controller answers a declared integer: a number while it is exact as one. */
export function integerValue(value: bigint): number | bigint {
  return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
}
