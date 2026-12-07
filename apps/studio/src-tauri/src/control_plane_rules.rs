//! The pure half of the shell's control planes: the address spelling of the
//! deploy protocol (§2), how a sign-in is named and kept in the OS credential
//! store, which key a DPoP proof is signed with, a private CA's pin, the
//! local stack's announcement and the hops of a sign-in code's redemption. No
//! I/O, so it is testable without the shell's runtime.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

/// A `/.well-known/telo-ca.pem` larger than this is no host's CA file.
pub const CA_FILE_LIMIT: usize = 64 * 1024;
const REFRESH_PREFIX: &str = "trt_";
const SIGN_IN_CODE_PREFIX: &str = "tsc_";

/// Whether `host` (as `Url` reports it) names the machine itself.
pub fn is_loopback_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let host = host.trim_end_matches('.');
    if host == "localhost" || host.ends_with(".localhost") || host == "[::1]" {
        return true;
    }
    let parts: Vec<&str> = host.split('.').collect();
    parts.len() == 4
        && parts[0] == "127"
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.len() <= 3 && part.bytes().all(|b| b.is_ascii_digit()))
}

/// The address `text` names, spelled the one way (§2): `https://host[:port][/path]`,
/// `http` only for the machine itself, no credentials, query, fragment, dot or
/// empty segment and no trailing slash. None when it names none.
pub fn normalize_address(text: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let url = Url::parse(text).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    if url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    let host = url.host_str()?;
    match url.scheme() {
        "https" => {}
        "http" if is_loopback_host(host) => {}
        _ => return None,
    }
    // `Url` resolves dot segments, so they are judged on the text as written.
    let written_path = text.splitn(4, '/').nth(3).unwrap_or("");
    let written_path = written_path.trim_end_matches('/');
    if !written_path.is_empty()
        && written_path.split('/').any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return None;
    }
    let path = url.path().trim_end_matches('/');
    let port = url.port().map(|port| format!(":{port}")).unwrap_or_default();
    Some(format!("{}://{}{}{}", url.scheme(), host, port, path))
}

/// The credential-store account a control plane's sign-in is kept under. No
/// other credential the shell keeps starts with this prefix.
pub fn sign_in_account(address: &str) -> String {
    format!("control-plane:{address}")
}

/// What the credential store holds for one control plane: the refresh token
/// and the thumbprint of the webview key it is bound to, so the shell never
/// sends it with a proof signed by another key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldSignIn {
    pub refresh_token: String,
    pub jkt: String,
}

pub fn read_held_sign_in(text: Option<&str>) -> Result<Option<HeldSignIn>, String> {
    match text {
        None => Ok(None),
        Some(text) => serde_json::from_str(text)
            .map(Some)
            .map_err(|_| "The server sign-in in the credential store is not readable.".to_string()),
    }
}

/// The one host a deploy-protocol token (§3.2, `<prefix><base64url>` of
/// `{ "address", "ca"?, "secret" }`) is for; None when it does not read.
fn token_address(token: &str, prefix: &str) -> Option<String> {
    let encoded = token.strip_prefix(prefix)?;
    if encoded.is_empty() || !encoded.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(encoded).ok()?;
    let body: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let address = body.get("address")?.as_str()?;
    (normalize_address(address).as_deref() == Some(address)).then(|| address.to_string())
}

/// The issuer a refresh token may be sent to.
pub fn refresh_token_address(token: &str) -> Option<String> {
    token_address(token, REFRESH_PREFIX)
}

/// The host a sign-in code was made by.
pub fn sign_in_code_address(code: &str) -> Option<String> {
    token_address(code, SIGN_IN_CODE_PREFIX)
}

/// The RFC 7638 thumbprint of the key a DPoP proof (RFC 9449) names in its
/// header — the key the webview signed it with.
pub fn proof_jkt(proof: &str) -> Result<String, String> {
    let refuse = || "The proof the webview signed is not a DPoP proof Studio makes.".to_string();
    let header = proof.split('.').next().ok_or_else(refuse)?;
    let bytes = URL_SAFE_NO_PAD.decode(header).map_err(|_| refuse())?;
    let header: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| refuse())?;
    if header.get("typ").and_then(|v| v.as_str()) != Some("dpop+jwt")
        || header.get("alg").and_then(|v| v.as_str()) != Some("ES256")
    {
        return Err(refuse());
    }
    let jwk = header.get("jwk").ok_or_else(refuse)?;
    let member = |name: &str| jwk.get(name).and_then(|v| v.as_str()).ok_or_else(refuse);
    if member("kty")? != "EC" || member("crv")? != "P-256" {
        return Err(refuse());
    }
    let (x, y) = (member("x")?, member("y")?);
    // Members in lexicographic order, no whitespace (RFC 7638 §3.2).
    let canonical = serde_json::json!({ "crv": "P-256", "kty": "EC", "x": x, "y": y }).to_string();
    Ok(URL_SAFE_NO_PAD.encode(Sha256::digest(canonical.as_bytes())))
}

/// Whether `text` is a CA pin as tokens carry one: the lowercase hex SHA-256
/// of the certificate's DER.
pub fn is_ca_pin(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn ca_fingerprint(der: &[u8]) -> String {
    Sha256::digest(der).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The DER of every certificate a PEM file holds.
pub fn pem_certificates(pem: &[u8]) -> Result<Vec<Vec<u8>>, String> {
    if pem.len() > CA_FILE_LIMIT {
        return Err("The server's CA file is larger than 64 KiB.".to_string());
    }
    let text =
        std::str::from_utf8(pem).map_err(|_| "The server's CA file is not a PEM file.".to_string())?;
    const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
    const END: &str = "-----END CERTIFICATE-----";
    let mut certificates = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find(BEGIN) {
        let after = &rest[start + BEGIN.len()..];
        let end = after
            .find(END)
            .ok_or_else(|| "The server's CA file holds a certificate with no end.".to_string())?;
        let body: String = after[..end].chars().filter(|c| !c.is_whitespace()).collect();
        let der = base64::engine::general_purpose::STANDARD
            .decode(body)
            .map_err(|_| "The server's CA file holds a certificate that does not read.".to_string())?;
        certificates.push(der);
        rest = &after[end + END.len()..];
    }
    if certificates.is_empty() {
        return Err("The server's CA file holds no certificate.".to_string());
    }
    Ok(certificates)
}

/// The one certificate of the CA file whose SHA-256 is the pin: the only root
/// a pinned control plane is verified against.
pub fn pinned_root(pem: &[u8], ca: &str) -> Result<Vec<u8>, String> {
    pem_certificates(pem)?
        .into_iter()
        .find(|der| ca_fingerprint(der) == ca)
        .ok_or_else(|| {
            "The server's CA file holds no certificate with the fingerprint Studio pinned, so it is sent nothing."
                .to_string()
        })
}

/// What the local stack (`telo-studio-server -o json`) announces on its first
/// line: where Studio is served, and a sign-in code for its owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalStack {
    pub address: String,
    pub sign_in_code: String,
}

/// `{"studio":…,"edge":…,"signIn":"tsc_…","version":…}`, read as far as the
/// shell acts on it; None for any other line.
pub fn read_local_stack_line(line: &str) -> Option<LocalStack> {
    let body: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    let address = normalize_address(body.get("studio")?.as_str()?)?;
    let sign_in_code = body.get("signIn")?.as_str()?.to_string();
    if !is_loopback_host(Url::parse(&address).ok()?.host_str()?) {
        return None;
    }
    // A code is redeemed only at the host that made it.
    (sign_in_code_address(&sign_in_code).as_deref() == Some(address.as_str()))
        .then_some(LocalStack { address, sign_in_code })
}

/// Where a redirect met while redeeming a sign-in code leads.
#[derive(Debug, PartialEq, Eq)]
pub enum Hop {
    /// Another page of the control plane: followed.
    Follow(Url),
    /// The loopback redirect the authorization names: its request target
    /// (`/callback?…`) carries the answer.
    Callback(String),
    /// Anywhere else: never followed.
    Refuse,
}

pub fn hop(current: &Url, location: &str, address: &str, redirect_uri: &Url) -> Hop {
    let Ok(next) = current.join(location) else {
        return Hop::Refuse;
    };
    if next.origin() == redirect_uri.origin() && next.path() == redirect_uri.path() {
        let target = match next.query() {
            Some(query) => format!("{}?{query}", next.path()),
            None => next.path().to_string(),
        };
        return Hop::Callback(target);
    }
    match Url::parse(address) {
        Ok(own) if own.origin() == next.origin() => Hop::Follow(next),
        _ => Hop::Refuse,
    }
}

/// The token type a control plane's token must have: one bound to the page's key.
pub fn is_dpop_token_type(token_type: Option<&str>) -> bool {
    token_type.is_some_and(|value| value.eq_ignore_ascii_case("DPoP"))
}

/// What an OAuth error from the token endpoint asks of the shell.
#[derive(Debug, PartialEq, Eq)]
pub enum TokenRefusal {
    /// Sign again with the nonce handed out.
    UseNonce,
    /// The grant cannot be used any more — revoked, expired, or bound to a key
    /// this installation no longer has.
    GrantUnusable,
    Other,
}

pub fn token_refusal(error: &str) -> TokenRefusal {
    match error {
        "use_dpop_nonce" => TokenRefusal::UseNonce,
        "invalid_grant" | "invalid_dpop_proof" => TokenRefusal::GrantUnusable,
        _ => TokenRefusal::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn token(prefix: &str, body: serde_json::Value) -> String {
        format!("{prefix}{}", URL_SAFE_NO_PAD.encode(body.to_string()))
    }

    #[test]
    fn spells_an_address_the_one_way() {
        for (text, address) in [
            ("https://Telo.Example.com/", "https://telo.example.com"),
            ("https://telo.example.com:443/acme", "https://telo.example.com/acme"),
            ("https://telo.example.com:8443", "https://telo.example.com:8443"),
            ("http://127.0.0.1:7600", "http://127.0.0.1:7600"),
            ("http://studio.localhost:7600/", "http://studio.localhost:7600"),
            ("http://[::1]:7600", "http://[::1]:7600"),
        ] {
            assert_eq!(normalize_address(text).as_deref(), Some(address), "{text}");
        }
        for text in [
            "",
            "telo.example.com",
            "http://telo.example.com",
            "https://user@telo.example.com",
            "https://telo.example.com?x=1",
            "https://telo.example.com#x",
            "https://telo.example.com/a//b",
            "https://telo.example.com/a/../b",
            "https://telo.example.com/./a",
            "ftp://telo.example.com",
        ] {
            assert_eq!(normalize_address(text), None, "{text}");
        }
    }

    #[test]
    fn only_a_dpop_token_is_a_control_plane_token() {
        assert!(is_dpop_token_type(Some("DPoP")));
        assert!(is_dpop_token_type(Some("dpop")));
        assert!(!is_dpop_token_type(Some("Bearer")));
        assert!(!is_dpop_token_type(None));
    }

    #[test]
    fn reads_what_a_token_refusal_asks() {
        assert_eq!(token_refusal("use_dpop_nonce"), TokenRefusal::UseNonce);
        assert_eq!(token_refusal("invalid_grant"), TokenRefusal::GrantUnusable);
        assert_eq!(token_refusal("invalid_dpop_proof"), TokenRefusal::GrantUnusable);
        assert_eq!(token_refusal("invalid_target"), TokenRefusal::Other);
    }

    #[test]
    fn names_a_sign_in_apart_from_every_other_credential() {
        assert_eq!(sign_in_account("https://telo.example.com"), "control-plane:https://telo.example.com");
        // Other credentials the shell keeps use other prefixes.
        for other in ["runner-grant:", "runner-session:", "runner-grants", "https://"] {
            assert!(!sign_in_account("https://x.example").starts_with(other));
        }
        let held = HeldSignIn { refresh_token: "trt_x".into(), jkt: "j".into() };
        let text = serde_json::to_string(&held).unwrap();
        assert_eq!(text, r#"{"refreshToken":"trt_x","jkt":"j"}"#);
        assert_eq!(read_held_sign_in(Some(&text)), Ok(Some(held)));
        assert_eq!(read_held_sign_in(None), Ok(None));
        assert!(read_held_sign_in(Some("trt_bare")).is_err());
    }

    #[test]
    fn reads_the_host_a_refresh_token_or_sign_in_code_is_for() {
        let refresh =
            token("trt_", serde_json::json!({ "address": "https://telo.example.com", "secret": "s" }));
        assert_eq!(refresh_token_address(&refresh).as_deref(), Some("https://telo.example.com"));
        assert_eq!(sign_in_code_address(&refresh), None);
        let code = token("tsc_", serde_json::json!({ "address": "http://127.0.0.1:7600", "secret": "s" }));
        assert_eq!(sign_in_code_address(&code).as_deref(), Some("http://127.0.0.1:7600"));
        let unnormalized =
            token("trt_", serde_json::json!({ "address": "https://Telo.example.com/", "secret": "s" }));
        assert_eq!(refresh_token_address(&unnormalized), None);
        assert_eq!(refresh_token_address(&format!("{refresh}=")), None);
        assert_eq!(refresh_token_address("trt_"), None);
    }

    #[test]
    fn takes_the_key_thumbprint_from_a_proof_header() {
        // RFC 7638 §3.1's example key, as P-256 coordinates of a known JWK thumbprint.
        let header = serde_json::json!({
            "typ": "dpop+jwt", "alg": "ES256",
            "jwk": { "kty": "EC", "crv": "P-256", "x": "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", "y": "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" }
        });
        let proof = format!("{}.e30.sig", URL_SAFE_NO_PAD.encode(header.to_string()));
        let canonical = r#"{"crv":"P-256","kty":"EC","x":"f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU","y":"x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0"}"#;
        assert_eq!(proof_jkt(&proof), Ok(URL_SAFE_NO_PAD.encode(Sha256::digest(canonical))));
        let bearer = serde_json::json!({ "typ": "JWT", "alg": "ES256", "jwk": header["jwk"] });
        assert!(proof_jkt(&format!("{}.e30.sig", URL_SAFE_NO_PAD.encode(bearer.to_string()))).is_err());
        assert!(proof_jkt("not a proof").is_err());
    }

    const PEM_A: &str = "-----BEGIN CERTIFICATE-----\nAAEC\nAw==\n-----END CERTIFICATE-----\n";
    const PEM_B: &str = "-----BEGIN CERTIFICATE-----\nBAUG\n-----END CERTIFICATE-----\n";

    #[test]
    fn pins_the_one_certificate_whose_fingerprint_is_the_pin() {
        let both = format!("{PEM_A}{PEM_B}");
        let certificates = pem_certificates(both.as_bytes()).unwrap();
        assert_eq!(certificates, vec![vec![0, 1, 2, 3], vec![4, 5, 6]]);
        let pin = ca_fingerprint(&[4, 5, 6]);
        assert!(is_ca_pin(&pin));
        assert_eq!(pinned_root(both.as_bytes(), &pin), Ok(vec![4, 5, 6]));
        assert!(pinned_root(PEM_A.as_bytes(), &pin).is_err());
        assert!(pem_certificates(b"no certificate here").is_err());
        assert!(pem_certificates("-----BEGIN CERTIFICATE-----\nAAEC".as_bytes()).is_err());
        assert!(pem_certificates(&vec![b'a'; CA_FILE_LIMIT + 1]).is_err());
        assert!(!is_ca_pin(&pin.to_uppercase()));
        assert!(!is_ca_pin("abc"));
    }

    #[test]
    fn reads_the_local_stacks_announcement() {
        let code = token("tsc_", serde_json::json!({ "address": "http://127.0.0.1:7600", "secret": "s" }));
        let line = serde_json::json!({ "studio": "http://127.0.0.1:7600/", "edge": "http://127.0.0.1:7700", "signIn": code, "version": "0.144.0" }).to_string();
        assert_eq!(
            read_local_stack_line(&line),
            Some(LocalStack { address: "http://127.0.0.1:7600".into(), sign_in_code: code.clone() })
        );
        let elsewhere =
            serde_json::json!({ "studio": "https://telo.example.com", "signIn": code }).to_string();
        assert_eq!(read_local_stack_line(&elsewhere), None);
        let other_port = serde_json::json!({ "studio": "http://127.0.0.1:7601", "signIn": code }).to_string();
        assert_eq!(read_local_stack_line(&other_port), None);
        assert_eq!(read_local_stack_line("listening on 127.0.0.1:7600"), None);
    }

    #[test]
    fn follows_only_the_control_planes_own_pages_and_stops_at_the_loopback() {
        let address = "https://telo.example.com/acme";
        let redirect = Url::parse("http://127.0.0.1:5123/callback").unwrap();
        let current = Url::parse("https://telo.example.com/acme/oauth/authorize?x=1").unwrap();
        assert_eq!(
            hop(&current, "/acme/sign-in?request=r1", address, &redirect),
            Hop::Follow(Url::parse("https://telo.example.com/acme/sign-in?request=r1").unwrap())
        );
        assert_eq!(
            hop(&current, "http://127.0.0.1:5123/callback?code=c&state=s", address, &redirect),
            Hop::Callback("/callback?code=c&state=s".into())
        );
        assert_eq!(hop(&current, "https://evil.example/", address, &redirect), Hop::Refuse);
        assert_eq!(hop(&current, "http://127.0.0.1:5124/callback?code=c", address, &redirect), Hop::Refuse);
    }
}
