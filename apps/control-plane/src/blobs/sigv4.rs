//! AWS Signature Version 4, for requests whose payload is not signed. No Node twin.

use aws_lc_rs::digest::{digest, SHA256};
use aws_lc_rs::hmac;

use crate::instants::basic;
use crate::random::hex;

#[derive(Clone)]
pub struct AwsCredentials {
    pub access_key_id: String,
    pub secret_access_key: String,
    pub session_token: Option<String>,
}

/// What a signature is of: no query, and `x-amz-*` headers of its own beside the ones given.
pub(super) struct Unsigned<'a> {
    pub method: &'a str,
    /// As it is sent: each segment encoded.
    pub path: &'a str,
    pub host: &'a str,
    pub region: &'a str,
    /// Milliseconds.
    pub at: i64,
}

const PAYLOAD: &str = "UNSIGNED-PAYLOAD";

/// The headers a request is sent with beside its own.
pub(super) fn sign(request: &Unsigned<'_>, credentials: &AwsCredentials) -> Vec<(&'static str, String)> {
    let at = basic(request.at);
    let day = &at[..at.len().min(8)];
    let mut headers = vec![
        ("host", request.host.to_owned()),
        ("x-amz-content-sha256", PAYLOAD.to_owned()),
        ("x-amz-date", at.clone()),
    ];
    if let Some(token) = &credentials.session_token {
        headers.push(("x-amz-security-token", token.clone()));
    }
    let names = headers.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(";");
    let canonical: String = headers.iter().map(|(name, value)| format!("{name}:{}\n", value.trim())).collect();
    let canonical = format!("{}\n{}\n\n{canonical}\n{names}\n{PAYLOAD}", request.method, request.path);
    let scope = format!("{day}/{}/s3/aws4_request", request.region);
    let hashed = hex(digest(&SHA256, canonical.as_bytes()).as_ref());
    let text = format!("AWS4-HMAC-SHA256\n{at}\n{scope}\n{hashed}");
    let mut key = format!("AWS4{}", credentials.secret_access_key).into_bytes();
    for part in [day, request.region, "s3", "aws4_request"] {
        key = hmac_of(&key, part);
    }
    let signature = hex(&hmac_of(&key, &text));
    headers.push((
        "authorization",
        format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={names}, Signature={signature}",
            credentials.access_key_id
        ),
    ));
    headers
}

fn hmac_of(key: &[u8], text: &str) -> Vec<u8> {
    hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), text.as_bytes()).as_ref().to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Computed apart from this program, by the algorithm's own steps.
    #[test]
    fn a_request_is_signed() {
        let credentials = AwsCredentials {
            access_key_id: "AKIAIOSFODNN7EXAMPLE".to_owned(),
            secret_access_key: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY".to_owned(),
            session_token: None,
        };
        let request = Unsigned {
            method: "GET",
            path: "/test.txt",
            host: "examplebucket.s3.amazonaws.com",
            region: "us-east-1",
            at: crate::instants::parse("2013-05-24T00:00:00Z").unwrap(),
        };
        let headers = sign(&request, &credentials);
        let (_, authorization) = headers.last().unwrap();
        assert_eq!(
            authorization,
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, \
             SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=5c0d4ff29e72b8f94c5b6720369921e587e39bf7a64e456887dec4b43a2d1b77"
        );
    }
}
