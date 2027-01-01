# Changelog

## 0.6.0 - 2026-12-31
### Added
* Each tray click or menu choice writes one `desktop.action` record, and the lines logged while it runs carry `telo.unit.id`.

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.3.0 - 2026-12-07
### Added
* A desktop app can say what it shows while it starts: the Telo.DesktopHost need takes a splashScreen parameter — false, a drawn screen ({ image, text, background, size }, image a PNG !module-path or { light, dark } of two, background #rrggbb or { light, dark }) or a page of the module ({ page, size }, page a directory holding index.html) — checked by telo check and at load: a page beside a drawn screen's key is NEED_PARAMETERS_INVALID at that key, and a missing file MODULE_PATH_NOT_FOUND. A Telo.HostPath may say what its directory holds, x-telo-type: { name: Telo.HostPath, contains: [index.html] }: a !module-path directory missing an entry, at a resource field, a need parameter at any depth or an import's input, is HOST_PATH_CHILD_MISSING, and an existing path that is a file or lacks an entry is refused when the resource is created (ERR_HOST_PATH_CHILD_MISSING). A manifest writing either needs a telo of this release.
* A desktop app now looks like itself: the helper is told the app's identifier and product name before the toolkit starts (window class, taskbar group and tray item), an app with no icon shows the Telo icon, a Desktop.TrayIcon without an icon shows the app's icon, else the Telo icon the module ships, monochrome tray icons are repainted light or dark on Windows and Linux, and a Desktop.Window with no size opens at 800 by 600. Desktop.TrayIcon.icon is now optional, and every host accepts it: the module always names an icon to the host.
* A desktop app now shows a real splash screen while it starts: a borderless window centred on the primary monitor, drawn from the Telo.DesktopHost splashScreen parameter (the icon and a line of text on a light or dark background, or your own page of HTML served with no script allowed), shown once its page has loaded and closed after the app's first window is shown. The inputs form and a boot refusal now open in a separate normal window instead. Needs a telo of this release.
* A desktop app's windows come back exactly as the user left them: the same size, position and maximized state after being hidden and shown, and after a quit and restart (kept per window in desktop-host/window-state.json in the app's per-user directory). A window's declared size applies only on its first start, a fixed-size window keeps its size, a saved position no longer on a connected monitor is dropped, and a window state file that cannot be read or written is logged at warning severity and ignored.
* telo run --watch now hosts desktop apps. One host session lasts the whole watch session: the windows and tray icons stay up across edits, keeping their place, size and maximized state, while the application restarts behind them and their pages reload through live reload. Only what an edit changed is applied to a window (its title, size, minimum size, resizability, close behaviour, visibility or path) and a tray icon's icon, tooltip and menu are replaced in place; a window or tray icon the edit removed closes once the new generation has started. An edit the application refuses is shown in the startup window while the windows stay as they were, and changing the Telo.DesktopHost need's own parameters restarts the host. The watch refusal of ERR_DESKTOP_HOST_UNAVAILABLE is gone.

## 0.2.0 - 2026-11-12
### Added
* Documentation: `telo run` as the desktop host (single instance, remembered loopback origin, admission through a second loopback origin of the host's own that serves every page the host shows, startup view), external sign-in through the need's `callbackPaths` (a `form_post` return arrives with the host origin as `Origin`), windows shown where the session has no tray, and what `onClose: hide` means for stopping.

## 0.1.0 - 2026-11-09
### Added
* New module: native windows (Desktop.Window), a tray icon with a menu of actions (Desktop.TrayIcon), Desktop.ShowWindow and Desktop.Quit, speaking the desktop_host-1 protocol to any desktop host supplied through the Telo.DesktopHost need.
