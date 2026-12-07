//! `telo-agent enroll`: this machine becomes a target's agent, with the driver it is told. No Node twin.

use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use crate::agent::Options;
use crate::bounds::TOKEN_BYTES;
use crate::config::CONFIG_FILE;
use crate::driver::Surroundings;
use crate::drivers::{self, Found, Place};
use crate::enrollment::{self, TokenSource, DRIVER_VARIABLE, TOKEN_FILE_VARIABLE};
use crate::error::Refusal;
use crate::files::write_private;
use crate::identity::{Enrolled, Identity};
use crate::agent_state::AgentState;
use crate::teardown;

/// Where the machine's own files are: the configuration, the token and `agent.env`.
pub const ETC: &str = "/etc/telo-agent";
const ENV_FILE: &str = "agent.env";
const TOKEN_FILE: &str = "token";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Args {
    pub driver: Option<String>,
    /// A path, or `-` for standard input.
    pub token_file: Option<String>,
    pub replace: bool,
}

impl Args {
    /// `None` for anything else than the flags of `enroll`.
    pub fn parse(flags: &[&str]) -> Option<Self> {
        let mut args = Self::default();
        let mut flags = flags.iter();
        while let Some(flag) = flags.next() {
            match *flag {
                "--replace" => args.replace = true,
                "--driver" => args.driver = Some((*flags.next()?).to_owned()),
                "--token-file" => args.token_file = Some((*flags.next()?).to_owned()),
                other => match (other.strip_prefix("--driver="), other.strip_prefix("--token-file=")) {
                    (Some(driver), _) => args.driver = Some(driver.to_owned()),
                    (_, Some(file)) => args.token_file = Some(file.to_owned()),
                    _ => return None,
                },
            }
        }
        Some(args)
    }
}

/// Where the questions go and the answers come from.
pub struct Console<'a> {
    pub input: &'a mut dyn BufRead,
    pub output: &'a mut dyn Write,
    /// Standard input is a terminal: the token is typed hidden.
    pub terminal: bool,
}

/// What was settled before anything is asked of the machine or of a control plane.
#[derive(Debug, PartialEq, Eq)]
pub struct Decision {
    pub driver: String,
    pub token: String,
}

fn failed(error: std::io::Error) -> Refusal {
    Refusal::other(error.to_string())
}

impl Console<'_> {
    fn line(&mut self, question: &str, hidden: bool) -> Result<String, Refusal> {
        write!(self.output, "{question}").map_err(failed)?;
        self.output.flush().map_err(failed)?;
        let mut answer = String::new();
        let read = if hidden && self.terminal { without_echo(|| self.input.read_line(&mut answer))? } else { self.input.read_line(&mut answer) };
        read.map_err(failed)?;
        if hidden && self.terminal {
            writeln!(self.output).map_err(failed)?;
        }
        Ok(answer.trim().to_owned())
    }
}

/// Runs `read` with the terminal's echo off, and puts it back.
fn without_echo<T>(read: impl FnOnce() -> T) -> Result<T, Refusal> {
    crate::platform::without_echo(read).map_err(|error| Refusal::other(format!("the terminal cannot be read: {error}")))
}

fn read_token(source: &str, console: &mut Console<'_>) -> Result<String, Refusal> {
    let mut bytes = Vec::new();
    match source {
        "-" => {
            console.input.take(TOKEN_BYTES + 1).read_to_end(&mut bytes).map_err(failed)?;
        }
        file => {
            let read = crate::files::read_bounded(Path::new(file), TOKEN_BYTES).map_err(|error| Refusal::other(format!("{file}: {error}")))?;
            bytes = read.ok_or_else(|| Refusal::other(format!("{file}: there is no such file")))?;
        }
    }
    if bytes.len() as u64 > TOKEN_BYTES {
        return Err(Refusal::other(format!("{source}: an enrollment token is not that long")));
    }
    let text = String::from_utf8(bytes).map_err(|_| Refusal::other(format!("{source}: is not UTF-8")))?;
    Ok(text.trim().to_owned())
}

/// The driver and the token this enrollment is made with: from the flags where they say, else asked, the driver
/// first and the token last. Refuses what cannot be enrolled before anything is done.
pub fn decide(
    args: &Args,
    named: Option<&str>,
    existing: Option<&Enrolled>,
    found: &[Found],
    console: &mut Console<'_>,
) -> Result<Decision, Refusal> {
    if let (Some(enrolled), false) = (existing, args.replace) {
        let driver = enrolled.driver.as_deref().unwrap_or(drivers::ENROLLED_BEFORE);
        return Err(Refusal::new(
            "enrollment_exists",
            format!(
                "this machine is enrolled as {} ({driver}). Run `telo-agent teardown` first, or pass --replace to \
                 enroll as the new token's target.",
                enrolled.target_name
            ),
        ));
    }
    let recorded = existing.map(|enrolled| enrolled.driver.as_deref().unwrap_or(drivers::ENROLLED_BEFORE));
    let unusable = |name: &str| {
        let why = found.iter().find(|one| one.name == name).map_or("it is no driver of this agent", |one| one.detail.as_str());
        Refusal::new(
            "driver_unavailable",
            format!("{name} is not usable here: {why}. Usable: {}.", drivers::usable(found)),
        )
    };
    let usable = |name: &str| found.iter().any(|one| one.name == name && one.usable);
    let driver = match args.driver.as_deref().or(named) {
        Some(name) if usable(name) => name.to_owned(),
        Some(name) => return Err(unusable(name)),
        None => {
            let first = found.iter().find(|one| one.usable).map(|one| one.name);
            let default = recorded.filter(|name| usable(name)).or(first);
            let sole = found.iter().filter(|one| one.usable).count() == 1;
            let Some(default) = default else {
                return Err(Refusal::new(
                    "driver_unavailable",
                    format!("no driver is usable here: {}.", drivers::usable(found)),
                ));
            };
            // Standard input holds the token: nothing is left to answer with.
            if args.token_file.as_deref() == Some("-") {
                if !sole {
                    return Err(Refusal::new("driver_required", "no driver named. Pass --driver <name>."));
                }
                default.to_owned()
            } else {
                writeln!(console.output, "Drivers on this machine:").map_err(failed)?;
                for one in found {
                    let state = if one.usable { "usable" } else { "unavailable" };
                    writeln!(console.output, "  {:<10}  {state:<11}  {}", one.name, one.detail).map_err(failed)?;
                }
                let answer = console.line(&format!("Driver [{default}]: "), false)?;
                match answer.as_str() {
                    "" => default.to_owned(),
                    name if usable(name) => name.to_owned(),
                    name => return Err(unusable(name)),
                }
            }
        }
    };
    if let Some(recorded) = recorded.filter(|recorded| *recorded != driver) {
        return Err(Refusal::new(
            "driver_mismatch",
            format!(
                "this machine is enrolled with {recorded}, and {driver} is asked for. Another driver is a new target: \
                 run `telo-agent teardown`, then enroll again."
            ),
        ));
    }
    let token = match args.token_file.as_deref() {
        Some(source) => read_token(source, console)?,
        None => console.line("Enrollment token (hidden): ", true)?,
    };
    if token.is_empty() {
        return Err(Refusal::other("no enrollment token was given"));
    }
    Ok(Decision { driver, token })
}

/// `agent.env`, with the three variables of an enrollment in place of any the file has and every other line kept.
pub fn environment_file(before: &str, driver: &str, config: &Path, token: &Path) -> String {
    let ours = [DRIVER_VARIABLE, crate::config::CONFIG_VARIABLE, TOKEN_FILE_VARIABLE];
    let mut lines: Vec<String> = before
        .lines()
        .filter(|line| !ours.iter().any(|name| line.strip_prefix(name).is_some_and(|rest| rest.starts_with('='))))
        .map(str::to_owned)
        .collect();
    lines.push(format!("{DRIVER_VARIABLE}={driver}"));
    lines.push(format!("{}={}", crate::config::CONFIG_VARIABLE, config.display()));
    lines.push(format!("{TOKEN_FILE_VARIABLE}={}", token.display()));
    format!("{}\n", lines.join("\n"))
}

fn keep_machine_files(etc: &Path, driver: &str, token: &str) -> Result<(), Refusal> {
    let files = |why: std::io::Error| Refusal::other(format!("{} cannot be written: {why}", etc.display()));
    let token_path = etc.join(TOKEN_FILE);
    write_private(&token_path, format!("{token}\n").as_bytes()).map_err(files)?;
    let env = etc.join(ENV_FILE);
    let before = std::fs::read_to_string(&env).unwrap_or_default();
    let config = if etc == Path::new(ETC) { PathBuf::from(CONFIG_FILE) } else { etc.join("config.yaml") };
    write_private(&env, environment_file(&before, driver, &config, &token_path).as_bytes()).map_err(files)
}

/// Enrolls this machine and says what happened.
pub async fn run(args: Args, mut console: Console<'_>, options: Options) -> Result<String, Refusal> {
    let place = options.replaced.place.unwrap_or_else(Place::detect);
    let state = AgentState::open(&options.state, &options.config, &options.replaced).await?;
    let Some(_lock) = state.try_lock().await? else {
        return Err(Refusal::new(
            "machine_in_use",
            format!("an agent runs on this machine and holds {}: stop it first.", state.place()),
        ));
    };
    let mut identity = Identity::load_or_create(&state).await?;
    let found = drivers::found(&options.replaced, place).await;
    let existing = identity.enrolled.clone();
    let Decision { driver, token } = decide(&args, options.driver.as_deref(), existing.as_ref(), &found, &mut console)?;
    let opened = drivers::open_named(
        &driver,
        Surroundings {
            state: options.state.clone(),
            machine: identity.machine.clone(),
            config: Rc::clone(&options.config),
            replaced: options.replaced.clone(),
        },
    )
    .await?;
    if teardown::begun(&*opened.ledger).await.map_err(|error| Refusal::other(error.to_string()))?.is_some() {
        return Err(Refusal::other("a teardown is under way here; it ends first"));
    }
    let certificates = options.certificates.as_deref();
    let tokens = TokenSource::Given(token.clone());
    let facts = opened.driver.facts();
    let enrolled =
        enrollment::enrolled(&state, &mut identity, &tokens, &options.config, certificates, facts, &driver).await?;
    if !enrollment::took(&enrolled, &token) {
        return Err(Refusal::other("the enrollment token was not taken: the control plane's answer is in the log above"));
    }
    keep_machine_files(options.replaced.etc.as_deref().unwrap_or(Path::new(ETC)), &driver, &token)?;
    let there = format!("enrolled as {} at {} with driver {driver}.", enrolled.target_name, enrolled.control_plane);
    Ok(match existing {
        Some(left) => format!("Left {} (its control plane removes what it put here) and {there}", left.target_name),
        None => format!("Enrolled as {} at {} with driver {driver}.", enrolled.target_name, enrolled.control_plane),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found() -> Vec<Found> {
        vec![
            Found { name: "docker", usable: false, detail: "no Docker Engine at /var/run/docker.sock".to_owned() },
            Found { name: "systemd", usable: true, detail: "systemd 255".to_owned() },
        ]
    }

    fn enrolled(driver: Option<&str>) -> Enrolled {
        Enrolled {
            agent_id: "a".into(),
            secret: "s".into(),
            target_id: "t".into(),
            target_name: "eu-1".into(),
            control_plane: "https://cp".into(),
            certificates: None,
            sealing_key: "k".into(),
            token: "h".into(),
            driver: driver.map(str::to_owned),
        }
    }

    fn decided(args: &Args, existing: Option<&Enrolled>, input: &str) -> (Result<Decision, Refusal>, String) {
        let mut output = Vec::new();
        let mut input = std::io::Cursor::new(input.as_bytes().to_vec());
        let mut console = Console { input: &mut input, output: &mut output, terminal: false };
        let done = decide(args, None, existing, &found(), &mut console);
        (done, String::from_utf8(output).unwrap())
    }

    #[test]
    fn a_named_driver_and_a_token_file_ask_nothing() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), "tet_abc\n").unwrap();
        let args = Args { driver: Some("systemd".into()), token_file: Some(file.path().display().to_string()), replace: false };
        let (done, said) = decided(&args, None, "");
        assert_eq!(done.unwrap(), Decision { driver: "systemd".into(), token: "tet_abc".into() });
        assert_eq!(said, "");
    }

    #[test]
    fn asked_it_lists_the_drivers_then_asks_the_token_last() {
        let (done, said) = decided(&Args::default(), None, "\ntet_xyz\n");
        assert_eq!(done.unwrap(), Decision { driver: "systemd".into(), token: "tet_xyz".into() });
        let at = |text: &str| said.find(text).unwrap();
        assert!(at("docker") < at("systemd") && at("Driver [systemd]: ") < at("Enrollment token (hidden): "));
        assert!(said.contains("unavailable  no Docker Engine at /var/run/docker.sock"));
    }

    #[test]
    fn a_driver_that_is_not_usable_is_driver_unavailable() {
        let args = Args { driver: Some("docker".into()), token_file: Some("-".into()), replace: false };
        let refusal = decided(&args, None, "tet_x").0.unwrap_err();
        assert_eq!(refusal.code, Some("driver_unavailable"));
        assert_eq!(
            refusal.message,
            "docker is not usable here: no Docker Engine at /var/run/docker.sock. Usable: systemd."
        );
    }

    #[test]
    fn an_enrolled_machine_needs_replace_and_keeps_its_driver() {
        let held = enrolled(Some("systemd"));
        let args = Args { driver: Some("systemd".into()), token_file: Some("-".into()), replace: false };
        let refusal = decided(&args, Some(&held), "tet_x").0.unwrap_err();
        assert_eq!(refusal.code, Some("enrollment_exists"));
        assert_eq!(
            refusal.message,
            "this machine is enrolled as eu-1 (systemd). Run `telo-agent teardown` first, or pass --replace to enroll \
             as the new token's target."
        );
        let replacing = Args { replace: true, ..args.clone() };
        assert_eq!(decided(&replacing, Some(&held), "tet_x").0.unwrap().token, "tet_x");
        // An agent enrolled before drivers were recorded is a docker one: systemd is another target.
        let old = enrolled(None);
        let refusal = decided(&replacing, Some(&old), "tet_x").0.unwrap_err();
        assert_eq!(refusal.code, Some("driver_mismatch"));
    }

    #[test]
    fn agent_env_replaces_its_three_lines_and_keeps_the_rest() {
        let text = environment_file(
            "TELO_AGENT_DRIVER=docker\nRUST_LOG=debug\n",
            "systemd",
            Path::new("/etc/telo-agent/config.yaml"),
            Path::new("/etc/telo-agent/token"),
        );
        assert_eq!(
            text,
            "RUST_LOG=debug\nTELO_AGENT_DRIVER=systemd\nTELO_AGENT_CONFIG=/etc/telo-agent/config.yaml\nTELO_AGENT_TOKEN_FILE=/etc/telo-agent/token\n"
        );
    }

    #[test]
    fn the_flags_are_those_of_enroll() {
        assert_eq!(
            Args::parse(&["--driver=docker", "--token-file", "-", "--replace"]),
            Some(Args { driver: Some("docker".into()), token_file: Some("-".into()), replace: true })
        );
        assert_eq!(Args::parse(&["--token"]), None);
    }
}
