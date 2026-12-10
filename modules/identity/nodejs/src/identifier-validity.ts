// Twin of the `pattern` and `maxLength` the manifest states for an identifier:
// at least one character that is not white space, no control (Cc) or format (Cf)
// character, at most 256 characters. The verifier judges it itself because
// `Auth.PasswordVerifier`'s input contract only says `string`.
const VALID = /^[^\p{Cc}\p{Cf}]*[^\p{Cc}\p{Cf}\p{Z}][^\p{Cc}\p{Cf}]*$/u;
const MAX_CHARACTERS = 256;

export function isValidIdentifier(text: string): boolean {
  return VALID.test(text) && [...text].length <= MAX_CHARACTERS;
}
