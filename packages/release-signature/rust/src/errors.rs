use std::fmt;

/// `SignatureInvalid`: the release cannot be trusted. `Older`: it is older than what runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReleaseSignatureErrorCode {
    SignatureInvalid,
    Older,
}

impl ReleaseSignatureErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SignatureInvalid => "release_signature_invalid",
            Self::Older => "release_older",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseSignatureError {
    pub code: ReleaseSignatureErrorCode,
    pub message: String,
}

impl fmt::Display for ReleaseSignatureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ReleaseSignatureError {}

pub(crate) fn invalid(message: impl Into<String>) -> ReleaseSignatureError {
    ReleaseSignatureError { code: ReleaseSignatureErrorCode::SignatureInvalid, message: message.into() }
}
