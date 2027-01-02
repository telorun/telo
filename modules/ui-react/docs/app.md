# UiReact.App

An application served from one router of pages. A `Telo.Mount`: list it under an `Http.Server`'s
`mounts`.

| Field | | |
| --- | --- | --- |
| `title` | required | the application's name, a text used as the document title |
| `theme` | required | one [`UiReact.Theme`](theme.md): `!ref UiReact.defaultTheme`, a theme another module publishes, or one of your own |
| `tokens` | | your brand: one [`Ui.DesignTokens`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/), or a list of `{ tokens, when? }` |
| `stylesheets` | | your own stylesheets, as host paths: `!module-path ./ui.css` |
| `compactBelow` | `40rem` | the viewport width below which every surface's `compact` replacement and every grid cell's `compactColumns` apply: a CSS length in `px`, `rem` or `em` |
| `defaults` | | the values every element leaving a presentation member out takes: a control `size` at the top, one entry per element under `elements`, the page `width` among them — see [Defaults](#defaults) and [`Ui.Defaults`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) |
| `toaster` | `{ side: bottom, align: end }` | where the application's one [toaster](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) sits: `side` `top` or `bottom` of the viewport and `align` `start`, `center` or `end` along it; below the breakpoint it spans the width at its edge |
| `router` | required | the [`Ui.Router`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) holding the pages: a `Ui.PageRouter`, written in place or `!ref`, or a library's feature kind — see [Pages](#pages) |
| `notFound` | | a [`Ui.Page`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) standing in one of the routers, drawn with its layouts for an address no page serves — see [Not found](#not-found) |
| `frameAncestors` | own origin | the sites besides its own allowed to frame the application: a list of exact origins, or `"*"` — see [Embedding](embedding.md#who-may-frame-the-application) |
| `visitor` | | `{ issue, claim? }`, the application's routes giving a person who is not signed in a token and claiming what they held — see [Visitors](embedding.md#visitors) |
| `launcher` | | `{ page, label, icon? }`, a corner button other sites add with one script tag — see [The launcher](embedding.md#the-launcher) |

## Pages

The application serves exactly the pages a router it reaches holds, at the
router's address joined with the prefixes of the mounts above it. A link never
publishes a page.

```yaml
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      metadata: { name: todosPage }   # a name lets a link say !ref todosPage
      path: /
      title: Todos
      children:
        - { kind: Ui.Text, text: Open work, style: title }
        - !ref todos
    - !ref reports
  mounts:
    - { path: /billing, router: !ref Billing.invoices }   # a library's feature
```

- Each page is a [`Ui.Page`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): its `path`
  relative to the router holding it, optional `title`, `query` and `children`;
  the `title` names the document and the page's navigation entries and draws no
  heading — every page writes its own as a `Ui.Text` with `style: title`, drawn
  once, at its address and in a surface it is opened in, which draws the
  `title` itself only for a page writing none
  ([the styling contract](styling.md#surface)). The
  application invokes it for every request to its address; the page's
  composites are resolved once, when the page is prepared, unless one answers `delivery: dynamic`.
- At start the application calls each router once with no request, descends its
  `mounts` and builds one table of addresses. Two pages answering the same
  requests — one address, or addresses differing only in the names of their
  [variables](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) (`/plans/{id}`, `/plans/{key}`) —
  stop the start with `ERR_UI_PAGE_PATH_DUPLICATE`, naming both, and one page at
  two places, a router mounted twice included, with `ERR_UI_PAGE_ROUTED_TWICE`.
  `telo check` finds the first inside one router and the routers it mounts
  directly: `UI_PAGE_PATH_DUPLICATE`.
- A link by reference (`!ref todosPage`) carries only the page's declaration; the
  application replaces it with the address it serves the page at when it
  delivers the document, so one page served by two applications is linked at
  each one's address and no served document holds a declaration. A link whose
  page no router holds is `UI_PAGE_UNROUTED` and one naming a router the
  application does not mount `UI_ROUTER_UNMOUNTED`, both found by `telo check`
  in the application's own modules; inside a feature kind a dead link is found
  when the document is delivered: it becomes the error node (a menu entry is left
  out) and `ERR_UI_PAGE_UNROUTED` is logged. The limits of routers are in
  `ui`'s [router guide](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/).
- A page's `query` declares the query parameters its own nodes read; the page
  document carries it, `{}` when none is declared. A parameter whose value its
  declaration refuses reads as absent — a `format: date` one given `oops`
  included.

### Routing

An address opens a page by its segments, on the server — for the shell's
status and the page document — and in the browser, for which clicks are moves
within the application:

- A page path's `{name}` segment takes exactly one non-empty segment of the
  address, percent-decoded, and the page's nodes read it as `params.<name>`
  wherever they read `query`. A literal segment matches only itself.
- Where several pages match, the one with a literal segment first where the
  others have a variable opens: with `/plans/new` and `/plans/{id}` served,
  `/plans/new` opens the first and `/plans/7` the second, across the whole
  application whatever routers hold them.
- An address no page matches — a malformed percent-encoded segment included —
  opens the not-found page.
- A move to another value of a page's variables draws the page afresh, since
  it shows another record: what its forms hold, its listings' loaded pages and
  its open surfaces start again, and no document is fetched. A move that
  changes only the query keeps every node mounted.

### Page width

```yaml
defaults:
  elements:
    page: { width: contained }   # pages keep the look's measure unless one says otherwise
router:
  kind: Ui.PageRouter
  pages:
    - !ref article
    - kind: Ui.Page
      path: /dashboard
      title: Dashboard
      width: full                # this one fills the room beside the navigation
      children: [ … ]
```

- A `contained` page's content is drawn no wider than the look's page measure,
  the `width.page` [design token](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/), and
  centred; a `full` one takes all the room it has.
- A page's own `width` wins; with none,
  `defaults.elements.page.width` applies; with neither, `full`. A page of text or
  a form, where `width.page` keeps lines readable and inputs from stretching,
  writes `width: contained`, or an application of such pages sets it in `defaults`.
  The default is filled by `ui`'s page, which the application invokes with its
  `defaults`, and the page document carries the result as `width` — so one page
  served by two applications can be drawn at two widths.
- The `page` part carries it as `data-width`, and the renderer's own layer
  applies the measure (see [the styling contract](styling.md#tokens)): a theme
  sets the measure through `width.page`, never by a `max-width` on `page`.
- A layout's header and footer follow its own width, else
  `defaults.elements.page.width`, not the page's — see [Layouts](#layouts).
- A misspelt value is `SCHEMA_VIOLATION` at `telo check`.
- An application still writing `pageWidth` loads with `UI_PAGE_WIDTH_MOVED`;
  `telo migrate` writes it as `defaults.elements.page.width`.

## Defaults

`defaults` is a [`Ui.Defaults`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): the application-wide `size` at its top level and one entry per element under
`elements`, each holding the keys that element writes itself. Omitted, `{}` and
`{ elements: {} }` serve the same documents: every control `md`, every page and
layout `full`, every other member its documented default.

```yaml
defaults:
  size: sm                       # a compact application
  elements:
    button: { size: md }
    dialog: { size: lg }         # every dialog, an opened page's included
    drawer: { side: start }
    listing: { rowActionsDisplay: menu }
```

- **To change the look, reach for these in order and stop at the first that does
  the job:** the element's own key, `defaults`, the `tokens` (what a step, a
  colour or a corner measures, for the brand), and last a stylesheet, for what no
  key or token expresses, written against the parts and tokens.
- **The application fills every `null`.** A `ui` controller leaves a member the
  application decides `null`; the App fills it from `defaults` in every page,
  layout, node, opened-page and pane document it serves, so a served document
  holds none and a composite placed in two applications is drawn at each one's
  step. The chains and the entries are in `ui`'s [defaults](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) and sizes guides.
- **`fallbackSurface`** in the [application document](urls.md#the-application-document)
  is the resolved `{ kind: Ui.Dialog }`: the dialog a cold-loaded opened page
  falls back on where what opened it cannot be placed against. It follows
  `defaults.elements.dialog`.
- **`buttonSize`** in the same document is the step of a button outside every
  sized element (a surface's close button, a toast's action):
  `defaults.elements.button.size`, else `defaults.size`, else `md`.

## Layouts

The chrome around a page is a [`Ui.PageLayout`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): a
`header`, an `aside` and a `footer` around the page's own nodes. A router
names the layout drawn around everything in it, and a page never names its
own, so a library's page is drawn in whatever layouts the routers holding it
choose. An inner router's layout is drawn whole where the outer one draws the
page:

```yaml
router:
  kind: Ui.PageRouter
  pages: [!ref signIn]                       # bare: no router above it names a layout
  mounts:
    - path: /                                # adds nothing to the addresses
      router:
        kind: Ui.PageRouter
        layout:
          kind: Ui.PageLayout
          header:
            - kind: Ui.Navbar
              title: Acme
              navigation:
                items:
                  - { kind: Ui.NavigationPage, page: !ref home }
                  - { kind: Ui.NavigationPage, page: !ref reports, when: !cel "'x-role' in request.headers" }
          footer:
            - { kind: Ui.Text, text: Acme Corporation, style: muted }
        pages: [!ref home, !ref reports]
        mounts:
          - { path: /print, router: { kind: Ui.PageRouter, layout: !ref printChrome, pages: [!ref print] } }
```

- A page is drawn in the layouts of every router on the way to it, outermost
  first; a page in routers naming none is drawn with no chrome and no heading.
  `layout: { kind: Ui.PageLayout }` is an empty layout: a layout like any other,
  with an id, that writes no header, aside or footer.
- Regions: the outer header, the outer aside beside the inner frame, the outer
  footer; the inner frame repeats that order, and only the innermost holds the
  `main` landmark. A layout's `width` insets its own header and footer and a
  page's applies to the page; neither inherits from the other.
- The App is the only caller of a layout. Navigation is explicit: a
  [`Ui.Navbar`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) or
  `Ui.NavigationColumn` takes its `navigation` tree, and nothing is derived from
  the routers; a `Ui.NavigationMenu` entry draws another router's menu. Their rules —
  an entry naming a page with no title or with a variable in its path — are the
  navigation pane's own.
- A layout and every pane it holds are evaluated for each request, so a navbar
  follows a sign-in, a session expiry or a role header at the next navigation.
- The width of a layout's header and footer is its `width`, else the
  application's `defaults.elements.page.width`, else `full`, whatever width a page declares.
  Each region insets its content against the box it spans: the header and
  footer against the application's width, `main` against `main`. Beside no
  aside a contained header and a contained page line up; with an aside beside
  `main` the two columns do not, since `main` is narrower than the application.

### How the renderer gets a layout

A layout travels on its own, as the [layout document](urls.md#the-layout-document),
named by an id the [application document](urls.md#the-application-document)
gives each page: `pages[].layouts`, outermost first.

- The renderer fetches a layout document the first time it needs an id, and
  revalidates it with `If-None-Match` in parallel with each page document it
  fetches and when the event stream reconnects. A `304` keeps the layout in
  place; a new `digest` redraws it, so between two pages with the same id
  the header, the aside and the footer stay mounted — a menu does not flash and
  a folded aside stays folded.
- The id is a digest of the place of the first router drawing the layout, so
  every replica answers the same id, two routers naming one declaration share
  one, and two inline layouts have two. A layout with nothing written has an id like any other, and its document
  holds empty regions and no `aside`.
- A `304` is decided by the digest of the document produced for that very
  request, so it never crosses users with different headers.

### What a layout reads

A layout's regions read `request` (`headers`, `ip`, `lang`, `timeZone`) at run time and withhold `params` and `query` (`x-telo-context-withheld`), because one layout is drawn on pages with different variables: a composite placed there reading `params.id` is `CEL_UNKNOWN_IDENTIFIER`, giving that reason. A query view
there still reads the `query` its [`Ui.Query`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) declares itself. A composite and a pane
inside it are resolved once, when the application starts; a pane placed in a
region or a page's `children` is invoked for every request. The structure of
the tree and its references are literal, as for a page.

### Not found

`notFound` names a [`Ui.Page`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) standing in one of the
routers. An address no page serves answers the
[not-found document](urls.md#the-not-found-problem) with the page's `query`,
`width`, `layouts` and `children`, status `404`, so a missing page keeps its
navigation; the page also answers `200` at its own address, as any page does,
and its nodes read no path variable, since an unknown address fills none.
Omitted, `children` is a heading and a sentence naming the address, in the
language of the request, drawn in the layouts of the application's own router.

## Upgrading an application

`UiReact.App` no longer takes `pages` or `layout`, `Ui.PageRoute` is removed and
`notFound` names a page; there is no migration. Move `pages` and `layout` under
`router: { kind: Ui.PageRouter }`, put a page with chrome of its own in a second
router mounted at `/`, and make a custom `notFound` a page. Before:

```yaml
kind: UiReact.App
metadata: { name: app }
title: Acme
theme: !ref UiReact.defaultTheme
layout:
  kind: Ui.PageLayout
  header: [{ kind: Ui.Navbar, title: Acme, navigation: { items: [{ kind: Ui.NavigationPage, page: !ref home }] } }]
pages:
  - { page: !ref signIn, layout: { kind: Ui.PageLayout } }
  - !ref home
notFound:
  - { kind: Ui.Text, text: Nothing here, style: title }
```

After:

```yaml
kind: UiReact.App
metadata: { name: app }
title: Acme
theme: !ref UiReact.defaultTheme
notFound: !ref missing
router:
  kind: Ui.PageRouter                        # no layout: pages here are bare
  pages: [!ref signIn]
  mounts:
    - path: /                                # adds nothing to the addresses
      router:
        kind: Ui.PageRouter
        layout:
          kind: Ui.PageLayout
          header: [{ kind: Ui.Navbar, title: Acme, navigation: { items: [{ kind: Ui.NavigationPage, page: !ref home }] } }]
        pages:
          - !ref home
          - kind: Ui.Page
            metadata: { name: missing }
            path: /not-found
            title: Not found
            children: [{ kind: Ui.Text, text: Nothing here, style: title }]
```

A library's feature of several pages — a kind extending `Ui.Router` — is one
`mounts` entry, with a link or a menu entry beside it if wanted, instead of a
page in the application for each of its screens.

### Icons

A navigation entry's `icon` (a [`Ui.Icon`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)) is drawn as the
`glyph` part before its text. The file is read when the application starts and
served, like every other, under `_telo/ui/assets/<digest>/<name>` by every replica from
boot, the layout document naming it as `{ digest, name }`. The glyph is an empty
`span` whose `--ui-react-glyph` custom property names that address, which the
renderer's layout uses as a mask over `currentColor`: the glyph takes the
colour of the entry's text and none of the file's markup enters the page. A
file that is not an SVG, PNG or WebP image is refused with
`ERR_UI_ICON_FORMAT_UNKNOWN` when the application starts. A chat button's icon is
the same glyph, its file served by the same rule.

## What the browser decides

A node's `visible` is a [condition](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/), a boolean
expression the browser evaluates, and a `Ui.Value` or `Ui.List` names what it
draws; on a page's own nodes they read `query` — the declared parameters, from
the address — in the browser. They never read `request`, which only the server
has: a condition naming it is `CEL_UNKNOWN_IDENTIFIER` at `telo check` and
refused when the application starts. Delivery that depends on the request is
`when:`, below.

```yaml
pages:
  - kind: Ui.Page
    path: /
    title: Account
    query:
      signin: { type: string, enum: [denied, expired] }
    children:
      - kind: Ui.Text
        text: Your sign-in was refused.
        visible: !cel "query.signin == 'denied'"
```

A composite placed with a `visible` is drawn under it; when what it provides has
a `visible` of its own, the page document wraps it in a `box` carrying the
placement's, so both must hold. A `visible` that holds nothing or fails draws
nothing.

### The evaluator

Every delegated value — a `visible`, an enablement `condition`, a `value`, a
column, an address, a call's `inputs`, a query's body, a text's `values` — is
CEL source the page evaluates with the running telo's own engine, `@telorun/cel`,
which `UiReact.App` serves content-addressed and maps in the page's import map.
The renderer bundle holds none of it, so an expression `telo check` accepted
cannot meet a function or a grammar the browser lacks.

- **Compiled once.** Each distinct expression is compiled once per page load, on
  the engine's closure backend, against exactly the libraries `Ui.Renderer`
  names — `base64` and `json` — with their handlers bound. Which roots it reads
  comes from the engine's tree query; no list of reads travels beside it.
- **Roots are typed by their schemas.** `data`, `row`, `values` and the other
  roots are plain JSON; each is put in the representation its schema declares
  once, where an expression reads it, so an `integer` property is an int64
  (`row.count + 1` is an integer). Every binding site passes the schema it
  types its root by (a listing's records, a form's `values`, a call's `input`,
  `result` and `error`, a prompt, a markdown annotation's `row`), and `ui` delivers each
  schema self-contained, references inlined and recursion as local `$defs`. A root
  with no schema (a `list` over rows no model describes) is read as the JSON it is. What an expression yields leaves as plain JSON.
- **`clock` and `locale`.** `clock.now` is one instant, a whole second, read
  through one seam; `locale.lang` and `locale.timeZone` are the application
  document's own language and the zone the server resolved for the request, fixed
  until the document is revalidated, when whatever reads them is drawn again.
  [The page's clock](#time-on-a-page) keeps `clock` up to date.
- **A plain chain is read, not evaluated.** An expression the kernel delivers
  with a `chain` (`row.title`) is read from the roots as it stands, without
  conversion, so a missing step is nothing and not an error.

#### Outcomes

An expression has one of three outcomes. **A value.** **Nothing**: the result is
null, or the expression is a plain chain and a step or the root of it is
missing. **A failure**: any other evaluation error — a missing member inside a
larger expression is a `no_such_key` — or a result its site cannot use. Each site
gives them exactly the answer below; `modules/ui/conformance/` pins the rows.

| Site | Nothing | Failure |
| --- | --- | --- |
| `visible` | not drawn | not drawn |
| enablement `condition` | failing | failing |
| `value` / `time` / `markdown` value, column value | empty | `value-error` |
| `Ui.BoundText` values | formatted as an absent value | the whole text becomes `value-error` |
| a chart's channel over no `row` | null: a mark placed by it is not drawn | why, in place of the chart |
| an end of a scale's `domain` | the data's own | why, in place of the chart |
| `list.rows` | empty list | `value-error` in place of the list |
| `annotations.rows` / `line` | no control | no control; the text stays |
| `annotations.count` | no badge | `value-error` in the badge |
| `timeZone` | the delivered zone | `value-error` for that time, never another zone |
| relation / option `label` | the value's own text | the text `valueUnavailable` |
| relation / option `hint` | none | the text `valueUnavailable` |
| style rule `by` | `default` | `default` |
| `Ui.Component.props` | prop absent | `value-error` in place of the component |
| a prop declared `Ui.RequestTarget` | prop absent | prop absent, `ERR_UI_ADDRESS_UNRESOLVED` in the console |
| `Ui.ComponentLayout.props`, fixed | prop absent | `value-error` in place of the layout |
| `Ui.ComponentLayout.props`, per record | prop absent | that prop absent for that record |
| address `path` / `pathParams` | unresolved, goes nowhere | the same, `ERR_UI_ADDRESS_UNRESOLVED` |
| address `queryParams` | parameter left out | the whole address is unresolved |
| request target, `CollectionSource.basePath` | not sent | not sent; the existing failure is drawn |
| invalidation target | entry skipped | entry skipped |
| query body leaf | member or item left out | not sent; the query draws `failure` with `ERR_UI_REQUEST_FAILED`, no `status` |
| `Listing` / `CollectionOptions` `filters` | reads nothing, silently | reads nothing and draws the `error` part, `ERR_UI_ADDRESS_UNRESOLVED` |
| call, move, toast-call inputs | input left out, record then held to the input model | nothing sent; outcome `ERR_UI_MUTATION_INPUT_INVALID` |
| form `onSubmit.inputs` / `autosave.inputs` | left out, held to the model | nothing sent; the finding is drawn as a `form-error` |
| form `record.key` | existing unresolved error, nothing sent | the same |
| form `initialValues` | address / store / defaults | the form is replaced by its `error` part, `ERR_UI_NODE_INVALID` |

A press always shows a failure: the call's own `failure` tree, or its `confirm` /
`prompt` dialog, shows `error.code` with the message "`<input>`: Unavailable";
`onFailure` runs; a toast call with none of its own posts a danger toast saying
the same. Where only text can be drawn — accessible names, option labels, toasts
— the keyed text `valueUnavailable` stands alone. A literal null is still sent as
written; only an expression's null is nothing. A computed `path` is exact: never
expanded as a template, never a wildcard.

A `value-error` is an inline, quiet marker (no `role="alert"`) showing the `ui`
keyed text `valueUnavailable`; the page around it still renders.

#### Failures in the console

Every failure is logged to the console once per held document, for each distinct
expression and message, with the `expression` and every place the document's
[locations resource](urls.md#locations) says it is written — an expression
written in two places is one entry naming both. The renderer asks that resource
once per document, on its first failure; with no answer in five seconds, or a
failed request, the failure is logged without a place and says so.

## What is evaluated per request

Inside a page's `children` and a layout's regions, each node's `when:` and its leaf values — `text`,
`src`, `alt`, `markup`, `style` — may be expressions, evaluated for every
request against the request — and never against `query` or any other root the
browser holds (`CEL_UNKNOWN_IDENTIFIER`). A destination's address is not
evaluated per request: a link that differs by request is two `Ui.Link`s with
a `when` each.

| Name | |
| --- | --- |
| `request.headers` | the request's headers, lower-case names; a repeated header joined with `, ` |
| `request.ip` | the client's address |

```yaml
children:
  - !ref salaryTable
    when: !cel "'x-role' in request.headers && request.headers['x-role'] == 'hr'"
  - { kind: Ui.Text, text: !cel "'Signed in from ' + request.ip", style: muted }
```

A header may be absent, so test for it with `in` before reading it.

**The tree's structure and its references are literal.** A computed list of
children, a computed list item or a computed `ref` is `REF_SLOT_COMPUTED` at
`telo check` and `ERR_REF_SLOT_COMPUTED` at creation: a composite cannot come
out of an expression. Each composite a page or a layout places is resolved
once, when its holder is prepared, unless it answers `delivery: dynamic`.

A value that does not make a valid node once evaluated — a `style` naming none
of the known styles, a `text` that is not a string — replaces that one node with
an `error` node, code `ERR_UI_NODE_INVALID`, and is logged. The rest of the
page is served. Each node is checked once per request; what a composite
provides is checked once, when it is resolved.

## Languages

Every text the application shows — page titles, node texts, labels, a model's
titles and enumeration labels — is written in the `lang:` of the module that
wrote it. The application translates them through its own `translations:`
block, the one set every surface of the application shares. What the renderer
draws on its own — "Save", the pager, each validation message — is
[`ui`'s own texts](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/), keys of the set
`Ui.Translations`: English with nothing listed, and in another language once its
shipped translation is listed:

```yaml
kind: Telo.Application
metadata: { name: Invoices, version: 1.0.0 }
lang: en
translations:
  catalogs:
    - !ref Ui.polishTranslations
    - kind: Telo.TextTranslations
      lang: pl
      texts:
        - { text: Invoices, translation: Faktury }
```

`UiReact.App` takes no language setting of its own. It serves each request in the
language the HTTP server negotiated for it (`request.lang`: `Http.Server.preferredLanguages`,
then `Accept-Language`, then the application's `lang:`), so a cookie or a
`?lang=` query is chosen with the server's `preferredLanguages`. The same language is `request.lang` in every per-request expression (page nodes, tokens, layouts and not-found nodes), and reading it adds the headers the negotiation used to `Vary`. The server looks
each text up and sends the browser the message it chose, already parsed, with the
language it is written in; the browser formats it — plural forms, placeholders,
numbers — with no catalog of its own. A text with no translation is shown as
written, and a text an expression computed is never looked up.

### Keyed texts

`UiReact.App` names the keyed sets it shows in `x-telo-text-keys` on its
schema root — `[Ui.Translations]`. The application document carries them as
`texts`: under `sets`, per set (by its canonical kind) each key's message in the
request's language, already layered over every listed catalog of that set and
parsed; and under `own`, the set the renderer's own texts are drawn from — the
first set the kind names. A node's keyed text, `{ set, key }`, is drawn from
`sets`; the renderer names no set itself, so a kind extending `UiReact.App`
that shows another library's keyed texts as well names `Ui.Translations` first
and the other sets after it.

The documents carry the negotiated tag as `lang`, the shell as `<html lang>`, and
the server keeps one copy of every document per served language — a thousand
different `Accept-Language` values make no more copies than the application
serves languages.

With more than one language served, every shell, application and page response
carries `Content-Language` and `Vary: Accept-Language`; an application serving
one language sends neither. The application document also varies by `Cookie`, since it
carries the [viewer's time zone](#the-viewers-time-zone). Each document's `Vary` also names exactly the other
request headers its per-request expressions read — a token set's `when`, a
navigation entry's `when`, a page's node's `when` and its values — read
off the expressions themselves: `request.headers.cookie` or
`'cookie' in request.headers` gives `Cookie`, a header name computed at request
time `*`, and an application reading no header adds none. A layout document and a page holding a [pane](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) vary by `*`, since a pane is handed the whole request.

## The viewer's time zone

The application document carries `timeZone`: the zone the server resolved for
the request (`request.timeZone`: `Http.Server.preferredTimeZones`, then the
`telo-time-zone` cookie, then the Application's `timeZone:`, then `UTC`). The
page never overrides it: every `Ui.Time`, one in a list cell included, draws in it
unless it declares its own `timeZone`, so a page and a route agree on the day
by construction. The document varies by `Cookie` (plus the headers
`preferredTimeZones` reads), and its digest moves with the zone.

The browser reports its own zone, the `Intl` one, in the `telo-time-zone`
cookie. The renderer writes it at boot, before its first request, whenever the
cookie differs (`Path=/`, `SameSite=Lax`, 400 days, `Secure` on https), so a
navigation, a plain link and a form post carry it too. The renderer writes the
report before its first request, so every document it holds was resolved with
it; the shell carries no document. When the cookie changes behind an open page
— another tab booting in another zone, or the machine's zone changing — the
documents it holds no longer match what its requests resolve. So the renderer
remembers the report its documents were requested under, re-reports when the
viewer returns to the page (focus, or a restore from the back/forward cache),
compares before every request, and on a difference revalidates every document
it holds once. Those documents are digest-ETagged, so where the application's
own choice still wins, the revalidation is a `304` and nothing redraws.

## What the page draws when a node is wrong

A fault in one node never takes the page with it.

- A `link` whose address resolves to a path starting with `/` is a reference
  into the application. One that would leave it once the browser resolves it —
  `//host`, `/\host`, or either with a tab or a line break inside, which a
  browser drops — is refused where it is written. An address that does not
  resolve at all (an empty path parameter, a result that is no address) is
  drawn as plain text, and `ERR_UI_ADDRESS_UNRESOLVED` is reported once in the
  console ([addresses](urls.md#addresses)). A navigation entry
  whose address does so is shown the same way beside the navigation.
- A click on a link is taken as a move within the application only when it
  leads to an address a page the application declares [opens](#routing). A `link` node to anything else
  under the mount — a file an `Http.Static` serves beneath it — is an
  ordinary browser load.
- Every node is drawn inside a boundary of its own — a page's children, a
  container's children, a filter bar's content, a table's cell. A node that
  fails while it is drawn is replaced by the `error` node; its siblings and
  everything around it stay.
- The application has a last boundary around all of it, so a failure outside
  every node shows the `error` node rather than an empty document.

A custom component's own failure keeps its own codes; see
[the component ABI](component-abi.md).

## Files it serves

Everything under `_telo/ui/assets/<digest>/…` — the renderer and its chunks,
component modules, every stylesheet including yours, font faces, icon files,
and the running telo's CEL engine (`@telorun/cel`, which the import map points
at; an engine written against a generation the renderer does not accept stops
the application at start) —
is read when
the application starts and served from memory under an address that never
changes. Editing one of your `stylesheets` takes effect when the application
is started again, under a new address.

## Listings and filter bars

A [`Ui.Listing`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) is drawn by its
[layout](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) — a table, a list, cards, a board,
a calendar, a timeline, a tree, or a module's own component — and everything
but the drawing is the listing's, whatever the layout:

- **Reading.** The listing executes its layout's read plan (`reads`): one
  read per group value, per shown period and per tree level, each paged by
  `pageSize` and carrying the listing's `filters`, every filter bar around it
  and the viewer's sort, in the order
  [`conformance/listing-reads.json`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) pins.
  While a fixed filter holds nothing, nothing is read.
- **Paging.** Under `paging: pages` a pager keeps the cursors read, so
  previous replays a page. Under `more` a Load more button at the end appends
  the next page; under `scroll` it stays there, focusable, and is pressed by
  itself while it is in view and a further page exists. Under both, only the
  pages near the viewport are drawn — a page out of view stands in at its
  height, unless it holds the focus or an open inline form — so a long list
  stays fast however far it is scrolled. The count shown is the collection's
  `total`.
- **Sorting.** The viewer's sort is the listing's: a table sorts by a header,
  a list, cards, a board and a tree by a sort control above the records, each
  ascending then descending. A calendar and a timeline draw no control but
  still send the sort. A sort or a filter change returns every read to its
  first page.
- **Reloading.** A write, a delete, a row action, `notifyChanged(path)` and a
  mutation's resolved `url` and `invalidates` reload every listing whose
  source has that `basePath` — a templated one as it resolves
  ([invalidation](urls.md#invalidation)) — and every `values: present` filter
  over it. `reloadEvery` reloads the listing on a timer by the same rule, with
  the `values: present` filters over its source: a tick is skipped while one of
  its reads is in flight, none runs while the document is hidden, and coming
  back to it reads once if an interval has passed. A tick, or any reload, that
  fails keeps the records drawn with the failure beside them, unless it is
  refused with 401, 403, 404 or 410: the records of that read go, whatever
  fails next, until an answer comes. A reload keeps
  what is drawn until it answers: it reads the loaded pages again from the
  first, each with the cursor the one before answered, and draws them
  together; with more than 10 pages loaded in a read it reads the first page
  alone, in place, leaving the rest as drawn. A record whose key remains keeps
  its element — its focus, an open inline form and what that form holds — and
  a record a write answered with is drawn from that answer at once, wherever
  it is shown.
- **Related records.** A column over a property whose relation the listing
  presents shows the related record's label, linked where the relation gives
  `to`. The keys of every page answered in one turn are looked up together
  with `in`, in batches of the relation's `pageSize`, each key once; a change
  announced for the relation's source `basePath`, and the listing shown again
  after being hidden, look them up again. A lookup that fails is drawn as an
  `error` node under the records, which keep the labels they had — their keys
  where they had none, or where it was refused with 401, 403, 404 or 410.
- **Moving.** A layout's `move` runs when a record is dragged to another
  board column, calendar day, timeline column or lane, or tree record — or
  moved there through its "Move to" menu (`moveTo`), the keyboard path of every
  drag. The gesture fills `to` and the move's mutation is sent with the
  inputs it binds over `row` and `to`, never a replace through the edit form;
  a 2xx answer reloads every listing over the collection, as a write does,
  and a refusal is drawn beside the record's buttons. A board column and a
  calendar day also offer creating a record holding their value.
- **Compact.** Below the application's breakpoint the `compact` layout is
  drawn when there is one; the reads, the sort and an open form are kept.
- **Empty.** When the reads answer no record, the listing's `empty` node is
  drawn where the records would be.

Each built-in layout draws its records as the [layout
contract](layouts-abi.md) hands them over:

| Layout | Draws | Reads |
| --- | --- | --- |
| table | a data grid, a header per column | pages, as `paging` says |
| list | the records one under another, each drawn with `content` | pages, as `paging` says |
| cards | a grid of cards as wide as `size` says | pages, as `paging` says |
| board | a column per group, headed by its label and its read's `total` (`valueCount`) | each column on its own, by "Load more" |
| calendar | the days of a month, a week or a day, the viewer moving between periods and views | every page of the period shown |
| timeline | bars over a column a day, week, month or quarter — the days of a month, the weeks of a quarter, the months of a year or the quarters of three years — in a lane per group | every page of the period shown, per lane |
| tree | the roots, a record's children under it once expanded; what is expanded is kept across reloads | each level on its own, by "Load more" |
| component | whatever the module's component draws | as its plan says |

Every layout draws the listing's `press` across the whole record — the table
across each row's first cell, the row carrying `data-selected` — and a
record's `edit` stays on its edit button while a press is written.

A component layout's entry is held to the layout contract when the
application starts; one built for another — `ui_react_layouts-2` included —
is drawn as an error node in place of its listing
(`ERR_UI_COMPONENT_ABI_UNSUPPORTED`).

- A listing, a form, a filter bar and an option source read and write their
  `basePath` under the mount, as a query reads its resolved `url`: mounted
  at `/admin`, `basePath: /api/todos` lists from `/admin/api/todos` and edits
  `/admin/api/todos/<key>`. A templated `basePath` is resolved over `params`
  and `query` as a request target is; one that does not resolve sends nothing
  and draws an `error` node (`ERR_UI_ADDRESS_UNRESOLVED`) — in place of the
  listing, at the top of a form, as the failure of a filter's present values
  or of an option source. A write announces the change under the resolved
  `basePath` (and an edit or delete also under the record's own path), which
  is what a query or a mutation's `invalidates` names. A `basePath` read
  through a `Ui.CollectionEndpoint` is the endpoint's resolved path, so a
  write under it reloads every listing and picker over that endpoint.
- An option picker searches only what its source declares: a collection with
  `query.search` is asked `?search=<text>`, a written `{ type: filter,
  property, operator }` pair `?<property>.<operator>=<text>`, and a source
  with neither draws no search input.
- A filter bar shows the filters on one property together: one label, and
  each control captioned by its operator — `from` and `to` for a range
  (`gte`, `lte`), `after` and `before` for `gt` and `lt`.
- A listing's `create`, its record's `edit` and its `press` go where their
  destination goes — usually a page opened in the [surface](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)
  the destination names, a dialog when it names none — and a delete asks first
  in a confirmation. A modal dialog or drawer holds the keyboard focus and the
  page behind it does not scroll. Escape, a close button and a click outside
  close a surface where its `dismiss` leaves them on; Cancel always does, and
  Escape or Cancel a confirmation. Nothing closes a surface while its form is
  being sent.
- A delete the API refuses stays in its confirmation, which shows the refusal
  as an `error` node; the listing and its records are left as they were.
- The browser's autocomplete is off on every control typed into, in a form and
  in a filter bar, unless an input field names an `autocomplete` token. A form
  or a prompt holding one such field, a nested one included, no longer turns
  autofill off for itself.
- A filter chosen from a list applies at once. A yes/no property and an
  enumerated one are chosen from a list whose first entry, Any, clears the
  filter; under the `in` operator the list stays open and any number of its
  entries may be chosen. Text typed into a filter applies when it is committed
  — Enter, or leaving the field — so the listings inside the bar are asked once
  for the value meant.
- A filter over a property whose relation the bar's source presents, or
  with `options` of its own, offers the records of that source by their
  label, a page more as its list is scrolled to its end. Under
  `values: present` it offers only the values the
  [facet request](https://hub.telo.run/module/oci/ghcr.io/telorun/data-model/) answers at the
  bar's `basePath`, under every other filter of the bar and of the bars
  around it but never its own, each shown with its count (`valueCount`);
  related keys are labelled with one batched `in` request per page of values.
  A change announced for the bar's `basePath` reads them again, whether or not
  the bar holds a listing.
- A `date` or `date-time` filter holding a value relative to now — from a
  relative `default` or preset — holds it as `now<±n><unit>` (`now-1day`) in
  the bar, the address and the store, so its preset stays active. Its control
  shows it as it resolves now, on [the page's clock](#time-on-a-page). A read resolves it in the zone the page is
  delivered in, never the device's, when it asks for a first page — of a listing read, of a reload cycle (every
  loaded page of the cycle sends that one value), of a grouping's or a
  filter's present values — and every later page of that sequence sends the
  same value, since its cursor was issued for it. With more than 10 pages
  loaded, the first page a reload reads alone keeps the value the pages drawn
  were read with.
- A filter under `absent` is a switch: on sends `<property>.absent=true`, off
  sends nothing. Two filters on one property are captioned by operator, the
  `absent` one with `operatorAbsent` (`Manager is`, `Manager not set`).
- A bar with a search draws it first, in the placements that draw controls: a
  typed box labelled by the text `searchFilter`. It is held under `search` in
  the bar's state (`_telo.f.<key>.search` in the address), sent as `search=<text>`,
  and follows `apply`, Reset, defaults and `pinned` as any filter does; under
  `summary: chips` it is a chip worded by `searchChip`. A preset that sets a
  `search` is active exactly while the bar holds that search and the preset's
  values. A bar reads `show`, `controls` and `summary` from the placement it
  draws — its `compact` one below the breakpoint. A placement this renderer
  does not draw is drawn as the bar above the content.
- `Ui.SearchBoxPlacement` is drawn as one `search-box`: a chip (`search-token`)
  for the search and for each filter holding a value, in the bar's order,
  then the `search-input` — the [`Combobox`](controls-abi.md#combobox) control,
  so a theme set's layer stack draws the list too. The list is sectioned:
  presets and fields for an empty box; for typed text the search
  (`searchChip`), a `filterChip` entry per field the text can be a value for
  and the fields it begins; after a field prefix (`status:`) that field's
  values, checkable under `in` with the held ones checked. A relation's
  records come through its `search` after the typing pause, and under
  `values: present` only the values the facet request answers, with counts, under
  the bar's search. Text of the form `<property><operator><value>` is read
  as a token by the [typed-token conformance rows](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/):
  Enter commits it as one chip that replaces what its filter held. One that
  cannot be a value stays as text, with `data-reason` on the `search-box`,
  and sends nothing. The focus never leaves the input: arrows move the
  highlight (the first entry starts highlighted), Enter takes it, Escape
  closes the list, and Backspace in an empty box removes the last chip, which
  clears that filter or the search. Presets and fields are offered in the list,
  so no `filters-presets` is drawn; under `apply: button` the Apply button
  stands beside the box.
- Edit, delete and the pager are icon buttons; each is named for a screen
  reader and shows that name on hover and on keyboard focus.
- A value whose model property declares `format: uri` or `uri-reference` is
  drawn as a link showing the value, in a table layout's cell, in a `list` node and
  in a `value` node. The value must be an address [a `link` node may
  hold](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): an app-relative path, which leads
  under the application's mount as a `link` node's does, or one starting
  `https://`, `http://` or `mailto:`. Anything else — `//host/x`,
  `javascript:…`, a path with a tab in it — is shown as plain text. A link
  to a page of the application moves within it. Any other — a file served
  under the mount (`/files/report.pdf`), another site, a mail address —
  carries `target="_blank"` and `rel="noopener"`, so it opens beside the
  application and what the page holds stays.

### Inline fields

A table column written with a `field` draws that field's control in every row's
cell; a list, card, board, calendar, timeline or tree record draws its layout's
`fields` in a `row-fields` element ahead of its `row-actions`. `rowActionsDisplay:
menu` folds the row actions only, never a field, and a field never sits inside a
record's `content`. A field is drawn by the control a form draws it with, named
by its label as its accessible name; a table has no label beside it. The control
is typed and held by the property of the collection's `schemas.update` the
listing node carries as `update`, not by the listing's own `schema`.

- A control that reports a commit — a text box, a number, a date, a slider —
  sends when it is committed (Enter, leaving the box, letting go of the slider),
  and Escape gives up what was typed. Any other control sends when it changes.
- An `object` or key–value field takes more than a cell holds, so it is drawn as
  a button showing the property's value as text (`row-field-trigger`; its label
  while the property is empty): an object's members as `title: value`, a map's
  entries as `key: value`, the first three and a count of the rest, the same text
  every value drawn as text takes (`ui`'s `conformance/presentation.json`). It is
  named by the field's label then that text. The button opens a popover holding
  the field as a form draws it. It sends when the popover closes holding a changed value its model
  accepts; a value the model refuses keeps the popover open with the issues
  drawn, and Escape closes it, giving the changes up.
- A write is `PATCH <basePath>/<key>`, `application/merge-patch+json`, with one
  member: the property — for an object only its members that changed, a removed
  member or map entry as `null`, as in `{ "address": { "city": "Bergen" } }` —
  or `null` for an emptied value. Nothing is read first.
  It goes through the application's [write order](#mutation-calls), naming the
  record, so a tick followed by an untick, or an inline edit after a row action
  on the same record, is sent in order. `If-Match` is sent only while a node
  reading the record is shown.
- A success announces the record's address and the listing's path, so every list
  over the collection reads again; with more than ten pages loaded, a record
  beyond the first is replaced from the write's answer. Where the answer holds no
  record (`204`) the control keeps the value entered until the listing reads it.
- While a write is awaited the control shows the entered value and its
  `row-field` carries `data-pending` and `aria-busy="true"`; it is never disabled
  and keeps the focus. The `saving` text is drawn beside it.
- A refusal puts the control back. A 400 issue naming the property is drawn on
  the control (`data-invalid`); a `412` reads the record and the listing again;
  any other failure, and a write dropped behind one that did not succeed
  (`ERR_UI_REQUEST_NOT_SENT`), is drawn as the row's failure. A field shows only
  the first of its writes that did not succeed.
- Where a field's `visible` does not hold over the record, a table cell draws the
  column's value as text — the option's label for a choice or a picker — and a
  record leaves the field out.

### Row actions

A listing's [`rowActions`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) — and a `list`
node's, drawn the same way in a last cell of each row — are text buttons in
each row, showing each call's `label` in the order declared, before edit and
delete. A [`button` node](#buttons) and a markdown node's
[annotations](markdown.md#annotations) run their calls the same way.

- Written `rowActionsDisplay: menu`, or `auto` where the listing's own width
  does not give the buttons room, they are folded with edit and delete into
  one `row-menu` button per row opening a `Menu`; a call whose condition
  does not hold is a disabled entry whose hint is the message of the first rule that fails. `auto`
  is judged once for the listing, in the container the records are drawn in
  and never the viewport, before the page is painted and again whenever that
  container is resized or the records or actions change.
- A press sends the row's bound record at once — the mutation's `method`, as
  JSON, to its `url` under the mount, [as every call does](#mutation-calls). The
  record is read when the button is pressed.
- A row is one entry: until its press is answered — or while it is held behind
  an earlier write naming the row's record — every
  row action and the delete button of that row are disabled, and a press on
  one sends nothing; the pressed button carries `data-state="submitting"`.
  Other rows stay usable, and so do edit, the create button, sorting and
  paging. While a delete is being sent, every row action is disabled.
- An entry's `enabled` — a list of rules, each a `condition` and a `message` —
  makes its button [unavailable](#unavailable-controls) while a rule's
  condition does not hold over the row and the roots in scope (a condition that
  holds nothing or fails does not hold), the message of the first that fails
  being its reason. A call whose inputs fail sends nothing and ends as `ERR_UI_MUTATION_INPUT_INVALID`.
- An entry with `confirm` asks first, in the confirmation a delete uses: the
  question is its title and its button carries the call's `label`. Cancel or
  Escape sends nothing.
- An entry with `prompt` opens that confirmation on the press with the prompt's
  fields under the title, each the control a form derives for the property. Its
  button reads the entries as `prompt` in the call's `inputs`, so the record
  sent is the bound inputs, the entered ones among them; [Enter in a
  box](#forms) does the same. The entries are held to the prompt's `model` before anything is
  sent: a value it refuses marks its field, and the record built from `inputs`
  is then held whole to the mutation's input model — one it refuses is named
  under the fields, and nothing is sent. What was entered is kept until the
  dialog closes.
- Once the write succeeds the confirmation closes, the call's `result` tree —
  when it declares one — is drawn in place of the button (`mutation-result`),
  and its `onSuccess` effects run. The listing then reloads every listing on
  the page over the same `basePath`, and draws the record from the answer when
  that answer is the record; the answer stays while that record's key is drawn. In a list it stays as long as the answer the list is
  drawn from.
- An operation that fails reloads nothing. With a confirmation open, the
  refusal is shown in it as an `error` node: its button sends the record again,
  and Cancel dismisses it; an entry with `prompt` shows a 400 as a form does
  instead. Otherwise the call's `failure` tree is drawn beside the button
  (`mutation-failure`), and the next press clears it.

## Forms

- **A failed save** is drawn beneath the fields, after the submit button: a
  record form's `error` node where a mutation form draws its `failure`. A record
  key that is not there to read (`ERR_UI_ADDRESS_UNRESOLVED`) is drawn above the
  fields, since nothing can be sent.
- **Enter.** Enter in a box — text, password, number, date or parsed text, at
  any depth — submits the form once, with what was just typed: its record write
  or its `onSubmit`, on the same path as the button, so a record the model
  refuses is marked and not sent, `confirm` asks first, a failing `enabled`
  sends nothing, a pending submission takes no second and parsed text is read
  first. It never presses Cancel, Reset, Retry or Show password. In a
  [prompt](#row-actions) it does what the dialog's button does. A form with
  `autosave` only saves, even beside an `onSubmit`, and a form with no write
  only commits. Enter that ends or confirms an input method's composition
  submits nothing, and a held-down Enter submits once. The trigger is a box's
  control reporting `onCommit` during the press, so a control using Enter for
  something else keeps it: a text area breaks the line, a box of tags adds the
  item, lists, sliders, pickers and date ranges keep their keys. A date-time or
  time box is left to the browser. Filter bars, the search box and inline fields
  have their own Enter.
- **Passwords.** A string property with `format: password` is entered in a
  `PasswordInput`, masked, wherever it is entered: a form, a prompt, a nested
  record, a key-value row, an inline field, a filter. The eye over its end
  (`field-reveal`, named `showPassword` / `hidePassword`) shows the text and masks it
  again, keeping what is typed; it submits nothing. A document
  (`contentMediaType: text/…`) that is also a password is a password box.
- A list property is entered whole. One whose `items` declare `enum` is a
  group of options, any number of them chosen, and the list sent holds the
  chosen values in the order the model lists them. Any other list of scalars
  is typed one item at a time — Enter, a comma or leaving the box adds what
  was typed, each item has a button that removes it, and Backspace in the
  empty box removes the last — and each item is sent as the type `items`
  declares: a number for `number` / `integer`, in a number box.
- A list with nothing in it is left out of the record, and an edit page opens
  with the record's list in the control.
- In the page, a list is checked as a list and each item against the scalar
  keywords of `items`; the first item refused marks the field, and its
  control (`data-invalid="true"` on the group of options or the box of tags).
  An item typed twice is kept once.
- **Live validation.** What the model refuses of a field is shown as values are
  entered, once the field has been touched, and of every field on a
  submission — the keywords of the interpreted profile, a `date` or `date-time`
  `format` included (only RFC 3339 text of that form holds); any other is the API's.
  A 400 problem's issue (`data.issues`) lands on the field whose property is
  the first segment of its `pointer` after `/body` (`/body/period/from`
  reaches the date range entering `period`), worded from its `keyword` and
  `params` by the same validation texts the browser's own validation uses, and stays
  until that field changes; one no shown field enters is shown under the form.
- **Field kinds.** An input field draws the control it names: `select` a list
  (several values for a list property), `options` side by side, `toggle` a
  switch (off sends `false`), `slider` between the property's `minimum` and
  `maximum`, `tags` typed items; `auto` derives one as above. A choice draws
  its source's options in a list or side by side, reading the next page as the
  list scrolls to its end (side by side, a `More` button). A list
  property chosen from a list (a choice with `auto` or `select`, an input field
  with `select`) draws the chosen values as removable chips, in the order chosen,
  before a box typed into to find more: a source that searches is sent the text
  after the typing pause, any other is narrowed over what was read, by label and
  hint, and a further page is the list's last entry, `More`. After typing, the
  first option whose label or hint holds the text is highlighted unless it is
  chosen already. Enter picks the highlighted option; with none it sends at once
  a search not yet sent, and it submits the form only with the list closed and
  nothing typed. Backspace in the empty box removes the last chip (one held to
  clear the text stops there), and the Left arrow moves onto the chips. An
  option's `hint` is drawn under its label in a list and side by side, never in
  a select's trigger or a picker's chosen values. A picker shows the
  chosen values as their labels, linked by the source's `to` under the
  address rule, and opens its surface to search — after the typing pause, or at
  once on Enter, an answer to an older search discarded — and to choose from a
  list that reads one more page per scroll to its end. A date range — a
  field's or a bar's filter — draws arrows stepping it around a trigger
  showing it, which opens a panel in its surface: the pinned presets, every
  preset with a search, a pin and the default, the two dates typed and a
  calendar. A preset is on while the range holds it by name; one that cannot
  be chosen today is focusable, disabled, its reason in a tooltip. A start
  after the end blocks the submission and a range longer than
  `warnLongerThan` is warned of. Today is the page's server clock in the
  delivered zone; a field resolves a preset when one is chosen and again each time
  it is sent, or a query or a listing following its form reads.
- **File fields.** A `file` field draws `FileInput` and holds the files picked in
  the form, never read back from the address or a store and never started from
  `initialValues`; `values.<property>` carries them unchanged — a `File` for a
  single-file property, a list for a list property. What a pick or a drop
  admits is the same in every renderer (`conformance/file-admission.json`):
  a file's media type is the one its extension maps to in Telo's extension
  table, else the browser's non-empty type, else none — and a file with none is
  admitted, the server judging. Each file is checked against the field's
  `mediaTypes`, then `maxBytes`, the first failure its one finding; passing
  files are appended up to the model's `maxItems`, each beyond it refused
  under one `maxItems` finding, and a single-file field replaces its file by a
  passing one and keeps it through a failing file or several at once. The
  refusals are worded by `ui`'s validation texts, drawn after the model's
  findings with the control marked invalid until the field's next pick, drop or
  removal or until the form's values are replaced, and never block a submit.
  The picker is filtered by the media types and every extension the table maps
  to them; an entry with none, `*/*`, or no `mediaTypes` sets no filter.
- **The window's drop.** While any file field is drawn the renderer listens, once
  for the document, to files dragged over and dropped on the window, and takes the
  browser's default of opening a dropped file; with none drawn it attaches
  nothing and intercepts nothing. A drop on a field goes to that field; one
  anywhere else goes to a field of the topmost interactive layer — the open
  modal's, an open prompt's winning, else the page's; a field hidden by
  `visible` is not one — the one holding the focus, else the one used last,
  else the first in document order, which draws its drop mark (`dropping`)
  while files are held over the window. Only drags carrying files are handled,
  and a drop an element already took, as `Ui.Chat`'s message box does, is left
  alone.
- **Option sources.** Every request sends the source's `pageSize` as `limit`.
  While a filter the source reads from `values` holds nothing, it reads and
  offers nothing; when one changes it reads from its first page again. A
  chosen value with no label in hand — the record being edited, a default, a
  kept value — is labelled by requests filtering `value` with `in`, at most
  `pageSize` values each, under the source's current filters; a value they do
  not return is dropped, which is also how chosen values are held to a
  changed filter.
- **Groups** are drawn as `field-group` sections, label and description first,
  around their fields; a hidden group's fields are hidden fields.
- **Kept values.** A form with `state` starts from the record it edits, else
  the address (`_telo.v.<key>.<property>`, each value as its JSON), else the
  store (`telo.ui:<mount>:v:<key>`), else the model's defaults and each date
  range's initial preset. Every change of a kept property is written to both,
  the address replaced and never pushed; values read back are held to the
  interpreted profile and the current fields, and to their option source.
  A password is never written to either: a password property is not kept, and
  one inside a nested record, a row or a variant is left out of the value kept.
  The stored entry is merged property by property, so an entry keeping fewer
  properties leaves the others another entry of the key keeps. Every form and
  open prompt mounted in the document under the same key, keeping a
  property in the same place — the address, or one store — follows a change
  another makes to it, unless it is editing a record; another tab, and a
  prompt opened later, sees it when it next mounts: `author` entered in one
  form opens the next form of the key holding it.

## Mutation calls

Every place that runs a [`Ui.Mutation`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) — a row, a
`button` node, an annotation, a layout's move, a form's `onSubmit` and its
`autosave` — sends the same request, in one order.

- A press sends the mutation's `method` to its `url`, resolved over `input` and
  put under the mount (mounted at `/admin`, a url `/api/reports` is sent to
  `/admin/api/reports`). `POST`, `PUT` and `PATCH` send
  `content-type: application/json` and the record's properties that hold a
  value, less the ones the url `consumed`; `{}` when none remain. A mutation
  whose `contentType` is `multipart/form-data` sends a multipart body instead,
  built by the renderer under a boundary of its own
  (`content-type: multipart/form-data; boundary=…`): one part per property that holds a value — a
  file a file part named by the property, carrying its name and the media type
  worked out as above (`application/octet-stream` when none), a list of files or
  scalars repeated parts in list order, a string a text part, any other value one
  `application/json` part holding its JSON text. There is no upload progress;
  a long upload holds only the writes naming a path it names. `DELETE`
  sends no body and no content type. A url that does not resolve sends nothing
  and draws the `failure` tree with `ERR_UI_ADDRESS_UNRESOLVED`. The record is
  judged against the mutation's input model first: one it refuses is not sent.
- A call takes no other press until it answers. Every write of the application
  — a row's, a button's, a move's, a form's `onSubmit`, `autosave` and record
  write, a listing's delete — goes through one order the page shell owns, an
  opened page's included. A write names a `PUT`, `PATCH` or `DELETE`'s url path,
  each `invalidates` entry not reading `result` (a `*` / `**` one as its
  pattern), and, made on a listing's record, the record's `<basePath>/<key>`; it
  is held while an earlier write naming an equal, matching or overlapping path
  is in flight or held, and sent once each of those succeeded (a 2xx). A 4xx
  drops every write held behind it, directly or not, unsent; so does no answer
  or another status, which also announces the write's paths, with a listing's
  own, as a 2xx does. A dropped write draws its writer's failure,
  `ERR_UI_REQUEST_NOT_SENT` with no `status` and the `requestNotSent` text, and
  runs its `onFailure`. A write whose record fails its schema, or whose url
  does not resolve, when its turn comes sends nothing: it is neither refused
  nor unknown, so the writes held behind it go on and nothing is announced.
  A `PATCH`, `PUT` or `DELETE` carries `If-Match` only
  while a query node reading its path is shown — the `ETag` of the latest
  answer there, kept while such a node is mounted and dropped with the last — but
  a form's, to the record it starts from, always carries
  [its own](urls.md#invalidation); and
  one waits for a read of its path in flight, held behind another write or not. The rows are `ui`'s
  `conformance/write-order.json` and `conformance/merge-patch.json`.
- A success draws the call's `result` tree (`mutation-result`) over `result`, the
  record sent as `input` and, on a form, what it holds now as `values`. Its body
  is read only when that tree, an effect or an `invalidates` entry reads
  `result`, and must then be a JSON object the declared answer model accepts;
  any other body, an empty one (a `204`) included, is a failure
  `ERR_UI_RESPONSE_INVALID`. A 2xx nothing reads is a success whatever it holds.
- Anything else draws the `failure` tree (`mutation-failure`) over `error` —
  `status`, absent when nothing answered; `code`, the problem body's `code`,
  else `ERR_UI_UNAUTHORIZED` for a 401, `ERR_UI_FORBIDDEN` for a 403 and
  `ERR_UI_REQUEST_FAILED` for anything else; `message`, its `detail`, else the
  renderer's own text for the status — and `input`. A 400 also marks the fields
  its `data.issues` name, on a form or a prompt, each worded from its `keyword`
  and `params` by `ui`'s validation texts, every other issue under the fields.
- **After a success, in this order:** the call's own answer is drawn; the
  resolved `url` path and each resolved `invalidates` path are announced (an
  entry that does not resolve is skipped and reported in the console), and every
  query reading exactly one reads again ([invalidation](urls.md#invalidation));
  then the call's `onSuccess` effects run in the order written, each after the
  one before has happened. The page shell runs them from the request's answer,
  not the component that made the call, so they still happen once the surface
  that held it has closed. An effect that is a destination goes within the
  application to an address a declared page opens, by a full load to any other
  app-relative address, by replacing the page for an `https://`, `http://` or
  `mailto:` one; an opened page is followed to its own address. An address that
  does not resolve goes nowhere.

### Form writes

A form without a `record` runs its writes through the same calls.

- **`onSubmit`.** The submit button, labelled with `onSubmit.label` (the text
  `save` when none is written), is [unavailable](#unavailable-controls) while a rule of its `enabled` does
  not hold, the first failing rule's message being its reason. A press judges the record against
  the mutation's input model — an invalid one sends nothing and marks the
  fields — then flushes `autosave` and waits for it, and is not sent if that
  fails. With `confirm` a confirmation asks first. The answer is drawn beneath
  the fields. After a success the order is: the write's `result`, then
  `afterSubmit`, then the form's `onSuccess` effects, over `values` and `result`
  — the mutation's answer, or after a record editor's default write the stored
  record the collection answered with (held to the collection's model; one it
  refuses is `ERR_UI_RESPONSE_INVALID` and nothing follows).
- **`autosave`.** Sent as the values settle — a choice or a commit at once,
  typed text after the typing pause or `debounce`, the page becoming hidden
  sending a waiting write — when the record is valid, differs from the newest
  acknowledged one and is not the one in flight. A change made meanwhile is held,
  the newest replacing older, and sent when the pending write answers, unless
  that is a `412`; no write
  is aborted or reordered, and a write held in the order takes every change
  made while it waits and goes once. A read again of the draft with no write
  pending moves the baseline to the draft read, and never sends again a write
  that failed. Each write to the draft carries the
  [form's own validator](urls.md#invalidation). A write dropped behind one that
  did not succeed is a failure: the form stays unsaved and sends nothing until a
  value changes. The form is `data-state="submitting"`
  while a write is in flight or held, its answer region carries `aria-busy` and
  the `saving` part is drawn beside it. A failure draws the `failure` tree and a
  `retry` button, lasting until the next change or that button; nothing is
  retried automatically. A `412` to a write of the form at the path its query
  reads is a refusal, `onSubmit`'s included: what was held is dropped, and while
  a save would overwrite a change to a field typed in, nothing is sent but by the
  button or a submit, the failure drawn throughout. Once nothing would be
  overwritten the newest record is sent by itself, once, or nothing where it
  equals the draft read. A submit whose own flush is refused sends nothing more
  until pressed again. The pinned rows are `ui`'s `conformance/form-writes.json`.
- **Findings.** A finding of a write's input model lands on the field a bound
  input names as exactly `values.<property>`, shown after the form's own, each
  wording once; any other is drawn in that write's answer region.
- **Unsaved.** A form with `autosave` is unsaved while its record differs from
  the acknowledged one or a write is waiting, in flight or failed; leaving asks
  with `unsaved: confirm`, "keep editing" leaving the write to send, "discard"
  dropping it.
- **One record per form and page.** A form placed twice shows and edits one
  record; the renderer keeps its settled, valid record per form `id` and page,
  as the `form` root of every [query](urls.md#queries) and
  listing that names it.

### Buttons

A [`button` node](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) is a `button` part labelled with its
call's `label`, drawn as its `button` display says — text, a glyph beside its
text, or a glyph alone named by `aria-label` — and styled by its `style`. A
press runs the call as a [row action](#row-actions) does, with the inputs it
binds read over the roots in scope when it is pressed: at once, or through its
`confirm` question and its `prompt`. Until it is answered the button is
disabled and carries `data-state="submitting"`; a success draws the call's
`result` tree in its place (`mutation-result`) and runs `onSuccess`, and a
failure draws the `failure` tree beside it (`mutation-failure`), or in the open
confirmation. Its `enabled` makes it [unavailable](#unavailable-controls) while a rule's condition does not hold.

### Unavailable controls

A button whose `enabled` fails is not given the `disabled` attribute, which would
take it out of the keyboard's reach and its reason out of a screen reader's: it
carries `aria-disabled="true"` and stays focusable. Pressing it does nothing —
not the pointer, not Enter or Space, and not the form submission Enter in a field
makes — and its reason, the message of the first rule that fails, is the text of
a `Tooltip` the control opens on hover (after the tooltip's own delay) and on keyboard focus,
linked to the button by `aria-describedby` while it is open. Nothing is drawn
beside the button. A button drawn as a glyph alone keeps its name as its
accessible name and shows the reason in place of it as its tooltip. The same
button stays the same element when its reason comes and goes, so it keeps its
focus. A press that is under way, or a place that says a button cannot be pressed
at all, still sets `disabled`. A theme styles the state with
`[aria-disabled="true"]`, and leaves the pointer to the button, since the
tooltip needs it.

## Time on a page

A page reads the time from the `clock` root, never `now()`: `clock.now` is the
server's clock as the page estimates it, in whole seconds, and the viewer's date
is `dateIn(clock.now, locale.timeZone)`, the browser's twin of a route's
`dateIn(clock.now, request.timeZone)`.

- **One tick.** The page has one tick, on each whole second of the corrected
  clock, running only while a site on the page reads `clock` or draws a relative
  time (a relative `Ui.Time`) and the document is visible. With no such
  site nothing is scheduled.
- **Re-evaluation follows the read.** A place reading `clock` is evaluated once per
  tick and drawn again only when its result changed, so a place over
  `dateIn(clock.now, locale.timeZone)` is evaluated every second and drawn at
  midnight. There is no shortcut by date, which would need a table of functions.
- **A place.** A place is the smallest component that evaluates delegated values
  and draws them: one node, one list or table row, one call control or row menu,
  one form's submit button, one form's set of fields (the `visible` of each field
  and group), one field's label and description, one markdown node, one component,
  one component layout (which takes every record as one set of props), a `menu`
  node, a `command` node, a `tabs` node, a press (its `label` and `to`), a call's
  confirmation, a toast, a filter bar, a navbar and an aside's label. A call's
  control and a row menu draw an entry's rules, its label and its reason. A place registers once
  if any value it draws reads `clock`, and its result is the list of outcomes —
  a value, nothing, or a failure by its message — of every clock-reading value it
  drew (a rule's message values, a `rowStyle`, a column `style`, a `visible`, a
  `to` and a `press` included), each over the roots it was drawn under. A tick
  draws it exactly when that list differs, and draws no other place: a place
  never registers for values another place evaluates, a result is always known,
  and a relative `time` keeps its text as its result. Two draws with equal
  outcomes behave alike, so an answer drawn over a list's or a markdown text's
  rows lasts as long as the rows' outcome is the same, compared by value. A
  query's address and body, and a listing's or an option source's filters,
  register too: what they read is requested again only when the evaluated request
  changes, so a filter over the day is read again at midnight, not each second.
- **One batch.** Every site a tick reaches is evaluated in one batch, in one
  animation frame, over one instant: the one the tick pinned, which every
  evaluation of the pass reads, and which a press reads, up to a second old.
- **Hidden content.** A site under content whose `visible` is false is not
  evaluated by the tick; it is read when the content is next drawn. The tick
  pauses while the document is hidden, and its return to view runs one batch.
- **Skew.** The page estimates the server's clock from the `telo-clock-now`
  header of the documents it fetches anyway — the application's, each page's
  and each layout's, whatever the status — and reads no `Date`. The header is
  the server's instant as it sent the reply (milliseconds), so a sample gives
  `offset = now - (sent + received) / 2`, wrong by at most half the round trip
  plus a millisecond. The sample with the smallest round trip is kept, unless a
  new one's range does not overlap the kept one's, which replaces it whatever
  its round trip; the offset is applied only when it exceeds that uncertainty.
  A device clock an hour wrong therefore changes nothing a viewer sees, and an
  answer with no readable header leaves the clock alone.
  `modules/ui/conformance/clock.json` pins the cadence and the estimate.
- **Relative values.** A relative `time` node, a date filter's relative value
  (`now-1day`) and a date range's presets count from the same clock.

## Times

A [`Ui.Time`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/), standing alone or in a list cell, draws a
`time` part. A value shaped as a date (`2026-11-05`) or a date-time (RFC 3339)
is a `<time>` whose `datetime` is the machine-readable time — a date-time in
UTC. `relative: true` draws it relative to now in the page's language
(`3 hours ago`, `yesterday`, `in 2 weeks`; a date by calendar days in the
time zone it is drawn in), its exact date and time in `title`, and draws it again
on [the page's clock](#time-on-a-page), when the words change, while it
is shown and the document is visible. `relative: false` draws the date, or the date and
time in that zone, in the page's language. The zone is the node's own
`timeZone` when it names one, else the application document's `timeZone`
([the viewer's time zone](#the-viewers-time-zone)), never the browser's. A value of any other
shape is drawn as its text in a `span`, and nothing is drawn for no value.

A `list` node's `rowStyle` is on each `table-row` as `data-style` and a
column's `style` on each of its `table-cell`s, both read over `row` and the
roots the list is drawn under.

## Surfaces

- **Compact.** One breakpoint for the whole application: while the viewport is
  narrower than `compactBelow`, a surface that declares `compact` is drawn as
  that dialog or drawer instead, and the `app` part carries
  `data-compact="true"`. The address is unchanged, so a link opens the same
  form at any width. A surface open when the viewport crosses the breakpoint
  is swapped in place: what was entered stays.
- **Address.** A surface declared with `address` keeps what is open in the
  page's query, under [the open key](urls.md#the-open-key).
- **Opened pages.** A destination opening a page draws that page — the
  document a move to its address fetches, so a page no router of the application holds
  draws the not-found page — in the dialog or drawer it names, titled by the
  page's title, else by the text or label of what opened it. The shell holds
  one opened page: opening another replaces it and takes its history entry, a
  destination moving somewhere from inside it moves the application and closes
  it, and Escape or its close button closes it and gives the focus back to what
  opened it on the page beneath. Its address is kept under
  [the open key](urls.md#the-open-key), and what its own nodes would write into
  the address is kept in memory. A popover is anchored to the pressed element,
  an inline surface drawn in line after it (under the record in a listing), a
  panel beside the nearest composite holding it; on a cold load the surface's
  declaration stands in for what opened it (see [the open key](urls.md#the-open-key)),
  and where none can, and on a narrow viewport, the surface's `compact` is
  drawn, else a dialog.
- **A form's lifecycle is its own.** `afterSubmit: close` closes the surface
  its page is open in (on a page of its own the form stays, saved), `keep`
  leaves it with its values and `again` returns it to the values it started
  from — a fresh record on a create page, the saved one on an edit page. A
  form starting from `initialValues` starts again, the question asked first,
  when the resolved address of the query those values come from changes; a
  read again at the same address keeps it and what was typed, every field the
  viewer has not changed taking the new value. The write is a `POST` to the record's `basePath`, or with a
  `record.key` a merge `PATCH` of what the viewer changed under
  `<basePath>/<key>`, carrying the
  [form's own validator](urls.md#invalidation): the `ETag` of the read its values
  are based on, so a save over a change to a field typed in, or one the form has
  not read yet, is a `412`. A field left alone keeps the value read exactly and
  is not named, unless the model refuses that value.
- **Unsaved input.** Under `unsaved: confirm`, a form that holds unsaved input
  — wherever it is placed — asks before anything closes it: its own close button, Escape, a click
  outside or Cancel; the navigation, a link, or a component's `navigate` to
  another page; and the browser's back and forward buttons, whose step is
  undone while the question is open and replayed if the user leaves. Leaving
  the document raises the browser's own prompt. The question is drawn as the
  delete confirmation is.
- **After a submit.** `close` closes the surface, `again` returns the form to
  the values it starts from — the record it edits, else the model's defaults
  and each date range's default preset, never what its `state` keeps, which is
  the record just saved; a property under `parameters` is what the page's address
  says — for another record, `keep` leaves it open with
  its values, what was typed or read while the submit was in flight included; the
  list reloads in each, and a create returns it to its first page.
- A popover is anchored to the button that opened it. `start` and `end` follow
  the document's direction.

## Event stream

`_telo/ui/events` tells the page which renderer the server holds. A stream that
cannot be started has its connection closed, the failure being the error of that
request's record; one that cannot be released when its client leaves is logged by
the application.

The page reopens the stream itself every 2 seconds when the browser has given up on it (an answer that was not a stream, such as the `503` of a server still closing), and a second `hello` on the same page revalidates every document it holds by digest and redraws what changed in place; a `hello` naming another `bundle` reloads the page.

Under `telo run --watch` the page also cancels `telo:live-reload`, the event the server's live-reload script raises when a new generation is serving (`modules/http-server/docs/live-reload.md`), and runs the same revalidation: mounted state and unsaved form input survive, the `unsaved: confirm` guard raises no leave prompt, and the page reloads only when `bundle` differs.

## Look

```yaml
theme: !ref UiReact.defaultTheme
tokens:
  - tokens: !ref acmeBrand
    when: !cel "'x-tenant' in request.headers && request.headers['x-tenant'] == 'acme'"
  - tokens: !ref defaultBrand
stylesheets:
  - !module-path ./console.css
```

`theme` is how every screen looks and which controls it is drawn with; it is
the same for every request. `UiReact.defaultTheme` is the built-in look, and
any [`UiReact.Theme`](theme.md) — one another module publishes, or one written
beside the application — takes its place with no other change. An application
with a look of its own declares a theme holding only stylesheets:

```yaml
theme:
  kind: UiReact.Theme
  stylesheets: [!module-path ./look.css]
```

`tokens` is the brand over the theme — `width.page` among them, the measure of
a contained page — and may follow the request: in a list,
the first entry whose `when` holds — or that has none — is used; if none
holds, the theme's own values apply. `when` reads the same `request`, and the
headers it reads join the application document's `Vary`.

What the page loads, in cascade order: the renderer's layout, the mechanics of
each control in use, the theme's token values, its stylesheets in order and the
chosen token set, every custom component's stylesheet, then `stylesheets` —
see [the styling contract](styling.md#layers).

Each face of a token set's font families that has bytes is served, and its
`@font-face` is written from the family's declaration; a family with no faces
contributes only its name. A face must be a TrueType, OpenType, WOFF or WOFF2
file — read from the file's first bytes, so this cannot be checked before the
application starts: anything else fails the start with
`ERR_UI_FONT_FORMAT_UNKNOWN`.

## Components

The application compares each placed component with what it hosts, once
for each node a composite provided. One built for another ABI, or importing a
specifier the ABI does not supply, is replaced by an `error` node
(`ERR_UI_COMPONENT_ABI_UNSUPPORTED`, `ERR_UI_COMPONENT_IMPORT_UNSUPPLIED`) and
logged once; the rest of the page renders. See [the component ABI](component-abi.md).
A listing whose `layout` or `compact` is a component built for another than
the [layout contract](layouts-abi.md) is replaced the same way, as a whole.

## Authentication

The application adds none. The renderer sends the page's same-origin
credentials with every request; put a guard on the mount or on the API to
require them. A framed page's host token, and a visitor's token, travel as
`Authorization` — see [Embedding](embedding.md#which-requests-carry-the-credential). A 401 or 403 is shown as an `error` node where it happened —
`ERR_UI_UNAUTHORIZED` / `ERR_UI_FORBIDDEN` — for the page when a document was
refused, for the one listing, form or call when a collection or an operation
was. Any other failed request is `ERR_UI_REQUEST_FAILED`, with the HTTP status
in its message; a form's or a prompt's 400 is shown on its fields instead.
