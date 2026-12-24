use crate::bounds::{MAX_BODY_BYTES, MAX_FIELD_VALUE_BYTES};
use crate::json_reader::{boolean, child, member, non_empty_string, object, parse, string, string_list, ShapeError};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fmt;

fn bounded(bytes: &[u8]) -> Result<Value, ShapeError> {
    if bytes.len() > MAX_BODY_BYTES {
        return Err(ShapeError::new("", format!("is {} bytes, at most {MAX_BODY_BYTES}", bytes.len())));
    }
    parse(bytes)
}

/// A need type: `module` is its location as `telo needs report` prints it, a ref with no
/// version and no pin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NeedType {
    pub module: String,
    pub name: String,
}

/// The answer of `GET /v1/offering`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Offering {
    #[serde(rename = "type")]
    pub need_type: NeedType,
    pub version: String,
    pub features: Vec<String>,
    pub external: bool,
}

impl Offering {
    pub fn from_slice(bytes: &[u8]) -> Result<Self, ShapeError> {
        Self::from_value(&bounded(bytes)?)
    }

    pub fn from_value(value: &Value) -> Result<Self, ShapeError> {
        let root = object(value, "")?;
        let type_at = "/type";
        let type_map = object(member(root, "type", "")?, type_at)?;
        Ok(Self {
            need_type: NeedType {
                module: non_empty_string(member(type_map, "module", type_at)?, "/type/module")?,
                name: non_empty_string(member(type_map, "name", type_at)?, "/type/name")?,
            },
            version: non_empty_string(member(root, "version", "")?, "/version")?,
            features: string_list(member(root, "features", "")?, "/features")?,
            external: boolean(member(root, "external", "")?, "/external")?,
        })
    }
}

/// The need a claim supplies, as its claimant declares it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Need {
    pub path: String,
    pub version: Option<String>,
    pub features: Vec<String>,
    pub parameters: Map<String, Value>,
}

/// Where claimants on the hosting target reach another network port of the provisioner's environment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Address {
    pub host: String,
    pub port: u16,
}

/// The body of `PUT /v1/claims/{claimId}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ClaimRequest {
    pub need: Need,
    pub addresses: BTreeMap<String, Address>,
}

impl ClaimRequest {
    /// Reads a request open: members it does not know are ignored.
    pub fn from_slice(bytes: &[u8]) -> Result<Self, ShapeError> {
        Self::from_value(&parse(bytes)?)
    }

    pub fn from_value(value: &Value) -> Result<Self, ShapeError> {
        let root = object(value, "")?;
        let need_map = object(member(root, "need", "")?, "/need")?;
        let version = match member(need_map, "version", "/need")? {
            Value::Null => None,
            other => Some(string(other, "/need/version")?),
        };
        let parameters = object(member(need_map, "parameters", "/need")?, "/need/parameters")?.clone();
        let need = Need {
            path: non_empty_string(member(need_map, "path", "/need")?, "/need/path")?,
            version,
            features: string_list(member(need_map, "features", "/need")?, "/need/features")?,
            parameters,
        };
        let mut addresses = BTreeMap::new();
        for (name, entry) in object(member(root, "addresses", "")?, "/addresses")? {
            let at = child("/addresses", name);
            let map = object(entry, &at)?;
            let host = non_empty_string(member(map, "host", &at)?, &child(&at, "host"))?;
            let port_at = child(&at, "port");
            let port = member(map, "port", &at)?
                .as_u64()
                .and_then(|n| u16::try_from(n).ok())
                .filter(|n| *n >= 1)
                .ok_or_else(|| ShapeError::new(&port_at, "must be an integer from 1 to 65535"))?;
            addresses.insert(name.clone(), Address { host, port });
        }
        Ok(Self { need, addresses })
    }
}

/// The value sets of a ready claim, by field. A value is text, at most 32 KiB; `external` is null
/// when the provisioner makes none.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct ClaimValues {
    pub internal: BTreeMap<String, String>,
    pub external: Option<BTreeMap<String, String>>,
}

// Values are credentials: Debug names the fields and never shows one.
impl fmt::Debug for ClaimValues {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let names = |set: &BTreeMap<String, String>| set.keys().map(|k| format!("{k}=<redacted>")).collect::<Vec<_>>();
        f.debug_struct("ClaimValues")
            .field("internal", &names(&self.internal))
            .field("external", &self.external.as_ref().map(names))
            .finish()
    }
}

impl ClaimValues {
    pub fn from_slice(bytes: &[u8]) -> Result<Self, ShapeError> {
        Self::from_value(&bounded(bytes)?)
    }

    pub fn from_value(value: &Value) -> Result<Self, ShapeError> {
        let root = object(value, "")?;
        let internal = value_set(member(root, "internal", "")?, "/internal")?;
        let external = match root.get("external") {
            None | Some(Value::Null) => None,
            Some(other) => Some(value_set(other, "/external")?),
        };
        Ok(Self { internal, external })
    }
}

fn value_set(value: &Value, at: &str) -> Result<BTreeMap<String, String>, ShapeError> {
    let mut set = BTreeMap::new();
    for (field, entry) in object(value, at)? {
        let field_at = child(at, field);
        let text = string(entry, &field_at)?;
        if text.len() > MAX_FIELD_VALUE_BYTES {
            return Err(ShapeError::new(&field_at, format!("is {} bytes, at most {MAX_FIELD_VALUE_BYTES}", text.len())));
        }
        set.insert(field.clone(), text);
    }
    Ok(set)
}

/// The body of a 202.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Pending {
    pub message: String,
}

impl Pending {
    pub fn from_slice(bytes: &[u8]) -> Result<Self, ShapeError> {
        let value = bounded(bytes)?;
        let root = object(&value, "")?;
        Ok(Self { message: string(member(root, "message", "")?, "/message")? })
    }
}
