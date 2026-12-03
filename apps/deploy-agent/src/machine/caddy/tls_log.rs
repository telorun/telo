//! Why a certificate was not obtained, out of the end of what the proxy records of it. No Node twin.

use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;

use serde_json::Value;

use crate::bounds::TLS_LOG_BYTES;

const WHY_CHARACTERS: usize = 400;
/// What a public authority answers once too many were asked of it.
const RATE_LIMITED: [&str; 2] = ["rateLimited", "too many certificates"];

/// The last thing that went wrong for a host; `None` where nothing did since it last had a certificate.
pub fn last_failure(log: &Path, host: &str) -> io::Result<Option<String>> {
    let mut file = match std::fs::File::open(log) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        file => file?,
    };
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(TLS_LOG_BYTES)))?;
    let mut bytes = Vec::new();
    file.take(TLS_LOG_BYTES).read_to_end(&mut bytes)?;
    let mut why = None;
    for line in bytes.split(|byte| *byte == b'\n') {
        let Ok(said) = serde_json::from_slice::<Value>(line) else { continue };
        if said["identifier"].as_str() != Some(host) {
            continue;
        }
        match (said["msg"].as_str(), said["error"].as_str()) {
            (Some("certificate obtained successfully"), _) => why = None,
            (_, Some(error)) => why = Some(error.chars().take(WHY_CHARACTERS).collect()),
            _ => {}
        }
    }
    Ok(why)
}

/// A failure, as the operator is told of it.
pub fn explained(host: &str, why: &str) -> String {
    let mut text = format!("The certificate for {host} could not be obtained: {}.", why.trim_end_matches('.'));
    if RATE_LIMITED.iter().any(|said| why.contains(said)) {
        let family = host.split_once('.').map_or(host, |(_, rest)| rest);
        text.push_str(&format!(
            " Let's Encrypt gives at most 50 new certificates a week for one registered domain; a certificate for \
             *.{family}, by `dns` or `files` of proxy.certificates, takes none of them."
        ));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_failure_of_a_host_is_told_until_it_has_a_certificate() {
        let directory = tempfile::tempdir().unwrap();
        let log = directory.path().join("tls.log");
        assert_eq!(last_failure(&log, "a.example.com").unwrap(), None);
        let limited = "HTTP 429 urn:ietf:params:acme:error:rateLimited - too many certificates (50) already issued";
        std::fs::write(
            &log,
            format!(
                "{{\"msg\":\"could not get certificate from issuer\",\"identifier\":\"a.example.com\",\"error\":\"dns\"}}\n\
                 {{\"msg\":\"will retry\",\"identifier\":\"a.example.com\",\"error\":\"{limited}\"}}\n\
                 {{\"msg\":\"will retry\",\"identifier\":\"b.example.com\",\"error\":\"refused\"}}\n\
                 {{\"msg\":\"certificate obtained successfully\",\"identifier\":\"b.example.com\"}}\nnot json\n"
            ),
        )
        .unwrap();
        assert_eq!(last_failure(&log, "a.example.com").unwrap().as_deref(), Some(limited));
        assert_eq!(last_failure(&log, "b.example.com").unwrap(), None);
        let said = explained("shop.apps.example.com", limited);
        assert!(said.contains("50 new certificates a week") && said.contains("*.apps.example.com"), "{said}");
        assert!(!explained("shop.apps.example.com", "refused").contains("week"));
    }
}
