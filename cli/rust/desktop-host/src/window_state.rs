//! What the helper remembers of a window between runs: its size, position and
//! maximized state, kept per window name in one JSON file the host names in
//! `Helper.Init`, and the decision of where a remembered window comes back.
//!
//! No Node twin: this crate has none (see `lib.rs`).

use crate::messages::Size;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const VERSION: u64 = 1;

/// A window not at least this many physical pixels inside a monitor, on each axis, is off-screen.
const MIN_VISIBLE: i64 = 64;

/// The window as the user left it. `size` is the inner size in logical pixels and `position` the
/// outer position in physical pixels (absent where the toolkit cannot say, as on Wayland); both
/// are the un-maximized ones, so un-maximizing a restored window gives back what it had.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Geometry {
    pub size: Size,
    pub position: Option<(i32, i32)>,
    pub maximized: bool,
}

/// A connected monitor, in physical pixels; the primary one is first.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Monitor {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

/// How a window is created: `None` leaves the declared size, or the system's placement, alone.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    pub size: Option<Size>,
    pub position: Option<(i32, i32)>,
    pub maximized: bool,
}

/// A resizable window with saved state comes back as saved; a fixed one keeps its declared size
/// and only its position returns. A position on no monitor is dropped and the saved size is kept,
/// clamped to the monitor it would have opened on.
pub fn place(saved: Option<&Geometry>, declared: Option<Size>, resizable: bool, monitors: &[Monitor]) -> Placement {
    let Some(saved) = saved else { return Placement { size: declared, position: None, maximized: false } };
    let size = if resizable { saved.size } else { declared.unwrap_or(saved.size) };
    let on = saved.position.and_then(|position| monitors.iter().find(|m| visible_on(position, size, m)));
    let position = on.and(saved.position);
    let size = match (resizable, on.or(monitors.first())) {
        (true, Some(m)) => Size { width: size.width.min(f64::from(m.width) / m.scale), height: size.height.min(f64::from(m.height) / m.scale) },
        _ => size,
    };
    Placement { size: Some(size), position, maximized: resizable && saved.maximized }
}

/// The outer position, in physical pixels, that centres a window of `size` (logical) on `monitor`.
pub fn centered_on(size: Size, monitor: &Monitor) -> (i32, i32) {
    let middle = |origin: i32, length: u32, extent: f64| origin + ((f64::from(length) - extent * monitor.scale) / 2.0).round() as i32;
    (middle(monitor.x, monitor.width, size.width), middle(monitor.y, monitor.height, size.height))
}

fn visible_on((x, y): (i32, i32), size: Size, m: &Monitor) -> bool {
    let (right, bottom) = (i64::from(x) + (size.width * m.scale) as i64, i64::from(y) + (size.height * m.scale) as i64);
    let overlap = |from: i64, to: i64, origin: i32, length: u32| to.min(i64::from(origin) + i64::from(length)) - from.max(i64::from(origin));
    overlap(i64::from(x), right, m.x, m.width) >= MIN_VISIBLE && overlap(i64::from(y), bottom, m.y, m.height) >= MIN_VISIBLE
}

/// The saved geometry of every window the app has opened, and the file it lives in.
pub struct WindowStates {
    path: PathBuf,
    windows: BTreeMap<String, Geometry>,
    dirty: bool,
}

impl WindowStates {
    /// Reads `path`. A missing file is no state; one that cannot be read or understood is no state
    /// too, with the reason returned for the caller to report.
    pub fn load(path: PathBuf) -> (Self, Option<String>) {
        let (windows, warning) = match std::fs::read_to_string(&path) {
            Ok(text) => match parse(&text) {
                Ok(windows) => (windows, None),
                Err(reason) => (BTreeMap::new(), Some(format!("the window state file {} is unusable and is ignored: {reason}", path.display()))),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (BTreeMap::new(), None),
            Err(e) => (BTreeMap::new(), Some(format!("the window state file {} cannot be read and is ignored: {e}", path.display()))),
        };
        (WindowStates { path, windows, dirty: false }, warning)
    }

    pub fn get(&self, window: &str) -> Option<&Geometry> {
        self.windows.get(window)
    }

    pub fn set(&mut self, window: &str, geometry: Geometry) {
        if self.windows.get(window) != Some(&geometry) {
            self.windows.insert(window.to_owned(), geometry);
            self.dirty = true;
        }
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    /// Writes the file when something changed, through a temporary file renamed over it.
    pub fn save(&mut self) -> Result<(), String> {
        if !self.dirty {
            return Ok(());
        }
        let failed = |what: &str, e: std::io::Error| format!("cannot {what} the window state file {}: {e}", self.path.display());
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| failed("create the directory of", e))?;
        }
        let temporary = self.path.with_extension("json.tmp");
        std::fs::write(&temporary, render(&self.windows)).map_err(|e| failed("write", e))?;
        std::fs::rename(&temporary, &self.path).map_err(|e| failed("replace", e))?;
        self.dirty = false;
        Ok(())
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

/// Which save outcomes reach the host: a failure is reported when its reason differs from the last one
/// reported, and a successful save makes the next failure news again.
#[derive(Default)]
pub struct SaveFailures {
    last: Option<String>,
}

impl SaveFailures {
    pub fn record(&mut self, result: Result<(), String>) -> Option<String> {
        match result {
            Ok(()) => {
                self.last = None;
                None
            }
            Err(reason) if self.last.as_deref() == Some(reason.as_str()) => None,
            Err(reason) => {
                self.last = Some(reason.clone());
                Some(reason)
            }
        }
    }
}

fn render(windows: &BTreeMap<String, Geometry>) -> String {
    let entries: Map<String, Value> = windows
        .iter()
        .map(|(name, g)| {
            let mut entry = json!({ "width": g.size.width, "height": g.size.height, "maximized": g.maximized });
            if let Some((x, y)) = g.position {
                entry["x"] = json!(x);
                entry["y"] = json!(y);
            }
            (name.clone(), entry)
        })
        .collect();
    let mut text = serde_json::to_string_pretty(&json!({ "version": VERSION, "windows": entries })).unwrap_or_default();
    text.push('\n');
    text
}

fn parse(text: &str) -> Result<BTreeMap<String, Geometry>, String> {
    let root: Value = serde_json::from_str(text).map_err(|e| format!("not JSON: {e}"))?;
    let root = root.as_object().ok_or("not an object")?;
    if root.get("version").and_then(Value::as_u64) != Some(VERSION) {
        return Err(format!("its version is not {VERSION}"));
    }
    let windows = root.get("windows").and_then(Value::as_object).ok_or("no 'windows' object")?;
    windows.iter().map(|(name, entry)| Ok((name.clone(), entry_geometry(entry).map_err(|e| format!("window '{name}': {e}"))?))).collect()
}

fn entry_geometry(entry: &Value) -> Result<Geometry, String> {
    let entry = entry.as_object().ok_or("not an object")?;
    let extent = |key: &str| entry.get(key).and_then(Value::as_f64).filter(|v| v.is_finite() && *v > 0.0).ok_or(format!("'{key}' is not a size above 0"));
    let coordinate = |key: &str| entry.get(key).and_then(Value::as_i64).and_then(|v| i32::try_from(v).ok());
    let position = match (entry.get("x"), entry.get("y")) {
        (None, None) => None,
        _ => Some((coordinate("x").ok_or("'x' is not a whole number")?, coordinate("y").ok_or("'y' is not a whole number")?)),
    };
    let maximized = entry.get("maximized").and_then(Value::as_bool).ok_or("'maximized' is not a boolean")?;
    Ok(Geometry { size: Size { width: extent("width")?, height: extent("height")? }, position, maximized })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Monitor = Monitor { x: 0, y: 0, width: 1920, height: 1080, scale: 1.0 };

    fn size(width: f64, height: f64) -> Size {
        Size { width, height }
    }

    fn saved(width: f64, height: f64, position: Option<(i32, i32)>, maximized: bool) -> Geometry {
        Geometry { size: size(width, height), position, maximized }
    }

    #[test]
    fn a_window_never_saved_takes_its_declared_size_and_the_systems_place() {
        let p = place(None, Some(size(480.0, 320.0)), true, &[SCREEN]);
        assert_eq!(p, Placement { size: Some(size(480.0, 320.0)), position: None, maximized: false });
    }

    #[test]
    fn a_window_is_centred_on_the_monitor_in_physical_pixels() {
        assert_eq!(centered_on(size(480.0, 320.0), &SCREEN), (720, 380));
        let second = Monitor { x: 1920, y: 0, width: 2560, height: 1440, scale: 2.0 };
        assert_eq!(centered_on(size(480.0, 320.0), &second), (1920 + 800, 400));
    }

    #[test]
    fn a_resizable_window_returns_as_saved_and_maximized() {
        let p = place(Some(&saved(1000.0, 700.0, Some((40, 50)), true)), Some(size(480.0, 320.0)), true, &[SCREEN]);
        assert_eq!(p, Placement { size: Some(size(1000.0, 700.0)), position: Some((40, 50)), maximized: true });
    }

    #[test]
    fn a_fixed_window_keeps_its_declared_size_and_gets_its_position_back() {
        let p = place(Some(&saved(1000.0, 700.0, Some((40, 50)), true)), Some(size(480.0, 320.0)), false, &[SCREEN]);
        assert_eq!(p, Placement { size: Some(size(480.0, 320.0)), position: Some((40, 50)), maximized: false });
    }

    #[test]
    fn a_position_on_no_monitor_is_dropped_and_the_size_kept_within_the_monitor() {
        let p = place(Some(&saved(3000.0, 700.0, Some((5000, 50)), false)), None, true, &[SCREEN]);
        assert_eq!(p, Placement { size: Some(size(1920.0, 700.0)), position: None, maximized: false });
        let barely = place(Some(&saved(800.0, 600.0, Some((1900, 50)), false)), None, true, &[SCREEN]);
        assert_eq!(barely.position, None);
        let second = Monitor { x: 1920, ..SCREEN };
        let there = place(Some(&saved(800.0, 600.0, Some((2000, 50)), false)), None, true, &[SCREEN, second]);
        assert_eq!(there.position, Some((2000, 50)));
    }

    #[test]
    fn the_file_round_trips_and_a_missing_one_is_no_state() {
        let directory = std::env::temp_dir().join(format!("telo-window-state-{}", std::process::id()));
        let path = directory.join("desktop-host").join("window-state.json");
        let (mut states, warning) = WindowStates::load(path.clone());
        assert!(warning.is_none() && states.get("main").is_none() && !states.is_dirty());
        states.set("main", saved(1000.0, 700.5, Some((-20, 30)), true));
        states.set("side", saved(300.0, 200.0, None, false));
        states.save().unwrap();
        assert!(!states.is_dirty());
        let (again, warning) = WindowStates::load(path);
        assert!(warning.is_none());
        assert_eq!(again.get("main"), Some(&saved(1000.0, 700.5, Some((-20, 30)), true)));
        assert_eq!(again.get("side"), Some(&saved(300.0, 200.0, None, false)));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_repeated_save_failure_is_reported_once_until_a_save_succeeds() {
        let mut failures = SaveFailures::default();
        assert_eq!(failures.record(Err("disk full".to_owned())), Some("disk full".to_owned()));
        assert_eq!(failures.record(Err("disk full".to_owned())), None);
        assert_eq!(failures.record(Err("read only".to_owned())), Some("read only".to_owned()));
        assert_eq!(failures.record(Ok(())), None);
        assert_eq!(failures.record(Err("read only".to_owned())), Some("read only".to_owned()));
    }

    #[test]
    fn a_corrupt_file_is_reported_and_read_as_no_state() {
        let directory = std::env::temp_dir().join(format!("telo-window-state-bad-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        for text in ["{ nope", "[]", r#"{"version":2,"windows":{}}"#, r#"{"version":1,"windows":{"w":{"width":0,"height":5,"maximized":false}}}"#, r#"{"version":1,"windows":{"w":{"width":5,"height":5,"maximized":false,"x":1}}}"#] {
            let path = directory.join("window-state.json");
            std::fs::write(&path, text).unwrap();
            let (states, warning) = WindowStates::load(path.clone());
            let warning = warning.unwrap_or_else(|| panic!("no warning for {text}"));
            assert!(warning.contains(&path.display().to_string()) && states.get("w").is_none(), "{warning}");
        }
        std::fs::remove_dir_all(directory).unwrap();
    }
}
