//! Where the Telo Cloud refresh token lives — and every other credential the
//! shell keeps (a control plane's sign-in), each under an account of its own: the OS credential store, or — when the machine
//! has none (a headless Linux session with no Secret Service) — this process's
//! memory until Studio quits. Never a file, never the webview.
//!
//! The refresh token is deliberately not cached beside the credential store:
//! every reader asks the store, so a token another Studio process rotated is
//! the one this process presents next. `lock_refresh` is the cross-process
//! half of that — the lock file itself holds nothing.
//!
//! Every account written is listed in the credential index
//! (`credential_index`), so `delete_every_credential` reaches them all.

use std::fs::{File, OpenOptions};
use std::path::PathBuf;
use std::sync::Mutex;

use keyring::{Entry, Error as KeyringError};

use crate::cloud_error::CloudError;
use crate::credential_index::{
    index_with, index_without, purge_runner_accounts, read_index, AccountStore, INDEX_ACCOUNT,
};

const SERVICE: &str = "com.telo.studio";
const LOCK_FILE: &str = "cloud-refresh.lock";

pub struct TokenStore {
    /// The identity provider's URL for the Cloud grant: one grant per
    /// provider. Other credentials use accounts of their own.
    account: String,
    /// What the credential is, in a failure's words.
    label: &'static str,
    /// Used only when the process has no credential store.
    memory: Mutex<Option<String>>,
}

enum Outcome<T> {
    Done(T),
    NoStore,
}

impl TokenStore {
    pub fn new(account: String) -> Self {
        Self::labelled(account, "the Telo Cloud sign-in")
    }

    pub fn labelled(account: String, label: &'static str) -> Self {
        Self { account, label, memory: Mutex::new(None) }
    }

    pub async fn load(&self) -> Result<Option<String>, CloudError> {
        let outcome = self
            .with_entry("read", |entry| match entry.get_password() {
                Ok(token) => Ok(Some(token)),
                Err(KeyringError::NoEntry) => Ok(None),
                Err(error) => Err(error),
            })
            .await?;
        Ok(match outcome {
            Outcome::Done(token) => token,
            Outcome::NoStore => self.memory.lock().unwrap().clone(),
        })
    }

    pub async fn save(&self, token: &str) -> Result<(), CloudError> {
        let secret = token.to_string();
        let outcome = self.with_entry("write", move |entry| entry.set_password(&secret)).await?;
        match outcome {
            Outcome::NoStore => *self.memory.lock().unwrap() = Some(token.to_string()),
            Outcome::Done(()) => change_index(self.account.clone(), true).await?,
        }
        Ok(())
    }

    pub async fn delete(&self) -> Result<(), CloudError> {
        let outcome = self
            .with_entry("delete", |entry| match entry.delete_credential() {
                Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
                Err(error) => Err(error),
            })
            .await?;
        match outcome {
            Outcome::NoStore => *self.memory.lock().unwrap() = None,
            Outcome::Done(()) => change_index(self.account.clone(), false).await?,
        }
        Ok(())
    }

    /// Credential stores block (D-Bus, an unlock prompt), so every operation
    /// runs off the async runtime.
    async fn with_entry<T, F>(&self, action: &'static str, operation: F) -> Result<Outcome<T>, CloudError>
    where
        T: Send + 'static,
        F: FnOnce(&Entry) -> Result<T, KeyringError> + Send + 'static,
    {
        let account = self.account.clone();
        let label = self.label;
        let result = tokio::task::spawn_blocking(move || {
            let entry = match Entry::new(SERVICE, &account) {
                Ok(entry) => entry,
                Err(KeyringError::NoDefaultStore) => return Ok(Outcome::NoStore),
                Err(error) => return Err(error),
            };
            operation(&entry).map(Outcome::Done)
        })
        .await
        .map_err(|error| {
            CloudError::credential_store(format!("The credential store task failed: {error}"))
        })?;
        result.map_err(|error| {
            CloudError::credential_store(format!(
                "Could not {action} {label} in the system credential store: {}",
                describe(&error)
            ))
        })
    }
}

/// Serializes this process's changes of the index.
static INDEX_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Lists or unlists `account` in the credential index.
async fn change_index(account: String, listed: bool) -> Result<(), CloudError> {
    let _held = INDEX_LOCK.lock().await;
    blocking("keep the list of Studio's credentials", move || {
        let index = Entry::new(SERVICE, INDEX_ACCOUNT)?;
        let known = match index.get_password() {
            Ok(text) => Some(text),
            Err(KeyringError::NoEntry) => None,
            Err(error) => return Err(error),
        };
        let known = read_index(known.as_deref()).map_err(|reason| KeyringError::Invalid("index".into(), reason))?;
        let next = if listed { index_with(&known, &account) } else { index_without(&known, &account) };
        match next {
            Some(text) => index.set_password(&text),
            None => Ok(()),
        }
    })
    .await
}

/// Deletes every credential the index lists, then `known` (accounts written
/// before the index existed), then the index itself. Every account is tried;
/// the failures are reported together.
pub async fn delete_every_credential(known: Vec<String>) -> Result<(), CloudError> {
    let _held = INDEX_LOCK.lock().await;
    blocking("delete Studio's credentials", move || {
        let index = match Entry::new(SERVICE, INDEX_ACCOUNT) {
            Ok(index) => index,
            Err(KeyringError::NoDefaultStore) => return Ok(()),
            Err(error) => return Err(error),
        };
        let listed = match index.get_password() {
            Ok(text) => read_index(Some(&text)).map_err(|reason| KeyringError::Invalid("index".into(), reason))?,
            Err(KeyringError::NoEntry) => Vec::new(),
            Err(error) => return Err(error),
        };
        let mut failures = Vec::new();
        let mut accounts = listed;
        for account in known {
            if !accounts.contains(&account) {
                accounts.push(account);
            }
        }
        accounts.push(INDEX_ACCOUNT.to_string());
        for account in &accounts {
            let deleted = Entry::new(SERVICE, account).and_then(|entry| match entry.delete_credential() {
                Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
                Err(error) => Err(error),
            });
            if let Err(error) = deleted {
                failures.push(describe(&error));
            }
        }
        if failures.is_empty() {
            Ok(())
        } else {
            Err(KeyringError::Invalid("credentials".into(), failures.join("; ")))
        }
    })
    .await
}

struct KeyringStore;

impl AccountStore for KeyringStore {
    fn read(&mut self, account: &str) -> Result<Option<String>, String> {
        match Entry::new(SERVICE, account).and_then(|entry| entry.get_password()) {
            Ok(text) => Ok(Some(text)),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(error) => Err(describe(&error)),
        }
    }

    fn write(&mut self, account: &str, text: &str) -> Result<(), String> {
        Entry::new(SERVICE, account).and_then(|entry| entry.set_password(text)).map_err(|error| describe(&error))
    }

    fn delete(&mut self, account: &str) -> Result<(), String> {
        match Entry::new(SERVICE, account).and_then(|entry| entry.delete_credential()) {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(error) => Err(describe(&error)),
        }
    }
}

/// Deletes the runner grants and resume secrets earlier versions kept. A
/// machine with no credential store has none.
pub async fn delete_runner_credentials() -> Result<(), CloudError> {
    let _held = INDEX_LOCK.lock().await;
    blocking("delete the credentials of the runners Studio no longer keeps", || {
        if let Err(KeyringError::NoDefaultStore) = Entry::new(SERVICE, INDEX_ACCOUNT) {
            return Ok(());
        }
        match purge_runner_accounts(&mut KeyringStore) {
            Ok(()) => Ok(()),
            Err(reason) => Err(KeyringError::Invalid("credentials".into(), reason)),
        }
    })
    .await
}

/// Deletes one account an earlier version kept outside the index (absent is
/// success). A machine with no credential store has none.
pub async fn delete_unindexed_account(account: String) -> Result<(), CloudError> {
    blocking("delete a credential earlier versions kept", move || {
        if let Err(KeyringError::NoDefaultStore) = Entry::new(SERVICE, &account) {
            return Ok(());
        }
        KeyringStore.delete(&account).map_err(|reason| KeyringError::Invalid("credentials".into(), reason))
    })
    .await
}

async fn blocking<F>(action: &'static str, operation: F) -> Result<(), CloudError>
where
    F: FnOnce() -> Result<(), KeyringError> + Send + 'static,
{
    let result = tokio::task::spawn_blocking(move || match operation() {
        Err(KeyringError::NoDefaultStore) => Ok(()),
        other => other,
    })
    .await
    .map_err(|error| CloudError::credential_store(format!("The credential store task failed: {error}")))?;
    result.map_err(|error| {
        CloudError::credential_store(format!("Could not {action} in the system credential store: {}", describe(&error)))
    })
}

/// Two variants carry the stored bytes; their text must not reach a message.
fn describe(error: &KeyringError) -> String {
    match error {
        KeyringError::BadEncoding(_) | KeyringError::BadDataFormat(_, _) => {
            "the stored value is not readable".to_string()
        }
        other => other.to_string(),
    }
}

/// Held for the length of one refresh, across every Studio process of this
/// user.
pub struct RefreshLock {
    file: File,
}

impl Drop for RefreshLock {
    fn drop(&mut self) {
        if let Err(error) = self.file.unlock() {
            eprintln!("telo cloud: could not release the refresh lock: {error}");
        }
    }
}

pub async fn lock_refresh(directory: PathBuf) -> Result<RefreshLock, CloudError> {
    let failed = |error: String| {
        CloudError::credential_store(format!("Could not take the Telo Cloud refresh lock: {error}"))
    };
    tokio::task::spawn_blocking(move || -> std::io::Result<RefreshLock> {
        std::fs::create_dir_all(&directory)?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(directory.join(LOCK_FILE))?;
        file.lock()?;
        Ok(RefreshLock { file })
    })
    .await
    .map_err(|error| failed(error.to_string()))?
    .map_err(|error| failed(error.to_string()))
}
