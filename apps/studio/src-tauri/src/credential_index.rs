//! The list of every account the shell keeps a credential under in the OS
//! credential store (service `com.telo.studio`), itself kept there under
//! `INDEX_ACCOUNT`: the store cannot be enumerated on every OS, and
//! **Remove local data…** deletes them all. Pure: the text in, the text out —
//! and, for the one-time cleanup of the runner credentials earlier versions
//! kept, over an `AccountStore` the shell backs with the OS credential store.

pub const INDEX_ACCOUNT: &str = "credential-index";

pub fn read_index(text: Option<&str>) -> Result<Vec<String>, String> {
    match text {
        None => Ok(Vec::new()),
        Some(text) => serde_json::from_str::<Vec<String>>(text).map_err(|_| {
            "The list of Studio's credentials in the credential store is not readable.".to_string()
        }),
    }
}

/// The index text with `account` listed; None when it already is.
pub fn index_with(listed: &[String], account: &str) -> Option<String> {
    if listed.iter().any(|known| known == account) {
        return None;
    }
    let mut next = listed.to_vec();
    next.push(account.to_string());
    serde_json::to_string(&next).ok()
}

/// The index text without `account`; None when it is not listed.
pub fn index_without(listed: &[String], account: &str) -> Option<String> {
    if !listed.iter().any(|known| known == account) {
        return None;
    }
    let next: Vec<&String> = listed.iter().filter(|known| *known != account).collect();
    serde_json::to_string(&next).ok()
}

/// What the shell's older versions kept for runners: a runner's refresh token
/// (`runner-grant:<address>`), the list of those (`runner-grants`) and a
/// session's resume secret (`runner-session:<parts>`).
const RUNNER_GRANT_PREFIX: &str = "runner-grant:";
const RUNNER_GRANT_LIST: &str = "runner-grants";
const RUNNER_SESSION_PREFIX: &str = "runner-session:";

fn is_runner_account(account: &str) -> bool {
    account == RUNNER_GRANT_LIST
        || account.starts_with(RUNNER_GRANT_PREFIX)
        || account.starts_with(RUNNER_SESSION_PREFIX)
}

/// The account an earlier version kept a workspace's resume secret under:
/// the runner id and workspace key JSON-encoded, byte for byte as it wrote it.
/// Refuses what that version refused, so no other account can be named.
pub fn legacy_resume_secret_account(runner: &str, workspace: &str) -> Result<String, String> {
    for (what, part) in [("runner", runner), ("workspace", workspace)] {
        if part.is_empty() || part.len() > 1024 || part.chars().any(char::is_control) {
            return Err(format!("The {what} a resume secret was kept for is not a usable name."));
        }
    }
    let parts = serde_json::to_string(&[runner, workspace])
        .map_err(|error| format!("The resume secret's name could not be written: {error}"))?;
    Ok(format!("{RUNNER_SESSION_PREFIX}{parts}"))
}

/// The OS credential store, one account at a time.
pub trait AccountStore {
    fn read(&mut self, account: &str) -> Result<Option<String>, String>;
    fn write(&mut self, account: &str, text: &str) -> Result<(), String>;
    /// An account that is not there is deleted.
    fn delete(&mut self, account: &str) -> Result<(), String>;
}

/// Deletes every runner grant and resume secret the credential index lists
/// (and the grants the old grant list names), then unlists what went. Every
/// account is tried; an account that could not be deleted stays listed, so the
/// next start tries it again, and the failures are returned together. Idempotent.
pub fn purge_runner_accounts(store: &mut impl AccountStore) -> Result<(), String> {
    let mut failures = Vec::new();
    let mut listed = read_index(store.read(INDEX_ACCOUNT)?.as_deref())?;
    let mut targets: Vec<String> = listed.iter().filter(|account| is_runner_account(account)).cloned().collect();
    match store.read(RUNNER_GRANT_LIST) {
        Ok(text) => match read_index(text.as_deref()) {
            Ok(runners) => {
                for runner in runners {
                    let account = format!("{RUNNER_GRANT_PREFIX}{runner}");
                    if !targets.contains(&account) {
                        targets.push(account);
                    }
                }
                if text.is_some() && !targets.iter().any(|account| account == RUNNER_GRANT_LIST) {
                    targets.push(RUNNER_GRANT_LIST.to_string());
                }
            }
            Err(reason) => failures.push(format!("{RUNNER_GRANT_LIST}: {reason}")),
        },
        Err(reason) => failures.push(format!("{RUNNER_GRANT_LIST}: {reason}")),
    }
    for account in targets {
        match store.delete(&account) {
            Ok(()) => {
                if let Some(next) = index_without(&listed, &account) {
                    listed = serde_json::from_str(&next).map_err(|error| error.to_string())?;
                    store.write(INDEX_ACCOUNT, &next)?;
                }
            }
            Err(reason) => failures.push(format!("{account} could not be deleted: {reason}")),
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_each_account_once_and_lets_it_go() {
        assert_eq!(read_index(None), Ok(vec![]));
        let listed = read_index(Some(r#"["control-plane:https://a.example"]"#)).unwrap();
        assert_eq!(index_with(&listed, "control-plane:https://a.example"), None);
        assert_eq!(
            index_with(&listed, "runner-grants").as_deref(),
            Some(r#"["control-plane:https://a.example","runner-grants"]"#)
        );
        assert_eq!(index_without(&listed, "control-plane:https://a.example").as_deref(), Some("[]"));
        assert_eq!(index_without(&listed, "runner-grants"), None);
        assert!(read_index(Some("not json")).is_err());
        assert_ne!(INDEX_ACCOUNT, "runner-grants");
    }

    #[test]
    fn a_legacy_resume_secret_account_is_the_one_an_earlier_version_wrote() {
        assert_eq!(
            legacy_resume_secret_account("r1", "/home/me/app").unwrap(),
            r#"runner-session:["r1","/home/me/app"]"#
        );
        assert_eq!(
            legacy_resume_secret_account("a\"b", "c\\d").unwrap(),
            r#"runner-session:["a\"b","c\\d"]"#
        );
        assert_ne!(
            legacy_resume_secret_account("a\",\"b", "c").unwrap(),
            legacy_resume_secret_account("a", "b\",\"c").unwrap()
        );
        assert!(legacy_resume_secret_account("", "w").is_err());
        assert!(legacy_resume_secret_account("r", "w\n").is_err());
        assert!(legacy_resume_secret_account("r", &"x".repeat(1025)).is_err());
    }

    use std::collections::HashMap;

    #[derive(Default)]
    struct Fake {
        entries: HashMap<String, String>,
        stuck: Vec<String>,
    }

    impl AccountStore for Fake {
        fn read(&mut self, account: &str) -> Result<Option<String>, String> {
            Ok(self.entries.get(account).cloned())
        }
        fn write(&mut self, account: &str, text: &str) -> Result<(), String> {
            self.entries.insert(account.to_string(), text.to_string());
            Ok(())
        }
        fn delete(&mut self, account: &str) -> Result<(), String> {
            if self.stuck.iter().any(|stuck| stuck == account) {
                return Err("locked".to_string());
            }
            self.entries.remove(account);
            Ok(())
        }
    }

    fn kept() -> Fake {
        let mut store = Fake::default();
        let accounts = [
            "https://accounts.example",
            "control-plane:https://cp.example",
            "runner-grant:https://runner.example",
            "runner-grants",
            r#"runner-session:["r1","w1"]"#,
        ];
        for account in accounts {
            store.entries.insert(account.to_string(), "secret".to_string());
        }
        store.entries.insert("runner-grants".into(), r#"["https://runner.example","https://old.example"]"#.into());
        store.entries.insert("runner-grant:https://old.example".into(), "secret".into());
        store.entries.insert(INDEX_ACCOUNT.into(), serde_json::to_string(&accounts).unwrap());
        store
    }

    #[test]
    fn purges_runner_credentials_and_keeps_every_other_sign_in() {
        let mut store = kept();
        assert_eq!(purge_runner_accounts(&mut store), Ok(()));
        let mut left: Vec<&str> = store.entries.keys().map(String::as_str).collect();
        left.sort();
        assert_eq!(left, ["control-plane:https://cp.example", INDEX_ACCOUNT, "https://accounts.example"]);
        assert_eq!(
            store.entries[INDEX_ACCOUNT],
            r#"["https://accounts.example","control-plane:https://cp.example"]"#
        );
        assert_eq!(purge_runner_accounts(&mut store), Ok(()));
    }

    #[test]
    fn an_account_that_cannot_be_deleted_stays_listed_for_the_next_start() {
        let mut store = kept();
        store.stuck.push(r#"runner-session:["r1","w1"]"#.to_string());
        let failure = purge_runner_accounts(&mut store).unwrap_err();
        assert!(failure.contains("runner-session"), "{failure}");
        assert!(store.entries[INDEX_ACCOUNT].contains("runner-session"));
        assert!(!store.entries.contains_key("runner-grant:https://runner.example"));
        store.stuck.clear();
        assert_eq!(purge_runner_accounts(&mut store), Ok(()));
        assert!(!store.entries.contains_key(r#"runner-session:["r1","w1"]"#));
    }
}
