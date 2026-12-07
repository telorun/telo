//! A single-use sign-in code of a root's control plane, made beside the server that runs from it (or after it
//! quit) on its store: what `sign-in` and a start that finds the root held print. No Node twin.

use telo_control_plane::config::Config;
use telo_control_plane::identity::sign_in_codes::create_sign_in_code;
use telo_control_plane::start::{store_settings, token_host};
use telo_control_plane::store::open::open_running_store;

use crate::refusal::Refusal;
use crate::root::{Root, Started};

/// What the last start announced, and a new code of its control plane.
pub fn code(root: &Root) -> Result<(Started, String), Refusal> {
    let Some(started) = root.last_started()? else {
        return Err(Refusal::other(format!(
            "telo-studio-server never started from {}: start it once",
            root.path().display()
        )));
    };
    let state = root.control_plane();
    let address = started.address.clone();
    let config = Config::from_env(|name| match name {
        "TELO_CONTROL_PLANE_PUBLIC_URL" => Some(address.clone()),
        "TELO_CONTROL_PLANE_STATE_DIR" => Some(state.display().to_string()),
        _ => None,
    })
    .map_err(|error| Refusal::other(error.0))?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| Refusal::other(format!("the runtime cannot be started: {error}")))?;
    let code = runtime.block_on(async {
        let store = open_running_store(&store_settings(&config, None)?).await?;
        let code = create_sign_in_code(&store, &token_host(&config)?).await;
        store.close().await;
        code.map_err(|failure| Refusal::other(failure.to_string()))
    })?;
    Ok((started, code.code))
}
