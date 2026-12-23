# Page live reload under `telo run --watch`

Under `telo run --watch` every open page of the application — a browser tab, a desktop webview, a studio preview — reloads by itself after each edit that rebuilt something, once it is serving. Nothing here exists outside a watch run: the paths below belong to the application, and no response is touched.

The mechanism is the server's. It is active exactly when the controller context carries a `watchGeneration` (`kernel/specs/watch-generation.md`), an opaque string naming the current watch cycle. The server subscribes to `ctx.onWatchGenerationChanged` while it runs, so a cycle that rebuilt something moves it to the new generation without the server restarting; a kernel too old to offer the subscription keeps the generation it was built with. A cycle that rebuilt nothing, or was refused, changes nothing.

## The two paths

Answered at the server root, before any mount, route or authentication, by every `Http.Server`:

| Request | Answer |
|---|---|
| `GET /_telo/live-reload/events` | `200`, `Content-Type: text/event-stream`, `Cache-Control: no-store`. Opens with one event `hello` whose data is `{"generation":"<watchGeneration>"}`, then a comment every 25 seconds. Each later generation is written to every open stream as a further `hello`. The stream ends when the server stops. |
| `GET /_telo/live-reload/client.js` | The client script, `Cache-Control: no-store`. |

Another method on either path is `405`. An application route at either path is not reached under watch; outside watch both paths are the application's own (its 404 when it has none).

## The tag

A response gets one `<script src="/_telo/live-reload/client.js" data-generation="<watchGeneration>" async></script>` appended after its last body byte, naming the generation current when the request arrived, when all of these hold:

- its `Content-Type` is `text/html`;
- it has no `Content-Encoding`;
- the request carries `Sec-Fetch-Dest: document` or `iframe`, or carries no `Sec-Fetch-Dest` at all and an `Accept` header naming `text/html`.

On those responses `Content-Length` grows by the tag's length, `ETag` and `Last-Modified` are removed (the page must never be answered `304` from before the edit) and `Cache-Control: no-store` is set. This covers buffered bodies, file bodies of `Http.Static` and streamed bodies. Every other response — `fetch()` calls, assets, JSON, a `204`, `206` or `304` — is byte-identical to a run without watch.

## The client

The script connects to the events path and reconnects at most every 2 seconds whatever the answer (refused, a `503` from a server still closing, a dropped stream) for as long as the page is open. When a `hello` carries a generation different from the tag's `data-generation`, it dispatches a cancelable `telo:live-reload` event on `window` with `detail: { generation }`; unless a listener cancels it, it calls `location.reload()`. A cancelled event keeps the open stream and adopts the new generation as the page's own, so the same generation announced again dispatches nothing more, while a later one dispatches again on the same stream.

A renderer that can refresh in place cancels the event and does so — `ui-react` revalidates its documents (`modules/ui-react/docs/app.md`, Event stream), so mounted state and unsaved input survive.

## Limits

- A page whose Content-Security-Policy forbids scripts from `'self'` (or `EventSource` connections to it) does not live-reload; refresh it by hand.
- The paths are at the server root, so a server reached behind a path-rewriting proxy reloads only where the proxy forwards them.
