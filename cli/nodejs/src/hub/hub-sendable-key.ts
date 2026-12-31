/** Whether `text` can travel as an API key: visible ASCII, so a header carries it. */
export function isSendableKey(text: string): boolean {
  return /^[\x21-\x7e]+$/.test(text);
}
