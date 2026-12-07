mod background_command;
mod cli_runner;
mod cloud_auth;
mod cloud_authorization;
mod cloud_error;
mod cloud_token_store;
mod cloud_transport;
mod control_plane_http;
mod control_plane_rules;
mod control_plane_transport;
mod control_plane_transport_commands;
mod control_plane_transport_rules;
mod control_planes;
mod control_planes_file;
mod credential_index;
mod legacy_resume_secret;
mod local_data;
mod local_server;
mod local_server_rules;
mod loopback_redirect;
mod workspace_git;

use tauri::{Manager, WindowEvent};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // A webview has no handler for external navigation, so every link to a
        // running app's endpoint is inert without this. Scoped to http/https
        // (plus mailto/tel) by `opener:allow-default-urls` in the capability.
        .plugin(tauri_plugin_opener::init())
        .manage(cli_runner::CliRunnerState::default())
        .manage(cloud_auth::CloudState::default())
        .manage(control_planes::ControlPlanesState::default())
        .manage(control_plane_transport_commands::ControlPlaneTransportState::default())
        .setup(|app| {
            // Before anything lists a control plane: only a first launch seeds.
            match app.path().app_local_data_dir() {
                Ok(directory) => {
                    if let Err(reason) = control_planes_file::seed(&directory) {
                        eprintln!("telo studio: the public control plane could not be listed: {reason}");
                    }
                }
                Err(error) => eprintln!("telo studio: the app's data directory is unknown, so no control plane was listed: {error}"),
            }
            // Retried at every start until each one is gone.
            tauri::async_runtime::spawn(async {
                if let Err(error) = cloud_token_store::delete_runner_credentials().await {
                    eprintln!("telo studio: runner credentials earlier versions kept could not all be deleted: {}", error.message);
                }
            });
            Ok(())
        })
        // A page that is replaced or gone closes no exchange of its own, so its exchanges end here.
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                webview.state::<control_plane_transport_commands::ControlPlaneTransportState>().close_exchanges_of(webview.label());
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                window.state::<control_plane_transport_commands::ControlPlaneTransportState>().close_exchanges_of(window.label());
            }
            // Only the editor's own window: closing Add control plane leaves
            // the local runner running.
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // The local stack is quit first (its input closed, ten seconds to
                // end what it started), and the app exits once it has: what it
                // started outliving the editor would hold the user's ports with
                // nothing left that knows about it.
                let cli = window.state::<cli_runner::CliRunnerState>().inner().clone();
                if cli_runner::quit_before_exit(window.app_handle().clone(), cli) {
                    api.prevent_close();
                }
                // The app ends with its editor.
                if let Some(add) = window.app_handle().get_webview_window(control_planes::ADD_WINDOW) {
                    if let Err(error) = add.close() {
                        eprintln!("telo studio: the Add control plane window could not be closed: {error}");
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            cli_runner::cli_runner_probe,
            cli_runner::cli_runner_status,
            cli_runner::cli_runner_ensure,
            cli_runner::cli_runner_teardown,
            cloud_auth::cloud_session,
            cloud_auth::cloud_sign_in,
            cloud_auth::cloud_switch_organization,
            cloud_auth::cloud_sign_out,
            cloud_transport::cloud_request,
            control_planes::control_planes_list,
            control_planes::control_plane_inspect,
            control_planes::control_plane_sign_in,
            control_planes::control_plane_token,
            control_planes::control_plane_sign_out,
            control_planes::control_plane_remove,
            control_planes::control_plane_add_window,
            control_planes::control_plane_add_prefill,
            control_plane_transport_commands::control_plane_exchange_open,
            control_plane_transport_commands::control_plane_exchange_close,
            control_plane_transport_commands::control_plane_acknowledge,
            control_plane_transport_commands::control_plane_fetch,
            control_plane_transport_commands::control_plane_socket,
            control_plane_transport_commands::control_plane_send,
            control_plane_transport_commands::control_plane_socket_close,
            legacy_resume_secret::forget_resume_secret,
            local_data::remove_local_data,
            workspace_git::workspace_git_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
