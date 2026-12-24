use std::fmt;

/// The prefix of the id the control plane gives a claim; the part after it is the protocol's id.
pub const CONTROL_PLANE_ID_PREFIX: &str = "clm_";

/// A claim id: `^[a-z][a-z0-9]{7,31}$`. At once a Kubernetes object name with room for a suffix,
/// an unquoted SQL identifier and a URL user. Opaque: nothing reads meaning into it.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ClaimId(String);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClaimIdError {
    Length(usize),
    FirstCharacter,
    Character(usize),
    MissingPrefix,
}

impl fmt::Display for ClaimIdError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Length(n) => write!(f, "a claim id is 8 to 32 characters, this one is {n}"),
            Self::FirstCharacter => write!(f, "a claim id starts with a lowercase letter"),
            Self::Character(at) => write!(f, "a claim id holds only lowercase letters and digits; character {at} is not one"),
            Self::MissingPrefix => write!(f, "a control plane claim id starts with {CONTROL_PLANE_ID_PREFIX}"),
        }
    }
}

impl std::error::Error for ClaimIdError {}

impl ClaimId {
    pub fn parse(text: &str) -> Result<Self, ClaimIdError> {
        let length = text.chars().count();
        if !(8..=32).contains(&length) {
            return Err(ClaimIdError::Length(length));
        }
        if !text.as_bytes()[0].is_ascii_lowercase() {
            return Err(ClaimIdError::FirstCharacter);
        }
        if let Some(at) = text.chars().position(|c| !(c.is_ascii_lowercase() || c.is_ascii_digit())) {
            return Err(ClaimIdError::Character(at));
        }
        Ok(Self(text.to_owned()))
    }

    /// The protocol's id from a control plane id (`clm_` and the id).
    pub fn from_control_plane_id(id: &str) -> Result<Self, ClaimIdError> {
        Self::parse(id.strip_prefix(CONTROL_PLANE_ID_PREFIX).ok_or(ClaimIdError::MissingPrefix)?)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// The path of `PUT` and `DELETE`: `/v1/claims/{claimId}`.
    pub fn path(&self) -> String {
        format!("/v1/claims/{}", self.0)
    }
}

impl fmt::Display for ClaimId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
