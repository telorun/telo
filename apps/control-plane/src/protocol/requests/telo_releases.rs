//! The telo releases there are to run on. No Node twin.

use telorun_deploy_protocol::shapes::{TeloRelease, TeloReleasePage};

use crate::error::Failure;
use crate::model::telo_releases::{is_below, minimum_telo, telo_releases};
use crate::protocol::handlers::{Answer, Call};
use crate::store::Tx;

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut rows = telo_releases(tx).await?;
    if let Some(after) = call.page.after_text() {
        rows.retain(|row| is_below(&row.version, after));
    }
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.version.as_str().into()]);
    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        let kernels = serde_json::from_str(&row.kernels_json)?;
        items.push(TeloRelease { version: row.version, kernels, stored: row.stored });
    }
    Answer::of(&TeloReleasePage { items, next_cursor, minimum: minimum_telo(tx).await? })
}
