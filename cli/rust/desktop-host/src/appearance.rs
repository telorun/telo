//! Whether the system's panels are dark, for tinting a monochrome tray icon on the
//! platforms with no template images (Windows, Linux).
//!
//! No Node twin: this crate has none (see `lib.rs`).

/// The tint a monochrome icon takes: dark on a light system theme, light otherwise —
/// including where the platform reports no preference. A failed read falls back to light
/// and returns the reason for the caller to report.
pub fn monochrome_tint() -> ([u8; 3], Option<String>) {
    match system_is_light() {
        Ok(true) => (crate::icon::DARK_TINT, None),
        Ok(false) => (crate::icon::LIGHT_TINT, None),
        Err(reason) => (crate::icon::LIGHT_TINT, Some(reason)),
    }
}

#[cfg(target_os = "linux")]
fn system_is_light() -> Result<bool, String> {
    // org.freedesktop.appearance color-scheme: 0 none, 1 prefer dark, 2 prefer light.
    #[cfg(feature = "gui")]
    {
        match color_scheme() {
            Ok(scheme) => Ok(scheme == 2),
            Err(error) => Err(format!("cannot read the desktop colour scheme ({error}); assuming a dark panel")),
        }
    }
    #[cfg(not(feature = "gui"))]
    {
        Ok(false)
    }
}

#[cfg(all(target_os = "linux", feature = "gui"))]
fn color_scheme() -> zbus::Result<u32> {
    let connection = zbus::blocking::Connection::session()?;
    let reply = connection.call_method(
        Some("org.freedesktop.portal.Desktop"),
        "/org/freedesktop/portal/desktop",
        Some("org.freedesktop.portal.Settings"),
        "Read",
        &("org.freedesktop.appearance", "color-scheme"),
    )?;
    let value: zbus::zvariant::OwnedValue = reply.body().deserialize()?;
    let inner = match &*value {
        zbus::zvariant::Value::Value(inner) => inner.as_ref(),
        other => other,
    };
    match inner {
        zbus::zvariant::Value::U32(scheme) => Ok(*scheme),
        other => Err(zbus::Error::Failure(format!("color-scheme is not a u32: {other:?}"))),
    }
}

#[cfg(windows)]
fn system_is_light() -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // The taskbar's notification area follows SystemUsesLightTheme.
    let output = std::process::Command::new("reg")
        .args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "/v", "SystemUsesLightTheme"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    match output {
        Ok(output) => parse_reg_dword(&String::from_utf8_lossy(&output.stdout))
            .ok_or_else(|| "cannot read the Windows theme value; assuming a dark taskbar".to_owned()),
        Err(error) => Err(format!("cannot read the Windows theme ({error}); assuming a dark taskbar")),
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
fn system_is_light() -> Result<bool, String> {
    Ok(false)
}

/// The value of a `reg query` answer: `    SystemUsesLightTheme    REG_DWORD    0x1`.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_reg_dword(output: &str) -> Option<bool> {
    let line = output.lines().find(|line| line.contains("REG_DWORD"))?;
    let value = line.split_whitespace().last()?.strip_prefix("0x")?;
    Some(u32::from_str_radix(value, 16).ok()? != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_reg_dword() {
        assert_eq!(parse_reg_dword("\r\nHKEY\\x\r\n    SystemUsesLightTheme    REG_DWORD    0x1\r\n"), Some(true));
        assert_eq!(parse_reg_dword("    SystemUsesLightTheme    REG_DWORD    0x0"), Some(false));
        assert_eq!(parse_reg_dword("ERROR: not found"), None);
    }
}
