//! What makes an app set one a session can run: names, entries, ports unique
//! across the whole session, and one answer to which telo runs it. No Node twin —
//! the directory is linked by the control plane, which is Rust.

use std::collections::BTreeMap;

use super::requests::AppSpec;
use super::{Refusal, MAX_APPS, MIN_SUPERVISABLE_TELO};

/// A DNS label: an app name is the first part of nothing, yet it names a slot and every run event.
pub fn is_app_name(name: &str) -> bool {
    (1..=63).contains(&name.len())
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

/// A release version: `MAJOR.MINOR.PATCH`, a prerelease and build metadata allowed.
pub fn is_telo_version(text: &str) -> bool {
    let (core, rest) = match text.find(['-', '+']) {
        Some(at) => (&text[..at], &text[at..]),
        None => (text, ""),
    };
    let numbers: Vec<&str> = core.split('.').collect();
    let numeric = numbers.len() == 3
        && numbers
            .iter()
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()));
    let tail = rest.is_empty()
        || rest[1..].split(['.', '+']).all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        });
    numeric && tail
}

fn semver_core(text: &str) -> Option<(u64, u64, u64)> {
    let core = text.split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|part| part.parse::<u64>().ok());
    Some((parts.next()??, parts.next()??, parts.next()??))
}

/// Why a front cannot supervise `version`, or `None`.
pub fn unsupervisable(version: &str) -> Option<String> {
    let (found, floor) = (semver_core(version)?, semver_core(MIN_SUPERVISABLE_TELO)?);
    (found < floor).then(|| format!("a session runs telo {MIN_SUPERVISABLE_TELO} or later"))
}

/// A workspace-relative path, normalized as POSIX: `.`, repeated and trailing `/` collapse, a leading `/` goes.
pub fn normalize_entry(path: &str) -> Result<String, String> {
    if path.contains('\0') || path.contains('\\') {
        return Err(format!("'{path}' holds a NUL or a backslash"));
    }
    let mut segments: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        match segment {
            "" | "." => {}
            ".." => return Err(format!("'{path}' leaves the workspace")),
            _ => segments.push(segment),
        }
    }
    if segments.is_empty() {
        return Err(format!("'{path}' names no file of the workspace"));
    }
    if let Some(excluded) = segments
        .iter()
        .find(|segment| ["node_modules", ".telo", ".git"].contains(*segment))
    {
        return Err(format!(
            "'{path}' is below {excluded}, which is outside the workspace"
        ));
    }
    Ok(segments.join("/"))
}

/// An app set as a session runs it, its entries normalized, or why it cannot be.
///
/// `reserved` is the co-resident agent's name, which no app may take. `teloVersions` is served, so an app may
/// name its telo; every app names one or none does.
pub fn resolve_apps(
    declared: Vec<AppSpec>,
    reserved: Option<&str>,
) -> Result<Vec<AppSpec>, Refusal> {
    if declared.len() > MAX_APPS {
        let message = format!(
            "A session runs at most {MAX_APPS} apps; this one declares {}.",
            declared.len()
        );
        return Err(Refusal::new(400, "too_many_apps", message));
    }
    let mut names = Vec::new();
    let mut owners: BTreeMap<(&'static str, u16), String> = BTreeMap::new();
    let mut resolved = Vec::with_capacity(declared.len());
    for mut app in declared {
        if !is_app_name(&app.name) {
            let message = format!(
                "The app name '{}' must be a DNS label: a-z, 0-9 and -.",
                app.name
            );
            return Err(Refusal::new(400, "invalid_app_name", message));
        }
        if reserved == Some(app.name.as_str()) {
            let message = format!("The app name '{}' is the session agent's.", app.name);
            return Err(Refusal::new(400, "reserved_app_name", message));
        }
        if names.contains(&app.name) {
            return Err(Refusal::new(
                400,
                "duplicate_app_name",
                format!("The app '{}' is declared twice.", app.name),
            ));
        }
        names.push(app.name.clone());
        app.entry_relative_path = normalize_entry(&app.entry_relative_path).map_err(|why| {
            Refusal::new(
                400,
                "invalid_entry",
                format!("The entry of app '{}': {why}.", app.name),
            )
        })?;
        for port in &app.ports {
            let key = (port.transport.as_str(), port.port);
            if let Some(owner) = owners.get(&key) {
                let message = format!(
                    "The apps '{owner}' and '{}' both declare {} port {}; a session's port hosts carry no app name.",
                    app.name,
                    port.transport.as_str(),
                    port.port
                );
                return Err(Refusal::new(400, "port_conflict", message));
            }
            owners.insert(key, app.name.clone());
        }
        if let Some(telo) = &app.telo {
            if !is_telo_version(telo) {
                let message = format!(
                    "The app '{}' names telo '{telo}', which is not a release version.",
                    app.name
                );
                return Err(Refusal::new(400, "invalid_telo_version", message));
            }
            if let Some(reason) = unsupervisable(telo) {
                let message = format!(
                    "telo {telo} cannot be run for app '{}': {reason}.",
                    app.name
                );
                return Err(Refusal::new(400, "telo_version_unavailable", message)
                    .with("app", app.name.clone())
                    .with("version", telo.clone())
                    .with("reason", reason));
            }
        }
        resolved.push(app);
    }
    let naming = resolved.iter().filter(|app| app.telo.is_some()).count();
    if naming != 0 && naming != resolved.len() {
        let message = "Every app of a session names its telo version, or none does.";
        return Err(Refusal::new(400, "invalid_telo_version", message));
    }
    Ok(resolved)
}

/// The app that declares `port` (tcp), if any: the agent's port must be no app's.
pub fn tcp_port_owner(apps: &[AppSpec], port: u16) -> Option<&str> {
    apps.iter()
        .find(|app| {
            app.ports
                .iter()
                .any(|mapping| mapping.port == port && mapping.transport.as_str() == "tcp")
        })
        .map(|app| app.name.as_str())
}

#[cfg(test)]
mod tests {
    use super::super::requests::{Exposure, PortMapping, Transport};
    use super::*;

    fn app(name: &str, port: Option<u16>, telo: Option<&str>) -> AppSpec {
        let ports = port.map(|port| PortMapping {
            port,
            protocol: "http".into(),
            transport: Transport::Tcp,
            exposure: Exposure::Network,
            env: "PORT".into(),
            public_hosts: None,
        });
        AppSpec {
            name: name.into(),
            entry_relative_path: "./a//telo.yaml".into(),
            ports: ports.into_iter().collect(),
            telo: telo.map(Into::into),
        }
    }

    fn code(apps: Vec<AppSpec>, reserved: Option<&str>) -> &'static str {
        resolve_apps(apps, reserved).unwrap_err().code
    }

    #[test]
    fn an_app_set_is_refused_for_the_first_rule_it_breaks() {
        assert_eq!(
            code(vec![app("Shop", None, None)], None),
            "invalid_app_name"
        );
        assert_eq!(
            code(vec![app("assistant", None, None)], Some("assistant")),
            "reserved_app_name"
        );
        assert_eq!(
            code(vec![app("a", None, None), app("a", None, None)], None),
            "duplicate_app_name"
        );
        assert_eq!(
            code(
                vec![app("a", Some(8080), None), app("b", Some(8080), None)],
                None
            ),
            "port_conflict"
        );
        assert_eq!(
            code(
                vec![app("a", None, Some("0.150.0")), app("b", None, None)],
                None
            ),
            "invalid_telo_version"
        );
        assert_eq!(
            code(vec![app("a", None, Some("latest"))], None),
            "invalid_telo_version"
        );
        let old = resolve_apps(vec![app("a", None, Some("0.122.9"))], None).unwrap_err();
        assert_eq!(
            (old.code, old.extensions["app"].as_str()),
            ("telo_version_unavailable", Some("a"))
        );
        assert_eq!(
            code(
                (0..9)
                    .map(|at| app(&format!("a{at}"), None, None))
                    .collect(),
                None
            ),
            "too_many_apps"
        );
        let mut escaping = app("a", None, None);
        escaping.entry_relative_path = "../telo.yaml".into();
        assert_eq!(code(vec![escaping], None), "invalid_entry");
    }

    #[test]
    fn an_entry_is_normalized_and_ports_are_unique_per_transport() {
        let mut udp = app("b", Some(8080), None);
        udp.ports[0].transport = Transport::Udp;
        let apps = resolve_apps(vec![app("a", Some(8080), None), udp], None).unwrap();
        assert_eq!(apps[0].entry_relative_path, "a/telo.yaml");
        assert_eq!(tcp_port_owner(&apps, 8080), Some("a"));
        assert!(is_telo_version("0.150.0-rc.1+abc") && !is_telo_version("0.150"));
    }
}
