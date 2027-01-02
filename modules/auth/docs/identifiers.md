# User identifiers

A user identifier is the text a person types to say who they are (a user name, an email address). Every consumer of `Auth.PasswordVerifier` holds identifiers to **one normal form**: lower-cased, with differences of width and composition removed.

## The normal form

`Auth.normalizeIdentifier(text)` computes it in four steps:

1. Unicode NFKC normalization.
2. Lower-casing in full Unicode (the CEL `lower`).
3. NFKC again, because lower-casing can produce characters that are not normalized (`İ` becomes `i` followed by a combining dot).
4. The CEL `trim`: it removes white space and line terminators as ECMAScript defines them (space, tab, line feed, vertical tab, form feed, carriage return, no-break space `U+00A0`, ideographic space `U+3000`, byte order mark `U+FEFF`, the other Unicode space separators, line separator `U+2028` and paragraph separator `U+2029`). `U+0085` is not in that set and stays.

Trimming runs last, so the form is idempotent: a compatibility character that expands to a space at step 1 (a leading `U+00B4` becomes a space and an accent) is trimmed away rather than left behind, and normalizing a normalized identifier changes nothing.

A manifest calls the function as `!cel "Auth.normalizeIdentifier(inputs.email)"`. A module's TypeScript controller imports the same form from the code specifier `@telorun/auth`:

```ts
import { normalizeIdentifier } from "@telorun/auth";
```

Both answer the same on every row of one conformance file, `tests/__fixtures__/identifier-rows.json`, and both are checked for idempotence there.

## Lower-casing, not case folding

The form lower-cases; it does not fold case. `ß` and `ss`, the Greek `ς` and `σ`, and the dotless `ı` and `i` stay different characters, so `straße@acme.example` and `strasse@acme.example` are **different identifiers on purpose**: they can be different addresses, and one fold for both could send a reset link to somebody else. Two spellings that read the same in capital letters are therefore not always one identifier.

## Identifiers equal under it are one identifier

An implementation of `Auth.PasswordVerifier` looks users up, stores them and counts attempts by the normalized identifier. `ALICE`, `Alice` and `ａｌｉｃｅ` (fullwidth) are the same user to the verifier and the same budget to `Protection.PasswordThrottle`. A verifier that kept the raw spelling would let one person own several accounts, and a throttle that did would be bypassed by changing case.

## Valid identifiers

An identifier is valid when it holds at least one character that is not white space, no control (`Cc`) or format (`Cf`) character, and at most 256 characters. Validity is judged on the identifier as typed, before the normal form is taken; the code that creates a user enforces it.
