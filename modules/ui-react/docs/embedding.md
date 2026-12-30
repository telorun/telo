# Showing an application on another site

A `UiReact.App` can be shown on a page of another site: in an `<iframe>` of the
site's own, or in a window a corner button opens. Either way a frame shows one
of the application's pages, so styles stay apart both ways and the host's own
framework never meets the application's. Inside the frame the viewport is the
frame, so `compactBelow` applies to it, and a page whose router declares no
layout is drawn bare.

```yaml
kind: UiReact.App
metadata: { name: support }
title: Support
theme: !ref UiReact.defaultTheme
frameAncestors: ["https://shop.example.com"]
visitor: { issue: /api/visitor, claim: /api/account/claim }
launcher:
  page: !ref supportPage
  label: Chat with us
  icon: { kind: UiLucide.Icon, name: message-circle }
router:
  kind: Ui.PageRouter
  pages:
    - kind: Ui.Page
      metadata: { name: supportPage }
      path: /
      query: { product: { type: string, maxLength: 64 } }
      children: [] # the screen
```

## Who may frame the application

The shell every page address answers with carries
`Content-Security-Policy: frame-ancestors …`, and the browser refuses the frame
on any other site.

| `frameAncestors` | The directive |
| --- | --- |
| omitted | `'self'`: the application's own origin alone |
| a list | `'self'` and each entry |
| `"*"` | `*`: any site |

An entry is an exact origin, `https://shop.example.com` or
`http://localhost:4000`: no path and no trailing slash. The key takes a
compile-time expression, such as `!cel "variables.shopOrigins"`. A literal
entry that is not an origin fails `telo check` as `SCHEMA_VIOLATION`; a
computed one is refused when the application is created.

The key covers the whole application. Where some screens must not be framed,
give the framed page a `UiReact.App` of its own.

## The host's parameters

The frame's address carries what the host knows, as the page's `query`:
`?product=kettle` reaches the page as `query.product`, and a missing or invalid
value reads as absent. These are untrusted input, never identity.

A link the application does not serve opens in a new tab while the page is
framed; a link to one of its pages moves inside the frame.

## An iframe

```html
<iframe title="Support" allow="clipboard-write" src="https://chat.example.com/?product=kettle"></iframe>
```

`allow="clipboard-write"` lets the page's copy buttons work in a frame of
another origin. A site without sign-in needs nothing else.

## The launcher

With `launcher:` declared, the application serves
`<mount>/_telo/ui/launcher.js`, and the host pastes one tag:

```html
<script src="https://chat.example.com/_telo/ui/launcher.js?product=kettle" async></script>
```

| Key | |
| --- | --- |
| `page` | the page the window shows: one of the application's pages, with a fixed path. A path with a variable is refused: `UI_LAUNCHER_PAGE_HAS_PARAMETERS` at `telo check`, and `ERR_UI_LAUNCHER_PAGE_HAS_PARAMETERS` at the start where the check cannot see the path, as for a page kind writing it through `base:`. |
| `label` | what the button and the window are called, in the language negotiated for the script's request. It is the only text the launcher draws |
| `icon` | a `Ui.Icon` for the button; a speech bubble when omitted |

- The script's own query is passed to the page unchanged, so a parameter is
  spelled the same in a script address and in an iframe address.
- Before drawing, the script compares the host page's origin with
  `frameAncestors` and with the origin of its own address. On a site not
  allowed it draws no button and writes one console error naming the origin to
  add.
- The button is drawn in a shadow root at the bottom end corner, in the colours
  of the application's theme and tokens. The same button closes the window,
  shows a close mark while it is open and says so to assistive technology;
  Escape on the launcher closes it too.
- The window is 24rem by 36rem, capped to the viewport. A viewport narrower
  than `compactBelow` it fills but for the button's row.
- The frame is created at the first opening. Whether the window is open is kept
  in the host tab's session storage, under
  `telo.ui:<application origin and mount>:launcher`.
- The script is revalidated on every load, and answers 404 without
  `launcher:`.

A host page with a `Content-Security-Policy` allows the application's origin in
`script-src` and `frame-src`, and `data:` in `img-src` for the button's glyph.

## Saying who is signed in

A site that knows its users hands the framed page a token, by message and never
in an address. The page asks only when its frame is named
`telo:token-provider`:

```text
page  -> parent   { type: "telo:token-request" }, with a reply port
parent -> port    { token: "<token>" }   or   { token: null }
```

The launcher does this when its tag names a global function answering the
token:

```html
<script>
  // Null when nobody is signed in; any other failure is an error, not a sign-out.
  async function getChatToken() {
    const response = await fetch("/chat-token");
    if (response.status === 401) return null;
    if (!response.ok) throw new Error(`chat token: ${response.status}`);
    return (await response.json()).token;
  }
</script>
<script src="https://chat.example.com/_telo/ui/launcher.js"
        data-token-provider="getChatToken" async></script>
```

The launcher calls the function at each ask and answers only its own frame. A
function that is missing or throws is reported in the host page's console.

A page embedding the frame itself answers the message:

```html
<iframe id="chat" name="telo:token-provider" title="Support" allow="clipboard-write"
        src="https://chat.example.com/?product=kettle"></iframe>
<script>
  const chat = document.getElementById("chat");
  addEventListener("message", async (event) => {
    if (event.origin !== "https://chat.example.com" || event.data?.type !== "telo:token-request") return;
    event.ports[0].postMessage({ token: await getChatToken() });
  });
</script>
```

The page asks at load and again after a 401, one ask at a time, holds the token
in memory only and waits up to 10 seconds.

| Moment | What the page does |
| --- | --- |
| Not framed, or framed without the name | asks nothing and waits for nothing |
| Framed with the name, at load | asks; every request carrying a credential waits, the page's own documents included |
| The answer is a token | is that user until reloaded, never a visitor |
| The answer is null | is a visitor, else sends cookies |
| No usable answer at load | shows `ERR_UI_HOST_TOKEN_UNAVAILABLE` with Try again, in English; never falls back to a visitor |
| 401 with the host's token | asks again and retries once |
| Still 401, or null | that request fails with the server's own problem |
| No usable answer after a 401 | that request fails as `ERR_UI_HOST_TOKEN_UNAVAILABLE` |

A page has one identity for as long as it is loaded: the host's user, else a
visitor where the application declares `visitor`, else whoever the cookies say.
Only the host changes it, by reloading the frame when the user changes without a
page load. A launcher host dispatches `telo:user-changed` on its window:

```js
dispatchEvent(new Event("telo:user-changed"));
```

An iframe host sets the frame's `src` again (`chat.src = chat.src`). A refreshed
token needs nothing from the host.

## Which requests carry the credential

Every request the page sends under the application's own mount and origin
carries `Authorization: Bearer <host token>` when it holds one, its application,
layout and page documents included. A visitor's requests carry
`Authorization: Visitor <token>`, except those documents. With neither, the
cookies alone go. A request a component writes its own `Authorization` on keeps
it.

The chat fetches attachments with the credential. An image a reply's Markdown
names is fetched with it only when it is one of the chat's own
[attachments](chat.md#attachments-under-a-token), and no other address a reply
names ever is.

The shell, scripts, assets and the events stream are loaded by address and carry
none, so the mount of a framed application admits anonymous callers.

## Visitors

`visitor:` gives a person who is not signed in an identity that lasts across
visits, framed or not.

| Key | |
| --- | --- |
| `issue` | the app-relative address of the application's issuing route: `POST { token }`, answering `{ token, subject, expiresAt }` |
| `claim` | the app-relative address of the application's claim route: `POST { visitorToken }` under the signed-in user's token |

The token is kept in browser storage under `telo.ui:<mount>:visitor`, the mount
being `/` at the root; in memory where the browser refuses storage.

| Moment | What the page does |
| --- | --- |
| Page load, or reading a document | issues nothing and sends no visitor token |
| First other request | uses the stored token; with none, or an expired one, waits for an issued one, and is then a new person |
| Past halfway to `expiresAt` | renews in the background with the stored token, keeping the subject |
| 401 with a visitor token | issues once with the stored token, retries once, then shows the error |
| 429 or 503 from the issuing route | keeps using a token still valid; otherwise the request fails with what the route answered, and the route is not asked again before `Retry-After` |

One issuing call runs at a time in a page.

With `claim` declared, a page holding both a host token and a visitor token at
load posts the visitor token to the claim route before any request but its
documents, and waits up to 10 seconds. On a 200 it drops the visitor token.
Otherwise it reports to the console, carries on as the signed-in user and tries
again at the next load.

The claim route is the application's: it checks the visitor token with the
visitor verifier and moves that visitor's conversations with
`AiConversation.Transfer`. Declare the conversation store as a named resource
(`metadata: { name: conversations }`) and name it with `!ref` in both the
`Chat.Conversation` and the `Transfer`; a store written inline in the
conversation cannot be referenced by the route.

## Applications with cookie sign-in

The first credential a mount lists that is present decides, and a refused one
never falls through to the next. So a session cookie and a visitor token on one
mount go wrong either way: an ended session locks the person out, or a signed-in
user is served as a visitor. `visitor` is for pages whose callers are
identified by tokens, and an application with cookie sign-in takes one of three
set-ups:

- **Signed-in users only, on the application's own site.** Write no `visitor`;
  the screen is a page like any other. A browser sends no session cookie into a
  frame on another site, so this page cannot be embedded there.
- **A public screen with no sign-in.** Give it a `UiReact.App` of its own with
  `visitor`, over a mount listing the visitor verifier alone, and link to it.
  Everyone there is a visitor, signed in or not.
- **Both in one.** Launch or frame the application on an HTML page you write, on
  the site holding the session cookie. Its token function calls a route that
  answers a short token under that cookie, and answers 401 for a session that
  has ended, which the function reports as nobody signed in. Without `visitor`,
  only signed-in users can write.

On any other site the screen serves visitors, or the users of that site's own
sign-in, whose token it answers with. A person known by a session in one set-up
and by a token in another is two callers, so one endpoint takes one set-up.

No kind puts a script, a frame or a global function on a `UiReact.App` page. A
component of your own can draw the iframe and answer its token request; that is
code `telo check` judges none of.
