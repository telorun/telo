# Desktop-host protocol — generation `desktop_host-1`

Normative for the control channel between `modules/desktop` (the **module end**) and a desktop host (the **host end**): the process that owns the native windows and tray icons. The module end is the application; the host end is whatever supplies a `Telo.DesktopHost` need — `telo run` as the desktop host, another shell embedding Telo, or a test fixture. The module speaks only this protocol and cannot tell them apart.

## 1. The carrier

One connection serves one fulfilment of the need and is shared by every resource of one application that names it. The module end dials the need's `endpoint` field: a `unix:` URL names a Unix domain socket by its path, an `npipe:` URL a Windows named pipe (`npipe:////./pipe/<name>`). It is a byte stream, and it carries **frames of the controller protocol's framed carrier, byte for byte** (`controller-protocol.md` §3.1): `length` u32 big-endian, `class` u8, `metaLength` u32 big-endian, `meta`, `data`, with `MAX_FRAME_LENGTH` 16 MiB refused from the length prefix before the body is read. Every frame here is a message frame (`class` `0x01`, empty `data`); a data frame is a protocol violation. `@telorun/sdk` exports the codec (`encodeFrame`, `decodeFrame`, `FrameReader`).

The `meta` is the typed-frame JSON (`durable-execution.md` §6) of an **envelope with exactly three members**, in the typed frame's canonical key order:

- `id` — a whole, non-negative number. The module end mints **odd** ids, the host end **even** ones, unique per connection; an id is not reused while a request bearing it is outstanding.
- `type` — the message name.
- `payload` — the message body. On a response it is `{ "ok": <body> }` or `{ "error": { "code", "message" } }`.

There is no `session`: the connection is the session. A message whose table below gives a response is a **request**; the response carries the request's `id` and `type`. A message with no response is a **notification**, and no response is ever sent for it. Requests and notifications of both ends interleave freely; neither end blocks reading on a handler.

A frame either end refuses — a length over the bound, a meta that is not a typed-frame envelope of the three members, an unknown `type`, a payload its table rejects, a response answering no outstanding request — is **terminal**: the refusing end closes the connection and resynchronises nothing. The module end then fails every call in flight and every later one with `ERR_DESKTOP_HOST_PROTOCOL_VIOLATION`.

## 2. Handshake

The first message on a connection is the module end's `Host.Hello` request carrying `generation` (`desktop_host-1`) and the need's `token`. The host checks the token first: a wrong one is answered with an `error` response, code `ERR_DESKTOP_HOST_TOKEN_INVALID`, and the host closes the connection. Otherwise it answers `ok` with **its own** `generation`, never negotiating down. The module end refuses a generation other than its own with `ERR_DESKTOP_HOST_INCOMPATIBLE`, naming both, and closes the connection. A host serves no other message before a successful `Host.Hello`, and the token appears in no other message. A host that accepted the connection and has not answered `Host.Hello` within **5 seconds** is treated as unreachable: the module end closes the connection and refuses with `ERR_DESKTOP_HOST_UNREACHABLE`, naming the endpoint and that the host never answered.

## 2.1 Ending

A connection ends expectedly when the module end closes it or the host closes it after a `Host.Quit` the module sent; nothing is reported, and what the connection held (windows, tray icons) stops holding the application. Any other end — a peer that closes or resets the connection unasked, a refused frame (`ERR_DESKTOP_HOST_PROTOCOL_VIOLATION`) — is an **error**: the module end logs it once per connection at error severity, naming the code, the endpoint and the reason, and the application exits with a non-zero code.

## 3. Messages

Payloads are the request body; `ok` is the response body. Texts (`title`, `tooltip`, `label`) cross already translated and formatted: plain strings, in the application's fallback language.

| Type | From | Request | `ok` |
|---|---|---|---|
| `Host.Hello` | module | `{ generation, token }` | `{ generation }` |
| `Host.Quit` | module | `{}` | `{}` — the host's graceful stop, as SIGTERM |
| `Window.Open` | module | `{ window, path, title?, size?, minSize?, resizable, visible, onClose }` | `{}` |
| `Window.Show` | module | `{ window }` | `{}` — shows and focuses it |
| `Window.Close` | module | `{ window }` | `{}` — destroys it; closing one already closed is `ok` |
| `Tray.Open` | module | `{ tray, icon, monochrome, tooltip?, menu }` | `{ available }` |
| `Tray.Close` | module | `{ tray }` | `{}` |
| `Window.Closed` | host | `{ window }` | notification |
| `Tray.ItemChosen` | host | `{ tray, item }` | notification |
| `Tray.Clicked` | host | `{ tray }` | notification |

- `window` and `tray` are the opening resource's name, unique among the module's resources of that kind. `path` is app-relative, starting with `/`; `size` and `minSize` are `{ width, height }` in logical pixels; `onClose` is `close` or `hide`.
- `icon` is the absolute path of a PNG file. `monochrome: true` marks a one-colour icon whose shape is its alpha: macOS draws it as a template image, Windows and Linux repaint its opaque pixels light or dark to suit the system theme where the platform reports one (light otherwise). `menu` is a list of `{ type: "item", item, label, enabled }` and `{ type: "separator" }`; `item` is the entry's index in the whole list (separators counted), and is what `Tray.ItemChosen` returns.
- `Tray.Open` answers `available: false` where the session has no tray: nothing is shown, the tray does not count as open, and later `Tray.ItemChosen` and `Tray.Clicked` for it never arrive. `Tray.Close` of an unavailable tray is `ok`.
- `Window.Closed` says the user closed a window declared `onClose: close`; the host has destroyed it. A hidden window sends nothing to the module.
- `Tray.Clicked` is a primary click on the icon where the platform separates it from opening the menu (Windows).
- A request naming a `window` or `tray` the host does not hold (other than the closes above) is answered `ERR_DESKTOP_HOST_UNKNOWN_ENTRY`; a request the host cannot carry out, `ERR_DESKTOP_HOST_REQUEST_FAILED`, with the reason in `message`.

## 4. Error codes

| Code | Raised by | Meaning |
|---|---|---|
| `ERR_DESKTOP_HOST_TOKEN_INVALID` | host, then module | the token does not match the host's |
| `ERR_DESKTOP_HOST_INCOMPATIBLE` | module | the host answers another generation |
| `ERR_DESKTOP_HOST_UNREACHABLE` | module | the endpoint could not be dialed, the host never answered `Host.Hello`, or the connection closed |
| `ERR_DESKTOP_HOST_PROTOCOL_VIOLATION` | module | a refused frame (§1) |
| `ERR_DESKTOP_HOST_UNKNOWN_ENTRY` | host | a window or tray the host does not hold |
| `ERR_DESKTOP_HOST_REQUEST_FAILED` | host | a request the host cannot carry out |

## 5. `telo run` as the desktop host

Everything in this section is the host `telo run` implements; none of it is part of the protocol above. A host supplied through the environment carries the control channel only: under it `telo run` starts no helper, takes no lock, binds no port and admits nothing. The window and tray calls `telo run` makes of its helper (`Window.Hide`, `Window.Focus`, `Window.Navigate`) and what the helper reports (`Window.Hidden`, `Window.OpenRequested`, `Navigation.External`, `Helper.Reopened`) are the helper link's own messages, written in `cli/rust/desktop-host/README.md`; this section uses their names.

### 5.1 When `telo run` is the host

`telo run` is the desktop host when the root Application declares a `Telo.DesktopHost` need and the environment — the env files included — sets neither of its fields (`TELO_NEED_<NEED>__ENDPOINT`, `TELO_NEED_<NEED>__TOKEN`, or the names its `env:` binds). Then, before the kernel is built and anything initializes, in this order:

1. the machine is checked (`ERR_DESKTOP_HOST_UNAVAILABLE`: no display, macOS older than 14);
2. the single-instance lock of the need's `identifier` is taken (§5.2); a second start ends here;
3. the two origins are bound (§5.3);
4. the helper `telo-desktop-host` is located and started (`ERR_DESKTOP_HOST_UNAVAILABLE` for every way that fails);
5. the control channel is opened (§5.4).

The kernel is then handed the app origin's socket as the host-supplied listener of that port number, the port number for the root's `ports:` entry the need names, and the need's `endpoint` and `token`, all supplied by name — so the port's environment variable needs no value, `Kernel.PortsResolved` reports it as `{ "port": <n>, "protocol": <the entry's protocol>, "transport": "tcp", "exposure": <the entry's exposure>, "address": "127.0.0.1", "suppliedBy": "host" }`, and neither field is ever in the environment a controller reads. A failure in any step exits 1 with its diagnostic; the lock is released and the sockets removed on every exit path. Under `telo run --watch` the host lives for the whole watch session and serves every kernel generation (§5.10).

### 5.2 Single instance

The **desktop host's directory** holds everything below that is the host's own: the lock, `port`, the webview store, `window-state.json` and `secret-seed`. It is `desktop-host/` in the per-user application directory — `$XDG_DATA_HOME/<identifier>` (else `~/.local/share/<identifier>`), `~/Library/Application Support/<identifier>`, `%LOCALAPPDATA%\<identifier>`. The host value `TELO_HOST_DESKTOP_STATE_DIR`, when the environment, env files included, supplies it, stands for that per-user `<identifier>` directory as a whole (a relative value read against the working directory): the host's files are then in `desktop-host/` beneath the supplied directory and the kernel's state default is `state/` beneath it, so a run given a directory of its own never meets the lock, origin, store, seed or state of the installed application or of another such run. A named `TELO_HOST_STATE_DIR` still wins. Without the value nothing changes, and a packaged app keeps its per-user directory.

The lock is a local socket in the desktop host's directory, `instance.sock`; where that path would exceed 103 bytes, `telo-desktop-<uid>/<digits>.sock` under the first of `$XDG_RUNTIME_DIR` and the temporary directory where that path fits, a `0700` directory; on Windows the named pipe `\\.\pipe\telo-desktop-<digits>`. `<digits>` are the first 16 hex digits of the SHA-256 of the identifier, a NUL byte and the desktop host's directory, so two directories are two locks. A start that can listen on it holds the lock. A socket file nothing answers is left by a crashed instance and is replaced.

A start that finds the lock answered is a **second start**. It sends one JSON line `{"type":"show"}`; the holder shows its windows (§5.6) and answers one line `{"pid":<process id>,"source":"<the manifest or packaged executable it runs>"}` and closes. The second start prints `<productName> is already running (process <pid>, <source>); its windows are shown` on stdout and exits 0, having started nothing.

Everything in the desktop host's directory — the lock, `port`, the helper's `webview/` store, `window-state.json` and `secret-seed` — is read and written only by the lock's holder. On macOS the helper's store is a WebKit data store named after the `identifier`, or after the desktop host's directory when `TELO_HOST_DESKTOP_STATE_DIR` supplies it. `secret-seed` is the host's seed: the holder reads it, creating it on the first start, and hands it to the kernel as `TELO_HOST_SECRET_SEED` unless the environment, env files included, names one (then the file is not read); the read-or-create rule and the file's format are `packages/secret-seed/README.md`'s. A file that does not hold a seed is `ERR_NEED_HOST_VALUE_INVALID` naming the file, never regenerated, and a second start that finds the lock held writes nothing. `TELO_HOST_STATE_DIR` is `state/` in the application directory (the supplied one, else the per-user one) unless one is named.

### 5.3 The origins

A window loads two origins, each a socket listening on `127.0.0.1` only.

- The **app origin**, `http://127.0.0.1:<port>`, is the application's, on a port that stays the same across launches so browser storage keyed by the origin does too. The port is the `default:` of the root's `ports:` entry the need names when it declares one; otherwise the number recorded in `port` in the desktop host's directory (§5.2), OS-assigned and recorded on the first start. When that port cannot be bound, or the file holds no port, a new OS-assigned port is recorded and a `DESKTOP_ORIGIN_CHANGED` warning names both origins. No file is a first start and warns nothing.
- The **host origin**, `http://127.0.0.1:<host port>`, serves every page the host itself shows in a window (§5.5, §5.8, §5.9), on a port the OS assigns at every start. It is recorded nowhere, never handed to the kernel and not reported on `Kernel.PortsResolved`.

A cookie ignores the port, so the admission cookie (§5.5) is sent to both origins.

### 5.4 The control channel

On Unix the channel is the socket `control.sock` in a fresh directory created `0700` under `$XDG_RUNTIME_DIR` (else the temporary directory), its `endpoint` `unix://<path>`; on Windows the named pipe `\\.\pipe\telo-desktop-<random>`, its `endpoint` `npipe:////./pipe/telo-desktop-<random>`. The `token` is fresh for every start. The host answers `Host.Hello` per §2, mints even ids, and refuses frames per §1. `Window.Open` creates the window, whose first load is its admission on the host origin, sending it on to `<app origin><path>` (§5.5); `Host.Quit` is answered and then the host takes its graceful stop (§5.7). A connection that ends closes the windows and tray icons it opened — except under `telo run --watch`, where one that ends under a replaced generation, or during a reconcile, keeps them for what opens them again (§5.10).

### 5.5 Admission

**The host never answers a request on a connection it handed to the kernel, and every page the host shows in a window is served on the host origin.** A webview pools keep-alive connections across every window of its data store and the application's server keeps an idle connection open, so any later request on an admitted connection — whatever it asks for — is the application's.

On both origins the head of a request is read up to 16 KiB and for at most 10 seconds; a longer one is refused, a slower one dropped. The **admission secret** is a random value fresh for every start, distinct from the `token`.

**The app origin** admits each connection on its first request, before the kernel sees it:

- `Host` must be exactly `127.0.0.1:<port>`.
- A request carrying the `telo-window` cookie equal to the admission secret, whose `Origin` is absent, the app origin or the host origin (the sign-in form of §5.9 is submitted from the host origin), is handed to the kernel's listener whole, with the bytes already read; the host reads nothing more of that connection.
- An armed external sign-in return (§5.9) is answered by the host, with `Connection: close`. It never holds the cookie, so it is always the first request of a connection of its own.
- Everything else — a missing or wrong cookie, a forged `Host` or `Origin`, a malformed head — is answered `403 Forbidden` with `Connection: close`, and closed.

The application owns every path of the app origin: the host serves no page there and reads no query parameter.

**The host origin** reads every request itself and answers each with `Connection: close`. `Host` must be exactly `127.0.0.1:<host port>`, and `Origin` absent or the host origin.

- For each window it opens, the host issues a single-use code bound to that window and to a destination: the window's path and query on the app origin, or a page of the host's own on the host origin: `/splash/` for the splash, `/startup` for the startup window (§5.8). The window's first URL is `<host origin>/admit?code=<code>`. A `GET` of it carrying a code the host issued and nobody used is answered `303 See Other`, `Location` the destination as an absolute URL built from its origin — never from the request, so no path makes a redirect leave the origins — `Set-Cookie: telo-window=<admission secret>; HttpOnly; SameSite=Strict; Path=/`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`. A code is revoked when its window closes.
- `GET /splash/…`, `GET /startup`, `POST /startup/answers` (§5.8) and `GET /return` (§5.9) must carry the cookie.
- Everything else — an unknown or used code, a missing or wrong cookie, a forged `Host` or `Origin`, a path the host serves no page at — is answered `403 Forbidden`.

Neither secret appears in argv, a URL or the manifest's scope, and both join the root's redaction set. A connection admitted on the app origin while no server can take it — a window opened before the application's server is up — is answered `503` with the host's page: the host's minimal startup page while it starts, the boot-refusal view once startup failed (§5.8).

### 5.6 Windows

Every window is opened in the application's own webview data store. Without a tray (the session has none: `Tray.Open` is answered `available: false`), every window is opened shown, `visible: false` ones included, so the application stays reachable.

A second start, and on macOS a click on the Dock icon, shows again every window the application opened declared `visible: true`, and every one declared `visible: false` while no tray icon is open; it focuses the first of them opened. Any other window is left as it is — one declared `visible: false` that a tray item showed and the user hid stays hidden while the tray icon is open.

A `window.open` on the app origin opens another window, admitted with a code of its own, shown, closed when the user closes it; one on the host origin opens nothing and is logged. A navigation to either origin loads in the window. A navigation to any other origin is not loaded: an `http` or `https` one opens in the system browser, anything else is refused and logged.

**Showing.** A window shown — by `Window.Show`, a second start, a tray item — is un-minimized, brought to the front and focused, where it was hidden: a non-resizable window keeps `size` however it was hidden and shown, and a resizable one comes back with the size, position and maximized state the user left it in (hidden maximized, shown maximized). The helper is the process that received the click, so each platform's foreground rule is met (X11: the window is presented with the X server's time, which a window manager honours as a user action; Windows: the foreground is taken by the helper's own window; macOS: the application is activated, whatever its Dock policy).

**Remembered geometry.** Every window the application opens (never the host's own: the splash and startup windows) starts at the size, position and maximized state it had when the app last ran. They are kept per window name in `window-state.json` in the desktop host's directory (§5.2), written when the changes stop (400 ms) and when a window is hidden or closed and the helper quits; `size` applies only to a window with no saved state. A maximized window keeps the un-maximized size and position it had, which returns when the user un-maximizes it. A `resizable: false` window always opens at its declared `size`, and only its position returns. A saved position no longer on a connected monitor is dropped (the system places the window) and the saved size kept, clamped to the monitor. The helper does this itself: it sees every geometry change and the host owns no seam for them, so `Helper.Init` names the file (`windowStateFile`) and `Window.Open` says whether the window is remembered (`remember`, false for the host's own windows). A file that cannot be read or understood is ignored and reported as `Helper.Warned`, which the host logs at warning severity with the path and the reason; so is a write that fails. A window adopted by a later kernel generation keeps its live geometry; only a window the helper opens is restored.

**Splash screen.** The need's `splashScreen` parameter is `false`, a drawn screen `{ image?, text?, background?, size? }` or a page `{ page, size? }`, judged with the need's parameters when the application is checked and loaded (a page beside a drawn screen's key is `NEED_PARAMETERS_INVALID` at that key; `page` is a module directory holding `index.html`, `HOST_PATH_CHILD_MISSING` otherwise). The host reads it with every default applied: omitted is the drawn screen; `image` defaults to the need's `icon`, else the helper's Telo icon, `text` to `productName`, `background` to `{ light: #ffffff, dark: #202020 }`, `size` to 480 × 320 logical pixels; every path is the absolute path of the module file. The keys and their meaning are `modules/desktop/docs/hosts.md`'s. It is shown in the host's splash window (§5.8).

**Names and icons.** The helper is started knowing the application's `identifier` and `productName`, so its windows' class is the `identifier` and the taskbar group and tray item read the `productName` (§5.1's helper link carries them as command-line arguments). A window with no `icon` declared by the need shows the Telo icon.

### 5.7 Shutdown

The host's graceful stop is the stop SIGTERM takes: on `Host.Quit`, when the OS or the macOS menu quits the helper, and — once some window has been shown or a tray icon open — when the user closes a window — or hides one declared `onClose: hide` — and that leaves no window visible and no tray icon open. The host's own windows (§5.8) never count. An application that has shown neither keeps running. A helper that ends unasked stops the application the same way, logs the cause at error severity, and the exit status is 1. However the application ends, its windows and tray icons are closed and the helper quits; the exit status is otherwise the application's.

### 5.8 The splash, the startup window and the host's pages

The host has two windows of its own, both admitted like any window, on the host origin, never reported to the application, never counting toward "nothing is visible" and never shown again by a second start. Neither is remembered (`remember: false`, §5.6).

**The splash** (`telo.splash`) is what the user sees while the application starts: as soon as the helper is up, before the kernel loads, the host opens it **borderless** (no title bar or borders), **centred on the primary monitor**, **not resizable**, at the need's `splashScreen` `size`, and **hidden**: the helper reports the window's first page finished loading (`Window.Loaded`) and the host shows it then, so no blank frame is ever on screen. A user cannot close it (it has no close button; closing it any other way only hides it). A need declaring `splashScreen: false` has no splash: nothing opens before the application's own first window, except the startup window when it is needed.

**The startup window** (`telo.startup`) is a normal window — decorated, resizable, centred, sized by the host (520 × 420 logical pixels, not configurable) and titled `productName` — opened only when it has something to show: the missing-inputs form and the boot-refusal view, nothing else. When either is needed the splash is closed and the startup window opened; once the form is answered the startup window is closed and the splash opened again. A user closing the startup window while the application is starting asks the host to stop; a close of the splash the host itself makes never does. `SIGINT` / `SIGTERM` stop as always.

**Pages.** On the host origin, every one needing the cookie:

- `GET /splash/` and the files beneath it are the splash, below. Once startup ended (`Kernel.Started`) every one is `404 Not Found`.
- `GET /startup` renders the startup window's current state and `POST /startup/answers` takes the inputs form and answers `303` to `/startup`; once startup ended both are `404`.

**The splash's pages.** A drawn screen is a page the host writes, with no script: the image centred, shrunk to fit the window less a 32 px margin on every side and never enlarged beyond its own pixel size, the text on one line beneath it (ellipsised when too long) in the system UI font, the `background` of the appearance in use (`prefers-color-scheme`) and the text colour black or white, whichever has the higher WCAG contrast against that background, computed per appearance by the host. `image: false` and `text: false` leave theirs out; a light and a dark image are one `<picture>`; an animated PNG animates. The page is `/splash/`, its images `/splash/image-light.png` and `/splash/image-dark.png`, and the image `app-icon` is the Telo icon the helper carries, which the host reads from the helper (`Helper.Icon`, the helper README) so the icon has one source. A page screen serves the author's `page` directory under `/splash/` and the window loads `/splash/` (its `index.html`); a file is served only when it is inside the directory after the path is decoded and any link resolved — a traversal, a link out of the directory, a directory and an unreadable file are `404`.

**No script runs in the splash**, whoever wrote the page: every splash response, an error included, carries `Content-Security-Policy: default-src 'self'; script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:`, with `Cache-Control: no-store`. Nothing is pushed to the page and it never reloads itself: the splash shows nothing of the startup's state.

**State.** The startup window shows the inputs form while the load asks for inputs nothing supplies, and the **boot-refusal view** once startup failed — the diagnostics `telo run` prints, as text. The `503` of an admitted connection no server takes is the host's own minimal page: a startup notice while starting, the boot-refusal view after a failure.

**Missing inputs.** Where `telo run` would ask at a terminal, the host asks in one form in the startup window, each input by its declaration: its environment variable, title or description, type (text, a `select` for an `enum` or a boolean, a masked field for a secret or sensitive field, a text area for JSON), the constraints the terminal asker lists, and the kernel's refusal of the previous answer. Answers are text, decoded exactly like an environment value and never written to the environment; a refused one is asked again in the startup window, which reopens with the non-sensitive values kept and a new token. The form carries a single-use token (the admission cookie and `Origin` check already gate the request); a submission with any other token changes nothing. Closing the window while the form waits declines the inputs, so the load fails with the missing-values refusal. `--no-input` asks nothing and refuses as it always has, without waiting for a window. Nothing offers to save the answers.

**Boot refusal.** A failure that makes `telo run` print diagnostics and exit 1 still prints them, and also shows them in the startup window; the exit (status 1) comes when the user closes the window, the helper ends, or the process is told to stop. A user who already closed the startup window (declining the form) is not shown the refusal again. A refusal that happens before the helper is up exits at once.

**Closing.** The splash and the startup window close as soon as the application has opened its first visible window — after that window is shown, so there is never a moment with none — or, when startup ends and it opened none, at the end of startup.

### 5.9 External sign-in

A sign-in that leaves for an external identity provider returns through the app origin, so the web app's own redirect address, built from its origin, works unchanged.

**The armed return.** The host holds at most one. Each navigation a window sends to the system browser (`Navigation.External`, and a `window.open` to another http(s) origin) arms it, recording that window; a later one replaces it. It is cleared when that window is closed — hiding a window does not clear it. Nothing arms it when the need declares no `callbackPaths`.

**The return.** A request to the app origin that is not admitted by the cookie — it carries none, or a foreign `Origin` — whose `Host` is the app origin's and whose path is exactly one of the need's `callbackPaths` is the return while one is armed. The path is compared as written in the request line, case-sensitively, with nothing normalized: `//auth/callback`, `/auth/./callback`, `/auth%2Fcallback`, a trailing slash or a different case is not the declared path. `Host` is checked as for any request; `Origin` is not: a provider answering with `form_post` sends the POST from its own origin, so a foreign `Origin` is expected on this one request, and the armed return, the declared path and the `Host` check are what admit it. A return of another method than `GET` or `POST`, a `POST` that is not `application/x-www-form-urlencoded` (parameters after the type allowed), that states no single `Content-Length` or states one over 64 KiB, and any request while nothing is armed or to another path are `403` with `Connection: close`, and leave an armed return armed. The first accepted return uses it up — before its body is read, so no second one can take it.

**The host's answer.** The host does not serve the return to the browser. It answers `200`, `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, with the body `<p>Return to <productName> to finish signing in.</p>` (`productName` HTML-escaped); focuses the window that armed the return (`Window.Focus`); and replays the request there with `Window.Navigate`:

- a `GET` to `<app origin><path>?<query>` as received, which the window loads with its cookie;
- a form `POST` to `<host origin>/return?code=<code>`. The code is 18 random bytes, base64url, bound to the window, the path and the form's fields in order, duplicates kept, valid for two minutes and revoked when the window closes. The host answers a `GET /return` carrying the cookie and exactly one `code` holding a live code: `200`, `text/html`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, a `<form method="post" action="<app origin><path>">` with a hidden `<input>` per field (name and value HTML-escaped, in the order received) and a script that submits it at once. The code is used up when served; a second use, an unknown or expired code, or a request without the cookie is `403`. The submission carries the cookie and the host origin as `Origin`, which the app origin admits (§5.5), so it reaches the application on whichever connection the webview uses, whatever the window showed before.

No field is logged or given to the helper; the code reaches the helper only inside the `Window.Navigate` URL, and the host logs `desktop.signin.return_used`, with no value, when it replays a return.

**What stays the web app's.** The host cannot tell a genuine provider return from a forged one: the protection is the web app's own `state` / PKCE check. A web app that allowlists the `Origin` of its callback `POST` must accept the host origin, whose port changes every start, as a `form_post` callback already must accept the provider's. A popup flow that relies on `window.opener` is not supported: a navigation to another origin opens the system browser, which has no opener. A provider that accepts any loopback port (RFC 8252 §7.3) needs nothing more; one that matches the redirect address exactly needs the port's `default:` on the root, since the origin is then the same every launch.

### 5.10 Under `telo run --watch`

`telo run --watch` reconciles the running kernel on each edit and builds another only when it must (`watch-generation.md`). A reconcile keeps the host session, its connection and its windows: a window or tray icon a rebuilt resource closes and opens again is adopted as below, and one nothing opens again is closed when the reconcile ends. As the desktop host it keeps **one host session for the whole watch session** and gives each generation what is the generation's own; `desktop_host-1` is unchanged.

- **The session** keeps the machine check, the single-instance lock, both origins (the app-origin socket and its `port` file, and the host origin), the admission secret (a `telo-window` cookie stays valid), the helper and its webview store, the control channel's `endpoint` and `token` (handed by name to every generation), the seed, `TELO_HOST_STATE_DIR`, the input session, the startup flow and the armed sign-in return (still cleared when its window closes).
- **Each generation** has its own kernel, its own connection (a fresh `Host.Hello` with the same `token`) and its own application server behind the app origin. A connection admitted while no server takes it is answered `503` with the startup view, or the boot-refusal view after a failure (§5.5, §5.8).

**The host is keyed by the need's parameters** — `identifier`, `productName`, `icon`, `port`, `showInDock`, `callbackPaths` and `splashScreen` — and the need is read again for every generation, before its kernel is built. A generation whose need's parameters differ stops the host and starts a new session before its kernel is built, everything above taken as on a start: the windows close, the lock and the origins are taken anew (§5.2, §5.3), the seed and `TELO_HOST_STATE_DIR` are the new `identifier`'s unless the environment names them, and the splash or startup window appears. The input session is the CLI's and outlives it. A generation with no desktop need stops the host and the session goes on as a plain watch; one whose need appears starts it.

**Kept.** From the moment the session cancels a generation to replace it, that generation's `Window.Close` and `Tray.Close` are answered as usual and the end of its connection is taken as usual, but its windows and tray icons stay as they are. A close the application makes at any other time, a reconcile aside, (a `with:` scope ending) closes.

**Adopted.** A later generation's `Window.Open` or `Tray.Open` naming a kept window or tray icon adopts it and is answered `ok` (`{ available: true }` for a tray). The helper does not open it again, so it keeps its live size, position and maximized state (§5.6). Each declared attribute is compared with the declaration the window was last opened or adopted with:

- unchanged, it stays as the user left it;
- a changed `title`, `size`, `minSize`, `resizable` or `onClose` is set on the live window (`Window.Update`); only a changed `size` touches its geometry;
- a changed `visible` shows or hides it;
- a changed `path` loads `<app origin><path>` in it (`Window.Navigate`); an unchanged one leaves the page to reload through the application's own live reload;
- a tray icon's icon, tooltip and menu are replaced in place (`Tray.Update`), and a later `Tray.ItemChosen` index refers to the new menu. A tooltip the new declaration no longer names has no in-place form: the tray icon is closed and opened again.

A kept window or tray icon nothing adopted — removed or renamed — is closed at the next `Kernel.Started`.

**Between generations**, while no connection is open, what a kept window or tray icon reports (a tray item, `Window.Closed`) is dropped; a window the user closes with `onClose: close` is forgotten, so the next generation opens it anew.

**The startup window.** The first generation of a host session shows the splash and the startup window exactly as §5.8 describes; the splash is a first-start concern and is never shown again after that generation's `Kernel.Started` (a host restart is a new first start). A later generation shows `telo.startup` only for the inputs form or the boot-refusal view, and the windows kept stay up untouched; it closes once a generation has started and opened or adopted its first visible window, or at the end of its startup. The refusal waits for nothing: the session goes on watching, and the next edit starts another generation. Closing `telo.startup` never stops the session.

**What stops the session**: `Host.Quit`, the OS or the macOS menu quitting the helper, and the user closing or hiding the last visible window with no tray icon open (§5.7), with the exit status of a run without `--watch`. A second start shows the windows and prints the holder (§5.2).
