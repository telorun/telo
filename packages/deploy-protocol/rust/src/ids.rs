/// Every id of the protocol matches this, whoever issued it; nothing else may be read out of one.
pub const ID_PATTERN: &str = "^[a-z]{3,4}_[A-Za-z0-9]{8,64}$";

/// What the control plane's own ids name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IdKind {
    Project,
    Stage,
    App,
    Environment,
    Deployment,
    Volume,
    Domain,
    BaseDomain,
    Target,
    Agent,
    Token,
    Trust,
    Subscription,
    NeedOffering,
    Account,
    Invitation,
}

impl IdKind {
    pub fn prefix(self) -> &'static str {
        match self {
            Self::Project => "prj",
            Self::Stage => "stg",
            Self::App => "app",
            Self::Environment => "env",
            Self::Deployment => "dpl",
            Self::Volume => "vol",
            Self::Domain => "dom",
            Self::BaseDomain => "bdm",
            Self::Target => "tgt",
            Self::Agent => "agt",
            Self::Token => "tok",
            Self::Trust => "tru",
            Self::Subscription => "sub",
            Self::NeedOffering => "nof",
            Self::Account => "acc",
            Self::Invitation => "inv",
        }
    }
}

/// Whether a text matches [`ID_PATTERN`].
pub fn is_id(text: &str) -> bool {
    let Some((prefix, body)) = text.split_once('_') else { return false };
    (3..=4).contains(&prefix.len())
        && prefix.bytes().all(|byte| byte.is_ascii_lowercase())
        && (8..=64).contains(&body.len())
        && body.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

/// The body of an id: 22 base62 characters of 128 random bits, never time-derived.
pub fn id_body(random: &[u8; 16]) -> String {
    const BASE62: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    const LENGTH: usize = 22;
    let mut value = u128::from_be_bytes(*random);
    let mut body = [b'0'; LENGTH];
    for place in body.iter_mut().rev() {
        *place = BASE62[(value % 62) as usize];
        value /= 62;
    }
    body.iter().map(|byte| char::from(*byte)).collect()
}

/// An id as the control plane makes it.
pub fn id_from(kind: IdKind, random: &[u8; 16]) -> String {
    format!("{}_{}", kind.prefix(), id_body(random))
}
