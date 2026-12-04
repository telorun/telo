# I want my web app in a desktop window with a tray icon

## What you'll see

[hello-web](../hello-web/README.md) in a native window: a main window on `/`, a settings window on `/settings` that starts hidden, and a tray icon whose menu opens either window, writes a status line to the log and quits. Closing a window hides it; the app keeps running until **Quit**.

## Run it

```
telo run ./examples/hello-desktop
telo package ./examples/hello-desktop --out dist/Hello
```

The second command packages the app. A second `telo run` shows the running instance's windows and exits 0.

## Try this

1. Run it and see the main window open on `/`, the settings window hidden at `/settings` and the tray with its menu. [The test](tests/opens-its-windows.yaml) runs the wrapper against a fixture desktop host and checks what it asks for; no window opens.
2. Choose **Quit** from the tray menu: the app asks the host to quit. [Same test](tests/opens-its-windows.yaml).

## How it works

The web app is unchanged. The wrapper starts it with `App.Instance` on the port the desktop host supplies. The `desktopHost` need (`Telo.DesktopHost`) names the app's identifier, product name, icon and the `http` port the windows open on; the host fulfils it when run on a desktop. `Desktop.Window` resources open on that host, one on `/` and one on `/settings` with `visible: false`, both with `onClose: hide`. The `Desktop.TrayIcon` menu items are actions: `Desktop.ShowWindow` for each window, `Console.writeLine` for the status line and `Desktop.Quit` to end the app. `icon.png` (1024 × 1024) and `tray.png` ship with the app with no `files:` entry, named by `!module-path`.

## Change it

- Add a third window on another path, and a tray item that shows it.
- Change `showInDock` and `onClose` to see how the app behaves when its windows close.
- Point `source:` at your own web app.
