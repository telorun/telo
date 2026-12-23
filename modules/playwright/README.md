# Playwright

`playwright` — drive a real web browser: open a browser session, navigate, click,
type, fill forms, upload files, read the rendered page, take screenshots and
accessibility snapshots, and run JavaScript. It fits scraping pages built by
JavaScript, end-to-end checks, form automation and tools for AI agents.

This module holds the operations and the contract of a **host**, the resource that
runs the browsers. A host comes from another module, which runs them in the
application's own process or on a server, and re-exports the kinds below, so an
application makes one import. An operation is written the same way over any host.

## A session and its steps

A browser session is an isolated browser context with its own cookies and tabs.
Declare it under a scope's `with:`, and it is closed when the scope finishes, fails or
is cancelled:

```yaml
kind: Telo.Application
metadata: { name: Prices, version: 1.0.0 }
imports: { Pw: oci://registry.acme.example/browsers@1.0.0 }
targets: [!ref readPrices]
---
kind: Pw.Host
metadata: { name: browser }
---
kind: Telo.Sequence
metadata: { name: readPrices }
with:
  - { kind: Pw.Session, metadata: { name: shop }, host: !ref browser, viewport: { width: 1280, height: 800 } }
steps:
  - name: open
    invoke: { kind: Pw.Navigate, host: !ref browser }
    inputs: { session: !cel "resources.shop.status.session", url: "https://shop.acme.example/" }
  - name: catalog
    invoke: { kind: Pw.Click, host: !ref browser }
    inputs: { session: !cel "resources.shop.status.session", target: "a[href='/catalog']" }
  - name: prices
    invoke:
      kind: Pw.Evaluate
      host: !ref browser
      valueType:
        kind: Telo.JsonSchema
        schema: { type: array, items: { type: number } }
    inputs:
      session: !cel "resources.shop.status.session"
      function: "() => [...document.querySelectorAll('.price')].map((price) => Number(price.dataset.amount))"
outputs: { highest: !cel "steps.prices.result.value.max()" }
```

`Playwright.OpenSession` and `Playwright.CloseSession` are for a session longer than
one scope, such as one an agent keeps between calls. A `finally:` step does not run
when a scope is cancelled, by a step `timeout:` or by the application stopping, so an
`OpenSession` closed in a `finally:` leaks the browser until the host's idle timeout;
a scoped session does not.

**A session id is a credential**: whoever holds it can drive the session. It is
unguessable, no operation lists sessions, and it is never written to a log, a trace or
the journal.

`Playwright.RenderPage` does the common case in one step: it opens a session of its own,
loads an address, answers `{ url, baseUrl, status, headers, html }` once the page's scripts ran,
and closes the session. `url` is the address of the response that loaded the page, after every
redirect, and `baseUrl` the address the tab shows, which a script may have changed. `timeout` (`30s` when omitted) bounds all of it. Nothing of it is
ever recorded for [replay](docs/replay.md).

```yaml
- name: page
  invoke: { kind: Pw.RenderPage, host: !ref browser }
  inputs: { url: "https://shop.acme.example/app/" }
```

## Kinds

Every operation takes `host` (which browsers) as configuration, and one of an open
session `session` as an input. `tab` (`t1`, `t2`, …, the order tabs were created in) defaults to the selected
tab, and `timeout` to the host's own. An operation that changes the page also takes
`replay`, true by default ([docs/replay.md](docs/replay.md)).

| Kind | What it does | Answer besides `tab`, `url`, `title` |
|---|---|---|
| `Session` | a session as long as its scope | `status.session` |
| `OpenSession` / `CloseSession` | opens a session, ends it | `{ session, tabs }` / `{ session }` |
| `Navigate`, `NavigateBack` | goes to an address, or back | |
| `Click`, `Hover`, `Drag`, `Drop` | acts on an element with the mouse; drops files or data | |
| `TypeText`, `PressKey` | types into an element, presses a key | |
| `FillForm`, `SelectOption`, `UploadFiles` | fills fields, chooses options, hands over files | |
| `HandleDialog` | answers an alert, a confirmation or a prompt | |
| `ResizeViewport`, `EmulateMedia` | sets the page size, dark mode, reduced motion and the like | |
| `WaitFor` | waits for text, for its absence, or for a time | |
| `Evaluate`, `RunCode` | runs JavaScript in the page, or a Playwright script | `value`, typed by `valueType` |
| `OpenTab`, `CloseTab`, `SelectTab`, `ListTabs` | works with tabs | `ListTabs`: `tabs` |
| `GetContent` | the rendered HTML and the response that loaded it | `html`, `response` (`{ url, status, headers }`, or null) |
| `TakeSnapshot`, `FindElements` | the accessibility tree as text, or the parts matching a text | `snapshot`, `total` |
| `TakeScreenshot` | a picture of the page or an element | `content`, `mediaType` only |
| `ListConsoleMessages`, `ListNetworkRequests` | what the page logged and requested, paged by `cursor` and `next` | `messages` / `requests`, `next` only |
| `GetNetworkRequest` | one request with its headers and bodies | the request only |
| `RenderPage` | one address, in a session of its own (it takes no `session`) | `{ url, baseUrl, status, headers, html }` only |

- **Targets.** `target` is a [Playwright selector](https://playwright.dev/docs/other-locators),
  or a reference such as `e12` exactly as the tab's latest `TakeSnapshot` or
  `FindElements` prints it. `element` describes the element to people and is not used
  to find it.
- **Files** are `{ name, mediaType, content }`, never a path, so an upload works over a
  host on another machine.
- **`RunCode` runs in the host's process.** Give it only code you wrote. `Evaluate` runs
  inside the page and can do no more than the page's own scripts.
- **Selected tab.** Closing a tab selects the next one, else the one before it, else a
  new blank tab; `CloseTab` answers the tab then selected.
- **Paging.** Console messages and requests are kept up to 1000 per tab, oldest first. Pass
  an answer's `next` as `cursor`, with the same tab and filters, until it is null.
- **`maxBytes`** bounds the answer of `GetContent`, `TakeSnapshot`, `Evaluate`, `RunCode` and
  each body of `GetNetworkRequest` (10 MiB when omitted). A larger one fails the call.

## Named shapes

`Playwright.SessionOptions` (`viewport`, `userAgent`, `locale`, `timeZone`,
`extraHeaders`, `replay`) is what a session is opened with, and `Playwright.Tab`
(`tab`, `url`, `title`, `selected`) an entry of a tab list.

## More

- [Failures and retries](docs/failures.md) — every code, its data, and which are safe to retry.
- [Replay](docs/replay.md) — how a session survives a restart of its host.
- [The host contract](docs/host-contract.md) and
  [the session engine](docs/session-engine.md) — for writing a host.
