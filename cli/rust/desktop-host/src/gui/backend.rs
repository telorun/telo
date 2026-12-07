//! The toolkit behind [`Backend`]: tao windows carrying wry webviews, tray-icon
//! icons with muda menus. Linked and run on Linux; Windows and macOS are
//! type-checked only (see `gui.rs`).
//!
//! No Node twin: this crate has none (see `lib.rs`).

use crate::helper::{Backend, Notifier};
use crate::icon;
use crate::link::LinkWriter;
use crate::menu::{item_id, MenuEntry};
use crate::messages::{Init, Notification, Size, TrayOpen, TrayUpdate, WindowOpen, WindowUpdate};
use crate::navigation;
#[cfg_attr(target_os = "linux", allow(unused_imports))]
use crate::window_state::{centered_on, place, Geometry, Monitor, SaveFailures, WindowStates};
use std::cell::Cell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event_loop::EventLoopWindowTarget;
use tao::window::{Icon as WindowIcon, Window, WindowBuilder, WindowId};
use tray_icon::menu::{Menu, MenuId, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon as TrayImage, TrayIcon, TrayIconBuilder};
use wry::{NewWindowResponse, PageLoadEvent, WebView, WebViewBuilder};

use super::UserEvent;

#[cfg(target_os = "linux")]
mod linux_window;

/// A window and the webview in it. The webview is dropped first.
struct GuiWindow {
    _webview: WebView,
    window: Window,
    /// Whether its geometry is kept between runs (`Window.Open.remember`).
    remember: bool,
    /// Where the window was when it was hidden, put back when it is shown: a window manager places
    /// a hidden window anew.
    hidden_at: Option<Where>,
    /// The declaration its size constraints follow, as last opened or updated.
    resizable: bool,
    size: Option<Size>,
    min_size: Option<Size>,
}

/// A tray icon and what its image was made from, so an update can repaint it.
struct GuiTray {
    icon: TrayIcon,
    source: PathBuf,
    monochrome: bool,
}

/// A shown window's place and whether it was maximized.
struct Where {
    position: Option<(i32, i32)>,
    maximized: bool,
}

/// How long a window's geometry must stay unchanged before it is written: a drag is one write.
const GEOMETRY_DEBOUNCE: Duration = Duration::from_millis(400);

/// Everything the toolkit holds, between requests.
pub struct GuiState {
    notifier: Arc<LinkWriter>,
    init: Option<Init>,
    /// The application's icon: the declared one, else the Telo icon.
    app_icon: Option<icon::Rgba>,
    #[cfg(not(target_os = "macos"))]
    web_context: Option<wry::WebContext>,
    #[cfg(target_os = "macos")]
    _app_menu: Option<Menu>,
    /// The remembered geometry, when `Helper.Init` named a file.
    states: Option<WindowStates>,
    save_failures: SaveFailures,
    /// When a geometry change is due to be captured and written.
    geometry_due: Option<Instant>,
    windows: HashMap<String, GuiWindow>,
    names: HashMap<WindowId, String>,
    trays: HashMap<String, GuiTray>,
}

impl GuiState {
    pub fn new(notifier: Arc<LinkWriter>) -> Self {
        GuiState {
            notifier,
            init: None,
            app_icon: None,
            #[cfg(not(target_os = "macos"))]
            web_context: None,
            #[cfg(target_os = "macos")]
            _app_menu: None,
            states: None,
            save_failures: SaveFailures::default(),
            geometry_due: None,
            windows: HashMap::new(),
            names: HashMap::new(),
            trays: HashMap::new(),
        }
    }

    pub fn window_name(&self, id: WindowId) -> Option<String> {
        self.names.get(&id).cloned()
    }

    /// A window was resized or moved: its geometry is captured once the changes stop.
    pub fn geometry_changed(&mut self, id: WindowId) {
        if self.states.is_some() && self.names.get(&id).and_then(|name| self.windows.get(name)).is_some_and(|held| held.remember) {
            self.geometry_due = Some(Instant::now() + GEOMETRY_DEBOUNCE);
        }
    }

    pub fn geometry_due(&self) -> Option<Instant> {
        self.geometry_due
    }

    /// Captures every remembered window and writes the file if anything changed.
    pub fn flush_geometry(&mut self) {
        self.geometry_due = None;
        if let Some(states) = self.states.as_mut() {
            for (name, held) in self.windows.iter().filter(|(_, held)| held.remember) {
                remember_geometry(states, name, &held.window);
            }
        }
        self.write_states();
    }

    fn write_states(&mut self) {
        if let Some(result) = self.states.as_mut().map(WindowStates::save) {
            if let Some(message) = self.save_failures.record(result) {
                self.notifier.notify(Notification::Warned { message });
            }
        }
    }
}

/// [`GuiState`] with the event loop's window target, which only exists inside a
/// handler call and is what creates windows.
pub struct GuiBackend<'a> {
    state: &'a mut GuiState,
    target: &'a EventLoopWindowTarget<UserEvent>,
}

impl GuiState {
    /// Captures one remembered window now and writes the file.
    fn capture_geometry(&mut self, window: &str) {
        if let (Some(states), Some(held)) = (self.states.as_mut(), self.windows.get(window)) {
            if held.remember {
                remember_geometry(states, window, &held.window);
                self.write_states();
            }
        }
    }
}

impl<'a> GuiBackend<'a> {
    pub fn new(state: &'a mut GuiState, target: &'a EventLoopWindowTarget<UserEvent>) -> Self {
        GuiBackend { state, target }
    }

    fn window(&self, window: &str) -> Result<&GuiWindow, String> {
        self.state.windows.get(window).ok_or_else(|| format!("no window '{window}'"))
    }
}

impl Backend for GuiBackend<'_> {
    fn configure(&mut self, init: &Init) -> Result<(), String> {
        let image = match &init.icon {
            Some(path) => icon::read_png(path)?,
            None => icon::telo_icon(),
        };
        self.state.app_icon = Some(image);
        #[cfg(not(target_os = "macos"))]
        {
            std::fs::create_dir_all(&init.webview_directory)
                .map_err(|e| format!("cannot create the webview directory {}: {e}", init.webview_directory.display()))?;
            self.state.web_context = Some(wry::WebContext::new(Some(init.webview_directory.clone())));
        }
        #[cfg(target_os = "macos")]
        {
            use tao::platform::macos::{ActivationPolicy, EventLoopWindowTargetExtMacOS};
            if init.show_in_dock {
                self.target.set_activation_policy_at_runtime(ActivationPolicy::Regular);
            }
            self.state._app_menu = Some(install_app_menu(&init.product_name)?);
            let png = match &init.icon {
                Some(path) => std::fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?,
                None => icon::telo_icon_png().to_vec(),
            };
            set_dock_icon(&png)?;
        }
        if let Some(path) = &init.window_state_file {
            let (states, warning) = WindowStates::load(path.clone());
            if let Some(message) = warning {
                self.state.notifier.notify(Notification::Warned { message });
            }
            self.state.states = Some(states);
        }
        self.state.init = Some(init.clone());
        Ok(())
    }

    fn open_window(&mut self, spec: &WindowOpen) -> Result<(), String> {
        let init = self.state.init.clone().ok_or("Helper.Init has not been served")?;
        let mut builder = WindowBuilder::new()
            .with_title(spec.title.clone().unwrap_or_else(|| init.product_name.clone()))
            .with_resizable(spec.resizable || cfg!(target_os = "linux"))
            .with_decorations(spec.decorated);
        let remember = spec.remember && self.state.states.is_some();
        let saved = self.state.states.as_ref().filter(|_| remember).and_then(|states| states.get(&spec.window));
        let placement = place(saved, spec.size, spec.resizable, &monitors_of(self.target));
        if let Some(size) = placement.size {
            builder = builder.with_inner_size(LogicalSize::new(size.width, size.height));
        }
        if let Some((x, y)) = placement.position {
            builder = builder.with_position(PhysicalPosition::new(x, y));
        }
        // GTK centres a window itself, below, wherever the display server allows a position at all.
        #[cfg(not(target_os = "linux"))]
        if let (true, None, Some(size), Some(monitor)) = (spec.centered, placement.position, placement.size, monitors_of(self.target).first()) {
            let (x, y) = centered_on(size, monitor);
            builder = builder.with_position(PhysicalPosition::new(x, y));
        }
        builder = builder.with_maximized(placement.maximized);
        // GTK places a window when it is first mapped, so a window it centres is created hidden and shown once placed.
        let centred_by_gtk = cfg!(target_os = "linux") && spec.centered && placement.position.is_none();
        builder = builder.with_visible(spec.visible && !centred_by_gtk);
        if let Some(size) = spec.min_size {
            builder = builder.with_min_inner_size(LogicalSize::new(size.width, size.height));
        }
        // GTK sizes a non-resizable window by its webview's preferred height (the screen's), so there it
        // stays resizable to GTK and is held to the declared size by equal minimum and maximum hints.
        #[cfg(target_os = "linux")]
        if let (false, Some(size)) = (spec.resizable, spec.size) {
            builder = builder.with_min_inner_size(LogicalSize::new(size.width, size.height)).with_max_inner_size(LogicalSize::new(size.width, size.height));
        }
        if let Some(image) = self.state.app_icon.clone().map(|image| icon::fit(image, icon::WINDOW_ICON_MAX)) {
            let window_icon = WindowIcon::from_rgba(image.pixels, image.width, image.height).map_err(|e| format!("the window icon is unusable: {e}"))?;
            builder = builder.with_window_icon(Some(window_icon));
        }
        let window = builder.build(self.target).map_err(|e| format!("cannot create the window: {e}"))?;
        #[cfg(target_os = "linux")]
        if centred_by_gtk {
            linux_window::center(&window);
            window.set_visible(spec.visible);
        }

        let on_navigate = {
            let (origins, notifier, name) = (init.origins.clone(), Arc::clone(&self.state.notifier), spec.window.clone());
            move |url: String| navigation::on_navigation(&origins, &*notifier, &name, &url)
        };
        let on_new_window = {
            let (origins, notifier, name) = (init.origins.clone(), Arc::clone(&self.state.notifier), spec.window.clone());
            move |url: String, _features: wry::NewWindowFeatures| {
                navigation::on_new_window(&origins, &*notifier, &name, &url);
                NewWindowResponse::Deny
            }
        };

        #[cfg(target_os = "macos")]
        let base = {
            use wry::WebViewBuilderExtDarwin;
            // Never the shared default store: one per application identifier, or per `dataStoreName`.
            WebViewBuilder::new().with_data_store_identifier(crate::store::data_store_identifier(init.data_store_name()))
        };
        #[cfg(not(target_os = "macos"))]
        let base = {
            let context = self.state.web_context.as_mut().ok_or("Helper.Init has not been served")?;
            WebViewBuilder::new_with_web_context(context)
        };
        // Once per window: the first page's load, which is what shows a window opened hidden.
        let on_loaded = {
            let (notifier, name, reported) = (Arc::clone(&self.state.notifier), spec.window.clone(), Cell::new(false));
            move |event: PageLoadEvent, _url: String| {
                if matches!(event, PageLoadEvent::Finished) && !reported.replace(true) {
                    notifier.notify(Notification::WindowLoaded { window: name.clone() });
                }
            }
        };
        let builder = base
            .with_url(spec.url.clone())
            .with_navigation_handler(on_navigate)
            .with_new_window_req_handler(on_new_window)
            .with_on_page_load_handler(on_loaded);

        #[cfg(target_os = "linux")]
        let webview = {
            use tao::platform::unix::WindowExtUnix;
            use wry::WebViewBuilderExtUnix;
            let vbox = window.default_vbox().ok_or("the window has no GTK container")?;
            builder.build_gtk(vbox)
        };
        #[cfg(not(target_os = "linux"))]
        let webview = builder.build(&window);
        let webview = webview.map_err(|e| format!("cannot create the webview: {e}"))?;

        self.state.names.insert(window.id(), spec.window.clone());
        self.state.windows.insert(
            spec.window.clone(),
            GuiWindow { _webview: webview, window, remember, hidden_at: None, resizable: spec.resizable, size: spec.size, min_size: spec.min_size },
        );
        Ok(())
    }

    fn update_window(&mut self, update: &WindowUpdate) -> Result<(), String> {
        let held = self.state.windows.get_mut(&update.window).ok_or_else(|| format!("no window '{}'", update.window))?;
        if let Some(title) = &update.title {
            held.window.set_title(title);
        }
        // Only a declared size the update names touches the live geometry.
        if let Some(size) = update.size {
            held.size = Some(size);
            held.window.set_inner_size(LogicalSize::new(size.width, size.height));
        }
        if let Some(min_size) = update.min_size {
            held.min_size = min_size;
        }
        if let Some(resizable) = update.resizable {
            held.resizable = resizable;
        }
        if update.size.is_some() || update.min_size.is_some() || update.resizable.is_some() {
            apply_size_constraints(held);
        }
        Ok(())
    }

    fn show_window(&mut self, window: &str) -> Result<(), String> {
        let held = self.state.windows.get_mut(window).ok_or_else(|| format!("no window '{window}'"))?;
        let at = held.hidden_at.take();
        let held = &held.window;
        // Windows and macOS: tao's focus takes the foreground (the helper received the tray click) and activates the app.
        #[cfg(not(target_os = "linux"))]
        {
            if let Some(at) = at {
                if let Some((x, y)) = at.position.filter(|_| !at.maximized) {
                    held.set_outer_position(PhysicalPosition::new(x, y));
                }
                held.set_maximized(at.maximized);
            }
            held.set_minimized(false);
            held.set_visible(true);
            held.set_focus();
        }
        // tao applies a request to GTK later and its focus does nothing for a window not yet visible.
        #[cfg(target_os = "linux")]
        linux_window::present(held, at.map(|at| (at.position, at.maximized)));
        Ok(())
    }

    fn hide_window(&mut self, window: &str) -> Result<(), String> {
        // What the window looked like is captured while it is still shown.
        self.state.capture_geometry(window);
        let held = self.state.windows.get_mut(window).ok_or_else(|| format!("no window '{window}'"))?;
        if held.window.is_visible() && !held.window.is_minimized() {
            held.hidden_at = Some(Where { position: held.window.outer_position().ok().map(|p| (p.x, p.y)), maximized: held.window.is_maximized() });
        }
        held.window.set_visible(false);
        Ok(())
    }

    fn focus_window(&mut self, window: &str) -> Result<(), String> {
        let held = &self.window(window)?.window;
        // Focusing must not show a window the host hid.
        if held.is_visible() {
            held.set_focus();
        }
        Ok(())
    }

    fn navigate(&mut self, window: &str, url: &str) -> Result<(), String> {
        // The URL stays out of the reason: it can carry a single-use code.
        self.window(window)?._webview.load_url(url).map_err(|e| format!("window '{window}' cannot load the page: {e}"))
    }

    fn close_window(&mut self, window: &str) {
        self.state.capture_geometry(window);
        if let Some(held) = self.state.windows.remove(window) {
            self.state.names.remove(&held.window.id());
        }
    }

    fn open_tray(&mut self, spec: &TrayOpen) -> Result<(), String> {
        let image = tray_image(&spec.icon, spec.monochrome, &*self.state.notifier)?;
        let mut builder = TrayIconBuilder::new()
            .with_id(spec.tray.clone())
            .with_icon(image)
            .with_menu(Box::new(tray_menu(&spec.tray, &spec.menu)?))
            // A monochrome icon is a template image on macOS; elsewhere it was tinted above.
            .with_icon_as_template(spec.monochrome)
            // Windows reports the primary click as `Tray.Clicked`, so it must not open the menu.
            .with_menu_on_left_click(!cfg!(windows));
        if let Some(tooltip) = &spec.tooltip {
            builder = builder.with_tooltip(tooltip);
        }
        #[cfg(not(target_os = "macos"))]
        if let Some(init) = &self.state.init {
            // The item's name in the Linux tray; macOS would draw it beside the icon.
            #[cfg(target_os = "linux")]
            {
                builder = builder.with_title(&init.product_name);
            }
            // Windows has no title: the tooltip names the application when the author gave none.
            #[cfg(windows)]
            if spec.tooltip.is_none() {
                builder = builder.with_tooltip(&init.product_name);
            }
        }
        let icon = builder.build().map_err(|e| format!("cannot create the tray icon: {e}"))?;
        self.state.trays.insert(spec.tray.clone(), GuiTray { icon, source: spec.icon.clone(), monochrome: spec.monochrome });
        Ok(())
    }

    fn update_tray(&mut self, update: &TrayUpdate) -> Result<(), String> {
        let held = self.state.trays.get_mut(&update.tray).ok_or_else(|| format!("no tray '{}'", update.tray))?;
        if update.icon != held.source || update.monochrome != held.monochrome {
            let image = tray_image(&update.icon, update.monochrome, &*self.state.notifier)?;
            #[cfg(target_os = "macos")]
            let set = held.icon.set_icon_with_as_template(Some(image), update.monochrome);
            #[cfg(not(target_os = "macos"))]
            let set = held.icon.set_icon(Some(image));
            set.map_err(|e| format!("cannot change the tray icon: {e}"))?;
            held.source = update.icon.clone();
            held.monochrome = update.monochrome;
        }
        held.icon.set_menu(Some(Box::new(tray_menu(&update.tray, &update.menu)?)));
        if let Some(tooltip) = &update.tooltip {
            held.icon.set_tooltip(Some(tooltip)).map_err(|e| format!("cannot change the tray tooltip: {e}"))?;
        }
        Ok(())
    }

    fn close_tray(&mut self, tray: &str) {
        self.state.trays.remove(tray);
    }
}

/// The tray's image: the PNG at `source`, scaled for a tray and
/// painted for the panel when monochrome (macOS draws it as a template image instead).
fn tray_image(source: &Path, monochrome: bool, notifier: &dyn Notifier) -> Result<TrayImage, String> {
    let image = icon::read_png(source)?;
    #[cfg_attr(target_os = "macos", allow(unused_mut))]
    let mut image = icon::fit(image, icon::TRAY_ICON_MAX);
    #[cfg(not(target_os = "macos"))]
    if monochrome {
        let (tint, warning) = crate::appearance::monochrome_tint();
        if let Some(message) = warning {
            notifier.notify(Notification::Warned { message });
        }
        icon::tint(&mut image, tint);
    }
    #[cfg(target_os = "macos")]
    let _ = (monochrome, notifier);
    TrayImage::from_rgba(image.pixels, image.width, image.height).map_err(|e| format!("the tray icon is unusable: {e}"))
}

/// A tray menu whose item ids say which tray and index was chosen.
fn tray_menu(tray: &str, entries: &[MenuEntry]) -> Result<Menu, String> {
    let menu = Menu::new();
    for entry in entries {
        let appended = match entry {
            MenuEntry::Separator => menu.append(&PredefinedMenuItem::separator()),
            MenuEntry::Item { item, label, enabled } => menu.append(&MenuItem::with_id(MenuId::new(item_id(tray, *item)), label, *enabled, None)),
        };
        appended.map_err(|e| format!("cannot build the tray menu: {e}"))?;
    }
    Ok(menu)
}

/// Holds a window to its declared size constraints. GTK sizes a non-resizable window by its
/// webview's preferred height, so on Linux such a window stays resizable to GTK and is pinned to
/// its declared size by equal minimum and maximum; elsewhere the toolkit's resizable flag holds it.
fn apply_size_constraints(held: &GuiWindow) {
    let logical = |size: Size| LogicalSize::new(size.width, size.height);
    #[cfg(target_os = "linux")]
    match (held.resizable, held.size) {
        (false, Some(size)) => {
            held.window.set_min_inner_size(Some(logical(size)));
            held.window.set_max_inner_size(Some(logical(size)));
        }
        _ => {
            held.window.set_max_inner_size(None::<LogicalSize<f64>>);
            held.window.set_min_inner_size(held.min_size.map(logical));
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        held.window.set_resizable(held.resizable);
        held.window.set_min_inner_size(held.min_size.map(logical));
    }
}

/// macOS routes the clipboard shortcuts and Quit through the menu bar; without one
/// a webview cannot copy or paste and Cmd-Q does nothing.
#[cfg(target_os = "macos")]
fn install_app_menu(product_name: &str) -> Result<Menu, String> {
    use tray_icon::menu::{IsMenuItem, Submenu};
    let failed = |e: tray_icon::menu::Error| format!("cannot build the application menu: {e}");
    let app = Submenu::with_items(
        product_name,
        true,
        &[
            &PredefinedMenuItem::hide(None) as &dyn IsMenuItem,
            &PredefinedMenuItem::hide_others(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::quit(None),
        ],
    )
    .map_err(failed)?;
    let edit = Submenu::with_items(
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(None) as &dyn IsMenuItem,
            &PredefinedMenuItem::redo(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::cut(None),
            &PredefinedMenuItem::copy(None),
            &PredefinedMenuItem::paste(None),
            &PredefinedMenuItem::select_all(None),
        ],
    )
    .map_err(failed)?;
    let window = Submenu::with_items("Window", true, &[&PredefinedMenuItem::minimize(None) as &dyn IsMenuItem, &PredefinedMenuItem::close_window(None)]).map_err(failed)?;
    let menu = Menu::new();
    menu.append_items(&[&app, &edit, &window]).map_err(failed)?;
    menu.init_for_nsapp();
    Ok(menu)
}

/// The Dock (and app switcher) icon: tao has no setter, so it goes through AppKit.
#[cfg(target_os = "macos")]
fn set_dock_icon(png: &[u8]) -> Result<(), String> {
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSData};
    let marker = MainThreadMarker::new().ok_or("the Dock icon can only be set on the main thread")?;
    let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(png)).ok_or("the application icon is not an image AppKit reads")?;
    // SAFETY: called on the main thread; the image is retained by the application.
    unsafe { NSApplication::sharedApplication(marker).setApplicationIconImage(Some(&image)) };
    Ok(())
}

/// The monitors a window may open on, the primary one first.
fn monitors_of(target: &EventLoopWindowTarget<UserEvent>) -> Vec<Monitor> {
    let primary = target.primary_monitor().map(|m| (m.position().x, m.position().y));
    let mut monitors: Vec<Monitor> = target
        .available_monitors()
        .map(|m| Monitor { x: m.position().x, y: m.position().y, width: m.size().width, height: m.size().height, scale: m.scale_factor() })
        .collect();
    if let Some(at) = primary.and_then(|at| monitors.iter().position(|m| (m.x, m.y) == at)) {
        monitors.swap(0, at);
    }
    monitors
}

/// Records where a shown window is. A maximized one keeps the un-maximized size and position it
/// had, so leaving maximized state gives that back; a minimized or hidden one says nothing.
fn remember_geometry(states: &mut WindowStates, name: &str, window: &Window) {
    if window.is_minimized() || !window.is_visible() {
        return;
    }
    let maximized = window.is_maximized();
    let geometry = match (maximized, states.get(name)) {
        (true, Some(before)) => Geometry { maximized: true, ..*before },
        _ => {
            let (scale, size) = (window.scale_factor(), window.inner_size());
            Geometry {
                size: Size { width: f64::from(size.width) / scale, height: f64::from(size.height) / scale },
                position: window.outer_position().ok().map(|p| (p.x, p.y)),
                maximized,
            }
        }
    };
    if geometry.size.width > 0.0 && geometry.size.height > 0.0 {
        states.set(name, geometry);
    }
}
