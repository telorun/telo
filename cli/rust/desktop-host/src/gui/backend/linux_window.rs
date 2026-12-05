//! What tao leaves to the caller on GTK: presenting a shown window with a timestamp
//! the window manager honours, in one synchronous step.

use gdk::prelude::*;
use glib::translate::ToGlibPtr;
use gtk::prelude::*;
use tao::platform::unix::WindowExtUnix;
use tao::window::Window;

extern "C" {
    /// Linked from libgdk-3 with the rest of GDK; only called on an X11 display.
    fn gdk_x11_get_server_time(window: *mut gdk::ffi::GdkWindow) -> u32;
}

/// Shows, un-minimizes, raises and focuses at once. The X server's time stands for the
/// user event a tray click is: a zero timestamp is focus-stealing to the window manager.
/// `back_to` puts a hidden window back where it was and maximized as it was, before it is mapped.
pub fn present(window: &Window, back_to: Option<(Option<(i32, i32)>, bool)>) {
    let gtk_window = window.gtk_window();
    if let Some((position, maximized)) = back_to {
        match (maximized, position) {
            (true, _) => gtk_window.maximize(),
            (false, Some((x, y))) => gtk_window.move_(x, y),
            (false, None) => {}
        }
    }
    gtk_window.show_all();
    gtk_window.present_with_time(server_time(gtk_window).unwrap_or(gdk::ffi::GDK_CURRENT_TIME as u32));
}

fn server_time(window: &gtk::ApplicationWindow) -> Option<u32> {
    let gdk_window = window.window()?;
    if gdk_window.display().type_().name() != "GdkX11Display" {
        return None;
    }
    // SAFETY: the display is X11, so the window is a GdkX11Window.
    Some(unsafe { gdk_x11_get_server_time(gdk_window.to_glib_none().0) })
}

/// Has GTK place the window at the centre of the screen when it is first mapped.
pub fn center(window: &Window) {
    window.gtk_window().set_position(gtk::WindowPosition::Center);
}
