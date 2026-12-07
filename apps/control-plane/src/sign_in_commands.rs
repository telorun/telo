//! The commands of the machine for who may sign in: `users`, `identity-provider` and `origins`. Each is a function
//! over the store a test calls as the command does, and its printing. No Node twin.

use std::io::Read;

use telorun_deploy_protocol::shapes::Role;
use telorun_http_transport::HttpClient;

use crate::config::Config;
use crate::error::{Failure, StartRefusal};
use crate::identity::accounts::{
    account_by_email, add_account, grant_of, invite, list_accounts, normalized_email, remove_account, sign_in_state,
    AccountRow, OWNER,
};
use crate::identity::identity_provider::{
    endpoints, identity_provider_shown, issuer_refusal, set_identity_provider, unset_identity_provider,
    IdentityProvider, CALLBACK_PATH,
};
use crate::identity::origins::{add_origin, desktop_origin, DESKTOP_ORIGINS, list_origins, normalized_origin, origin_of, remove_origin};
use crate::identity::refresh_grants::revoke_account_grants;
use crate::identity::tokens::{Grant, TokenHost};
use crate::instants::instant;
use crate::model::rows::{ProjectRow, StageRow};
use crate::oauth::SIGN_IN_PAGE_PATH;
use crate::outbound::{network_egress, tls};
use crate::sealing::data_keys::{is_sealed, DataKeys};
use crate::sealing::encryption_keys::{generated_keys, given_keys, EncryptionKeySettings};
use crate::start::{store_settings, token_host};
use crate::store::open::open_running_store;
use crate::store::records::select;
use crate::store::{Store, Tx};
use crate::{in_read, in_write, values};

/// A client secret's file: many times what one holds.
const SECRET_FILE_BYTES: u64 = 64 * 1024;

/// An account as `users add` names it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct UserArguments {
    pub email: String,
    pub role: Option<String>,
    /// Ids or slugs.
    pub projects: Vec<String>,
    /// Ids, or slugs of a stage of a project named.
    pub stages: Vec<String>,
}

/// A set-password link, single use.
pub struct Invited {
    pub email: String,
    pub link: String,
    pub expires_at: i64,
}

fn link_of(host: &TokenHost, token: &str) -> String {
    format!("{}{SIGN_IN_PAGE_PATH}?invite={token}", host.address)
}

/// The project ids named, by id or slug; `Err` naming one that is none.
async fn project_ids(tx: &Tx<'_>, named: &[String]) -> Result<Result<Vec<String>, String>, Failure> {
    let mut ids = Vec::new();
    for name in named {
        let found = select::<ProjectRow>(tx, "WHERE id = ? OR slug = ?", values![name, name]).await?;
        match &found[..] {
            [project] => ids.push(project.id.clone()),
            _ => return Ok(Err(format!("there is no project {name}"))),
        }
    }
    Ok(Ok(ids))
}

async fn stage_ids(tx: &Tx<'_>, named: &[String], projects: &[String]) -> Result<Result<Vec<String>, String>, Failure> {
    let mut ids = Vec::new();
    for name in named {
        let found = select::<StageRow>(tx, "WHERE id = ? OR slug = ?", values![name, name]).await?;
        let found: Vec<&StageRow> =
            found.iter().filter(|stage| stage.id == *name || projects.contains(&stage.project_id)).collect();
        match &found[..] {
            [stage] => ids.push(stage.id.clone()),
            [] => {
                return Ok(Err(format!("there is no stage {name}; name it by its id, or by its slug with its project")))
            }
            _ => return Ok(Err(format!("{name} names a stage of several projects; name it by its id"))),
        }
    }
    Ok(Ok(ids))
}

/// `users add`: the account and its first link.
pub async fn add_user(
    store: &Store,
    host: &TokenHost,
    arguments: &UserArguments,
) -> Result<Result<Invited, String>, Failure> {
    let Some(email) = normalized_email(&arguments.email) else {
        return Ok(Err(format!("{} is not an email", arguments.email)));
    };
    let role = match arguments.role.as_deref().map(str::parse::<Role>) {
        Some(Ok(role)) => role,
        _ => return Ok(Err("--role must be viewer, deployer or admin".to_owned())),
    };
    in_write!(store, tx => {
        let projects = match project_ids(&tx, &arguments.projects).await? {
            Ok(ids) => ids,
            Err(why) => return Ok(Err(why)),
        };
        let stages = match stage_ids(&tx, &arguments.stages, &projects).await? {
            Ok(ids) => ids,
            Err(why) => return Ok(Err(why)),
        };
        let some = |ids: Vec<String>| (!ids.is_empty()).then_some(ids);
        let grant = Grant { role, projects: some(projects), stages: some(stages) };
        let account = match add_account(&tx, &email, &grant).await? {
            Ok(account) => account,
            Err(why) => return Ok(Err(why)),
        };
        let (token, expires_at) = invite(&tx, host, &account).await?;
        Ok(Ok(Invited { email: email.clone(), link: link_of(host, &token), expires_at }))
    })
}

/// The account `email` names; the owner is named by none.
async fn named_account(tx: &Tx<'_>, email: &str) -> Result<Option<AccountRow>, Failure> {
    let Some(email) = normalized_email(email) else { return Ok(None) };
    Ok(account_by_email(tx, &email).await?.filter(|account| account.kind != OWNER))
}

/// `users reset`: another link; those before no longer work.
pub async fn reset_user(store: &Store, host: &TokenHost, email: &str) -> Result<Option<Invited>, Failure> {
    in_write!(store, tx => {
        let Some(account) = named_account(&tx, email).await? else { return Ok(None) };
        let (token, expires_at) = invite(&tx, host, &account).await?;
        Ok(Some(Invited { email: account.name(), link: link_of(host, &token), expires_at }))
    })
}

/// `users remove`: the account, its sign-ins and its sessions; whether there was one.
pub async fn remove_user(store: &Store, email: &str) -> Result<bool, Failure> {
    in_write!(store, tx => {
        let Some(account) = named_account(&tx, email).await? else { return Ok(false) };
        revoke_account_grants(&tx, &account.id).await?;
        remove_account(&tx, &account).await?;
        Ok(true)
    })
}

/// `users list`: one line per account, its columns aligned.
pub async fn listed_users(store: &Store) -> Result<Vec<String>, Failure> {
    let rows: Vec<[String; 4]> = in_read!(store, tx => {
        let mut rows = Vec::new();
        for account in list_accounts(&tx).await? {
            let state = sign_in_state(&tx, &account).await?;
            let (role, limits) = match grant_of(&tx, &account).await? {
                Some(grant) => (grant.role.as_str().to_owned(), limits_of(&tx, &grant).await?),
                None => ("-".to_owned(), "no trust matches".to_owned()),
            };
            rows.push([account.name(), role, limits, state]);
        }
        Ok(rows)
    })?;
    Ok(aligned(&rows))
}

async fn limits_of(tx: &Tx<'_>, grant: &Grant) -> Result<String, Failure> {
    let slugs = |of: &'static str, ids: &[String]| {
        let ids = ids.to_vec();
        async move {
            let mut slugs = Vec::new();
            for id in &ids {
                let row = tx.get(&format!("SELECT slug FROM {of} WHERE id = ?"), values![id]).await?;
                slugs.push(match row {
                    Some(mut row) => row.take::<String>("slug")?,
                    None => id.clone(),
                });
            }
            Ok::<_, Failure>(slugs.join(","))
        }
    };
    let mut limits = match &grant.projects {
        None => "all projects".to_owned(),
        Some(ids) if ids.is_empty() => "no project".to_owned(),
        Some(ids) => format!("projects: {}", slugs("projects", ids).await?),
    };
    if let Some(stages) = &grant.stages {
        limits.push_str(&format!(", stages: {}", slugs("stages", stages).await?));
    }
    Ok(limits)
}

fn aligned(rows: &[[String; 4]]) -> Vec<String> {
    let widths: Vec<usize> =
        (0..3).map(|column| rows.iter().map(|row| row[column].chars().count()).max().unwrap_or(0)).collect();
    let line = |row: &[String; 4]| {
        let mut line = String::new();
        for (column, width) in widths.iter().enumerate() {
            line.push_str(&format!("{:<width$}   ", row[column]));
        }
        line.push_str(&row[3]);
        line
    };
    rows.iter().map(line).collect()
}

/// `identity-provider set`: the provider is asked for its discovery document before anything is written.
pub async fn set_provider(
    store: &Store,
    keys: &DataKeys,
    http: &HttpClient,
    provider: IdentityProvider,
) -> Result<Result<(), String>, Failure> {
    if let Some(why) = issuer_refusal(&provider.issuer) {
        return Ok(Err(why));
    }
    if provider.client_id.trim().is_empty() || provider.client_secret.is_empty() {
        return Ok(Err("--client-id and the client secret must not be empty".to_owned()));
    }
    if let Err(why) = endpoints(http, &provider.issuer).await {
        return Ok(Err(format!("{} cannot be used: {why}", provider.issuer)));
    }
    in_write!(store, tx => set_identity_provider(&tx, keys, &provider).await)?;
    Ok(Ok(()))
}

/// The commands' store, its keys and its tokens' host.
struct Opened {
    store: Store,
    host: TokenHost,
}

async fn opened(config: &Config) -> Result<Opened, StartRefusal> {
    let store = open_running_store(&store_settings(config, None)?).await?;
    Ok(Opened { store, host: token_host(config)? })
}

async fn keys_of(config: &Config, store: &Store) -> Result<DataKeys, StartRefusal> {
    let settings = EncryptionKeySettings {
        state_dir: config.state_dir.clone(),
        key: config.encryption_key.clone(),
        key_file: config.encryption_key_file.clone(),
        postgres: config.database_url.is_some(),
    };
    let encryption = match given_keys(&settings)? {
        Some(keys) => keys,
        None => generated_keys(&config.state_dir, is_sealed(store).await?)?,
    };
    Ok(DataKeys::new(encryption))
}

fn print_invite(invited: &Invited) {
    println!("Set-password link for {}, single use, valid 15 minutes:", invited.email);
    println!("  {}", invited.link);
    eprintln!("It works until {}.", instant(invited.expires_at));
}

pub async fn users_add(config: &Config, arguments: UserArguments) -> Result<(), StartRefusal> {
    let Opened { store, host } = opened(config).await?;
    let added = add_user(&store, &host, &arguments).await;
    store.close().await;
    print_invite(&added?.map_err(StartRefusal::other)?);
    Ok(())
}

pub async fn users_list(config: &Config) -> Result<(), StartRefusal> {
    let Opened { store, .. } = opened(config).await?;
    let lines = listed_users(&store).await;
    store.close().await;
    for line in lines? {
        println!("{line}");
    }
    Ok(())
}

pub async fn users_reset(config: &Config, email: &str) -> Result<(), StartRefusal> {
    let Opened { store, host } = opened(config).await?;
    let reset = reset_user(&store, &host, email).await;
    store.close().await;
    print_invite(&reset?.ok_or_else(|| StartRefusal::other(format!("there is no account {email}")))?);
    Ok(())
}

pub async fn users_remove(config: &Config, email: &str) -> Result<(), StartRefusal> {
    let Opened { store, .. } = opened(config).await?;
    let removed = remove_user(&store, email).await;
    store.close().await;
    if !removed? {
        return Err(StartRefusal::other(format!("there is no account {email}")));
    }
    println!("Removed {email}; their sessions are deleted and their tokens revoked.");
    Ok(())
}

/// `identity-provider set`; `-` reads the client secret from standard input.
pub async fn identity_provider_set(
    config: &Config,
    issuer: &str,
    client_id: &str,
    secret_file: &str,
) -> Result<(), StartRefusal> {
    let unread = |error: std::io::Error| StartRefusal::other(format!("{secret_file} cannot be read: {error}"));
    let mut secret = String::new();
    if secret_file == "-" {
        std::io::stdin().take(SECRET_FILE_BYTES).read_to_string(&mut secret).map_err(unread)?;
    } else {
        std::fs::File::open(secret_file)
            .and_then(|file| file.take(SECRET_FILE_BYTES).read_to_string(&mut secret))
            .map_err(unread)?;
    }
    let provider = IdentityProvider {
        issuer: issuer.to_owned(),
        client_id: client_id.to_owned(),
        client_secret: secret.trim().to_owned(),
    };
    let http = HttpClient::tcp(Some(tls(config.certificates.as_deref())?), network_egress());
    let Opened { store, host } = opened(config).await?;
    let set = async {
        let keys = keys_of(config, &store).await?;
        Ok::<_, StartRefusal>(set_provider(&store, &keys, &http, provider).await?)
    };
    let set = set.await;
    store.close().await;
    set?.map_err(StartRefusal::other)?;
    println!("Sign-in through {issuer} is on. Redirect URI to register there: {}{CALLBACK_PATH}", host.address);
    println!(
        "Nobody from it has an account until a trust matches: telo deploy trusts add oidc --issuer {issuer} --claim \
         <name>=<value> --role <role>"
    );
    Ok(())
}

pub async fn identity_provider_show(config: &Config) -> Result<(), StartRefusal> {
    let Opened { store, host } = opened(config).await?;
    let shown = in_read!(&store, tx => identity_provider_shown(&tx).await);
    store.close().await;
    match shown? {
        Some((issuer, client_id)) => {
            println!("issuer     {issuer}");
            println!("client id  {client_id}");
            println!("redirect   {}{CALLBACK_PATH}", host.address);
        }
        None => eprintln!("Sign-in through an identity provider is off."),
    }
    Ok(())
}

pub async fn identity_provider_unset(config: &Config) -> Result<(), StartRefusal> {
    let Opened { store, .. } = opened(config).await?;
    let unset = in_write!(&store, tx => unset_identity_provider(&tx).await);
    store.close().await;
    match unset? {
        Some(issuer) => {
            println!("Sign-in through {issuer} is off. Accounts it created stay, and sign in with a set-password link.")
        }
        None => eprintln!("Sign-in through an identity provider was off; nothing changed."),
    }
    Ok(())
}

pub async fn origins_add(config: &Config, origin: &str) -> Result<(), StartRefusal> {
    if let Some(desktop) = desktop_origin(origin) {
        return Err(StartRefusal::other(format!("{desktop} is Studio desktop's origin, which always may")));
    }
    let origin = normalized_origin(origin).map_err(StartRefusal::other)?;
    if config.studio_url.as_deref() == Some(origin.as_str()) {
        return Err(StartRefusal::other(format!("{origin} is this control plane's Studio, which always may")));
    }
    let Opened { store, host } = opened(config).await?;
    if origin_of(&host.address).as_deref() == Some(origin.as_str()) {
        store.close().await;
        return Err(StartRefusal::other(format!("{origin} is this control plane's own origin, which always may")));
    }
    let added = in_write!(&store, tx => add_origin(&tx, &origin).await);
    store.close().await;
    added?.map_err(StartRefusal::other)?;
    println!("{origin} may now sign in.");
    Ok(())
}

pub async fn origins_remove(config: &Config, origin: &str) -> Result<(), StartRefusal> {
    if let Some(desktop) = desktop_origin(origin) {
        return Err(StartRefusal::other(format!("{desktop} is Studio desktop's origin, which always may and cannot be removed")));
    }
    let origin = normalized_origin(origin).map_err(StartRefusal::other)?;
    if config.studio_url.as_deref() == Some(origin.as_str()) {
        return Err(StartRefusal::other(format!(
            "{origin} is this control plane's Studio, which always may; unset TELO_CONTROL_PLANE_STUDIO_URL to serve it no more"
        )));
    }
    let Opened { store, .. } = opened(config).await?;
    let removed = in_write!(&store, tx => remove_origin(&tx, &origin).await);
    store.close().await;
    if !removed? {
        return Err(StartRefusal::other(format!("{origin} is not listed")));
    }
    println!("{origin} may no longer sign in; its tokens are revoked.");
    Ok(())
}

pub async fn origins_list(config: &Config) -> Result<(), StartRefusal> {
    let Opened { store, host } = opened(config).await?;
    let listed = in_read!(&store, tx => list_origins(&tx).await);
    store.close().await;
    let own = origin_of(&host.address).unwrap_or_default();
    let listed = listed?;
    let studio = config.studio_url.as_deref().filter(|_| config.studio_enabled);
    for line in origin_lines(&own, studio, &listed) {
        println!("{line}");
    }
    Ok(())
}

/// What `origins list` prints: the control plane's own, its Studio's where that is another, Studio desktop's, then
/// those an operator listed.
fn origin_lines(own: &str, studio: Option<&str>, listed: &[String]) -> Vec<String> {
    let width = listed
        .iter()
        .map(String::len)
        .chain(DESKTOP_ORIGINS.iter().map(|origin| origin.len()))
        .chain([own.len(), studio.map_or(0, str::len)])
        .max()
        .unwrap_or(0);
    let mut lines = vec![format!("{own:<width$}   (this control plane)")];
    lines.extend(studio.map(|studio| format!("{studio:<width$}   (this control plane's Studio)")));
    lines.extend(DESKTOP_ORIGINS.iter().map(|origin| format!("{origin:<width$}   (Studio desktop)")));
    lines.extend(listed.iter().cloned());
    lines
}

#[cfg(test)]
mod origin_tests {
    use super::origin_lines;

    #[test]
    fn the_list_shows_studio_desktops_origins_after_its_own() {
        let lines = origin_lines("https://cp.example.com", None, &["https://a.example.org".to_owned()]);
        assert_eq!(
            lines,
            [
                "https://cp.example.com    (this control plane)",
                "tauri://localhost         (Studio desktop)",
                "http://tauri.localhost    (Studio desktop)",
                "https://tauri.localhost   (Studio desktop)",
                "https://a.example.org",
            ]
        );
    }

    #[test]
    fn the_list_shows_its_own_studio_after_itself() {
        let lines = origin_lines("https://cp.example.com", Some("https://studio.example.org"), &[]);
        assert_eq!(lines[..2], ["https://cp.example.com       (this control plane)", "https://studio.example.org   (this control plane's Studio)"]);
    }
}
