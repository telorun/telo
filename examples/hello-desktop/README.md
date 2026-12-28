# I want my web app in a desktop window with a tray icon

## What you'll see

[hello-web](../hello-web/README.md) in one native window on `/`, with a tray icon whose menu opens it, writes a status line to the log and quits. Settings is a page inside the app (`/settings`), not a window of its own. Closing the window hides it; the app keeps running until **Quit**. The window comes back as you left it: its size, position and maximized state survive hiding and showing it, and quitting and starting the app again. While the app starts, a borderless splash opens at the centre of the screen with the app's icon and "Starting Hello world example…" beneath it, and closes once the window is shown.

## Run it

```sh
git clone --depth 1 --branch stable https://github.com/telorun/telo && cd telo
telo run ./examples/hello-desktop
telo package ./examples/hello-desktop --out dist/Hello
```

The second command packages the app. A second `telo run` shows the running instance's windows and exits 0.

## Try this

1. Run it and see the splash, then the window open on `/` and the tray with its menu. [The test](tests/opens-its-windows.yaml) runs the wrapper against a fixture desktop host and checks what it asks for; no window opens.
2. Choose **Quit** from the tray menu: the app asks the host to quit. [Same test](tests/opens-its-windows.yaml).

## How it works

The web app is unchanged. The wrapper starts it with `App.Instance` on the port the desktop host supplies. The `desktopHost` need (`Telo.DesktopHost`) names the app's identifier, product name and the `http` port the windows open on; the host fulfils it when run on a desktop. The `Desktop.Window` opens on that host on `/` with `onClose: hide`; the host remembers its geometry in the app's per-user directory, so the first start uses the module's default 800 × 600 and every later one the size, position and maximized state you left (`modules/desktop/docs/windows.md`); no test here opens a real window. The `Desktop.TrayIcon` menu items are actions: `Desktop.ShowWindow` for the window, `Console.writeLine` for the status line and `Desktop.Quit` to end the app. The need's `splashScreen` draws the splash from the icon and a line of text, on a white or dark background by the system's appearance; omitting it gives the same screen with the product name as its text. It declares no icon, so the taskbar, the tray and the splash show the Telo icon the host carries.

## Change it

- Add a second window on `/settings`, hidden at first, and a tray item that shows it.
- Change `showInDock` and `onClose` to see how the app behaves when its windows close.
- Change the splash: another `text`, an `image`, a `background`, or `splashScreen: { page: !module-path splash }` for a page of your own, or `false` for none.
- Give the app an icon of your own: `icon: !module-path icon.png` on the `desktopHost` need (any PNG size; the host scales it to what each platform takes), and `icon` on the tray icon, with `monochrome: true` for a one-colour shape.
- Point `source:` at your own web app.
