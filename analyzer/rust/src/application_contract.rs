//! What a root Application asks of whoever runs it: its `variables:`, `secrets:` and
//! `ports:`, each entry with the channels that deliver it and the configurations requiring
//! it. Mirrors `../../nodejs/src/application-contract.ts`; both are held to
//! `analyzer/application-contract-conformance/vectors.json`.
//!
//! Requiredness is a verdict over the analysed graph, which this crate does not compute
//! yet, so the caller hands it in (`ContractRequirements`), as Node's caller does.
//! A secret's value never leaves this reader: only its `type` and `x-telo-type`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::application_arguments::{read_application_arguments, ArgBinding, ArgBindingBlock, ArgBindingForm};

/// An entry's command-line binding.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "form", rename_all = "camelCase")]
pub enum ApplicationContractArg {
    Flag { flag: String, short: String },
    Position { position: u64 },
}

/// One configuration's requirement of an entry, as `inputRequirements` decides it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputRequirement {
    pub block: String,
    pub name: String,
    pub required: bool,
    #[serde(default)]
    pub required_when: Option<Vec<Map<String, Value>>>,
}

/// A dimension a `requiredWhen` is keyed by.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReportedDimension {
    pub key: String,
    pub values: Vec<Value>,
    pub env: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member: Option<String>,
}

/// What the contract's requiredness is read from.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct ContractRequirements {
    pub inputs: Vec<InputRequirement>,
    pub dimensions: Vec<ReportedDimension>,
}

/// A `ports:` entry as declared, before any requiredness is decided.
#[derive(Debug, Clone, PartialEq)]
pub struct ApplicationPortDeclaration {
    pub name: String,
    pub description: String,
    pub env: String,
    pub default: Option<Value>,
    pub arg: Option<ApplicationContractArg>,
    /// The application protocol; `""` when the entry declares none.
    pub protocol: String,
    /// `tcp` or `udp`.
    pub transport: &'static str,
    /// `network` or `local`.
    pub exposure: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplicationContractVariable {
    pub name: String,
    pub description: String,
    pub required: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_when: Option<Vec<Map<String, Value>>>,
    pub env: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    pub arg: Option<ApplicationContractArg>,
    pub schema: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplicationContractSecret {
    pub name: String,
    pub description: String,
    pub required: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_when: Option<Vec<Map<String, Value>>>,
    pub env: String,
    pub schema: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplicationContractPort {
    pub name: String,
    pub description: String,
    pub required: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_when: Option<Vec<Map<String, Value>>>,
    pub env: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    pub arg: Option<ApplicationContractArg>,
    pub protocol: String,
    pub transport: &'static str,
    pub exposure: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ApplicationContract {
    pub variables: Vec<ApplicationContractVariable>,
    pub secrets: Vec<ApplicationContractSecret>,
    pub ports: Vec<ApplicationContractPort>,
    pub dimensions: Vec<ReportedDimension>,
}

const BINDING_KEYS: [&str; 4] = ["description", "default", "env", "arg"];

fn entries_of<'d>(doc: &'d Map<String, Value>, block: &str) -> Vec<(&'d String, &'d Map<String, Value>)> {
    doc.get(block)
        .and_then(Value::as_object)
        .map(|entries| entries.iter().filter_map(|(name, entry)| entry.as_object().map(|entry| (name, entry))).collect())
        .unwrap_or_default()
}

fn text_of(entry: &Map<String, Value>, key: &str) -> String {
    entry.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn arg_of(bindings: &[ArgBinding], block: ArgBindingBlock, name: &str) -> Option<ApplicationContractArg> {
    let binding = bindings.iter().find(|binding| binding.block == block && binding.name == name)?;
    Some(match &binding.form {
        ArgBindingForm::Flag { flag, short } => {
            ApplicationContractArg::Flag { flag: flag.clone(), short: short.clone().unwrap_or_default() }
        }
        ArgBindingForm::Position(position) => ApplicationContractArg::Position { position: *position },
    })
}

fn requirement_of<'r>(requirements: &'r ContractRequirements, block: &str, name: &str) -> Option<&'r InputRequirement> {
    requirements.inputs.iter().find(|input| input.block == block && input.name == name)
}

/// The `ports:` entries a module document declares, in declaration order — the one
/// reading of the block, whatever the document's kind.
pub fn read_application_ports(module_doc: &Value) -> Vec<ApplicationPortDeclaration> {
    let Some(doc) = module_doc.as_object() else { return Vec::new() };
    let bindings = read_application_arguments(module_doc);
    entries_of(doc, "ports")
        .into_iter()
        .map(|(name, entry)| ApplicationPortDeclaration {
            name: name.clone(),
            description: text_of(entry, "description"),
            env: text_of(entry, "env"),
            default: entry.get("default").cloned(),
            arg: arg_of(&bindings, ArgBindingBlock::Ports, name),
            protocol: text_of(entry, "protocol"),
            transport: if entry.get("transport").and_then(Value::as_str) == Some("udp") { "udp" } else { "tcp" },
            exposure: if entry.get("exposure").and_then(Value::as_str) == Some("local") { "local" } else { "network" },
        })
        .collect()
}

/// The declared inputs of a root `Telo.Application` with the configurations requiring
/// each, or none for any other document.
pub fn read_application_contract(module_doc: &Value, requirements: &ContractRequirements) -> Option<ApplicationContract> {
    let doc = module_doc.as_object()?;
    if doc.get("kind").and_then(Value::as_str) != Some("Telo.Application") {
        return None;
    }
    let bindings = read_application_arguments(module_doc);
    let requirement = |block: &str, name: &str| {
        let found = requirement_of(requirements, block, name);
        (found.is_some_and(|r| r.required), found.and_then(|r| r.required_when.clone()))
    };
    let variables = entries_of(doc, "variables")
        .into_iter()
        .map(|(name, entry)| {
            let (required, required_when) = requirement("variables", name);
            ApplicationContractVariable {
                name: name.clone(),
                description: text_of(entry, "description"),
                required,
                required_when,
                env: text_of(entry, "env"),
                default: entry.get("default").cloned(),
                arg: arg_of(&bindings, ArgBindingBlock::Variables, name),
                schema: entry
                    .iter()
                    .filter(|(key, _)| !BINDING_KEYS.contains(&key.as_str()))
                    .map(|(key, value)| (key.clone(), value.clone()))
                    .collect(),
            }
        })
        .collect();
    let secrets = entries_of(doc, "secrets")
        .into_iter()
        .map(|(name, entry)| {
            let (required, required_when) = requirement("secrets", name);
            ApplicationContractSecret {
                name: name.clone(),
                description: text_of(entry, "description"),
                required,
                required_when,
                env: text_of(entry, "env"),
                schema: ["type", "x-telo-type"]
                    .into_iter()
                    .filter_map(|key| entry.get(key).map(|value| (key.to_string(), value.clone())))
                    .collect(),
            }
        })
        .collect();
    let ports = read_application_ports(module_doc)
        .into_iter()
        .map(|port| {
            let (required, required_when) = requirement("ports", &port.name);
            ApplicationContractPort {
                name: port.name,
                description: port.description,
                required,
                required_when,
                env: port.env,
                default: port.default,
                arg: port.arg,
                protocol: port.protocol,
                transport: port.transport,
                exposure: port.exposure,
            }
        })
        .collect();
    Some(ApplicationContract { variables, secrets, ports, dimensions: requirements.dimensions.clone() })
}
