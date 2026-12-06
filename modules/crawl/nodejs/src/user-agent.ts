/**
 * The robots.txt product token of a User-Agent: its first product name, which RFC
 * 9309 §2.2.1 restricts to letters, `-` and `_`. Undefined when the first product
 * name is not such a token.
 */
export function productToken(userAgent: string): string | undefined {
  return /^([A-Za-z_-]+)(?:\/|\s|$)/.exec(userAgent)?.[1];
}
