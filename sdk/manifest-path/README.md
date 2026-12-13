# Manifest paths

How Telo spells a place in a manifest as text. Diagnostics carry it as `data.path`, editors address fields with it, and every reader and writer of a place in Telo uses this one grammar. There are two forms:

- a **concrete path** names one place in one document: `routes[0].request.schema.query`;
- a **field path** names a place in a kind's schema, and may use wildcards: `routes[].handler`, `content.{}.encoder`.

The vectors in `vectors/` are normative. Every implementation runs them: the Node SDK (`sdk/nodejs/tests/manifest-path.test.ts`) and the Rust SDK (`telorun-sdk-core`'s `manifest_path` tests).

## Grammar

```
concrete-path = [ first *step ]
field-path    = [ first-field *field-step ]

first      = bare-key / quoted / index
step       = "." bare-key / quoted / index
first-field = first / "[]" / "{}"
field-step  = step / "[]" / ".{}"

bare-key   = 1*( any character except "." "[" "]" "\"" "*" "(" ")" "|" )   ; not "{}"
           / "..."
quoted     = "[" json-string "]"
index      = "[" ( "0" / %x31-39 *DIGIT ) "]"
```

- **Key.** A key is written bare after a `.`, or with no dot at the start of a path (`a.b`).
- **Quoted key.** A key is written as a JSON string in brackets (`tokens["font.body"]`) when it:
  - is empty;
  - is exactly `{}`;
  - holds any of `.`, `[`, `]`, `"`, `*`, `(`, `)` or `|`.

  The JSON string is the one ECMAScript's `JSON.stringify` writes for the key: `\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t`, a lowercase `\u00xx` for any other control character and for a lone surrogate (`\udxxx`), and every other character as itself.
- **Splice key.** The splice key `...` is written bare.
- **Index.** A list index is a decimal in brackets with no leading zero (`a[0]`, `a[12]`).
- **Wildcards.** In a field path only:
  - `[]` is every item of a list;
  - a bare `{}` segment is every undeclared key of a map (`{}` at the root, `.{}` after a step).

  A concrete path holds no wildcard.

## One spelling per place

Each place has exactly one spelling. A reader refuses every other spelling, for example:

- a quoted key the bare form could hold (`["a"]`);
- a bare key holding a character that must be quoted (`a*b`);
- an escape the writer would not produce (`["a.b"]`);
- an index with a leading zero (`[01]`);
- an empty segment (`a..b`, a trailing `.`).

So two paths name the same place exactly when they are the same text. Comparing places, and finding one place inside another by its text prefix (`a.b` is inside `a`, `a[0]` is inside `a`), both rest on this.

## Vectors

- `vectors/write.json`: `{ name, keys, path }` rows. `keys` is a list of strings (keys) and integers (indices), and `path` is the spelling the writer produces for it. Each row also reads back: parsing `path` yields `keys`.
- `vectors/parse.json`: `{ name, path, keys }` rows. `keys` is `null` where the reader refuses the text as a concrete path.
- `vectors/field.json`: `{ name, path, segments }` rows. A segment is a key, an index, or `{ "wildcard": "[]" | "{}" }`, and `segments` is `null` for a refusal. Each row that is not a refusal also writes back to `path`.
