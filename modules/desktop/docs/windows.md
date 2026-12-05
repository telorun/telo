# Windows

`Desktop.Window` is a `Telo.Service`. When the application runs it sends the host a `Window.Open`; when it stops it sends `Window.Close`. While a window is open it keeps the application alive.

```yaml
kind: Desktop.Window
metadata: { name: mainWindow }
host: !ref desktopHost
title: Hello
size: { width: 480, height: 320 }
minSize: { width: 320, height: 240 }
onClose: hide
```

| Field | Meaning |
| --- | --- |
| `host` | The application's `Telo.DesktopHost` need, as `!ref`. Anything else is `REFERENCE_KIND_MISMATCH`. |
| `path` | App-relative path the window opens at; default `/`. Every window opens on the need's one origin. |
| `title` | A `Text`, shown in the application's fallback language until the page sets its own document title. |
| `size`, `minSize` | `{ width, height }` in logical pixels. `size` defaults to `{ width: 800, height: 600 }`; `minSize` has no default. |
| `resizable` | Default `true`. |
| `visible` | Default `true`; `false` starts the window hidden. Where the session has no tray icon it is shown at start anyway, so the application stays reachable. |
| `onClose` | `close` (default) destroys the window when the user closes it and stops holding the application for it; `hide` keeps it, and it is shown again by `Desktop.ShowWindow`, a tray item, a second start or (macOS) a click on the Dock icon. Hiding is not stopping: under `telo run` the application stops when no window is visible and no tray icon is open, so an `onClose: hide` window with a tray icon keeps the application running, and without one hiding the last window stops it. |

**Windows come back as the user left them.** A window shown again after being hidden has the same size, position and maximized state. Under `telo run` (and a packaged app) the same holds across a quit and restart: each window's size, position and maximized state are kept per window name in `desktop-host/window-state.json` in the application's per-user directory, and `size` applies only the first time a window opens. A window hidden or quit while maximized starts maximized, and un-maximizing it restores the size it had before. A `resizable: false` window always opens at `size` (its position is still restored), and a saved position no longer on any connected monitor is dropped so the system places the window. A saved file that cannot be read is logged at warning severity and ignored; deleting it restores the declared sizes.

`Desktop.ShowWindow` takes a `window:` slot naming a `Desktop.Window` and shows and focuses it. If the host connection ends, the application is no longer held by its windows. After a `Desktop.Quit` that is the expected end and silent; a host that goes away on its own (a crash, a reset connection, a refused frame) is logged once at error severity with the code, the endpoint and the reason, and the application exits non-zero. A host that accepts the connection but does not answer the handshake within 5 seconds is `ERR_DESKTOP_HOST_UNREACHABLE`.

When the user closes a window declared `onClose: close` the host sends `Window.Closed`: the window stops holding the application, and a window or tray icon declared in a `Telo.Sequence`'s `with:` sends `Window.Close` / `Tray.Close` as the sequence ends.

Errors from the host reach the caller with the host's own code (`ERR_DESKTOP_HOST_UNKNOWN_ENTRY`, `ERR_DESKTOP_HOST_REQUEST_FAILED`); a wrong token, another protocol generation and an unreachable endpoint are `ERR_DESKTOP_HOST_TOKEN_INVALID`, `ERR_DESKTOP_HOST_INCOMPATIBLE` and `ERR_DESKTOP_HOST_UNREACHABLE` (see the diagnostics reference).
