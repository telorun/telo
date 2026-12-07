//! **Remove local data…**: before the OS removes the app, the shell quits the
//! local stack (its standard input closed, ten seconds to end, terminated only
//! if it still lives), deletes its root (`telo-studio-server`'s `--state-dir`) and
//! `control-planes.json`, and deletes every credential it keeps under service
//! `com.telo.studio`. Every step is tried; what failed is reported together
//! and the app stays open, so nothing is left behind in silence.

use std::path::Path;

use tauri::{AppHandle, Manager, State};

use crate::cli_runner::{self, CliRunnerState};
use crate::cloud_auth::CloudState;
use crate::cloud_error::CloudError;
use crate::cloud_token_store::delete_every_credential;
use crate::control_plane_rules::sign_in_account;
use crate::control_planes_file::{self, FILE_NAME};

fn remove(path: &Path, failures: &mut Vec<String>) {
    let removed = if path.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) };
    match removed {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => failures.push(format!("{} could not be deleted: {error}", path.display())),
    }
}

#[tauri::command]
pub async fn remove_local_data(
    app: AppHandle,
    cli: State<'_, CliRunnerState>,
    cloud: State<'_, CloudState>,
) -> Result<(), CloudError> {
    let mut failures = Vec::new();
    // Held to the end: a start of the server would otherwise meet the root being deleted.
    let _stopped = cli_runner::stop_and_hold(cli.inner()).await;

    let directory = app.path().app_local_data_dir().map_err(|error| {
        CloudError::local_data(format!(
            "The app's data directory is unknown, so nothing was removed: {error}"
        ))
    })?;
    // Accounts written before the credential index existed are named here too.
    let mut known: Vec<String> = match control_planes_file::read(&directory) {
        Ok(entries) => entries.iter().map(|entry| sign_in_account(&entry.address)).collect(),
        Err(reason) => {
            failures.push(reason);
            Vec::new()
        }
    };
    if let Ok(cloud) = cloud.cloud() {
        known.push(cloud.settings.accounts_url.clone());
    }
    if let Err(error) = delete_every_credential(known).await {
        failures.push(error.message);
    }

    match cli_runner::state_dir(&app) {
        Ok(root) => remove(&root, &mut failures),
        Err(reason) => failures.push(reason),
    }
    remove(&directory.join(FILE_NAME), &mut failures);

    if !failures.is_empty() {
        return Err(CloudError::local_data(format!(
            "Studio could not remove all of its local data: {}",
            failures.join("; ")
        )));
    }
    app.exit(0);
    Ok(())
}
