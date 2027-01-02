---
sidebar_label: Resource Rules
slug: /extend/resource-rules
description: "Let a kind declare, as a CEL condition, how the fields of one resource must relate to each other — an index naming a real column, a foreign key whose sides agree — so telo check reports it before boot."
---

# Resource rules

A kind's schema says a great deal about one field — its type, its shape, which
resource it may reference, what its value means. It says nothing about how one
field relates to **another field of the same resource**. An index naming a column
its table does not declare, a foreign key whose two sides differ in length, a
`renamedFrom:` pointing at a column the table still declares: each is decidable
by reading the YAML, and each used to fail only at boot.

`x-telo-resource-rules` is how a kind declares those relationships, as data, so
`telo check` reports them — in CI, in the editor, and on a laptop with no
database.

For a requirement on the resource that *references* this one — a docs renderer
needing its server to collect an OpenAPI document — see
[Referrer rules](./referrer-rules.md).

## Writing a rule

The annotation goes inside the kind's `schema:` block, beside the properties it
talks about:

```yaml
kind: Telo.Definition
metadata:
  name: Table
extends: Telo.Provider
schema:
  type: object
  properties:
    columns: { type: object, additionalProperties: { type: object } }
    indexes: { type: array, items: { type: object } }
  x-telo-resource-rules:
    - in: /indexes
      condition: !cel "this.columns.all(c, c in self.columns)"
      code: SQL_INDEX_UNKNOWN_COLUMN
      message: An index names a column this table does not declare.
```

| Field | Meaning |
| --- | --- |
| `condition` | CEL, **TRUE when the rule holds**. Required. |
| `code` | Names the rule. `telo check` prints it before the diagnostic's code and carries it as `rule` under `-o json`; the analyzer and the editor hold it in `data.rule`. Required, unique within the kind. |
| `message` | What the relationship means, written by the kind's author: text, or `!interpolate` text naming the offending value. Required, and a whole sentence: a stored document's reader sees it alone. |
| `in` | JSON Pointer to the collection to iterate, with `*` and repeated groups to name several. Optional. |
| `reachable` | `{ kind, use, through }`: iterate the declarations references of `kind` name, found by a walk through other resources. Optional, and exclusive with `in`. |
| `severity` | `error` (default) or `warning`. |

### A message naming the value: `!interpolate`

A plain `message` says the same thing at every violation. Written as
`!interpolate`, its `${{ }}` holes read the rule's own bindings — `self`,
`this`, `key` and whatever `in:`, `coReferrers:`, `coDeclared:` and `kinds:` bind — so
the message can name the value and the repair:

```yaml
    - in: /users
      condition: !cel "Acme.normalize(key) == key"
      code: ACME_USER_NOT_NORMALIZED
      message: !interpolate "Identifier '${{ key }}' is not in normal form; write '${{ Acme.normalize(key) }}'."
```

```
app.yaml:9:5  error  Acme.Users/users at 'users.Alice': Identifier 'Alice' is not
in normal form; write 'alice'.  ACME_USER_NOT_NORMALIZED  RESOURCE_RULE_VIOLATED
```

The holes are held to everything the condition is (see [Restrictions](#restrictions))
and checked at the kind, a hole that does not parse or type-check being
`RESOURCE_RULE_INVALID` at the rule's `message`. They are evaluated only on a
violation, on the rule's own cost budget. A hole never costs the violation: one
reading a value known only once the resource is created is shown as written, and
one that fails is shown as written too, its failure reported once as a defect in
the rule, like a condition that throws ([Where a failure lands](#where-a-failure-lands)).
A plain-string `message` holding `${{` is the untagged-interpolation spelling,
refused as it is anywhere else.

### `in:` is the anchor

With `in:`, the rule runs once per element and the diagnostic is anchored at that
element — `indexes[1]`, `columns.email`. Without it, the rule runs once and
reports at the resource, which is what a discouraged-value warning wants:

```yaml
    - condition: !cel "!has(self.reclaim) || (type(dyn(self.reclaim.afterDuration)) == string ? !string(dyn(self.reclaim.afterDuration)).matches('^[+-]?(0|([0.]+(ns|us|µs|μs|ms|s|m|h|d|w))+)$') : dyn(self.reclaim.afterDuration) != 0)"
      code: SQL_RECLAIM_DURATION_DISABLED
      severity: warning
      message: A reclaim.afterDuration of 0ms switches off the time backstop.
```

`in:` may name more than one collection. `*` is every item of a list or value
of a map, and a group of steps followed by `)*` repeats zero or more times —
the repeated-group form of the eval-path grammar, spelled as pointer segments,
with `|` between alternatives. A navigation tree whose groups hold more
entries is visited at every depth by one rule:

```yaml
    - in: /navigation/items(/*/items)*
      condition: !cel "this.type != 'page' || self.pages.exists(p, p.name == this.page.name)"
```

The rule runs once per entry of `navigation.items`, then of each entry's
`items`, and so on; a violation is anchored at the entry itself
(`navigation.items[1].items[0].items[2]`). `telo check` follows the pointer
through the kind's schema — local and named shapes, union branches — and
refuses a group that reaches nothing from where it is written. A key holding
`(`, `)` or `|` cannot be named.

Iterating what the pointer names is what makes a reported path exist. A rule
cannot instead return a set of offenders: the pointer and the offenders would be
two independent claims, and a rule anchored `/indexes` while filtering
`self.columns` would emit diagnostics at paths that do not exist.

### What is in scope

| Name | Is |
| --- | --- |
| `self` | the whole resource |
| `this` | the element `in:` iterates — an array item, or a map entry's **value** — or, with `reachable:`, each declaration the walk finds |
| `key` | the map key, when the collection is a map (`null` for an array) |
| `ancestors` | *(with `in:`)* every object around `this`, the resource first and the nearest last |
| `group` | *(with `groupBy:`)* every element sharing a key with `this`, itself included |
| `coReferrers` | *(with `coReferrers:`)* the other resources this rule judges whose slot names the declaration mine names |
| `coDeclared` | *(with `coDeclared: true`)* the other resources this rule judges that my module declares |

`self` stays in scope inside the loop, which is how a rule correlates an element
against the whole (`c in self.columns`) with no path language. Correlating an
element against *itself* is just a closure:

```yaml
    - in: /foreignKeys
      condition: !cel "size(this.columns) == size(this.references.columns)"
```

### What stands around an element: `ancestors`

A rule over a tree often asks where a node stands: an aggregate inside another
aggregate, a branch nested too deep. `ancestors` lists every object on the way
from the resource to `this`, and holds at any depth a repeated group reaches:

```yaml
    - in: /expression(/*/arguments)*
      condition: !cel "!has(this.aggregate) || !ancestors.exists(a, has(a.aggregate))"
      code: AGGREGATE_NESTED
      message: !interpolate "An aggregate stands inside another, ${{ size(ancestors) - 1 }} levels down."
```

`ancestors[0]` is the resource, equal to `self`, and `ancestors[size(ancestors) - 1]`
is the nearest object. A list is never an entry, so an element of a list has the
object holding that list as its nearest ancestor; a map is an object, so an entry
of a map has the map itself. `this` is not among them. Each entry is what the
resource holds there, with the references `resolve:` names bound as they are
beneath `self`.

A member of an entry that is an expression skips the rule for that element, as
one of `this` does. `size(ancestors)`, `a.aggregate` and `has(a.aggregate)` are
judged whatever the other members hold. An entry used whole, `a.?aggregate`
included, reads the whole resource, so an expression anywhere in it skips the
rule: write `has(a.aggregate) && a.aggregate == …`.

The name exists only in a rule with `in:`. A rule without it reading `ancestors`
is refused at the kind (`CEL_UNKNOWN_IDENTIFIER`).

### Comparing the elements of a list: `groupBy:`

A name used twice in a list, two defaults for one group of choices: such a rule
is about the elements that have something in common. `groupBy:` says what, as a
list of keys, and binds `group` to every element sharing at least one key with
`this`, itself included, in written order:

```yaml
    - in: /cells
      groupBy: !cel "has(this.name) ? [this.name] : []"
      condition: !cel "group.size() == 1"
      code: CELL_NAME_DUPLICATE
      message: !interpolate "${{ group.size() }} cells are named '${{ this.name }}'."
```

Written without it — `self.cells.filter(c, c.name == this.name).size() == 1` —
the rule reads every element for every element, and past a few hundred of them
it spends its [budget](#budget) and stops. With `groupBy:` a list ten times as
long costs ten times as much.

- **The keys.** `groupBy` is evaluated once per element, over the names the
  condition reads except `group`. Two keys are one where `==` calls them equal, so
  `1` and `1.0` are. For a key of several parts write a list inside the list:
  `[[this.method, this.path]]`.
- **Several keys** put an element in every group it names: `[this.id, this.alias]`
  finds an alias that is another element's id.
- **No key**, an empty list, leaves the element alone in its group.
- **A key not known yet**, read from an expression, skips that element alone; the
  others are still judged, without it.
- `group` may be read like any list. `group.size()` is judged whatever its elements
  hold; a member read of each (`group.filter(g, g.default)`) skips the rule where
  one of them holds an expression there.

`groupBy:` needs `in:` and the `!cel` tag, and answers a list. Anything else is
`RESOURCE_RULE_INVALID` at the rule's `groupBy`.

### Reading what a reference names: `resolve:`

A rule sees the resource as written, so a reference slot holds a reference, not
the resource it names. A rule that needs the referenced declaration's fields opts
in with `resolve:`, a list of JSON Pointers to this kind's own reference slots.
Inside the condition each one reads as the declaration it names, one level deep:
a single slot becomes that declaration, and a collection of references becomes
the same collection with each entry resolved.

```yaml
    - resolve: [/languages]
      in: /languages
      condition: !cel "size(self.languages.filter(o, o.code == this.code)) == 1"
      code: LANGUAGE_CODE_DUPLICATE
      message: Two language models have the same code.
```

The resolution is the one a referrer rule's `peers:` uses: the kind's reference
slots decide what is a reference, an alias-qualified reference resolves through
its import, and references inside a resolved declaration stay references. When
any reference cannot be resolved — a declaration this analysis does not hold, or
a library's `resources:` input, known only by its kind until the importer
supplies it — each element whose condition reads it is not judged (a rule with
no `in:` has one element, the resource), and the skip is reported
(`RESOURCE_RULE_SKIPPED`) rather than evaluated over a partial set. The other
elements are judged as usual. A
`!module-path` in a resolved declaration compares as the path its author wrote.

**A pointer may continue past a reference** into the declaration it names, a
hop at a time, and `*` ranges over every item of a list or value of a map — the
location grammar of `x-telo-value-schema-from` — including a collection whose
entries hold a reference deeper down (`/table/foreignKeys/*/references/table`
reads the table each foreign key names). A form's rule reading the model
behind each field's option source writes:

```yaml
    - resolve: [/fields/*/options/model]
      in: /fields
      condition: !cel "type(this) == string || has(this.options.model.schema)"
```

Each hop resolves as the first does, in the scope of the declaration holding the
reference: a hop out of a declaration another module wrote reads that module's
own names and imports, so it reaches a declaration the module keeps to itself
as well as one it exports. A hop that cannot be resolved skips the elements
reading it, as above. A field past a slot that holds no reference in the kind
reached skips them too, since a kind extending the slot's may use the name for something else. A
rule declaring [`kinds:`](#asking-what-kind-a-declaration-is-kinds-and-satisfies)
reads such a field as written instead, and its condition asks what kind it is
before using it. `telo check`
follows a pointer past a slot into every kind the slot may hold, and refuses one
that names nothing in any of them (`RESOURCE_RULE_INVALID`).

**A pointer follows a `$ref` as if the shape were written in its place** — a
named shape (`$ref: telo://Self/Relations`), a JSON Pointer into one, or a local
`$defs` member, in this kind's schema or in a kind a hop crosses into. A rule
reading through such a field binds the same declarations, and gives the same
verdict, as with the shape written inline.

A pointer may repeat a group as `in:` does — `/navigation/items(/*/items)*/*/page` reads the page every entry names, however deep its group. The group is taken as many times as the resource's own data holds another level; it repeats over the resource's own fields only, so a group stepping over a reference slot is refused (`RESOURCE_RULE_INVALID`).

**A pointer that resolves to nothing contributes nothing.** An optional field a
resource leaves out stays *absent* in what the rule reads — never a key that
exists and holds nothing — so `self.?relationships.orValue([])` on a store
declaring no relationships yields the empty list the author guarded for. That is
the line `in:` and a referrer rule's `peers:` already draw ("an absent collection
is an empty one"), and all three subject views agree on it.

**A rule is not evaluated over a declaration the slot refuses.** When a reference
names a resource of a kind its slot does not accept, the resource is already
refused at that very slot (`REFERENCE_KIND_MISMATCH`) and the condition would
read fields off a shape it was never shown — so the rule does not run and
**nothing is reported about it**, not even a skip. Coverage did not vary
invisibly here: a second diagnostic about the rule's internals would blame the
kind's author for the manifest author's mistake.

It is opt-in so that no existing rule changes what it reads.

**A bound declaration is equal only to itself.** `==`, `!=` and `in` decide a
declaration a rule bound — `self`, a declaration `resolve:`, `coReferrers:` or
`coDeclared:` binds, `this` under `reachable:` — by which declaration it is (the module that
declares it and its name), never by what it holds. So
`self.languages.exists(l, l == self.primary)` runs over models whose fields hold
expressions, a declaration reached through an import alias equals the same one
reached by its bare name, and two declarations holding the same fields are
unequal. A written entry holding declarations (`{ mount, prefix }`) compares its
declarations by identity and its other members by value. Read whole any other way
— handed to a function, `size(l)`, `string(l)` — a declaration is read with
everything it holds, and an expression in it skips the rule.

### A schema is read through the shapes it names

A property of a model may be written in place or name a shape
(`site: { $ref: "telo://Self/Site" }`). A condition reads both alike: a node
written as a reference keeps its `$ref`, and the keywords of the shape it names
stand beside it. A keyword written beside the reference wins.

```yaml
    - resolve: [/model]
      condition: !cel "self.model.schema.properties[self.property].?type.orValue('') == 'string'"
      code: PROPERTY_NOT_TEXT
      message: The property holds no text.
```

The same holds at every depth, for a reference into a shape
(`telo://Self/Site#/$defs/Address`), one to the schema's own `$defs`, and a
shape naming another. A shape that leads back to itself is read as deep as the
condition goes, so compare nodes rather than walking a schema to its end. Two
nodes are equal when they are written alike: `a == b` over two references asks
whether they name one shape. A reference that names nothing adds no keyword.

### Others claiming the same target: `coReferrers:`

Some conflicts exist only between two resources of one kind that share what they
reference: two session sets with one `name` on one store write the same records,
while the same name on two stores never meets. A rule over one resource cannot see
the other, and a [referrer rule](./referrer-rules.md#coreferrers--the-others-reaching-me-through-the-same-slot)
must be declared on the referenced kind — the store — which another module owns
and which must not name its consumers. `coReferrers:` lets the claimant declare it:

```yaml
x-telo-resource-rules:
  - coReferrers: /store
    condition: !cel "!coReferrers.exists(o, o.name == self.name)"
    code: SESSION_NAME_DUPLICATE
    message: Another session set on this store has the same name.
```

`coReferrers:` is a JSON Pointer to ONE reference slot of this kind. `coReferrers`
binds every other resource, anywhere in the analysis, of this kind or of a
descendant that inherits its rules, whose slot at that pointer resolves to the same
declaration mine does. Each binds as written with its references resolved one
level — the binding `peers:` and a referrer rule's `coReferrers:` use — so
`o.store` is the store's declaration. The rule still runs once per resource (or
per `in:` element); an empty set is the ordinary case and a pass. A `base:` child
inherits no rule, so it joins no set; the controller's runtime guard covers it. A declaration
written inline and handed by a template to several entries is one resource, not one per entry.

When my own slot names nothing the analysis can compare — a library's
`resources:` input known only by its kind, a reference naming nothing loaded, an
expression — the binding is a mark, and the rule is `RESOURCE_RULE_SKIPPED`
wherever the condition reads `coReferrers`; a co-referrer's own unresolved member
or expression skips it only where the condition reads that member. A pointer
naming a plain field or a collection of references is `RESOURCE_RULE_INVALID` at
the kind. Every set is built once per kind, slot and target, so the cost stays
linear in the resources the analysis holds.

An analyzer released before `coReferrers:` evaluates the condition with the name
unbound and reports a defect against the module that wrote it, so that module
declares a `requires: telo:` floor at the release that carries the binding.

### Others my module declares: `coDeclared:`

Some names are unique within a module and nowhere else. Two counters one module
declares under one name would be one instrument of that module, while the same name
in two libraries is two instruments that never meet. No reference joins the two
declarations, so `coReferrers:` has nothing to follow. `coDeclared: true` binds the
module itself:

```yaml
x-telo-resource-rules:
  - coDeclared: true
    condition: !cel "!coDeclared.exists(o, o.name.lowerAscii() == self.name.lowerAscii())"
    code: GAUGE_NAME_DUPLICATE
    message: Another gauge this module declares has the same name.
```

`coDeclared` binds every other resource of my module that is of this kind or of a
descendant inheriting its rules. My module is the module document and its
`include:` partials, with a resource declared in a `with:` scope counted as a
declaration of the module holding it — the module the runtime attributes the
resource to. The set is per module source, not per instance: a library imported
twice holds each declaration once, so its resources never conflict with
themselves. Each member binds as `coReferrers` binds: as written, references
resolved one level, equal only to itself. The rule still runs once per resource;
an empty set passes. A computed member the condition reads (`name: !cel "…"`)
makes the rule `RESOURCE_RULE_SKIPPED` there. A `base:` child inherits no rule, so
it joins no set; the controller's runtime guard covers it, as it covers a computed
name. A forward view of a template body binds no set, since the runtime attributes
what it stands for to the module defining the template.

Any value of `coDeclared` other than `true` is `RESOURCE_RULE_INVALID` at the
kind. Each set is built once per rule and module, so building them stays linear in
the resources the analysis holds; a condition comparing every member, as the one
above does, is evaluated once per resource over its module's set.

Binding every resource of a kind in the whole analysis stays rejected (see
[referrer rules](./referrer-rules.md)): a name is scoped by what owns it, and the
module is that owner only for a name the runtime scopes by module.

### Asking what kind a declaration is: `kinds:` and `satisfies`

A rule often cares about the KIND of what a reference names — a selector reading
buckets needs a histogram, a rate needs a counter. `kinds:` names lists of kinds,
alias-qualified as anywhere else in the kind's schema, and the condition asks with
`satisfies(<bound declaration>, kinds.<name>)`, which holds when the declaration's
kind is, or extends, one listed:

```yaml
x-telo-resource-rules:
  - resolve: [/metric]
    kinds: { distribution: [Self.Histogram, Self.RuntimeHistogram] }
    condition: !cel "!has(self.component) || satisfies(self.metric, kinds.distribution)"
    code: COMPONENT_INVALID
    message: A component is read of an instrument that records no distribution.
```

The first argument is a declaration the rule binds — through `resolve:`,
`coReferrers:`, `coDeclared:` or `reachable:`; anything else leaves the condition
undecided, as an unbound read does. A kind extending a listed one satisfies it, so
a module of another author adding a histogram kind that `extends` yours is
accepted with no change to the rule. A single kind may be written without the
list; a malformed block is `RESOURCE_RULE_INVALID` at its name.

### Every reference reachable: `reachable:`

Some relations are not between a resource's own fields but between the resource
and everything it reaches: a site listing its pages wants every link, menu entry
and redirect anywhere beneath it to name one of them, whether it is written in
the site, in a layout the site holds, or in a component a library supplies.
`reachable:` finds them:

```yaml
x-telo-resource-rules:
  - resolve: [/pages]
    reachable: { kind: Ui.Page, use: schema, through: [dependency, call] }
    condition: !cel "self.pages.exists(p, p == this)"
    code: PAGE_UNLISTED
    message: A page is reached that the site does not list.
```

| Key | Meaning |
| --- | --- |
| `kind` | The kind of reference to find, alias-qualified as in `x-telo-ref`; a descendant kind counts. |
| `use` | The use of the slot it is found at. |
| `through` | The uses of the slots the walk crosses, at least one. |

From the resource, the walk crosses every reference slot whose use is in
`through` into the declaration it names — a top-level one, an inline one, one an
imported library declares — and on from there. A step's `invoke:` target, at any
depth of any step body (branches, loops, `catch:` and `finally:` included), is a
slot of use `call`. Every reference of `kind` at a slot of use `use` along the
way is a subject, and `this` is the declaration it names, compared by identity
(above), so a library's page listed through its import alias is never reported as
unlisted. A slot whose use is in both is crossed and judged. Each declaration is
walked once, so a cycle ends and the cost stays linear in what the walk reaches.

A finding is reported at the reference when the entry's own modules wrote it.
One written in a dependency is reported at the slot of the entry's own modules
where the walk first entered that dependency, and its message names the
declaration reached and the reference entered through:
`Site/site: names a page the site does not list. (the Ui.Page Docs.orphan, reached through Docs.nav)`.

A hop the walk cannot cross — a reference naming nothing loaded, a library's
kind-only `resources:` input, an expression where a reference belongs — makes the
rule `RESOURCE_RULE_SKIPPED` for that resource, rather than judging part of what
it reaches. A rule whose walk reaches nothing on any resource of its kind is
`RESOURCE_RULE_UNEXERCISED`. `resolve:` and `coReferrers:` still bind `self`
beside it.

`walked` binds beside `this`, true where the walk itself enters `this`: some
declaration on the way holds it at a slot whose use is in `through`. It is false
where every reference to it on the way only names it — one held and named is
`true` at both references, whichever the walk meets first. It turns "is this one
listed" into "is this one placed anywhere beneath me", for a structure that
nests. A site refusing a cross-reference to a section it does not hold:

```yaml
kind: Telo.Definition
metadata: { name: Section, description: One part of a printed site. }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./nodejs/acme.mjs&local_path=./nodejs/src/index.ts#SectionController]
schema:
  type: object
  additionalProperties: false
  properties:
    sections: { type: array, items: { x-telo-ref: { kind: Self.Section, use: dependency } } }
    seeAlso: { x-telo-ref: { kind: Self.Section, use: schema } }
---
kind: Telo.Definition
metadata: { name: Site, description: A printed site of nested sections. }
extends: Telo.Provider
controllers: [pkg:telo/local/js?path=./nodejs/acme.mjs&local_path=./nodejs/src/index.ts#SiteController]
schema:
  type: object
  additionalProperties: false
  required: [root]
  properties:
    root: { x-telo-ref: { kind: Self.Section, use: dependency } }
  x-telo-resource-rules:
    - reachable: { kind: Self.Section, use: schema, through: [dependency] }
      condition: !cel "walked"
      code: ACME_SECTION_UNPLACED
      message: The site does not hold this section. Place it, or remove the reference.
```

`appendix` below is a section of no site, so the rule reports the reference to
it, and naming `cover` passes, since the site holds it:

```yaml
kind: Acme.Section
metadata: { name: appendix }
---
kind: Acme.Site
metadata: { name: handbook }
root:
  kind: Acme.Section
  metadata: { name: cover }
  sections:
    - { kind: Acme.Section, seeAlso: !ref cover }
    - { kind: Acme.Section, seeAlso: !ref appendix }
```

`walked` is a name of a `reachable:` rule alone; any other rule reading it is
refused as one reading any unknown name.

### Polarity

`condition` is true when the rule **holds** — the same polarity as
`Telo.JsonSchema.rules`, whose vocabulary this borrows. Two CEL rule
vocabularies with opposite polarity is a trap an author falls into once per
rule, so they match. Write the `message` as the violation anyway; that is what
`Telo.JsonSchema` does, and the diagnostic reads as the kind's name plus your
sentence.

## Restrictions

Checked at `telo check` on the **kind**, so a bad rule is caught where it is
written rather than on somebody's manifest:

- **No functions only the running host supplies.** `sha256`, `md5`, `sha1`,
  `sha512`, `hmac`, `base64Encode`, `base64Decode`, `json` and `joinPath` are
  answered by the running host, so a rule calling one could never run at
  `telo check`; the refusal names the function's library (`'sha256()' belongs to
  the 'hashing' library, which only the running host supplies`). `plainSchema`
  is answered by Telo itself everywhere, so a rule may call it — and so may a
  CEL function the rule calls.
- **No non-deterministic functions.** `nowIso`, `uuidv4` and friends evaluate
  fine and would make a verdict depend on when it ran.
- **`in:` must name a collection this kind declares** — otherwise the anchor
  points at nothing.
- **Each `resolve:` pointer must name a field this kind declares** — or, past a
  reference slot, a field a kind the slot may hold declares.
- **`coReferrers:` must name one reference slot this kind declares** — a plain
  field or a collection reaches no other resource.
- **`reachable:` iterates instead of `in:`, never beside it**, its `kind` must
  name a kind, its `use` must be one of `schema`, `dependency`, `call`,
  `detached`, `trigger.inbound`, `trigger.consumer`, and its `through` must name
  at least one use from the same list.
- **The condition must parse and type-check.** One expression, one verdict: the
  templating engine's.
- **`condition:` must carry the `!cel` tag.** The reader is lenient and a bare
  string still runs, but untagged the expression is not CEL to the editor's
  colouring, completion or hover — so a rule silently stops being CEL to every
  surface but evaluation, which is the failure a strict half exists to move
  earlier.

A rule is skipped when a value it reads holds a `!cel` or an `!include-*` embed —
the comparison would run against a placeholder — and the skip names the tag it
found and the value that holds it (`self.routes[1].path`).

**`type(…)` is answered where the tag alone fixes the type**, whatever the value
will be, so a rule can refuse a form its kind cannot use:

| The value holds | `type(…)` answers |
| --- | --- |
| `!interpolate`, `!include-text` | `string` |
| `!include-bytes` | `bytes` |
| `!sql` | `map`, never a string |
| `!cel`, a host path (`!module-path`, `!native-path`) | nothing: the rule is skipped |

```yaml
# A field that names a property, where `!sql "…"` is no name.
condition: !cel "!has(this.field) || type(this.field) == string"
```

Only the type is known. A rule that goes on to read the value, as
`this.field.startsWith("x")` does, is skipped as before.

An [accessor field](./accessor-fields.md) is not such a value: it is never
evaluated, so a rule reads it as the binding the controller receives —
`{ root: "row", path: ["id"] }` for `!cel "row.id"`, `{ value: 5 }` for a
literal `5` — on the resource itself, on every declaration `resolve:` binds and
on an inline declaration beneath either. A condition tells the two apart with
`has(this.sort.root)`. An accessor field holding anything but a plain chain or a
literal is already `ACCESSOR_NOT_PLAIN_CHAIN`; it reads as `{ value: … }` with
the expression still inside, so a rule reading that value is skipped.

What a condition reads follows a comprehension's variable. In
`self.routes.all(r, r.path.startsWith("/"))` the rule reads each route's `path`
and nothing else of a route, so a route whose `handler:` or `inputs:` holds an
expression is still judged; only a `path` that is itself an expression skips
the rule. A variable used bare (`size(r)`, `r in self.names`) reads the whole
element, and so does any other use of the collection (`size(self.routes)`). A **`!ref` is not one of them**: it names a declaration, which is a value
a rule compares perfectly well.

A presence test reads no value. `has(self.port)` reads only which keys `self`
holds, so `!has(self.port)` runs when `port: !cel "ports.http"` is written, and
`self.mounts.exists(m, has(m.hostnames))` runs over mounts whose `hostnames`
hold references. Only the owner of the tested member is read: when `self.listen`
is itself an expression, `has(self.listen.port)` is skipped. The same holds in a
[referrer rule](./referrer-rules.md).

## Guard your optional fields

An unguarded missing key **throws** rather than yielding false, and a throwing
rule is reported as a defect in the rule — never as a violation of the manifest
it ran against, and **once per rule for the whole analysis** (see *Where a
failure lands*). Two spellings work:

```yaml
condition: !cel "!('renamedFrom' in this) || !(this.renamedFrom in self.columns)"
condition: !cel "!(this.?renamedFrom.orValue('') in self.columns)"
```

`has()` does **not** work under an iterated key: `has(self.columns[c].x)` is
`has() invalid argument`, because the macro needs a literal field selection. Use
`in` or optional chaining.

## When a rule does not run

Coverage that varies invisibly reads as passing, so both ways it can vary are
reported:

- **`RESOURCE_RULE_SKIPPED`** — a value the condition reads holds a `!cel`
  expression, which is not known until the resource is created, and the condition
  asks for more than a [type its tag fixes](#restrictions). Skipped **per
  element**, and only when a node the condition actually *reads* is dynamic: an
  unrelated `version: !cel "module.version"` elsewhere on the resource does not
  disable the rule, and neither does an expression in a field of a list entry
  when the condition reads another field of it through a comprehension. In a
  [stored document](#in-a-stored-document) the rule is judged once the expression
  has a value.
- **`RESOURCE_RULE_UNEXERCISED`** — the `in:` collection was empty, or the
  `reachable:` walk found nothing, on every resource of the kind in this
  workspace, so nothing proved the condition. Worth
  knowing, because cel-js types `self` only shallowly: a typo below the first
  level survives declaration validation and is caught only by evaluation.

## Diagnostics

| Code | Severity | Means |
| --- | --- | --- |
| `RESOURCE_RULE_VIOLATED` | the rule's `severity` | a resource broke the rule; `data.rule` names it, `data.path` anchors it |
| `RESOURCE_RULE_INVALID` | error for a malformed declaration, and for an evaluation failure in a rule this workspace declares; warning for an evaluation failure in a dependency's | the rule itself is malformed, throws, or exceeded its evaluation cost budget; at a [stored document](#in-a-stored-document), always an error |
| `RESOURCE_RULE_SKIPPED` | information | the rule could not run here: a value it reads is not known until creation, or a reference it reads through — `resolve:`, the `coReferrers:` slot, or a hop of the `reachable:` walk — names nothing it can compare |
| `RESOURCE_RULE_UNEXERCISED` | information | the rule never ran anywhere |

Every violation reports under the one `RESOURCE_RULE_VIOLATED` code, with your
`code` in `data.rule`, which `telo check` prints before it and names `rule` under
`-o json`. Diagnostic codes are analyzer-owned and surfaces branch on
them, so a module contributing arbitrary ones could shadow machinery that never
expected a third party there. `data.rule` keeps a violation nameable and
greppable without entering that space.

## Where a failure lands

A rule that **throws** or **exhausts its cost budget** is a defect in the rule, found
while checking someone else's data. It is reported **once per rule per analysis**
— not once per resource the rule met — anchored where the reader can act on it,
and its severity follows from whether that reader can fix it:

- a **warning** at the `imports:` entry that brought the declaring kind in, when
  that kind belongs to a dependency: the consumer cannot change the rule, so an
  error would block `telo check` on a line they do not own;
- an **error** at the rule's own declaration
  (`schema.x-telo-resource-rules[<n>]`), when the kind is one of this
  workspace's own modules: here the reader *is* the author, and a declared rule
  that cannot run is checking nothing.

**A field the schema requires needs no guard.** When the read that failed is of a
required member the declaration leaves out, or the operation that failed was
handed a value the schema refuses (the value itself, what it lies beneath, or
what it was computed from), the `SCHEMA_VIOLATION` is the whole report and the
rule is not blamed; the entries an `in:` or `reachable:` rule visits after it are
still judged. Each read is held to the declaration it lands in, so this covers
what `resolve:`, `reachable:` and `coReferrers:` reach. A rule failing on anything
the schema admits is reported as above, whatever else is wrong with the resource,
and so is one whose failure cannot be told from that: a value is certainly refused
only where every element a comprehension passes is, and a field required on a
condition (`if` / `then` / `else`, `dependencies`, a union's branch) is required
only where members the rule itself reads decide it — guard such a field otherwise.

The message names the first resource the failure was seen at, as the example. Per
site, one upstream defect produced 107 diagnostics across 99 lines, every one
pointing at a line the reader does not own and cannot fix: a count that grows
with the consumer's manifest size for a single defect somewhere else is noise,
not an actionable error.

### In a stored document

A document a controller prepares with
[`ctx.prepareDeclaration`](./controller-protocol.md) — a dashboard or an alert rule
its users wrote — meets no controller of its own, so a rule that could not be
checked refuses it. The error stands at the document and carries the rule's `code`
as `rule`, whoever declares the rule:

- a rule that throws is `RESOURCE_RULE_INVALID` at the element it reached: "The rule
  'CELL_NAME_DUPLICATE' could not be checked here: … The mistake is in the rule, not
  in the document.";
- a rule that spends its budget is `PREPARED_LIMIT_EXCEEDED` with `limit: rules`, at
  the list its `in:` goes through. All the rules judging one document, and what it
  declares inline, may spend 10,000,000 units together; past that no further rule
  runs, and the document is refused the same way;
- a rule skipped over an expression evaluated at creation is judged again on the
  values, once the document is evaluated.

So write a rule over a list with `groupBy:`, or a long but sound document is refused.

## Budget

A rule gets an evaluation cost budget of 1,000,000 units per resource, shared by
every element its `in:` collection holds. A unit is one read of a name or a
member, one function call or one element of a comprehension; a function whose
work grows with its arguments — concatenation, comparison, `in` over a list,
the string and list functions — is also charged their size. Past the budget,
evaluation stops and the rule is reported as defective — a dependency's
quadratic rule must not hang a consumer's `telo check` or the editor's
keystroke-time analysis. A rule comparing every element of a list with every other
gets there at a few hundred elements; compare them with
[`groupBy:`](#comparing-the-elements-of-a-list-groupby) instead, which costs one
evaluation per element, and the elements joined where one has several keys.

The budget counts work, not time, so the same manifest gets the same verdict on
every machine and under any load. It stops a single expression as well as a long
loop: `self.columns.all(a, self.columns.all(b, …))` over thousands of columns
is stopped part-way, wherever it runs.

## Inheritance

An `extends` child without `base:` is judged by its ancestors' rules and its
own, joined along the chain with the ancestors' first: a child adds rules and
never removes one, as a subtype's invariant is its parent's conjoined with its
own. `Sql.Schema` declares the reclaim warning once and every backend's `Schema`
kind gets it, whatever rules that kind declares beside it.

A rule's `code` is unique along the chain, so a child declaring a rule under a
code it inherits is `RESOURCE_RULE_INVALID` at the child's `code`, and the
inherited rule still runs as declared. Each rule is judged as the rule of the
kind that declared it: its module calls resolve in that kind's module, and a
rule that throws is reported at that kind's declaration.

A child with `base:` inherits no rule: its author schema is its own, and the
parent's rules guard the configuration the mapping builds through the parent's
controller.

## Keep the runtime guard

A rule moves a failure earlier; it does not replace the controller's check. A
library caller reaching a module's own entry point directly never passed through
`telo check`, so the controller stays the last line.
