//! The command line: flags of the server, and its commands. No Node twin.

use std::path::{Path, PathBuf};

pub const PORT: u16 = 7600;
pub const EDGE_PORT: u16 = 7700;

pub const USAGE: &str = "\
Usage: telo-studio-server [options]
       telo-studio-server sign-in [--state-dir <directory>] [-o json]
       telo-studio-server version

Runs the whole Telo stack on this computer, loopback only: Studio, the control plane and the agent.

  --port <port>             where Studio and the control plane answer, on 127.0.0.1 (default 7600)
  --edge-port <port>        where apps answer, as http://<label>.localhost:<port> (default 7700)
  --allow-origin <origin>   a page origin that may also sign in, as http://localhost:5173; repeatable (Studio desktop's are always admitted)
  --state-dir <directory>   where everything is kept, in place of the per-user directory
  --no-open                 opens no browser
  --quit-on-stdin-close     quits once standard input ends, as for Ctrl-C; a root another server holds is refused
  -o json                   prints one JSON line once it answers, in place of text

  sign-in                   prints a single-use `telo auth login` line, good for 15 minutes
";

/// What the program is asked to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Serve(Serve),
    SignIn { state_dir: Option<PathBuf>, json: bool },
    Version,
    Help,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Serve {
    pub port: u16,
    pub edge_port: u16,
    /// As written; normalized where the control plane is opened.
    pub allowed_origins: Vec<String>,
    pub state_dir: Option<PathBuf>,
    pub open: bool,
    pub json: bool,
    /// Quits once standard input ends or fails, and refuses a held root `root_in_use`.
    pub quit_on_stdin_close: bool,
}

impl Default for Serve {
    fn default() -> Self {
        Self { port: PORT, edge_port: EDGE_PORT, allowed_origins: Vec::new(), state_dir: None, open: true, json: false, quit_on_stdin_close: false }
    }
}

/// The command `given` asks for, or why it does not read. A relative `--state-dir` is read against `working`.
pub fn parse(given: &[String], working: &Path) -> Result<Command, String> {
    match given.first().map(String::as_str) {
        Some("version" | "--version") if given.len() == 1 => return Ok(Command::Version),
        Some("help" | "--help" | "-h") if given.len() == 1 => return Ok(Command::Help),
        Some("sign-in") => {
            let (mut state_dir, mut json) = (None, false);
            let mut flags = Flags::of(&given[1..]);
            while let Some((flag, value)) = flags.next()? {
                match flag {
                    "--state-dir" if state_dir.is_none() => state_dir = Some(directory(value(flag)?, working)?),
                    "-o" | "--output" => json = output(value(flag)?)?,
                    _ => return Err(format!("sign-in takes no {flag}")),
                }
            }
            return Ok(Command::SignIn { state_dir, json });
        }
        _ => {}
    }
    let mut serve = Serve::default();
    let (mut port, mut edge_port) = (None, None);
    let mut flags = Flags::of(given);
    while let Some((flag, value)) = flags.next()? {
        match flag {
            "--port" if port.is_none() => port = Some(port_of(flag, value(flag)?)?),
            "--edge-port" if edge_port.is_none() => edge_port = Some(port_of(flag, value(flag)?)?),
            "--allow-origin" => serve.allowed_origins.push(value(flag)?.to_owned()),
            "--state-dir" if serve.state_dir.is_none() => serve.state_dir = Some(directory(value(flag)?, working)?),
            "--no-open" => serve.open = false,
            "--quit-on-stdin-close" => serve.quit_on_stdin_close = true,
            "-o" | "--output" => serve.json = output(value(flag)?)?,
            flag if flag.starts_with('-') => return Err(format!("{flag} is no option, or is given twice")),
            word => return Err(format!("{word} is no command")),
        }
    }
    serve.port = port.unwrap_or(PORT);
    serve.edge_port = edge_port.unwrap_or(EDGE_PORT);
    if serve.port == serve.edge_port {
        return Err(format!("--port and --edge-port are both {}: give each a port of its own", serve.port));
    }
    Ok(Command::Serve(serve))
}

/// `--flag value` and `--flag=value`, each flag with what follows it where it takes a value.
struct Flags<'a> {
    given: std::slice::Iter<'a, String>,
}

type Value<'a> = Box<dyn FnOnce(&str) -> Result<&'a str, String> + 'a>;

impl<'a> Flags<'a> {
    fn of(given: &'a [String]) -> Self {
        Self { given: given.iter() }
    }

    fn next(&mut self) -> Result<Option<(&'a str, Value<'a>)>, String> {
        let Some(word) = self.given.next() else { return Ok(None) };
        let (flag, inline) = match word.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => (flag, Some(value)),
            _ => (word.as_str(), None),
        };
        let following = match inline {
            Some(_) => None,
            None => self.given.clone().next().map(String::as_str),
        };
        let takes = matches!(flag, "--port" | "--edge-port" | "--allow-origin" | "--state-dir" | "-o" | "--output");
        if takes && inline.is_none() && following.is_some() {
            self.given.next();
        }
        let value: Value<'a> = Box::new(move |flag: &str| {
            inline.or(following).filter(|value| !value.is_empty()).ok_or_else(|| format!("{flag} needs a value"))
        });
        Ok(Some((flag, value)))
    }
}

fn port_of(flag: &str, text: &str) -> Result<u16, String> {
    match text.parse::<u16>() {
        Ok(port) if port > 0 => Ok(port),
        _ => Err(format!("{flag} must be a port from 1 to 65535, not {text}")),
    }
}

fn output(text: &str) -> Result<bool, String> {
    match text {
        "json" => Ok(true),
        "text" => Ok(false),
        other => Err(format!("-o takes json or text, not {other}")),
    }
}

fn directory(text: &str, working: &Path) -> Result<PathBuf, String> {
    let path = Path::new(text);
    Ok(match path.is_absolute() {
        true => path.to_owned(),
        false => working.join(path),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(words: &[&str]) -> Result<Command, String> {
        let given: Vec<String> = words.iter().map(|word| (*word).to_owned()).collect();
        parse(&given, Path::new("/work"))
    }

    #[test]
    fn nothing_given_serves_on_the_default_ports_and_opens_a_browser() {
        assert_eq!(parsed(&[]).unwrap(), Command::Serve(Serve::default()));
    }

    #[test]
    fn every_flag_is_read_in_either_spelling() {
        let Command::Serve(serve) = parsed(&[
            "--port=8600", "--edge-port", "8700", "--allow-origin", "http://localhost:5173",
            "--allow-origin=https://studio.example.org", "--state-dir", "here", "--no-open", "-o", "json", "--quit-on-stdin-close",
        ])
        .unwrap() else {
            panic!()
        };
        assert_eq!(
            serve,
            Serve {
                port: 8600,
                edge_port: 8700,
                allowed_origins: vec!["http://localhost:5173".to_owned(), "https://studio.example.org".to_owned()],
                state_dir: Some(PathBuf::from("/work/here")),
                open: false,
                json: true,
                quit_on_stdin_close: true,
            }
        );
    }

    #[test]
    fn sign_in_takes_the_root_and_the_output() {
        assert_eq!(
            parsed(&["sign-in", "--state-dir", "/root", "-o", "json"]).unwrap(),
            Command::SignIn { state_dir: Some(PathBuf::from("/root")), json: true }
        );
        assert!(parsed(&["sign-in", "--port", "1"]).is_err());
    }

    #[test]
    fn what_does_not_read_is_refused_naming_it() {
        for (words, named) in [
            (&["--port", "0"][..], "--port"),
            (&["--port", "seventy"], "--port"),
            (&["--edge-port"], "--edge-port"),
            (&["--port", "1", "--port", "2"], "--port"),
            (&["-o", "yaml"], "yaml"),
            (&["--port", "7700"], "--edge-port"),
            (&["serve"], "serve"),
        ] {
            let refused = parsed(words).unwrap_err();
            assert!(refused.contains(named), "{words:?}: {refused}");
        }
    }
}
