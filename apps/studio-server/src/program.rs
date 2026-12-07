//! The command's body. No Node twin.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Instant;

use telo_control_plane::identity::origins::{desktop_origin, normalized_origin};

use crate::announcement::{sign_in_json, sign_in_text, Announcement};
use crate::arguments::{parse, Command, Serve, USAGE};
use crate::refusal::Refusal;
use crate::root::{default_root, Root, Started};
use crate::stack::{self, Seams, Settings};
use crate::{browser, bundle, log, sign_in, VERSION};

pub fn main(arguments: &[String]) -> ExitCode {
    let working = std::env::current_dir().unwrap_or_default();
    let command = match parse(arguments, &working) {
        Ok(command) => command,
        Err(why) => {
            eprintln!("{why}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    let (json, done) = match command {
        Command::Version => {
            println!("{VERSION}");
            return ExitCode::SUCCESS;
        }
        Command::Help => {
            print!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Command::SignIn { state_dir, json } => (json, print_sign_in(state_dir, json)),
        Command::Serve(serve) => (serve.json, run(serve)),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(refusal) => {
            if json {
                println!("{}", refusal.json());
            }
            eprintln!("{refusal}");
            ExitCode::FAILURE
        }
    }
}

fn root_of(state_dir: Option<PathBuf>) -> Result<Root, Refusal> {
    let path = match state_dir {
        Some(path) => path,
        None => default_root(|name| std::env::var(name).ok())?,
    };
    Ok(Root::at(path))
}

/// The root as a second start must be told it, where it is not the per-user default.
fn moved_root(root: &Root) -> Option<PathBuf> {
    let path = std::path::absolute(root.path()).unwrap_or_else(|_| root.path().to_path_buf());
    let default = default_root(|name| std::env::var(name).ok()).ok();
    (default.as_deref() != Some(path.as_path())).then_some(path)
}

fn print_sign_in(state_dir: Option<PathBuf>, json: bool) -> Result<(), Refusal> {
    let (started, code) = sign_in::code(&root_of(state_dir)?)?;
    match json {
        true => println!("{}", sign_in_json(&started.address, &code)),
        false => print!("{}", sign_in_text(&started.address, &code)),
    }
    Ok(())
}

/// Opens the browser at the page that signs in, or says where to go.
fn open_browser(announcement: &Announcement) {
    let url = announcement.sign_in_url();
    if let Err(why) = browser::open(&url) {
        eprintln!("The browser cannot be opened ({why}). Open {url}");
    }
}

fn flush() -> Result<(), Refusal> {
    std::io::stdout().flush().map_err(|error| Refusal::other(format!("standard output cannot be written: {error}")))
}

/// The origins `--allow-origin` adds, normalized; Studio desktop's own are always admitted and so refused here.
fn admitted_origins(named: &[String]) -> Result<Vec<String>, Refusal> {
    named
        .iter()
        .map(|origin| match desktop_origin(origin) {
            Some(desktop) => Err(Refusal::new(
                "origin_invalid",
                format!("{desktop} is Studio desktop's origin, which every control plane admits; drop --allow-origin {origin}"),
            )),
            None => normalized_origin(origin).map_err(|why| Refusal::new("origin_invalid", why)),
        })
        .collect()
}

fn run(serve: Serve) -> Result<(), Refusal> {
    let root = root_of(serve.state_dir.clone())?;
    root.make()?;
    let origins = admitted_origins(&serve.allowed_origins)?;
    let Some(lock) = root.lock()? else {
        return match serve.quit_on_stdin_close {
            true => Err(root_in_use(&root)),
            false => already_running(&root, &serve),
        };
    };
    log::start(&root.log()).map_err(Refusal::other)?;
    let listener = stack::bind(serve.port)?;
    stack::edge_free(serve.edge_port)?;
    let bundle = bundle::lay_down(&root.programs())?;
    let settings = Settings { root: root.clone(), listener, edge_port: serve.edge_port, allowed_origins: origins.clone() };
    let mut running = stack::start(settings, bundle, Seams::program())?;
    let announcement = running.announcement.clone();
    root.keep_started(&Started {
        address: announcement.address.clone(),
        edge: announcement.edge.clone(),
        version: VERSION.to_owned(),
    })?;
    tracing::info!(address = announcement.address, edge = announcement.edge, version = VERSION, "serving");
    let executable = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("telo-studio-server"));
    match serve.json {
        true => println!("{}", announcement.json()),
        false => print!("{}", announcement.text(serve.open, &origins, &executable, moved_root(&root).as_deref())),
    }
    flush()?;
    if serve.open {
        open_browser(&announcement);
    }
    let ended = wait(&mut running, serve.quit_on_stdin_close);
    let quit = running.quit(Instant::now() + stack::QUIT_WITHIN);
    drop(lock);
    tracing::info!("stopped");
    match (ended?, quit) {
        (_, Err(refusal)) => Err(refusal),
        (Some(part), Ok(())) => Err(Refusal::other(format!(
            "the {part} ended by itself; {} says why",
            root.log().display()
        ))),
        (None, Ok(())) => Ok(()),
    }
}

/// Until the program is asked to stop (`None`) — by a signal, or with `--quit-on-stdin-close` by the end of
/// standard input —, or a part of the stack ends by itself (`Some`, naming it).
fn wait(running: &mut stack::Running, quit_on_stdin_close: bool) -> Result<Option<&'static str>, Refusal> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| Refusal::other(format!("the runtime cannot be started: {error}")))?;
    runtime.block_on(async {
        let asked = stack::quit_asked(quit_on_stdin_close.then(std::io::stdin))?;
        Ok(running.until(asked).await)
    })
}

/// A root another server holds, refused where the caller owns the server it starts.
fn root_in_use(root: &Root) -> Refusal {
    Refusal::new(
        "root_in_use",
        format!(
            "{} is held by another telo-studio-server. Quit it, or start with another --state-dir.",
            root.path().display()
        ),
    )
}

/// Another server runs from the root: a new code of its control plane, and the browser opened with it.
fn already_running(root: &Root, serve: &Serve) -> Result<(), Refusal> {
    let (started, code) = sign_in::code(root)?;
    let announcement = Announcement { address: started.address, edge: started.edge, sign_in: code, version: started.version };
    match serve.json {
        true => println!("{}", announcement.json()),
        false => print!(
            "telo-studio-server is already running from this root.\n{}\n",
            announcement.studio_line(serve.open)
        ),
    }
    flush()?;
    if serve.open {
        open_browser(&announcement);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::admitted_origins;

    #[test]
    fn studio_desktops_origins_are_refused_and_others_normalized() {
        let refusal = admitted_origins(&["tauri://localhost".to_owned()]).unwrap_err();
        assert_eq!(refusal.code, Some("origin_invalid"));
        assert_eq!(
            refusal.message,
            "tauri://localhost is Studio desktop's origin, which every control plane admits; drop --allow-origin tauri://localhost"
        );
        for desktop in ["http://tauri.localhost", "https://tauri.localhost"] {
            assert!(admitted_origins(&["http://localhost:5173".to_owned(), desktop.to_owned()]).is_err());
        }
        assert_eq!(admitted_origins(&["http://localhost:5173/".to_owned()]).unwrap(), ["http://localhost:5173"]);
    }
}
