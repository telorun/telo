//! Deletes a resume secret an earlier Studio kept in the OS credential store
//! for a runner and workspace, found through the entry that named them: the
//! store cannot be enumerated and those entries were never indexed. Accepts
//! only that pair, so it reaches no other credential.

use crate::cloud_error::CloudError;
use crate::cloud_token_store::delete_unindexed_account;
use crate::credential_index::legacy_resume_secret_account;

/// An entry that is not there is deleted already.
#[tauri::command]
pub async fn forget_resume_secret(runner: String, workspace: String) -> Result<(), CloudError> {
    let account = legacy_resume_secret_account(&runner, &workspace).map_err(CloudError::invalid_request)?;
    delete_unindexed_account(account).await
}
