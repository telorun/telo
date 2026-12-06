# Telo validating formats

One JSON file per format, read as one lexically ordered set. A **Telo format**
is a JSON Schema `format:` value whose grammar Telo checks — at `telo check` and
at resource creation alike — rather than one of the formats JSON Schema itself
defines (`email`, `uri`, `date-time`, …). A slot declares one in the ordinary
spelling, `type: string, format: css-selector`; nothing else marks it.

A format is not a value type (`x-telo-type`): the value stays a plain string in
CEL and on the wire, and only the text it may hold is narrowed.

The files live **here**, under `sdk/` beside `sdk/value-types/` and the built-in
vocabulary that names them, rather than inside either language half: every
runtime that validates a manifest must accept exactly the same strings, and a
vocabulary written as one language's code would be a second vocabulary, drifting
silently. JSON because it is the only format all three runtimes embed with no
generation step.

`scripts/copy-format-entries.mjs` (the root `prepare`) copies them into
`analyzer/nodejs/src/formats/entries/` and emits the barrel from the same
directory listing, so a file that exists always loads.

## An entry

| key           | meaning |
| ------------- | ------- |
| `name`        | The `format:` value a schema writes. Lower-case, dash-separated. |
| `grammar`     | The normative reference for the grammar, as a URL. |
| `standIn`     | A conforming value. Statically, a CEL expression at a slot of this format is validated as this value, since what it yields is known only once it is evaluated. |
| `description` | What the format accepts, including where it narrows the referenced grammar. |
| `conformance` | `{ valid: [...], invalid: [...] }` — strings every runtime's checker must accept and refuse. |

An entry carries **no code**. Each runtime maps the name to its own checker
(`analyzer/nodejs/src/telo-format.ts` for Node); a name with no checker is a hard
startup error, never a skipped check — a format nothing checks would silently
accept every string at every slot declaring it. The vocabulary is closed: a
`format:` value that is neither a Telo format nor a JSON Schema one is ignored by
the validators, as JSON Schema specifies.

A checker reports WHY a value failed (the position and what was expected there),
and that reason is what both `telo check` and the kernel's refusal print.

## Formats

- **`css-selector`** — a Selectors Level 4 `<complex-selector-list>` in the
  snapshot profile: no pseudo-elements, no namespace prefixes, no leading
  combinator, and `:scope` for the element the selector is matched from (so a
  nested selector relative to it is written `:scope > a`). A relative selector
  (one starting with a combinator) is valid only inside `:has()`, which does not
  nest; `:nth-child(An+B of S)` takes a selector list. State and user-action
  pseudo-classes (`:hover`) are valid syntax — what they match is the consuming
  kind's to say.
- **`path-template`** — an address whose `{name}` variables are whole path
  segments, each named once, none in an absolute URL's authority, query or
  fragment. Its checker is the path-template reader the `x-telo-path-params-for`
  and `x-telo-context-from-path-template` annotations read, so a template the
  format accepts is one those annotations read, and a refusal carries that
  reader's reason.
- **`re2-pattern`** — a regular expression RE2 and an ECMAScript engine with
  the `u` flag both accept and match identically, as a closed allowlist (the
  entry's `description` lists it). What the two engines read differently — `.`,
  `\s` / `\S`, one engine's escape spellings — is refused, as is everything one
  of them lacks; the conformance set is the authority.
- **`xpath`** — an XPath 1.0 expression evaluated with the core function
  library and no variable bindings. A variable reference, a function outside the
  core library and a call with the wrong number of arguments are refused. Its
  checker is the analyzer's XPath reader, the one `x-telo-namespaces-from` reads
  a selector's namespace prefixes with.
- **`xslt-pattern`** — an XSLT 1.0 pattern in the streamable profile, decided on
  reaching an element: alternatives of name-test paths joined by `/` and `//`,
  with predicates reading only the element's attributes. Another axis, a
  position, a child element, a function, a variable and arithmetic are refused,
  each by name. The same reader as `xpath`.
- **`time-zone`** — an IANA time zone name of the tzdata release `@telorun/cel`
  bundles (2026c): `UTC`, or a Zone or Link name holding a `/`, matched in exact
  case. Its checker is `@telorun/cel`'s zone predicate, the one the kernel asks
  of an Application's `timeZone:` and of every `ctx.resolveTimeZone` candidate,
  so the three agree; a refusal names why — a fixed offset, an abbreviation, an
  unknown name — and, for another letter case, the name's own spelling.
