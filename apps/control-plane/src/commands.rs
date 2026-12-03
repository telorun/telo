//! The commands of the machine, beside the control plane that runs on its store. No Node twin.

use std::io::Read;
use std::path::Path;

use serde_json::json;
use telorun_deploy_protocol::shapes::Role;

use crate::backups::{restore, write_backup};
use crate::bounds::{ADDRESS_CERTIFICATES, AGENT_CONNECTED, DAY};
use crate::certificate_authority::{
    certificates_in_effect, set_address_certificates, token_ca, unset_address_certificates,
};
use crate::config::Config;
use crate::error::{Failure, StartRefusal};
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::identity::sign_in_codes::create_sign_in_code;
use crate::identity::tokens::{self, create_token, revoke_token, Grant, NewToken};
use crate::instants::{instant, parse};
use crate::local_target::{self, CreatedLocal};
use crate::model::rows::{ProjectRow, StageRow};
use crate::mirror::bundles;
use crate::other_machines;
use crate::start::{open_blobs, store_settings, token_host};
use crate::store::open::open_running_store;
use crate::store::records::by_id;
use crate::store::{Store, Tx};
use crate::{in_read, in_write};

/// Bytes of a certificate file: many times what one holds.
const CERTIFICATE_FILE_BYTES: u64 = 64 * 1024;
const _: () = assert!(ADDRESS_CERTIFICATES < 64);
const LISTED_TOKENS: i64 = 1000;
/// How often a teardown of the other machines looks whether they answered.
const TEARDOWN_LOOK: std::time::Duration = std::time::Duration::from_secs(1);

async fn running(config: &Config) -> Result<Store, StartRefusal> {
    open_running_store(&store_settings(config, None)?).await
}

pub async fn print_sign_in(config: &Config) -> Result<(), StartRefusal> {
    let store = running(config).await?;
    let code = create_sign_in_code(&store, &token_host(config)?).await;
    store.close().await;
    let code = code?;
    println!("telo auth login {}", code.code);
    eprintln!("Good once, until {}.", instant(code.expires_at));
    Ok(())
}

pub async fn back_up(config: &Config, output: &Path) -> Result<(), StartRefusal> {
    let holds_key = write_backup(config, output).await?;
    eprintln!("The backup is {}, readable by its owner alone.", output.display());
    if holds_key {
        eprintln!(
            "It holds the encryption key and, encrypted under it, the key of the installation's certificate authority: \
             whoever has the file has every secret of this control plane."
        );
    } else {
        eprintln!("It does not hold the encryption key you supply, without which it cannot be used.");
    }
    eprintln!("The volumes of applications are not in it; `telo deploy volumes list` prints their directories.");
    Ok(())
}

pub async fn bring_back(config: &Config, input: &Path) -> Result<(), StartRefusal> {
    let restored = restore(config, input).await?;
    eprintln!("The store was restored from {}.", input.display());
    if let Some(replaced) = restored.replaced {
        eprintln!("The store that was here is kept as {}.", replaced.display());
    }
    if restored.key_written && config.database_url.is_some() {
        eprintln!(
            "Its encryption key is in {}: name it in TELO_CONTROL_PLANE_ENCRYPTION_KEY_FILE.",
            crate::sealing::encryption_keys::generated_key_file(&config.state_dir).display()
        );
    }
    if restored.without_content > 0 {
        eprintln!(
            "{} archives, closures and mirrored files are not in the blob store any more. They are uploaded, prepared \
             and fetched again when they are needed.",
            restored.without_content
        );
    }
    eprintln!("What the agents run is kept as it is.");
    Ok(())
}

/// A token as a command names it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct TokenArguments {
    pub name: Option<String>,
    pub role: Option<String>,
    pub projects: Vec<String>,
    pub stages: Vec<String>,
    /// An instant, or days as `30d`.
    pub expires: Option<String>,
}

async fn checked(tx: &Tx<'_>, arguments: &TokenArguments) -> Result<Option<String>, Failure> {
    for id in &arguments.projects {
        if by_id::<ProjectRow>(tx, id).await?.is_none() {
            return Ok(Some(format!("there is no project {id}; name it by its id")));
        }
    }
    for id in &arguments.stages {
        if by_id::<StageRow>(tx, id).await?.is_none() {
            return Ok(Some(format!("there is no stage {id}; name it by its id")));
        }
    }
    Ok(None)
}

pub async fn make_token(config: &Config, arguments: TokenArguments) -> Result<(), StartRefusal> {
    let refused = |why: &str| StartRefusal::other(why);
    let name =
        arguments.name.clone().filter(|name| !name.trim().is_empty()).ok_or_else(|| refused("--name is missing"))?;
    let role = arguments.role.as_deref().ok_or_else(|| refused("--role is missing"))?;
    let role: Role = role.parse().map_err(|_| refused("--role must be viewer, deployer or admin"))?;
    let store = running(config).await?;
    let host = token_host(config)?;
    let expires = arguments.expires.as_deref();
    let made: Result<Result<(String, Option<i64>), String>, Failure> = in_write!(&store, tx => {
        let expires_at = match expires {
            None => None,
            Some(text) => {
                let days = text.strip_suffix('d').and_then(|days| days.parse::<i64>().ok()).filter(|days| *days > 0);
                let at = days.map(|days| tx.now.saturating_add(days.saturating_mul(DAY))).or_else(|| parse(text));
                let Some(at) = at.filter(|at| *at > tx.now) else {
                    return Ok(Err("--expires must be an instant in the future, or days as 30d".to_owned()));
                };
                Some(at)
            }
        };
        if let Some(why) = checked(&tx, &arguments).await? {
            return Ok(Err(why));
        }
        let some = |ids: &Vec<String>| (!ids.is_empty()).then(|| ids.clone());
        let by = system();
        let grant = Grant { role, projects: some(&arguments.projects), stages: some(&arguments.stages) };
        let token = NewToken { name: &name, grant, expires_at, created_by: &by, principal: None, trust_id: None };
        let (secret, row) = create_token(&tx, &host, token).await?;
        let metadata = json!({ "name": name, "role": role, "projects": arguments.projects, "stages": arguments.stages });
        changed(&tx, "token.created", &row.id, metadata).await?;
        Ok(Ok((secret.token, expires_at)))
    });
    store.close().await;
    let (token, expires_at) = made?.map_err(StartRefusal::other)?;
    println!("{token}");
    match expires_at {
        Some(at) => eprintln!("Shown this once. It works until {}, and stops after 90 days unused.", instant(at)),
        None => eprintln!("Shown this once. It stops working after 90 days unused."),
    }
    Ok(())
}

async fn changed(tx: &Tx<'_>, action: &'static str, id: &str, metadata: serde_json::Value) -> Result<(), Failure> {
    let actor = system();
    let entry = Audited { actor: &actor, action, target: Some(("token", id)), project: None, metadata };
    audit(tx, entry, &Origin::default()).await
}

pub async fn list_tokens(config: &Config) -> Result<(), StartRefusal> {
    let store = running(config).await?;
    let rows = in_read!(&store, tx => tokens::list_tokens(&tx, None, LISTED_TOKENS).await);
    store.close().await;
    for row in rows? {
        let used = row.last_used_at.map_or_else(|| "never used".to_owned(), |at| format!("last used {}", instant(at)));
        let expires = row.expires_at.map_or_else(String::new, |at| format!(", until {}", instant(at)));
        println!("{}  {}  {}  {used}{expires}", row.id, row.role, row.name);
    }
    Ok(())
}

pub async fn end_token(config: &Config, id: &str) -> Result<(), StartRefusal> {
    let store = running(config).await?;
    let ended: Result<bool, Failure> = in_write!(&store, tx => {
        let Some(row) = revoke_token(&tx, id).await? else { return Ok(false) };
        changed(&tx, "token.revoked", &row.id, json!({ "name": row.name })).await?;
        Ok(true)
    });
    store.close().await;
    if ended? {
        Ok(())
    } else {
        Err(StartRefusal::other(format!("there is no token {id}")))
    }
}

pub async fn set_ca(config: &Config, input: &str) -> Result<(), StartRefusal> {
    let unread = |error: std::io::Error| StartRefusal::other(format!("{input} cannot be read: {error}"));
    let mut text = String::new();
    if input == "-" {
        std::io::stdin().take(CERTIFICATE_FILE_BYTES).read_to_string(&mut text).map_err(unread)?;
    } else {
        std::fs::File::open(input)
            .and_then(|file| file.take(CERTIFICATE_FILE_BYTES).read_to_string(&mut text))
            .map_err(unread)?;
    }
    let store = running(config).await?;
    let set = set_address_certificates(&store, &text).await;
    store.close().await;
    set?;
    show_ca(config).await
}

pub async fn unset_ca(config: &Config) -> Result<(), StartRefusal> {
    let store = running(config).await?;
    let unset = unset_address_certificates(&store).await;
    store.close().await;
    unset
}

/// The certificates the address is verified by on standard output, and what new tokens name.
pub async fn show_ca(config: &Config) -> Result<(), StartRefusal> {
    let store = running(config).await?;
    let vouched = token_host(config)?.vouched;
    let shown: Result<_, Failure> = in_read!(&store, tx => {
        Ok((certificates_in_effect(&tx, vouched).await?, token_ca(&tx, vouched).await?))
    });
    store.close().await;
    match shown? {
        (Some(pem), Some(fingerprint)) => {
            print!("{pem}");
            eprintln!("New tokens name {fingerprint}.");
        }
        _ => eprintln!("Public authorities vouch for the address, and tokens name none."),
    }
    Ok(())
}

/// `targets create-local`: the machine's own target, once; its agent enrolls by the token `serve` keeps.
pub async fn create_local(config: &Config, name: &str, base_domain: Option<&str>) -> Result<(), StartRefusal> {
    let store = running(config).await?;
    let created = local_target::create_local(&store, name, base_domain).await;
    // The agent need not wait for `serve` to look.
    let kept = match &created {
        Ok(_) => local_target::keep_enrollment_token(&store, &token_host(config)?, &config.state_dir).await,
        Err(_) => Ok(()),
    };
    store.close().await;
    kept?;
    match created? {
        CreatedLocal::Created { id } => {
            println!("{id}");
            eprintln!("The target {name} is this machine's; its agent enrolls by itself.");
        }
        CreatedLocal::There { id, name } => {
            println!("{id}");
            eprintln!("This machine's target is {name} already; nothing was changed.");
        }
    }
    Ok(())
}

/// `targets teardown --list`: every machine but this one, by name, with when its agent was heard from.
pub async fn list_others(config: &Config) -> Result<(), StartRefusal> {
    let store = running(config).await?;
    let others = other_machines::others(&store).await;
    let now = store.now();
    store.close().await;
    for other in others? {
        let seen = match other.seen_at {
            None => "never connected".to_owned(),
            Some(at) if now - at < AGENT_CONNECTED => "connected".to_owned(),
            Some(at) => format!("last seen {}", instant(at)),
        };
        println!("{} ({seen})", other.name);
    }
    Ok(())
}

/// `targets teardown [--purge]`: every machine but this one asked to remove everything this control plane put
/// there, and waited for; a line on standard output for each.
pub async fn tear_down_others(config: &Config, purge: bool) -> Result<(), StartRefusal> {
    let store = running(config).await?;
    let settled = async {
        let asked = other_machines::ask(&store, purge).await?;
        other_machines::settle(&store, &asked, purge, TEARDOWN_LOOK).await
    };
    let answers = settled.await;
    store.close().await;
    for answer in answers? {
        match answer.removed {
            true => println!("{}: removed everything", answer.name),
            false => println!("{}: did not answer; on it run: {}", answer.name, other_machines::command_for(purge)),
        }
    }
    Ok(())
}

/// `release import`: every release a bundle holds, verified, into the mirror; prints `release <product>
/// <version>` per release. `-` reads the bundle from standard input.
pub async fn import_bundle(config: &Config, input: &str) -> Result<(), StartRefusal> {
    let bundle: Box<dyn tokio::io::AsyncRead + Unpin> = if input == "-" {
        Box::new(tokio::io::stdin())
    } else {
        let file = tokio::fs::File::open(input).await;
        Box::new(file.map_err(|error| StartRefusal::other(format!("{input} cannot be read: {error}")))?)
    };
    let blobs = open_blobs(config, &config.blobs)?;
    let store = running(config).await?;
    let imported = bundles::import(&store, &blobs, bundle).await;
    store.close().await;
    for release in imported? {
        println!("release {} {}", release.product.as_str(), release.version);
        eprintln!("Release {} {} is in the mirror.", release.product.as_str(), release.version);
    }
    Ok(())
}
