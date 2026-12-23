# The browser tools

> Examples assume this module is imported as `PwAi`.

## Tools

| Tool | Arguments besides `session` | Answers |
|---|---|---|
| `browser_session_open` | `viewport`, `userAgent`, `locale`, `timeZone`, `extraHeaders`, `replay` (no `session`) | `{ session, tabs }` |
| `browser_close` | | `{ session }` |
| `browser_navigate`, `browser_navigate_back` | `url`; none | the tab, then the page |
| `browser_click`, `browser_hover` | `target`, `element`; click also `doubleClick`, `button`, `modifiers` | the tab, then the page |
| `browser_drag` | `startTarget`, `startElement`, `endTarget`, `endElement` | the tab, then the page |
| `browser_drop` | `target`, `element`, `files`, `data` | the tab, then the page |
| `browser_type`, `browser_press_key` | `target`, `element`, `text`, `submit`, `slowly`; `key` | the tab, then the page |
| `browser_fill_form`, `browser_select_option` | `fields`; `target`, `element`, `values` | the tab, then the page |
| `browser_file_upload` | `target`, `files` | the tab, then the page |
| `browser_handle_dialog` | `accept`, `promptText` | the tab, then the page |
| `browser_resize`, `browser_emulate_media` | `width`, `height`; `colorScheme`, `reducedMotion`, `forcedColors`, `contrast`, `media` | the tab, then the page |
| `browser_evaluate` | `function`, `target`, `element` | the tab and `value`, then the page |
| `browser_wait_for` | `time`, `text`, `textGone` | the tab, then the page |
| `browser_tabs` | `action` (`list`, `new`, `close`, `select`), `tab`, `url` | the tab list, or the tab and the page |
| `browser_snapshot` | `target`, `depth`, `boxes` | the tab, then the accessibility tree |
| `browser_find` | `text` or `regex`, `maxResults` | the tab and `total`, then the matches |
| `browser_take_screenshot` | `target`, `element`, `type`, `fullPage`, `scale` (`css` when omitted), `omitBackground` | an image |
| `browser_console_messages` | `level`, `all`, `cursor`, `limit` | `{ messages, next }` |
| `browser_network_requests`, `browser_network_request` | `static`, `filter`, `all`, `cursor`, `limit`; `index`, `part` | `{ requests, next }`; one request |
| `browser_content` | `maxBytes` | `{ tab, url, title, html, response }`, `response` being `{ url, status, headers }` or null |
| `browser_run_code_unsafe` | `code` | the tab and `value`, then the page |

A call answers text parts holding JSON; a snapshot, and the page after an action, are a second
part. A screenshot is an image part, so the agent's model has to accept images to use it.

Names and arguments are those of Playwright MCP, so a prompt written for it carries over,
with these differences:

- `session` is added and required everywhere but `browser_session_open`. **There is no
  default session**: the prompt has to say to open one first and to pass its id to every call.
  Two sessions are two isolated browsers, which replaces `isolatedContext`.
- No tool takes `filename`: what Playwright MCP would save is answered.
- Files are `files: [{ name, mediaType, content }]`, `content` in base64, never a path.
  `browser_file_upload` also takes a `target`.
- `browser_tabs` names a tab by `tab` (`t2`), not by `index`; the other tools act on the
  selected tab. `browser_evaluate` has no `format`.
- The console and request lists are paged by `cursor` and `limit`.
- `browser_session_open` and `browser_content` are added.

`url` is `http` or `https`. A session is closed by `browser_close`, or by the host's
`idleTimeout` when an agent forgets.

## Failures

A failed call is a tool error fed back to the model, and the run goes on (`onToolError:
feedback`, the agent's own default):

- **The browser could not do it**: the message starts with the code, then says why and carries
  its data, such as `ERR_PLAYWRIGHT_OPERATION_FAILED: … {"reason":"targetNotFound", …}`. The
  data leaves out the session. An argument the operation refuses is named by its place
  (`/element (invalid)`), never quoted.
- **The arguments are wrong**, such as a missing `session`: the message names the argument.
- **The action worked but the page could not be read**, a dialog being open for one. The call
  succeeds, and its second part says `No page snapshot:` and why.

## Approval

`unsafeTools` marks its one tool as needing approval. An agent's own `approval:` list on a
provider entry adds gates; it does not remove this one.

## A remote browser

- A browser on a Telo server: import
  [`playwright-client`](https://hub.telo.run/module/oci/ghcr.io/telorun/playwright-client/) and
  pass its host as `host`. The tools are unchanged.
- A browser MCP server, this one's or another: connect to it with
  [`AiMcp.ToolProvider`](https://hub.telo.run/module/oci/ghcr.io/telorun/ai-mcp/), which
  discovers its tools at run time.
