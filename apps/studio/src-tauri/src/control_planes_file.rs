//! `control-planes.json` in the app's local data directory: the control planes
//! the desktop shell signs in to, `{ "controlPlanes": [ { "address", "title",
//! "ca" } ] }`. The shell is its only writer; nothing secret is in it — each
//! sign-in is in the OS credential store.

use std::io::Write;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::control_plane_rules::{is_ca_pin, normalize_address};

pub const FILE_NAME: &str = "control-planes.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ControlPlaneEntry {
    pub address: String,
    pub title: String,
    /// The lowercase hex SHA-256 of the private CA the control plane is
    /// verified against; null (or absent) for one a public CA vouches for.
    pub ca: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    control_planes: Vec<ControlPlaneEntry>,
}

/// The entries of the file's text, refused whole when any entry is not one
/// the shell writes: a wrong address, CA or title, or an address twice.
pub fn parse(text: &str) -> Result<Vec<ControlPlaneEntry>, String> {
    let file: File = serde_json::from_str(text)
        .map_err(|error| format!("{FILE_NAME} is not a list of servers: {error}"))?;
    for (index, entry) in file.control_planes.iter().enumerate() {
        check_entry(entry).map_err(|reason| format!("{FILE_NAME}: server {}: {reason}", index + 1))?;
        if file.control_planes[..index].iter().any(|earlier| earlier.address == entry.address) {
            return Err(format!("{FILE_NAME} lists {} twice.", entry.address));
        }
    }
    Ok(file.control_planes)
}

pub fn check_entry(entry: &ControlPlaneEntry) -> Result<(), String> {
    if normalize_address(&entry.address).as_deref() != Some(entry.address.as_str()) {
        return Err(format!("{} is not a server address written the one way", entry.address));
    }
    if entry.title.trim().is_empty() || entry.title.chars().any(char::is_control) {
        return Err("its title is empty or holds a control character".to_string());
    }
    if let Some(ca) = &entry.ca {
        if !is_ca_pin(ca) {
            return Err("its ca is not the lowercase hex SHA-256 of a certificate".to_string());
        }
        if !entry.address.starts_with("https://") {
            return Err("a ca is pinned only for an https address".to_string());
        }
    }
    Ok(())
}

pub fn render(entries: &[ControlPlaneEntry]) -> String {
    let mut text = serde_json::to_string_pretty(&File { control_planes: entries.to_vec() })
        .expect("control planes serialize");
    text.push('\n');
    text
}

/// The list with `entry` in place of the one at its address, or appended.
pub fn upsert(entries: &[ControlPlaneEntry], entry: ControlPlaneEntry) -> Vec<ControlPlaneEntry> {
    let mut next = entries.to_vec();
    match next.iter_mut().find(|known| known.address == entry.address) {
        Some(known) => *known = entry,
        None => next.push(entry),
    }
    next
}

pub fn without(entries: &[ControlPlaneEntry], address: &str) -> Vec<ControlPlaneEntry> {
    entries.iter().filter(|entry| entry.address != address).cloned().collect()
}

/// No file is no control plane.
pub fn read(directory: &Path) -> Result<Vec<ControlPlaneEntry>, String> {
    let path = directory.join(FILE_NAME);
    match std::fs::read_to_string(&path) {
        Ok(text) => parse(&text).map_err(|reason| format!("{reason} ({})", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(format!("Could not read {}: {error}", path.display())),
    }
}

/// The control plane a first launch lists: the public one.
pub const SEED_ADDRESS: &str = "https://cp.telo.run";
/// The public server's own name.
pub const SEED_TITLE: &str = "Telo";

/// Writes the public control plane when the file does not exist yet; an
/// existing file — one a user emptied included — is never changed. True when
/// the seed was written.
pub fn seed(directory: &Path) -> Result<bool, String> {
    let path = directory.join(FILE_NAME);
    match std::fs::metadata(&path) {
        Ok(_) => return Ok(false),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Could not read {}: {error}", path.display())),
    }
    let entry = ControlPlaneEntry { address: SEED_ADDRESS.to_string(), title: SEED_TITLE.to_string(), ca: None };
    write(directory, &[entry])?;
    Ok(true)
}

/// Written beside and renamed over, so a reader never sees half a file.
pub fn write(directory: &Path, entries: &[ControlPlaneEntry]) -> Result<(), String> {
    let path = directory.join(FILE_NAME);
    let failed = |error: std::io::Error| format!("Could not write {}: {error}", path.display());
    std::fs::create_dir_all(directory).map_err(failed)?;
    let partial = directory.join(format!("{FILE_NAME}.partial"));
    let mut file = std::fs::File::create(&partial).map_err(failed)?;
    file.write_all(render(entries).as_bytes()).map_err(failed)?;
    file.sync_all().map_err(failed)?;
    drop(file);
    std::fs::rename(&partial, &path).map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(address: &str, title: &str, ca: Option<&str>) -> ControlPlaneEntry {
        ControlPlaneEntry { address: address.into(), title: title.into(), ca: ca.map(str::to_string) }
    }

    const PIN: &str = "4eb996d72bb880dff819f546302b8596a3eaa73511bb6c8c5a2b750ac6f3008b";

    #[test]
    fn reads_the_file_as_the_plan_shows_it() {
        let text = format!(
            r#"{{ "controlPlanes": [
                {{ "address": "http://127.0.0.1:7600", "title": "This computer", "ca": null }},
                {{ "address": "https://telo.apps.example.com", "title": "Acme", "ca": null, "later": 1 }},
                {{ "address": "https://telo.lab.internal", "title": "Lab", "ca": "{PIN}" }}
            ] }}"#
        );
        assert_eq!(
            parse(&text).unwrap(),
            vec![
                entry("http://127.0.0.1:7600", "This computer", None),
                entry("https://telo.apps.example.com", "Acme", None),
                entry("https://telo.lab.internal", "Lab", Some(PIN)),
            ]
        );
    }

    #[test]
    fn refuses_an_entry_the_shell_would_not_write() {
        for (text, why) in [
            (
                r#"{ "controlPlanes": [ { "address": "https://Telo.example.com/", "title": "A", "ca": null } ] }"#,
                "written the one way",
            ),
            (
                r#"{ "controlPlanes": [ { "address": "https://a.example", "title": " ", "ca": null } ] }"#,
                "title",
            ),
            (
                r#"{ "controlPlanes": [ { "address": "https://a.example", "title": "A", "ca": "ABC" } ] }"#,
                "ca",
            ),
            (
                r#"{ "controlPlanes": [ { "address": "http://127.0.0.1:7600", "title": "A", "ca": "4eb996d72bb880dff819f546302b8596a3eaa73511bb6c8c5a2b750ac6f3008b" } ] }"#,
                "https",
            ),
            (
                r#"{ "controlPlanes": [ { "address": "https://a.example", "title": "A", "ca": null }, { "address": "https://a.example", "title": "B", "ca": null } ] }"#,
                "twice",
            ),
            (r#"[]"#, "list"),
        ] {
            let refusal = parse(text).unwrap_err();
            assert!(refusal.contains(why), "{refusal} should say {why}");
        }
    }

    #[test]
    fn replaces_an_address_in_place_appends_a_new_one_and_removes_one() {
        let listed = vec![entry("https://a.example", "A", None), entry("https://b.example", "B", None)];
        let replaced = upsert(&listed, entry("https://a.example", "A2", Some(PIN)));
        assert_eq!(
            replaced,
            vec![entry("https://a.example", "A2", Some(PIN)), entry("https://b.example", "B", None)]
        );
        let appended = upsert(&listed, entry("https://c.example", "C", None));
        assert_eq!(appended.last(), Some(&entry("https://c.example", "C", None)));
        assert_eq!(without(&listed, "https://a.example"), vec![entry("https://b.example", "B", None)]);
    }

    #[test]
    fn writes_what_it_reads_and_reads_no_file_as_no_control_plane() {
        let directory =
            std::env::temp_dir().join(format!("telo-studio-control-planes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        assert_eq!(read(&directory), Ok(vec![]));
        let listed = vec![
            entry("http://127.0.0.1:7600", "This computer", None),
            entry("https://lab.example", "Lab", Some(PIN)),
        ];
        write(&directory, &listed).unwrap();
        assert_eq!(read(&directory), Ok(listed.clone()));
        assert!(!directory.join(format!("{FILE_NAME}.partial")).exists());
        std::fs::write(directory.join(FILE_NAME), "{").unwrap();
        assert!(read(&directory).unwrap_err().contains(FILE_NAME));
        std::fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn seeds_the_public_control_plane_only_when_it_creates_the_file() {
        let directory = std::env::temp_dir().join(format!("telo-studio-seed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        assert_eq!(seed(&directory), Ok(true));
        assert_eq!(read(&directory), Ok(vec![entry("https://cp.telo.run", "Telo", None)]));
        assert_eq!(
            std::fs::read_to_string(directory.join(FILE_NAME)).unwrap(),
            "{\n  \"controlPlanes\": [\n    {\n      \"address\": \"https://cp.telo.run\",\n      \"title\": \"Telo\",\n      \"ca\": null\n    }\n  ]\n}\n"
        );
        // A user who removed it keeps it removed; any other file is left as it is.
        write(&directory, &[]).unwrap();
        assert_eq!(seed(&directory), Ok(false));
        assert_eq!(read(&directory), Ok(vec![]));
        let own = vec![entry("https://lab.example", "Lab", None)];
        write(&directory, &own).unwrap();
        assert_eq!(seed(&directory), Ok(false));
        assert_eq!(read(&directory), Ok(own));
        std::fs::remove_dir_all(&directory).unwrap();
    }
}
