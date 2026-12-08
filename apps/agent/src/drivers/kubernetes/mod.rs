//! Kubernetes: the agent runs in a pod of the cluster it drives, and nowhere else. A deployed environment is a
//! namespace of its own under the `restricted` Pod Security standard, holding a Deployment (`maxUnavailable: 0`)
//! or, where a volume is written by one instance alone, a StatefulSet of one replica; objects are applied
//! server-side, and only where they drifted (`apply.rs`). The ledger is Secrets (`secret_store.rs`), routing an
//! Ingress or a Gateway API route (`routing.rs`). The `Driver` is `driver.rs`, each environment a task of
//! `environments.rs`. Nothing here is known elsewhere. No Node twin.

pub mod api;
pub mod apply;
pub mod bindings;
pub mod checks;
pub mod closure_objects;
pub mod closure_store;
pub mod cluster_relay;
pub mod control_plane_routes;
pub mod copy_steps;
#[cfg(test)]
mod cluster_tests;
pub mod driver;
#[cfg(test)]
mod driver_tests;
pub mod edge;
pub mod enrollment_secret;
pub mod edge_objects;
pub mod environments;
#[cfg(test)]
pub mod fake_cluster;
pub mod lease;
pub mod network_probe;
pub mod nodes;
pub mod objects;
pub mod pod_output;
pub mod pods;
pub mod preparation;
pub mod preparation_steps;
pub mod readiness;
pub mod replacement;
pub mod router;
#[cfg(test)]
mod router_tests;
pub mod routing;
pub mod secret_store;
pub mod session_containers;
pub mod session_objects;
#[cfg(test)]
mod session_tests;
pub mod sessions;
pub mod settings;
pub mod state;
pub mod stored_closures;
pub mod volume_copies;
pub mod watches;

/// Whose every write is, server-side.
pub const FIELD_MANAGER: &str = "telo-agent";
/// The hash of an object as it was last applied.
pub const APPLIED_HASH: &str = "deploy.telo.run/applied-hash";
/// Everything the agent makes carries it, its value the machine's id.
pub const MACHINE_LABEL: &str = "deploy.telo.run/machine";
/// On every namespace the agent makes and on its own pod: the Helm release name, which says whose a namespace is.
pub const INSTALL_LABEL: &str = "deploy.telo.run/install";
/// What an applied object belongs to (`app-<release>`, `check`), which pruning goes by.
pub const SCOPE_LABEL: &str = "deploy.telo.run/scope";
/// What a thing is, as on a machine.
pub const ROLE_LABEL: &str = "deploy.telo.run/role";
/// The roles of the pods the agent's NetworkPolicies name: the agent's own (the chart labels it so), the closure
/// store's, a preparation's, a volume copy's and the proxy's.
pub const AGENT_ROLE: &str = "agent";
pub const STORE_ROLE: &str = "closure-store";
pub const PREPARATION_ROLE: &str = "preparation";
pub const COPY_ROLE: &str = "copy";
/// The cluster's proxy, in `<prefix>-edge`.
pub const PROXY_ROLE: &str = "proxy";
/// The environment's id, which a label cannot hold.
pub const ENVIRONMENT_ANNOTATION: &str = "deploy.telo.run/environment";
/// On the agent's own pod template: its image, by digest, which the pod reads back through the downward API, and
/// the release that image is.
pub const IMAGE_ANNOTATION: &str = "deploy.telo.run/image";
pub const RELEASE_ANNOTATION: &str = "deploy.telo.run/release";

/// The hidden commands of the program the driver's own pods run, each answering its exit status: `closure-store
/// serve`, `closure fetch` (an instance's init container), a preparation's `stage`, `run-prepare` and `pack`,
/// `directories` (an instance's init container `volumes`, a session front's `directories`), a volume copy's `copy`
/// and `place-supervisor` (a session slot's init container `supervisor`).
pub async fn step(arguments: &[&str]) -> Result<u8, crate::error::Refusal> {
    use std::path::Path;

    use crate::error::Refusal;
    let usage = || {
        Refusal::other(
            "closure-store serve --directory <path> --key-file <path> --read <port> --write <port> | closure fetch \
             --store <url> --digest <digest> --into <path> | stage --work <path> --relay <address:port> [--archive \
             <digest> --path <path> [--source <entry>]] --token-file <path> | run-prepare --out <path> -- <program> \
             <arguments…> | pack --work <path> --relay <address:port> --token-file <path> [--build] | directories \
             <path>… | copy --volume <path> (--relay <address:port> --token-file <path> --step <json> | --forget) | \
             place-supervisor --into <path> | enrollment-secret --file <path> --secret <name>",
        )
    };
    let port = |text: &str| text.parse::<u16>().map_err(|_| Refusal::other(format!("{text} is no port")));
    let said = |status: u8, why: &dyn std::fmt::Display| {
        // What the kubelet keeps as the container's end, which the agent reads.
        eprintln!("{why}");
        status
    };
    match arguments {
        ["closure-store", "serve", "--directory", directory, "--key-file", key, "--read", read, "--write", write] => {
            closure_store::serve(directory.into(), key.into(), port(read)?, port(write)?)
                .await
                .map_err(Refusal::other)?;
            Ok(0)
        }
        ["enrollment-secret", "--file", file, "--secret", secret] => {
            enrollment_secret::mirror(Path::new(file), secret).await.map_err(Refusal::other)?;
            Ok(0)
        }
        ["closure", "fetch", "--store", store, "--digest", digest, "--into", into] => {
            let token = std::env::var(closure_store::TOKEN_VARIABLE).unwrap_or_default();
            Ok(match closure_store::fetch(store, digest, token.trim(), Path::new(into)).await {
                Ok(()) => 0,
                Err(error) => said(1, &error),
            })
        }
        ["stage", "--work", work, "--relay", relay, ref rest @ ..] => {
            let (archive, token) = match rest {
                ["--token-file", token] => (None, token),
                ["--archive", digest, "--path", path, "--token-file", token] => {
                    let staged = preparation_steps::StagedArchive {
                        path: (*path).to_owned(),
                        digest: (*digest).to_owned(),
                        source_entry: None,
                    };
                    (Some(staged), token)
                }
                ["--archive", digest, "--path", path, "--source", entry, "--token-file", token] => {
                    let staged = preparation_steps::StagedArchive {
                        path: (*path).to_owned(),
                        digest: (*digest).to_owned(),
                        source_entry: Some((*entry).to_owned()),
                    };
                    (Some(staged), token)
                }
                _ => return Err(usage()),
            };
            let staged = async {
                let token = preparation_steps::read_token(Path::new(token)).await?;
                preparation_steps::stage(Path::new(work), Path::new("/proc/self/exe"), relay, archive, &token).await
            };
            Ok(match staged.await {
                Ok(()) => 0,
                Err(error) => said(error.status(), &error),
            })
        }
        ["run-prepare", "--out", out, "--", ref command @ ..] if !command.is_empty() => {
            let command: Vec<String> = command.iter().map(|argument| (*argument).to_owned()).collect();
            preparation_steps::run_prepare(Path::new(out), &command)
                .await
                .map_err(|error| Refusal::other(format!("what prepare said cannot be recorded: {error}")))?;
            Ok(0)
        }
        ["pack", "--work", work, "--relay", relay, "--token-file", token, ref rest @ ..] => {
            let build = match rest {
                [] => false,
                ["--build"] => true,
                _ => return Err(usage()),
            };
            let packed = async {
                let token = preparation_steps::read_token(Path::new(token)).await?;
                preparation_steps::pack(Path::new(work), relay, &token, build).await
            };
            Ok(match packed.await {
                Ok(()) => 0,
                Err(error) => said(error.status(), &error),
            })
        }
        ["copy", "--volume", volume, "--relay", relay, "--token-file", token, "--step", step] => {
            let step: copy_steps::CopyStep =
                serde_json::from_str(step).map_err(|error| Refusal::other(format!("--step is no copy step: {error}")))?;
            let copied = async {
                let token = preparation_steps::read_token(Path::new(token)).await?;
                copy_steps::copy(Path::new(volume), relay, &token, step).await
            };
            Ok(match copied.await {
                Ok(()) => 0,
                Err(error) => said(error.status(), &error),
            })
        }
        ["copy", "--volume", volume, "--forget"] => Ok(match copy_steps::forget(Path::new(volume)).await {
            Ok(()) => 0,
            Err(error) => said(error.status(), &error),
        }),
        ["place-supervisor", "--into", into] => {
            // This executable is the session supervisor: a slot pod runs it from here, in its runtime's image.
            let placed = async {
                let beside = Path::new(into).with_extension("new");
                tokio::fs::copy("/proc/self/exe", &beside).await?;
                crate::platform::set_mode(&beside, 0o755)?;
                tokio::fs::rename(&beside, into).await
            };
            Ok(match placed.await {
                Ok(()) => 0,
                Err(error) => said(1, &format!("the supervisor cannot be placed at {into}: {error}")),
            })
        }
        ["directories", ref paths @ ..] if !paths.is_empty() => {
            for path in paths {
                if let Err(error) = tokio::fs::create_dir_all(path).await {
                    return Ok(said(1, &format!("{path} cannot be made: {error}")));
                }
            }
            Ok(0)
        }
        _ => Err(usage()),
    }
}
