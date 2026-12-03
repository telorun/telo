//! Certificates obtained and renewed by DNS-01: the stock lego, run to its end where the configuration asks
//! for it, with that one credential and nothing else of the machine's. No Node twin.

use std::path::Path;
use std::rc::Rc;

use telorun_deploy_protocol::OutcomeCode;
use tokio::time::{sleep, timeout};

use super::certificates::entry_id;
use super::host::{ClientSpec, Given, Upstream};
use super::CaddyEdge;
use crate::bounds::{ACME_CLIENT_AGAIN, ACME_CLIENT_EVERY, ACME_CLIENT_WITHIN, RECONCILE};
use crate::config::{Acme, Certificate, DnsChallenge};
use crate::files::{blocking, private_directory};

/// Where the client keeps what it obtained, as it sees it.
const CLIENT_DIRECTORY: &str = "/acme";
const LETS_ENCRYPT: &str = "https://acme-v02.api.letsencrypt.org/directory";
/// A variable whose value names a file that holds it.
const FILE_SUFFIX: &str = "_FILE";

/// Runs the client for every entry that asks for it, again and again.
pub async fn renew(edge: Rc<CaddyEdge>) {
    if let Err(error) = edge.host.clear_clients().await {
        tracing::warn!(why = error.why(), "what an earlier run left of the ACME client is there still");
    }
    loop {
        let mut pause = ACME_CLIENT_EVERY;
        let entries: Vec<Certificate> = edge.config.proxy.certificates.clone();
        for entry in &entries {
            let Some(dns) = &entry.dns else { continue };
            match run(&edge, entry, dns).await {
                Ok(()) => tracing::info!(hosts = entry.hosts.join(", "), "a certificate is had by DNS-01"),
                Err(why) => {
                    let code = OutcomeCode::RoutingUnavailable.as_str();
                    tracing::error!(code, hosts = entry.hosts.join(", "), why, "a certificate is not had by DNS-01");
                    pause = ACME_CLIENT_AGAIN;
                }
            }
        }
        // What was obtained is read with the next reconcile, and before the agent is anybody's nothing is.
        sleep(if edge.context.get().is_some() { pause } else { RECONCILE }).await;
    }
}

async fn run(edge: &CaddyEdge, entry: &Certificate, dns: &DnsChallenge) -> Result<(), String> {
    let context = edge.context.get().ok_or("the agent is nobody's yet")?;
    let directory = edge.files.acme_client();
    blocking(move || private_directory(&directory)).await.map_err(|error| error.to_string())?;
    let program = edge.host.load(&context.session, Upstream::AcmeClient).await;
    let program = program.map_err(|error| error.why().to_owned())?;
    let spec = spec(program, &edge.files.acme_client(), &edge.config.proxy.acme, entry, dns);
    let ended = timeout(ACME_CLIENT_WITHIN, edge.host.run_client(&spec)).await;
    let ended = ended.map_err(|_| "it did not end in time")?.map_err(|error| error.why().to_owned())?;
    match ended.code {
        0 => Ok(()),
        code => Err(format!("it ended with {code}: {}", ended.said)),
    }
}

/// One run: it obtains what is not there, and renews what is due.
fn spec(program: String, kept: &Path, acme: &Acme, entry: &Certificate, dns: &DnsChallenge) -> ClientSpec {
    let mut arguments = vec!["run".to_owned()];
    let mut option = |name: &str, value: &str| arguments.extend([name.to_owned(), value.to_owned()]);
    option("--path", CLIENT_DIRECTORY);
    option("--server", acme.directory.as_deref().unwrap_or(LETS_ENCRYPT));
    option("--cert.name", &entry_id(entry));
    option("--dns", &dns.provider);
    for host in &entry.hosts {
        option("--domains", host);
    }
    if let Some(email) = &acme.email {
        option("--email", email);
    }
    arguments.extend(["--accept-tos".to_owned(), "--no-random-sleep".to_owned()]);
    let read_only = |path: &Path| Given { from: path.to_owned(), at: path.display().to_string(), writable: false };
    let mut given = vec![Given { from: kept.to_owned(), at: CLIENT_DIRECTORY.to_owned(), writable: true }];
    let mut environment: Vec<_> = dns.environment.clone().into_iter().collect();
    let files = environment.iter().filter(|(name, value)| name.ends_with(FILE_SUFFIX) && value.starts_with('/'));
    given.extend(files.map(|(_, value)| read_only(Path::new(value))));
    if let Some(file) = &acme.ca_file {
        environment.push(("LEGO_CA_CERTIFICATES".to_owned(), file.display().to_string()));
        given.push(read_only(file));
    }
    ClientSpec { program, arguments, environment, given }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_client_is_given_one_credential_and_the_directory_it_keeps_to() {
        let dns = DnsChallenge {
            provider: "cloudflare".to_owned(),
            environment: [("CF_DNS_API_TOKEN_FILE".to_owned(), "/etc/telo-deploy-agent/cloudflare".to_owned())].into(),
        };
        let entry = Certificate { hosts: vec!["*.apps.example.com".into()], files: None, dns: Some(dns.clone()) };
        let spec = spec("lego".to_owned(), Path::new("/s/proxy/acme-client"), &Acme::default(), &entry, &dns);
        let at: Vec<_> = spec.given.iter().map(|of| (of.at.as_str(), of.writable)).collect();
        assert_eq!(at, [("/acme", true), ("/etc/telo-deploy-agent/cloudflare", false)]);
        assert!(spec.arguments.windows(2).any(|pair| pair == ["--domains", "*.apps.example.com"]));
        assert!(spec.arguments.windows(2).any(|pair| pair == ["--server", LETS_ENCRYPT]));
        assert_eq!(spec.environment.len(), 1);
    }
}
