# The component ABI — `ui_react-1`

What a custom component is written against. The ABI is React 19; a new React
major is a new ABI.

A component library declares `abi: ui_react-1` on its browser entry, and
publishes each component with a
[`Ui.ComponentExport`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/).

## A component

- A **named export** that is a React function component.
- It receives **exactly its declared properties**, resolved — a row-bound one
  against the row it is drawn for. They are ordinary React props and may
  change between renders.
- A property its export declares as `Ui.RequestTarget` arrives as **one string**:
  the address resolved, its path parameters percent-encoded, relative to the
  application (`/api/documents/a%20b`). While the address does not resolve the
  property is absent — `undefined`, never an empty string or a template. It is in
  the application's [address space](#two-address-spaces), so request it as
  `host.fetch(host.href(url))`. An address inside an object, a list or a union is
  not resolved: it arrives as the author wrote it.

```tsx
import { useHost } from "@telorun/ui-react";

export function StatusPill({ done }: { done?: boolean }) {
  const host = useHost();
  return <a href={host.href("/done")}>{done ? "Done" : "Open"}</a>;
}
```

## What it may leave to the host

An entry may list as `external` only these specifiers; the host supplies each
through the page's import map. Anything else a component imports is bundled
into it.

| Specifier | Is |
| --- | --- |
| `react` | React |
| `react/jsx-runtime` | the JSX runtime |
| `react-dom` | `createPortal`, `flushSync` and the rest of `react-dom` |
| `@telorun/ui-react` | the host module |

`react-dom/client` is not among them: a component never creates a root. The
renderer has an entry and a specifier of its own; it is internal, is not in
the import map, and is not something a component can import.

At start an application replaces a component whose entry declares another
ABI, or lists a specifier outside this set, with an `error` node:
`ERR_UI_COMPONENT_ABI_UNSUPPORTED`, `ERR_UI_COMPONENT_IMPORT_UNSUPPLIED`.

## The host

`@telorun/ui-react` exports exactly `useHost` — a hook callable in any
component the host renders, a table layout's cells included. It returns the host object
and re-renders the caller when `location` changes. The object has nine fields:

| Field | Since | |
| --- | --- | --- |
| `location` | 0.2.0 | `{ path, search, hash }`. `path` is the current page's declared path, with the mount prefix removed. Inside a [page opened in a surface](urls.md#the-page-key) it is that page's location, held in memory. |
| `navigate` | 0.2.0 | `navigate(to, { replace? })` — go to an app-relative reference, resolved against the current page: `/done`, `/chat?c=7`, `?c=7`, `#top`. Adds a history entry, or replaces the current one with `replace: true`. A different page renders that page, and another value of the page's path variables draws it afresh; the same page with a new query or fragment fetches nothing and re-renders the callers of `useHost`; a path no page opens renders the not-found page. A reference with a scheme or a host throws `TypeError`. While a form opened with `unsaved: confirm` holds unsaved input and the reference would close it, the navigation waits for the user's answer and does not happen if they stay. Inside a page opened in a surface, a reference to that page's own path moves it in memory, leaving the address alone; any other moves the application, which closes the page. |
| `href` | 0.2.0 | `href(to)` — the same resolution, returned as the URL for an anchor, mount prefix included. |
| `fetch` | 0.2.0 | `fetch(…)` — the platform `fetch` as the application's own composites call it: same-origin credentials, origin-relative URLs. A request under the application's mount carries the page's credential ([embedding](embedding.md#which-requests-carry-the-credential)), sent once more when a 401 renews it. Returns the platform `Response` untouched, 401 and 403 included. A cross-origin request passes through unchanged. |
| `notifyChanged` | 0.2.0 | `notifyChanged(basePath)` — say that the data at this app-relative path changed. Local to the document: every listing and every option picker whose source's `basePath` (written, or taken from its endpoint), every query whose resolved `url` path and every chat whose open conversation path is exactly that path (encoded, its query left out) reloads what it shows, keeping the viewer's place, and every `onChanged` listener for it runs. The renderer's own forms, deletes and actions say the same after a successful write, for the path they wrote. |
| `onChanged` | 0.2.0 | `onChanged(basePath, listener)` — call `listener()` after each change announced for exactly that path, whoever said it; returns the function that stops it. |
| `toast` | 0.19.0 | `toast({ text, tone?, link? })` — post a [toast](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) into the application's one toaster, the same stack and announcer the page's own toasts use. `text` is a string in the component's own words (read literally, no placeholders); `tone` is `info` (default), `success`, `warning` or `danger`; `link` is `{ to, label }`, `to` an app-relative reference resolved as `navigate` resolves it (a scheme or a host throws `TypeError`), opening a page it names the way a toast's link does. It returns `{ dismiss }`. A toast with a `link`, or of tone `warning` or `danger`, stays until dismissed; any other lasts a few seconds. Timing, the limit of three shown and the key are the renderer's: two posts with the same tone, text and link are one toast, and the one shown restarts its timer. A component that offers Undo draws it in its own output. |
| `draw` | 0.29.0 | `draw(nodes)` — nodes a server answered, as a [`fragment`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/) is answered them, drawn where the component places the result: a link opens a page, and the clock, the locale and the address parameters are the page's, as in a fragment. It is no hook, so it may be called under a condition. The texts are already in the viewer's language, and the files of charts and components are those the application published. A node equal to one drawn before keeps its place and what it holds, and one that cannot be drawn stands as an `error` node with the rest around it. It gives a component nothing it could not do before: the nodes read and write what the viewer may. |
| `holdUnsaved` | 0.29.0 | `holdUnsaved(discard?)` — say that the component holds input leaving would lose; returns the function that ends the hold. While one is held the component counts as a form with `unsaved: confirm` holding unsaved input: a move to another page or to another value of the page's path variables, closing the [surface](urls.md#the-page-key) the component is drawn in (its close button, Escape, a press outside it) and opening another record there wait for the viewer's answer, and leaving the document arms the browser's own prompt. A move that keeps the component mounted — a new query or fragment, another [tab](styling.md#tabs) — asks nothing, and the hold stays while the component is out of sight. The path is the application's at the moment of the move. A hold ends when the function is called, when the component unmounts or when the viewer chooses to leave, whichever is first; ending it again does nothing. `discard` runs once, when they choose to leave, before the move and after the hold has ended — never when they stay, nor for a hold ended while the question was open. A component that outlives the move, in a layout, drops its input there. Each call is a hold of its own, several make one question, and a call after the component has unmounted holds nothing. |

*Since* is the version of `ui-react` that brought the field. A library that uses a
later one either imports `ui-react` at that release beside `ui`, so an application on an
older one runs it at that release, or leaves the version to the application, asks for the
field first and says what is missing in the component's own words:

```tsx
const host = useHost();
if (typeof host.draw !== "function") return <p>This needs ui-react 0.29.0 or later.</p>;
```

The declaration, which a library can type-check against:

```ts
import type { ReactElement } from "react";

/** Where the page is, in the application's own address space. */
export interface HostLocation {
  /** The current page's declared path, with the mount prefix removed. */
  readonly path: string;
  /** The query string, with its leading `?`, or `""`. */
  readonly search: string;
  /** The fragment, with its leading `#`, or `""`. */
  readonly hash: string;
}

/** What the host gives every component it renders. */
export interface Host {
  readonly location: HostLocation;
  /**
   * Go to an app-relative reference, resolved against the current page:
   * `/done`, `/chat?c=7`, `?c=7`, `#top`. Adds a history entry, or replaces the
   * current one. A reference with a scheme or a host throws `TypeError`.
   */
  navigate(to: string, options?: { replace?: boolean }): void;
  /** The same resolution as `navigate`, as the URL for an anchor — mount prefix included. */
  href(to: string): string;
  /**
   * The platform `fetch`, as the application's own composites call it:
   * same-origin credentials, origin-relative URLs. A request under the
   * application's mount carries the page's credential (`Authorization`), and is
   * sent once more when a 401 renews it; one writing its own `Authorization`
   * keeps it. The `Response` is returned untouched, 401 and 403 included.
   */
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  /** Say that the data at this app-relative path changed: the path as it was requested, encoded, its query left out. */
  notifyChanged(basePath: string): void;
  /** Call `listener` after each change announced for exactly this path; returns the function that stops it. */
  onChanged(basePath: string, listener: () => void): () => void;
  /**
   * Post a toast into the application's toaster: `text` in the component's own
   * words, `tone` `info` unless given, `link` an app-relative `to` resolved as
   * `navigate` resolves it, else `TypeError`. One with a `link`, or of tone
   * `warning` or `danger`, stays until dismissed; the others last a few
   * seconds. Two posts with the same tone,
   * text and link are one toast. `dismiss` takes it away.
   */
  toast(options: { text: string; tone?: "info" | "success" | "warning" | "danger"; link?: { to: string; label: string } }): { dismiss(): void };
  /**
   * Nodes as a `fragment` is answered them — a server's, in the viewer's
   * language — drawn where the result is placed. A node equal to one drawn
   * before keeps its place and what it holds; one that cannot be drawn stands
   * as an `error` node.
   */
  draw(nodes: readonly unknown[]): ReactElement;
  /**
   * Say that the component holds input leaving would lose, until the returned
   * function is called, the component unmounts or the user chooses to leave.
   * Meanwhile it counts as a form holding unsaved input: what would close it —
   * another page, another value of the page's path variables, closing the
   * surface it is drawn in, another record opened there — asks first, and a
   * move that keeps it mounted does not. `discard` runs once, when they choose
   * to leave.
   */
  holdUnsaved(discard?: () => void): () => void;
}

/**
 * The host object. Callable in any component the host renders; the caller
 * re-renders when `location` changes.
 */
export function useHost(): Host;
```

## Two address spaces

| | Is relative to | Used by |
| --- | --- | --- |
| **The application's** | the mount: `/done` is the page `/done` wherever the application is mounted | `location`, `navigate`, `href`, a toast's `link.to`, an address's resolved path (a destination's `href`, a query's `url`, an action's `request.target`), an `image` node's `src` and a `source.basePath` |
| **The origin's** | the origin: `/api/todos` is that path on the server | `fetch` |

A page is addressed in the first; `fetch` requests in the second, so a
component requests a collection the page names with `fetch(href(basePath))`.
`notifyChanged` and `onChanged` take an app-relative path as it is requested
— percent-encoded, its query left out: they compare strings and request nothing. An
app-relative `image.src` is in the first too, so an image an application ships
is served from a mount beneath its own — `Http.Static` at `/admin/files` for
an application at `/admin`. A link to such a file is reachable the same way:
`/files/report.pdf` is no page of the application, so a click on it is an
ordinary browser load of `/admin/files/report.pdf`.

## What the host guarantees

1. **Anchors.** A primary click with no modifier key, on an anchor with no
   `target` and no `download`, whose URL is under the mount, not under
   `/_telo`, and whose path — the mount prefix removed — a page the
   application declares [opens](app.md#routing), navigates within the page: for
   an anchor a component renders, a `link` node, a navigation entry and a
   link in a cell alike. Every other click is the browser's, so an anchor to
   a file served under the mount loads it. `navigate` is not narrowed: a path
   no page opens still shows the not-found page.
2. **Instance stability.** Re-rendering the same page keeps a component
   mounted, state and all, while its node's position, entry and export are
   unchanged. It unmounts on a navigation to another page or to another value
   of the page's path variables, or when its
   `when:` turns false. Its properties change while it stays mounted — a
   declared address among them, when it reads the page's query — so key what it
   loaded and what it holds unsaved to the address they belong to.
   Hiding never unmounts it: in a tab that is not chosen, or under a `visible`
   that does not hold, it keeps its state and its box has no size. What the page
   itself reads is read again when it is shown; a component reading through
   `host.fetch` decides for itself, and an `IntersectionObserver` on its root
   tells it when it is back in sight.
3. **Boundaries.** Each component has its own error boundary and its own
   suspense boundary. A throw replaces that component with an `error` node;
   while it loads or suspends, the `loading` part is shown.
4. **Stylesheets.** A stylesheet the entry's sources import is applied in the
   `telo.component` layer.
5. **Layers of a component's own.** A component that draws a layer of its own
   at the end of `<body>` — a popup, a toast — may mark that layer's root with
   `data-telo-layer`. Opened above the built-in layer controls, it is then
   left the focus, its presses and keys report nothing to them, and none of
   its events is cancelled or made unreachable (see
   [the controls contract](controls-abi.md#the-built-in-stack-and-other-layers)).
   Nothing checks the mark, and nothing is guaranteed toward a theme's own
   layer controls, which may be built on a library that traps the focus or
   cancels Escape across the page.

In the browser a component that cannot be shown is an `error` node, coded
`ERR_UI_COMPONENT_LOAD_FAILED` (its module did not load),
`ERR_UI_COMPONENT_EXPORT_MISSING` (the module has no such component) or
`ERR_UI_COMPONENT_FAILED` (it threw).

## How the ABI grows

For the life of `ui_react-1`:

- the export list of `@telorun/ui-react` is closed at `useHost`;
- the host object only gains fields, and a field listed above never changes
  meaning;
- how a declared property is delivered only gains cases, and one described above
  never changes;
- the set of supplied specifiers only grows.

A component using a delivery newer than the first `ui_react-1` release says so by an
import: its library imports `ui-react` at the earliest release having it. For a host
field it may do that or [ask for the field](#the-host).

Anything else is a new ABI.

## Limits, and what to do instead

| There is no | Do |
| --- | --- |
| event wiring in the manifest | call `navigate`, `fetch`, `notifyChanged` from the component |
| shared store between components | hold state in the URL (`navigate("?c=7")`, read `location.search`), or in the API and `notifyChanged` |
| server push to a component | open your own stream with `fetch` |
| access to another component's props or to the page document | declare the property and pass it |
| way to run before the page renders | a component runs when it is drawn |

## Recipe: a streaming chat

Do not build one. A streaming chat is [`Ui.Chat`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/): a
composite over a [`Ui.ConversationSource`](https://hub.telo.run/module/oci/ghcr.io/telorun/ui/)
that draws a conversation — streamed text, reasoning, tool calls, approvals,
attachments and branches — as a client of the
conversation contract, and the [`chat` node](chat.md) the renderer draws it
with already resumes a dropped stream, announces replies to assistive
technology and carries the parts a theme styles. A component is for what the
contract does not cover; its requests go through `host.fetch` as every
component's do.

## Recipe: an upload

A multipart `Http.Api` route takes the file; the listing of uploads at the same
`basePath` reloads when it is done.

```tsx
import { useHost } from "@telorun/ui-react";

export function Upload({ basePath }: { basePath: string }) {
  const host = useHost();
  const upload = async (file: File) => {
    const body = new FormData();
    body.append("file", file);
    const response = await host.fetch(host.href(basePath), { method: "POST", body });
    if (response.ok) host.notifyChanged(basePath);
  };
  return <input type="file" onChange={(event) => event.target.files?.[0] && upload(event.target.files[0])} />;
}
```
