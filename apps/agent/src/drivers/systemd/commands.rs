//! The machine's own programs this driver asks: systemd's, and iproute2's `ip`. No Node twin.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use super::probe::located;
use crate::machine::instances::EngineError;

/// Where each program is.
#[derive(Debug, Clone)]
pub struct Tools {
    pub systemctl: PathBuf,
    pub systemd_run: PathBuf,
    pub journalctl: PathBuf,
    pub systemd_cat: PathBuf,
    pub shell: PathBuf,
    pub ip: Option<PathBuf>,
}

impl Tools {
    pub fn find() -> Self {
        let or = |name: &str, otherwise: &str| located(name).unwrap_or_else(|| PathBuf::from(otherwise));
        Self {
            systemctl: or("systemctl", "/usr/bin/systemctl"),
            systemd_run: or("systemd-run", "/usr/bin/systemd-run"),
            journalctl: or("journalctl", "/usr/bin/journalctl"),
            systemd_cat: or("systemd-cat", "/usr/bin/systemd-cat"),
            shell: or("sh", "/bin/sh"),
            ip: located("ip"),
        }
    }

    pub fn ip(&self) -> Result<&Path, EngineError> {
        self.ip.as_deref().ok_or_else(|| EngineError::Refused("there is no `ip` (iproute2) on this machine".to_owned()))
    }
}

/// What a program wrote, where it ended well; what it said of why not, where not.
pub async fn output_of(program: &Path, arguments: &[String]) -> Result<String, EngineError> {
    let mut command = tokio::process::Command::new(program);
    command.args(arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let output = command.output().await.map_err(|error| {
        EngineError::Unavailable(format!("{} cannot be run: {error}", program.display()))
    })?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let said = String::from_utf8_lossy(&output.stderr);
    let said = said.split_whitespace().collect::<Vec<_>>().join(" ");
    let said: String = said.chars().take(600).collect();
    Err(EngineError::Refused(format!("{} {}: {said}", program.display(), arguments.first().map_or("", String::as_str))))
}

/// The same, for a program whose arguments are known here.
pub async fn run(program: &Path, arguments: &[&str]) -> Result<String, EngineError> {
    let arguments: Vec<String> = arguments.iter().map(|argument| (*argument).to_owned()).collect();
    output_of(program, &arguments).await
}

/// Units whose name begins with `pattern`'s, whoever's they are.
pub async fn listed(tools: &Tools, pattern: &str) -> Result<Vec<String>, EngineError> {
    let said = run(&tools.systemctl, &["list-units", "--all", "--plain", "--no-legend", "--full", pattern]).await?;
    Ok(said.lines().filter_map(|line| line.split_whitespace().next()).map(str::to_owned).collect())
}

/// What systemd says of units: by name, each property.
pub async fn shown(
    tools: &Tools,
    units: &[String],
    properties: &[&str],
) -> Result<BTreeMap<String, BTreeMap<String, String>>, EngineError> {
    if units.is_empty() {
        return Ok(BTreeMap::new());
    }
    let mut arguments = vec!["show".to_owned()];
    arguments.extend(units.iter().cloned());
    arguments.push(format!("--property=Id,{}", properties.join(",")));
    let said = output_of(&tools.systemctl, &arguments).await?;
    let mut shown = BTreeMap::new();
    for block in said.split("\n\n") {
        let values: BTreeMap<String, String> = block
            .lines()
            .filter_map(|line| line.split_once('='))
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .collect();
        if let Some(id) = values.get("Id").cloned() {
            shown.insert(id, values);
        }
    }
    Ok(shown)
}
