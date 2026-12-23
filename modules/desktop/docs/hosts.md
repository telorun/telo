# Hosts

The module speaks `desktop_host-1` (`kernel/specs/desktop-host.md`) to whatever supplies the application's `Telo.DesktopHost` need.

## `telo run` as the host

When the need's two variables (`TELO_NEED_<NEED>__ENDPOINT`, `__TOKEN`, or the names its `env:` binds) are both unset, `telo run` hosts the application itself, before anything initializes:

- It checks the machine (a display; macOS 14 or later) and starts the `telo-desktop-host` helper — the packaged one, a checkout's build, or the release's download. A failure is `ERR_DESKTOP_HOST_UNAVAILABLE`. Under `telo run --watch` it hosts too — see below.
- It takes a lock per `identifier`, so the application runs once per user. A second start shows the running instance's windows, prints `<productName> is already running (process <pid>, <source>); its windows are shown` and exits 0.
- It binds `127.0.0.1` on a port it remembers across launches, so browser storage keyed by the origin survives restarts, and hands that port to the root's `ports:` entry the need names. A `default:` on that entry wins; when the remembered or declared port is taken, a new one is recorded and `DESKTOP_ORIGIN_CHANGED` names both origins.
- Only the application's own windows reach the port: a request without the cookie the host issues to its windows, or with another `Host` or `Origin`, is answered `403`. A window's first load is on a second loopback port of the host's own — the host origin, assigned at every launch — which sets that cookie and sends the window on to its page; cookies ignore the port, so the one cookie works on both. Every page the host itself shows (the startup view, the inputs form, the sign-in replay) is served there, and the application owns every path of its own origin.
- The helper is started knowing the need's `identifier` and `productName`, so the window class (Linux) is the identifier and the taskbar group and tray item read the product name. The application's icon is the need's `icon`, else the Telo icon; every window uses it.
- A splash screen opens at once (below); inputs the application asks for are asked in a form in a separate window that takes its place, and a boot refusal is shown there.

## Under `telo run --watch`

`telo run --watch` keeps one host for the whole session, so the windows and tray icons stay up across edits, whether an edit replaces only what it changed or starts the application again:

- A window the next generation declares again is **adopted**: it keeps its place, size and maximized state, and its page reloads through the application's live reload (`Http.Server`). Only what the edit changed is applied — a new `title`, `size`, `minSize`, `resizable` or `onClose` is set on the live window, a changed `visible` shows or hides it, a changed `path` loads the new page. A tray icon's icon, tooltip and menu are replaced in place, and its menu items run the new generation's actions.
- A window or tray icon the edited application no longer declares closes once the edit is applied.
- An edit the application refuses (a manifest that does not load, a boot failure) is shown in the startup window, and the windows stay as they were; the next good edit closes it. Closing it never ends the session.
- Changing the need's own parameters (`identifier`, `productName`, `icon`, `port`, `showInDock`, `callbackPaths`, `splashScreen`) restarts the host: the windows close and the application starts as on a fresh launch. Removing the need ends the hosting and the session goes on as a plain watch.
- The session ends on `Desktop.Quit`, when the OS quits the application, or when the user closes the last visible window with no tray icon open — with the exit status of a run without `--watch`.

## Splash screen

The need's `splashScreen` parameter says what the application shows while it starts, and is checked with the need's other parameters by `telo check` and at load. It takes one of three forms:

```yaml
needs:
  desktopHost:
    kind: Telo.DesktopHost
    parameters:
      identifier: run.telo.notes
      productName: Notes
      port: http
      icon: !module-path icon.png
      # a drawn screen — every key optional
      splashScreen:
        image: { light: !module-path splash-light.png, dark: !module-path splash-dark.png }
        text: Opening your notes…
        background: { light: "#ffffff", dark: "#1b1b1f" }
        size: { width: 480, height: 320 }
```

- **Omitted** — the drawn screen with every default.
- **`false`** — no splash screen.
- **A drawn screen** — `{ image?, text?, background?, size? }`:
  - `image` — a PNG of the module written `!module-path`, one per appearance as `{ light, dark }`, or `false` for none. Default: the need's `icon`, else the Telo icon.
  - `text` — a line of plain text (not a translatable text: nothing is translated before the application loads), or `false` for none. Default: `productName`.
  - `background` — `#rrggbb`, or `{ light, dark }`. Default: `{ light: "#ffffff", dark: "#202020" }`.
  - `size` — `{ width, height }` in logical pixels, each at least 1. Default: `{ width: 480, height: 320 }`.
- **A page** — `{ page, size? }`: `page` is a directory of the module written `!module-path` that holds an `index.html`; `size` is as above.

**How it is shown.** A borderless window, centred on the primary monitor, not resizable, at `size`, opens as soon as the host is up and appears when its page has loaded; it closes after your first window is shown (or when startup ends and you opened none). A drawn screen puts the image in the middle, shrunk to fit inside a 32 px margin and never enlarged past its own pixels, and the text on one line beneath it, cut with an ellipsis when too long, in the system font; the background follows the system's light or dark appearance, and the text is black or white, whichever reads better on it. A page is served from your directory and may use any file in it, but no script runs in it (nothing is evaluated, fetched or submitted from a splash), so a page is plain HTML, CSS, images and fonts; an animated PNG animates. While it is open and startup waits for something, the splash gives way to an ordinary window with the inputs form or the reason the app could not start, and returns once the form is answered.

A page beside `image`, `text` or `background` is refused (`NEED_PARAMETERS_INVALID`, at that key), never ignored. A file the module does not ship is `MODULE_PATH_NOT_FOUND`, an image that is not a PNG `HOST_PATH_CONTENT_MISMATCH`, and a page directory without `index.html` `HOST_PATH_CHILD_MISSING` — all reported by `telo check`, and `telo package` / `telo publish` carry the files. There is deliberately no foreground colour, accent, progress, font, image size or minimum duration: a screen needing more is a page. A manifest writing `splashScreen` declares `requires: { telo: ">=<the release that ships it>" }`.

A packaged app (`telo package`) is the same host, with its working directory and `TELO_HOST_STATE_DIR` under the per-user directory of its `identifier`.

## No tray

Where the session has no tray (stock GNOME without the AppIndicator extension), `Desktop.TrayIcon` logs `DESKTOP_TRAY_UNAVAILABLE`, shows nothing, and every `Desktop.Window` is shown at start, `visible: false` ones included. A second start then shows all of them.

## Another shell

A host that sets both variables carries the control channel only: `telo run` starts no helper, takes no lock, binds no port and admits nothing. Fronting the application's ports is that host's concern.
