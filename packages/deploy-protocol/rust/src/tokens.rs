use std::collections::HashSet;
use std::fmt;

use serde::Serialize;
use serde_json::Value;

use crate::normalize_address;
use crate::base64url::{decode_base64url, encode_base64url};

/// What a control plane issues.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TokenKind {
    Deploy,
    Enrollment,
    SignInCode,
    /// A set-password link's, read only by the host's sign-in page.
    Invite,
    /// A refresh token, sent only to the host's token and revocation endpoints.
    Refresh,
    /// An invitation to a project, sent only in the bodies of `readInvitation` and `acceptInvitation`.
    ProjectInvitation,
}

impl TokenKind {
    const ALL: [Self; 6] =
        [Self::Deploy, Self::Enrollment, Self::SignInCode, Self::Invite, Self::Refresh, Self::ProjectInvitation];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Deploy => "deploy",
            Self::Enrollment => "enrollment",
            Self::SignInCode => "sign-in-code",
            Self::Invite => "invite",
            Self::Refresh => "refresh",
            Self::ProjectInvitation => "project-invitation",
        }
    }

    pub fn prefix(self) -> &'static str {
        match self {
            Self::Deploy => "tdt_",
            Self::Enrollment => "tet_",
            Self::SignInCode => "tsc_",
            Self::Invite => "tin_",
            Self::Refresh => "trt_",
            Self::ProjectInvitation => "tpi_",
        }
    }
}

/// What a token says.
#[derive(Clone, PartialEq, Eq)]
pub struct TokenContent {
    pub kind: TokenKind,
    /// The one control plane it is sent to, normalized.
    pub address: String,
    /// SHA-256 of that host's CA certificate (DER), lowercase hex, for one no public CA vouches for.
    pub ca: Option<String>,
    /// 32 random bytes, unpadded base64url.
    pub secret: String,
}

impl fmt::Debug for TokenContent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TokenContent")
            .field("kind", &self.kind)
            .field("address", &self.address)
            .field("ca", &self.ca)
            .finish_non_exhaustive()
    }
}

/// Text that is no token. The message never quotes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenError(String);

impl TokenError {
    pub const CODE: &'static str = "token_invalid";
}

impl fmt::Display for TokenError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TokenError {}

fn refused<T>(why: impl Into<String>) -> Result<T, TokenError> {
    Err(TokenError(why.into()))
}

pub const MAX_TOKEN_BYTES: usize = 4096;

#[derive(Serialize)]
struct Document<'a> {
    address: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    ca: Option<&'a str>,
    secret: &'a str,
}

pub fn encode_token(content: &TokenContent) -> Result<String, TokenError> {
    check_secret(&content.secret)?;
    check_ca(content.ca.as_deref())?;
    let Ok(address) = normalize_address(&content.address) else {
        return refused("the token's address is not a control plane's");
    };
    let document = Document { address: &address, ca: content.ca.as_deref(), secret: &content.secret };
    let Ok(json) = serde_json::to_vec(&document) else { return refused("the token cannot be written") };
    Ok(format!("{}{}", content.kind.prefix(), encode_base64url(&json)))
}

pub fn decode_token(text: &str) -> Result<TokenContent, TokenError> {
    if text.len() > MAX_TOKEN_BYTES {
        return refused("the token is too long");
    }
    let known = TokenKind::ALL.into_iter().find_map(|kind| Some((kind, text.strip_prefix(kind.prefix())?)));
    let Some((kind, encoded)) = known else {
        let prefixes: Vec<_> = TokenKind::ALL.into_iter().map(TokenKind::prefix).collect();
        return refused(format!("the token starts with none of {}", prefixes.join(", ")));
    };
    let Some(bytes) = decode_base64url(encoded) else {
        return refused("the token is not unpadded base64url after its prefix; it may be cut short");
    };
    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
        return refused("the token does not hold a JSON document; it may be cut short");
    };
    let Value::Object(members) = value else { return refused("the token does not hold an object") };
    let Some(address) = members.get("address").and_then(Value::as_str) else {
        return refused("the token names no address");
    };
    match normalize_address(address) {
        Err(_) => return refused("the token's address is not a control plane's"),
        Ok(normalized) if normalized != address => return refused("the token's address is not normalized"),
        Ok(_) => {}
    }
    let ca = match members.get("ca") {
        None => None,
        // Text that is none is refused as another fingerprint is.
        Some(ca) => Some(ca.as_str().unwrap_or("")),
    };
    check_ca(ca)?;
    let secret = members.get("secret").and_then(Value::as_str).unwrap_or("");
    check_secret(secret)?;
    Ok(TokenContent { kind, address: address.to_owned(), ca: ca.map(str::to_owned), secret: secret.to_owned() })
}

fn check_ca(ca: Option<&str>) -> Result<(), TokenError> {
    let valid = |ca: &str| ca.len() == 64 && ca.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    if ca.is_none_or(valid) {
        Ok(())
    } else {
        refused("the token's CA fingerprint is not 64 lowercase hex digits")
    }
}

fn check_secret(secret: &str) -> Result<(), TokenError> {
    if decode_base64url(secret).is_some_and(|bytes| bytes.len() == 32) {
        Ok(())
    } else {
        refused("the token's secret is not 32 bytes of unpadded base64url")
    }
}

/// The tokens of a variable that may hold several, separated by whitespace, each with what it says.
/// Two of one kind for one address are refused: which to send would be a guess.
pub fn decode_tokens(text: &str) -> Result<Vec<(&str, TokenContent)>, TokenError> {
    let mut decoded = Vec::new();
    let mut seen = HashSet::new();
    for token in text.split(is_whitespace).filter(|token| !token.is_empty()) {
        let content = decode_token(token)?;
        if !seen.insert((content.kind, content.address.clone())) {
            return refused(format!("two {} tokens are for {}", content.kind.as_str(), content.address));
        }
        decoded.push((token, content));
    }
    Ok(decoded)
}

/// JavaScript's `\s`.
fn is_whitespace(letter: char) -> bool {
    letter == '\u{feff}' || (letter.is_whitespace() && letter != '\u{85}')
}
