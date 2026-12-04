---
sidebar_label: Reading a Text
slug: /extend/text-records
description: "Declare a field or a function parameter that holds text shown to a person, and read the record the runtime hands your controller: the message as written, its context, the language it is written in, and whether it was computed."
---

# Reading a `Text`

A field or a function parameter that holds **text shown to a person** is typed by
the built-in `Text` fragment:

```yaml
schema:
  type: object
  properties:
    label: { $ref: "telo://manifest#/$defs/Text" }
```

An author writes a `Text` as a message, or as a message with a context:

```yaml
label: "{$count} files"                       # a pattern
label:                                        # a plural selection
  plural: count
  cases: { "=0": "No files", one: "{$count} file", other: "{$count} files" }
label: { text: Open, context: verb }          # the same words, told apart
```

A message is a [MessageFormat 2](https://www.unicode.org/reports/tr35/tr35-messageFormat.html)
pattern in Telo's profile — literal text, `{$name}` placeholders and the escapes
`\{`, `\}`, `\\` — or a selection `{ plural: <name>, cases }` whose cases are
messages, `other` required and `=N` cases matched before the
[CLDR plural categories](https://cldr.unicode.org/index/cldr-spec/plural-rules).
`telo://manifest#/$defs/Message` types a slot holding a message alone, and
`telo://manifest#/$defs/TextCatalog` a slot holding translations — a kind whose
whole `schema:` is that fragment holds one catalog, written beside `kind` and
`metadata`. A catalog is always written: an expression inside one, at its slot,
or above it — a list of catalogs computed whole — is refused, by `telo check` and
again before the resource is created. A bare `self.<path>` a template body or a
`base:` mapping forwards is not computed: it hands on what the consumer wrote.

## What your controller receives

Your controller never sees the text as written. The runtime hands it a **text
record** — the same shape in every runtime and over every wire:

```ts
import { type TextRecord } from "@telorun/sdk";

interface TextRecord {
  text: MessageSource;        // the message as written: a pattern, or { plural, cases }
  context: string | null;     // null when none is written
  lang: string;               // the language the text is written in
  computed: boolean;          // true when an expression produced it
}
```

- **`lang`** is the `lang:` of the module that WROTE the text, `und` when that
  module declares none. That is not always the module declaring the resource: a
  template's own literal is its library's, and a value a template or a `base:`
  mapping forwards with a bare `self.<path>` is the consumer's.
- **`computed`** is true when an expression produced the text. A computed text is
  never looked up in a catalog — there is no source text to look it up by.

A text in a field your controller evaluates itself — one marked
`x-telo-eval: runtime`, or one a CEL region (`x-telo-context`) covers — arrives
the same way: `ctx.expandValue` returns each `Text` the evaluation produces as a
record, `computed: true`, judged in the language of the module that wrote the
expression, and checks the values the same evaluation produces for it. A literal
written there is already a record and comes back unchanged.

Read the message with the core the SDK re-exports — `readMessage(record.text)`,
`formatMessage(message, lang, values)`, `textIdentity` for the key a catalog
looks it up by, `lookupLanguage` for the language a translation is chosen in — so
every controller formats through the same rules.

## A `Text` parameter

A function parameter typed `Text` takes a text **written at the call**, never an
expression; a native function receives it as a record attributed to the module
whose expression makes the call:

```yaml
params:
  - name: text
    schema: { $ref: "telo://manifest#/$defs/Text" }
  - name: values
    optional: true
    schema: { type: object, x-telo-text-values-for: /text }
```

`x-telo-text-values-for: <JSON Pointer>` names the `Text` the object holds the
values of — relative to the object holding the annotated field, or for a parameter
to the arguments keyed by parameter name. Every placeholder and selector the text
reads must be a key, a value must be a string or a number, and a selector a
number. Values a call writes are checked before the app runs; values an
expression computes are checked when the call is made, before your function runs.
A function whose body is CEL reads the text as written.

## A library input typed `Text`

A library `variables:` or `secrets:` entry typed `Text` or `Message` (or a union
of either with `TextRecord`) is a **text parameter**: whoever imports the library
writes the text, in their own language, and the library reads the record.

```yaml
# the library — written in English
kind: Telo.Library
metadata: { name: Greeter }
lang: en
variables:
  title: { $ref: "telo://manifest#/$defs/Text", default: Welcome }
---
# an application importing it — written in Polish
kind: Telo.Application
metadata: { name: Shop }
lang: pl
imports:
  Greeter:
    source: ./greeter
    variables: { title: Witaj }
```

- The value an import supplies is the importer's text: judged in the importer's
  `lang:` (a Polish `few` case is fine here, and refused from an English module),
  counted among the texts the importer shows, so a served language that does not
  translate it is warned, and handed to the library as `{ text, context, lang,
  computed }` with the importer's `lang`. This holds at an `imports:` entry, a
  top-level `Telo.Import` and a `Telo.Import` declared in a `with:` scope, where
  each scope run settles its own.
- The entry's `default:` is the library's own text, judged in the library's
  `lang:` and attributed to it.
- Inside the library, `variables.title` is typed `TextRecord`: hand it to a slot
  that takes a text or a record, or format it in your controller.
- An expression at the import is admitted only where its result can only be a
  record — a library forwarding its own text parameter to a library it imports
  writes `title: !cel "variables.title"`, and the inner library receives the
  outer importer's record unchanged. Any other expression, a computed string or
  an untyped input included, is `TEXT_ARGUMENT_COMPUTED` (`ERR_TEXT_ARGUMENT_COMPUTED`
  when the import initializes).
- A `lifecycle: shared` library compares a text parameter by its settled record —
  the text and context by the message core's identity, the language, and whether
  it was computed — so the same words from an English and a German module are
  `SHARED_LIBRARY_CONFLICT`, while two spellings of one text in one language agree.

An Application's own `variables:` entry typed `Text` is not a text parameter: a
value the host supplies has no writing module, so it is data of that shape.

## Values named per row

A field your controller hands to its own consumer — `x-telo-eval: accessor`, or
`delegated` to an evaluator outside the kernel — cannot hold a text: the kind is
refused (`TEXT_SLOT_ACCESSOR`), since such a field reaches your controller as what
the consumer resolves. Give the text a field of its own and name its values instead:

```yaml
values:
  type: object
  x-telo-text-values-for: /label
  x-telo-context: { type: object, properties: { row: { $ref: "#/$defs/Row" } } }
  additionalProperties: { x-telo-eval: { mode: delegated, environment: Self.Painter } }
```

Each entry arrives as its consumer receives it — `{ value }` for a literal,
`{ expression }` for an expression — and is checked as the value it is: a literal as
written, an expression as the type `telo check` gives it.

## Texts formatted by someone else

When whoever shows a text formats it with values of its own — a renderer
formatting a label in the browser, a controller formatting a message it builds —
state those values on the text's node with `x-telo-text-values: { <name>: <schema> }`,
each schema a `string`, `integer` or `number`:

```yaml
minLength:
  $ref: "telo://manifest#/$defs/Text"
  x-telo-text-values: { limit: { type: integer } }
heading:
  $ref: "telo://manifest#/$defs/Text"
  x-telo-text-values: {}            # formatted with no values at all
```

A text written there may read only those placeholders, and select a plural case
only over a number: `Must be at least {$limit} characters` is accepted, `Hello
{$name}` is `MESSAGE_PLACEHOLDER_UNBOUND`, a selection over a string value
`MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED` — checked before the app runs for a text
as written, and when the text is produced for one an expression computes. The
annotation sits on a `Text` or `Message` node only, each of its values is a
schema whose every value is a string or a number (below), and a text a sibling already binds
through `x-telo-text-values-for` takes none of its own — anything else is
`TEXT_VALUES_INVALID`, reported at the kind and again when the kernel registers
it. A text with neither annotation is not judged for its placeholders.

When the values are another field's data rather than a fixed set, name that
field's SCHEMA with `x-telo-text-values-from: "<relative JSON pointer>"`, from
the object holding the text (`0/data` is its sibling `data`). The text may read
only the **required** properties of that schema whose every value is a string
or a number: a property the value may arrive without is
`MESSAGE_PLACEHOLDER_UNBOUND`, one of no declared type (or that may hold
anything else) `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`.
The annotation sits on a `Text` or `Message` node, never beside
`x-telo-text-values`, and its sibling must be declared — otherwise
`TEXT_VALUES_INVALID`. The built-in throws-code entry is where it is used.

### What a value's schema admits

Every place a text's values are typed — `x-telo-text-values`,
`x-telo-text-values-from` and a throws code's `displayMessage` over its `data` —
reads a value's schema by one rule. It reads `type` (one or a list), `const`,
`enum`, every branch of `anyOf` / `oneOf`, and the parts of `allOf` that declare
something. A value whose every admitted value is a string or a number fills a
placeholder, so a measurement that is a number or the text of a non-finite one
is accepted:

```yaml
data:
  type: object
  required: [value]
  properties:
    value: { anyOf: [{ type: number }, { enum: [NaN, +Inf, -Inf] }] }
```

Only a value that is always a number may select a plural case; a union that may
be text there is `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`. When the text is
shown, each value formats as what it is: a string as itself, a number by its
language's number rules.

### Values from the scope

A text can also take its values from a binding in scope where it is written —
an alert's annotation formatted with the sample that fired it. Name the binding
and its members as a scope path, `<binding>[/<member>…]`, and list several
sources when the values come from more than one place:

```yaml
annotations:
  type: object
  x-telo-context:
    type: object
    properties:
      sample: { x-telo-context-ref-from: source/outputType/*, x-telo-context-eval: runtime }
  additionalProperties:
    $ref: "telo://manifest#/$defs/Text"
    x-telo-text-values-from: [sample/labels, sample/value]
```

A source that is an object gives its **required** properties, any other source
one value named by its last segment (`sample/value` gives `{$value}`). Sources
merge in the order written, a later name replacing an earlier one, and a relative
pointer may stand in the same list. With a sample whose `labels` require
`service`, `{$service} at {$value}` is accepted, and `{$reasn}` is
`MESSAGE_PLACEHOLDER_UNBOUND`, its message listing each source and the names it
gives. A source whose type is not known leaves the text's placeholders unjudged.
A scope path whose binding no `x-telo-context` region covering the text declares
is `TEXT_VALUES_INVALID` at the kind, and the kernel refuses the kind when it is
registered. The kernel does not judge a text whose sources include a scope path,
since only `telo check` types the scope.

A controller formatting such a text builds its values from the same list with
`textValuesFromSources(sources, bindings, relative?)` from `@telorun/sdk`
(`text_values_from_sources` in the Rust SDK): each scope path is read from the
bindings, each relative pointer through the `relative` callback.

## Texts inside a union

A field may admit a text or something else — `anyOf: [Text, { text, values }]`,
a text or a reference. A value is a text only where the `Text` branch admits it:
a string, or an object holding exactly a closed branch's members. Anything else
is judged by its own branch, and an expression is evaluated first and judged as
whatever it produced.

A union holding both a `Text` and a `TextRecord` branch takes a text as written
or the record of one already shown, and an expression there is admitted by the
record branch alone: statically its type must be the record (else
`TEXT_ARGUMENT_COMPUTED`), and at run time a value it produces that is not a
record is `ERR_TEXT_ARGUMENT_COMPUTED`. That is how a throw step's
`displayMessage` passes a caught error's on (`!cel "error.displayMessage"`) and
refuses a sentence CEL builds.

## The display message of a failure

A failure carries two messages. `message` is the developer's, for logs and
traces. `displayMessage` is the text a person is shown for it, as its record on
the `InvokeError` (its values are the error's `data`), stored in the language it
was written in — a transport translates it when it renders. Three places give a
failure its display message:

- **A kind's code.** `throws.codes.<CODE>.displayMessage` is a `Text` in the declaring
  module's `lang:`, its placeholders limited to the required string and number
  properties of the code's `data` schema:

  ```yaml
  throws:
    codes:
      ITEM_MISSING:
        description: No item has the id.
        displayMessage: "Item {$id} does not exist."
        data:
          type: object
          required: [id]
          properties: { id: { type: string } }
  ```

  Where an error leaves a dispatch of that kind (the nearest declaration along
  `extends` wins), the kernel attaches it unless the error already carries one —
  one attached nearer the failure is never replaced — and first holds `data` to
  the declared schema: a mismatch is `ERR_OUTPUT_INVALID`, whose `data` is
  `{ code, data, issues }` naming the original code, so a renderer formatting it
  never fails. Only a code declaring a `displayMessage` is checked this way.
  `throws.codes` is legal on a kind of every capability, so a server can declare
  the refusals it answers with.
- **A throw step.** `throw.displayMessage` is a literal `Text` whose
  placeholders name members of `throw.data`, or a caught error's
  `error.displayMessage`; null or omitted, the error carries none. `throw.message`
  is the developer's string and may be computed; without it the developer
  message is the display message formatted in its own language with `data`, else
  the code. `rethrow: {}` re-raises a caught failure with both messages as they
  are.
- **The runtime's own codes.** `ERR_INPUT_INVALID`, `ERR_OUTPUT_INVALID`,
  `ERR_CONTRACT_UNRESOLVABLE`, `ERR_SCHEMA_PROJECTION_UNRESOLVED`,
  `ERR_FUNCTION_FAILED` and `ERR_PREDICATE_NOT_BOOLEAN` carry built-in English
  display messages (`telo builtins ERR_INPUT_INVALID` prints one), translated into
  `de`, `es`, `fr`, `hi`, `it`, `ja`, `ko`, `nl`, `pl`, `pt`, `ru`, `tr`, `uk` and `zh`
  by the built-in translations (`telo builtins pl` prints one language's). They count
  as shown by every module, so a catalog translating them is never
  `MESSAGE_TEXT_UNUSED`.

Every catch context's `error` — a `catch:` / `finally:` branch, a kind's
`x-telo-error-context` — reads it as `error.displayMessage`, a nullable
`TextRecord`, beside `error.message`.

A controller rethrowing an error it caught keeps `displayMessage` and `data` as
they are. One answering a refusal outside any dispatch — a request a server
refuses before a route runs — asks for its kind's display message with
`ctx.declaredDisplayMessage(code, data)`:
the record its kind declares for `code` (or the built-in one), `undefined` when
neither has one, with `data` held to the declared schema exactly as at a
dispatch exit. A Rust controller returns `ControllerError::new(code, message)
.with_data(data).with_display_message(record)`, and both kernels carry the two
across.

## Records on a wire

A kind that hands text records on — in its output, or in a document it serves —
types them with `telo://manifest#/$defs/TextRecord`: the closed object
`{ text, context, lang, computed }` your controller received. A record there is
data that has already been judged: it is not judged again, looked up in a
catalog or counted as a text its module shows.

## Schema texts

The `title`, `description` and string `enum` values of a data schema — a named
shape, a contract, a `status:` block, a function's parameters — are texts too:
they are looked up in a catalog by their words, but reach no controller as a
record. `x-telo-text-context: "<context>"` on a schema node gives that node's
texts a context.

## Application translations

An Application lists its translations once, in `translations:`:

```yaml
lang: en
translations:
  catalogs:
    - kind: Telo.TextTranslations
      lang: pl
      texts:
        - { text: "Save", translation: "Zapisz" }
```

Each entry is a `!ref` or an inline `Telo.Translations` resource, resolved at
load; a Library writing the block is refused. `Telo.TextTranslations` matches by
source text and context. The served languages are the Application's `lang:` plus
every catalog's `lang`, and every text of the application, an imported
library's included, is translated through this one set.

Per language the catalogs layer in listed order and a later one wins, per text
and context. A text and context translated twice within one catalog is refused
(a nested plural source and the plain pattern its `other` cases lead to are one
text, `{ $n }` and `{$n}` one placeholder, `pl` and `PL` one language); across
catalogs it is an override.

Beneath every listed catalog lie the built-in translations of the runtime's own
display messages, so a catalog translating one of those texts, with the same
context, rewords it. They serve no language of their own: an application written
in `pl` shows a refused request in Polish with no catalog listed, while one
written in `en` and listing no `pl` catalog answers a Polish request in English.

## A library's own texts, by key

A library's own texts (a button's "Save", a pager's range) have stable ids and
should not collide with the author's. Declare them once, by key, in a built-in
`Telo.KeyedTranslations` document, conventionally named `Translations`:

```yaml
kind: Telo.KeyedTranslations
metadata: { name: Translations }
keys:
  save: Save
  pagerRange:
    message: "{$first}–{$last} of {$total}"
    values: { first: { type: integer }, last: { type: integer }, total: { type: integer } }
    description: Shown under a table.
```

Each key is its source wording in the module's `lang:` (a module with none is
`MESSAGE_SOURCE_LANGUAGE_MISSING`), or `{ message, values?, description? }`:
`values` declares the placeholders the code showing the text formats it with
(the `x-telo-text-values` vocabulary), `description` is a hint for the
translator. The document declares the kind `<Module>.Translations`, which
extends `Telo.Translations`: `lang` plus a closed `messages:` map in which every
declared key is optional and holds a message checked against that key's values.
An unknown key, a placeholder outside the values, or a plural case the catalog's
`lang` lacks is refused by `telo check`.

```yaml
kind: Self.Translations
metadata: { name: polishTranslations }
lang: pl
messages:
  save: Zapisz
  pagerRange: "{$first}–{$last} z {$total}"
```

Layering is the application rule applied per key: the source wording is the
lowest layer, then each listed catalog of the kind in `catalogs` order, per
served language. Keys are the convention for a library's own texts, not a rule —
a library may keep others as ordinary `Text` values.

A kind names the keyed sets its resources show with `x-telo-text-keys:
[<Alias>.<Kind>]` on the root of its schema (alias-qualified, as `x-telo-ref`
is). Its controller reads them as `ctx.translations.keyed()`: set kind, then
served language, then key, each a text record. Placed anywhere else, or naming a
kind that is no keyed set, it is `TEXT_KEYS_INVALID` (`ERR_TEXT_KEYS_INVALID` at
registration). The Rust kernel refuses `Telo.KeyedTranslations`.

## Untranslated texts

`telo check` warns `MESSAGE_TRANSLATION_MISSING` for each served language other
than `und` that would show something in its source wording, judged on the layered
result of the listed catalogs by the run-time lookup rule:

- every key of every keyed set a resource of the application or of a library it
  imports shows — one warning per language and set, naming each missing key;
- every literal `Text` written in another language — a resource's texts, a kind's
  `throws.codes.*.displayMessage` of a kind some resource instantiates, a literal text argument such as
  `I18n.translate`'s, the runtime's own display messages — one warning per
  language, naming each missing text. The built-in translations are the lowest
  layer here too, so a served language they translate is never warned about the
  runtime's texts.

A text whose source language a served language's lookup reaches needs no
translation (`en` covers `en-GB`), and a regional tag is not warned again for what
its served shorter tag lacks (`pl` covers `pl-PL`). The warning is reported at the
Application's `translations:`, or at its `lang:` without one. Nothing is refused
at run time: an untranslated text shows its source, which is normal while an
application is being translated. A library proves its own translations complete
with a test application listing every catalog it ships.

## What is checked

| Code | When |
| --- | --- |
| `MESSAGE_SYNTAX_INVALID` | a message does not parse |
| `MESSAGE_PLURAL_CATEGORY_INVALID` | a selection names a category its language lacks |
| `MESSAGE_SOURCE_LANGUAGE_MISSING` | a text selects a plural case and its module declares no `lang:` |
| `MESSAGE_PLACEHOLDER_UNKNOWN` | a translation reads a placeholder its source lacks |
| `MESSAGE_PLACEHOLDER_UNBOUND` | a message's values lack a name it reads, or it reads a name its slot's `x-telo-text-values` does not declare, or one no `x-telo-text-values-from` source gives |
| `MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED` | a value is neither a string nor a number, or a selector's is not a number |
| `MESSAGE_ENTRY_COMPUTED` | a catalog holds an expression, or an expression produces one |
| `MESSAGE_ENTRY_DUPLICATE` | one catalog translates one text and context twice in one language |
| `TEXT_ARGUMENT_COMPUTED` | a `Text` parameter's argument is an expression, an expression at a text-or-record slot is not typed as a record, or an import's value for a library's text parameter is computed and not a text record |
| `TEXT_VALUES_FOR_INVALID` | a values pairing names nothing, no `Text`, or a `Text` already paired |
| `TEXT_SLOT_ACCESSOR` | a kind types a text at or beneath an accessor field |
| `TEXT_VALUES_INVALID` | `x-telo-text-values` on a node that is no text, a value schema other than `string` / `integer` / `number`, or on a text a values pairing binds; `x-telo-text-values-from` on a node that is no text, that is neither a source nor a non-empty list of them, beside `x-telo-text-values`, naming a sibling the object does not declare, climbing above the resource or the named shape it is written in, or naming a scope path whose binding no covering region declares |
| `TEXT_KEYS_INVALID` | `x-telo-text-keys` off a schema root, or naming a kind that is no keyed translation set |
| `MESSAGE_TEXT_UNUSED` (warning) | a catalog entry matches no text its module's imports show |
| `MESSAGE_TRANSLATION_MISSING` (warning) | a served language has no translation for a keyed set's key or a `Text` written in another language |
| `TEXT_CONTEXT_MISPLACED` (warning) | `x-telo-text-context` where nothing reads it |

`telo check` reports each where it is written; the runtime refuses the same
mistakes as `ERR_<code>` — for a text or values computed at creation or when your
controller evaluates them, and for a dependency's own texts, which `telo check`
of your application does not judge.

A kind that names no keyed sets of its own shows those of the nearest kind along `extends` that names any — with or without `base:`, an abstract's implementation included — each name read in the module of the definition that wrote it; the annotation is never copied into a child's schema.

The Rust kernel builds no text records for a resource yet, and refuses a resource
whose kind holds a `Text`, `translations:`, and a `Telo.KeyedTranslations` document. It does read a kind's
`throws.codes.*.displayMessage` — judged when the kind registers, with the same
codes — and attaches it, and the built-in display messages, where an error leaves
a dispatch.
