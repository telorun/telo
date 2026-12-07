//! The co-resident session agent (`TELO_CONTROL_PLANE_SESSION_AGENT_FILE`): one Telo application offered beside
//! every session's apps, run from a module reference on every driver. A closed file; each secret it names is read
//! from `TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_<NAME>`, so none sits in the file. No Node twin.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;
use telo_sessions::directory::apps::is_app_name;
use telo_sessions::directory::requests::is_env_name;
use yaml_rust2::{Yaml, YamlLoader};

use crate::bounds::SESSION_AGENT_FILE_BYTES;
use crate::error::ConfigError;

pub const FILE_VARIABLE: &str = "TELO_CONTROL_PLANE_SESSION_AGENT_FILE";
pub const SECRET_PREFIX: &str = "TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_";

/// The agent every session is offered.
#[derive(Clone, PartialEq, Eq)]
pub struct SessionAgentConfig {
    /// What a session names it by: `features.agents`.
    pub name: String,
    pub title: String,
    pub description: String,
    /// The number the router leads its host to, and what `portEnv` is given: the agent listens where it is told.
    pub port: u16,
    /// The variable the substrate supplies `port` through.
    pub port_env: String,
    /// The variable its token is supplied through.
    pub token_env: String,
    /// What `telo run` is given.
    pub source: String,
    pub env: BTreeMap<String, String>,
    /// By name, each read from its variable.
    pub secrets: BTreeMap<String, String>,
}

impl std::fmt::Debug for SessionAgentConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let secrets: Vec<&String> = self.secrets.keys().collect();
        f.debug_struct("SessionAgentConfig")
            .field("name", &self.name)
            .field("port", &self.port)
            .field("source", &self.source)
            .field("secrets", &secrets)
            .finish_non_exhaustive()
    }
}

const KEYS: [&str; 9] = [
    "name",
    "title",
    "description",
    "port",
    "portEnv",
    "tokenEnv",
    "source",
    "env",
    "secrets",
];

/// Reads the file `TELO_CONTROL_PLANE_SESSION_AGENT_FILE` names, its secrets from `env`.
pub fn read_file(
    path: &Path,
    env: &impl Fn(&str) -> Option<String>,
) -> Result<SessionAgentConfig, ConfigError> {
    let refused = |why: String| ConfigError(format!("{FILE_VARIABLE} ({}): {why}", path.display()));
    let bytes = std::fs::read(path).map_err(|error| refused(format!("cannot be read: {error}")))?;
    if bytes.len() > SESSION_AGENT_FILE_BYTES {
        return Err(refused(format!(
            "is larger than {SESSION_AGENT_FILE_BYTES} bytes"
        )));
    }
    let text = String::from_utf8(bytes).map_err(|_| refused("is not UTF-8".to_owned()))?;
    read(&text, env).map_err(refused)
}

fn read(text: &str, env: &impl Fn(&str) -> Option<String>) -> Result<SessionAgentConfig, String> {
    let documents =
        YamlLoader::load_from_str(text).map_err(|error| format!("is not YAML: {error}"))?;
    let [document] = documents.as_slice() else {
        return Err("holds no document, or several".to_owned());
    };
    let Yaml::Hash(members) = document else {
        return Err("is not a mapping".to_owned());
    };
    let mut read: BTreeMap<String, &Yaml> = BTreeMap::new();
    for (name, value) in members {
        let name = name.as_str().ok_or("has a key that is not a string")?;
        if !KEYS.contains(&name) {
            return Err(format!(
                "has the key `{name}`, which is none of {}",
                KEYS.join(", ")
            ));
        }
        read.insert(name.to_owned(), value);
    }
    let text = |name: &str| -> Result<String, String> {
        match read.get(name) {
            Some(Yaml::String(text)) if !text.trim().is_empty() => Ok(text.clone()),
            Some(_) => Err(format!("`{name}` must be a non-empty string")),
            None => Err(format!("`{name}` is required")),
        }
    };
    let name = text("name")?;
    if !is_app_name(&name) {
        return Err("`name` must be a DNS label: a-z, 0-9 and -".to_owned());
    }
    let port = match read.get("port") {
        Some(Yaml::Integer(port)) => u16::try_from(*port).ok().filter(|port| *port > 0),
        _ => None,
    };
    let port = port.ok_or("`port` must be an integer from 1 to 65535")?;
    let token_env = text("tokenEnv")?;
    if !is_env_name(&token_env) {
        return Err("`tokenEnv` must be a variable's name".to_owned());
    }
    let port_env = text("portEnv")?;
    if !is_env_name(&port_env) {
        return Err("`portEnv` must be a variable's name".to_owned());
    }
    if port_env == token_env {
        return Err("`portEnv` names the variable `tokenEnv` names too".to_owned());
    }
    let mut environment = BTreeMap::new();
    match read.get("env") {
        None => {}
        Some(Yaml::Hash(members)) => {
            for (key, value) in members {
                let (Some(key), Some(value)) = (key.as_str(), scalar(value)) else {
                    return Err("`env` maps variable names to strings".to_owned());
                };
                if !is_env_name(key) || key == token_env || key == port_env {
                    return Err(format!(
                        "`env` names {key}, which is not a variable's name or is the token's or the port's"
                    ));
                }
                environment.insert(key.to_owned(), value);
            }
        }
        Some(_) => return Err("`env` must be a mapping".to_owned()),
    }
    let mut secrets = BTreeMap::new();
    match read.get("secrets") {
        None => {}
        Some(Yaml::Array(names)) => {
            for name in names {
                let Some(name) = name.as_str().filter(|name| is_env_name(name)) else {
                    return Err("`secrets` lists variable names".to_owned());
                };
                if environment.contains_key(name) || name == token_env || name == port_env {
                    return Err(format!(
                        "`secrets` names {name}, which `env`, `tokenEnv` or `portEnv` names too"
                    ));
                }
                let variable = format!("{SECRET_PREFIX}{name}");
                let value = env(&variable).filter(|value| !value.is_empty());
                let value = value
                    .ok_or_else(|| format!("`secrets` names {name}, and {variable} is not set"))?;
                secrets.insert(name.to_owned(), value);
            }
        }
        Some(_) => return Err("`secrets` must be a list".to_owned()),
    }
    Ok(SessionAgentConfig {
        name,
        title: text("title")?,
        description: text("description")?,
        port,
        port_env,
        token_env,
        source: text("source")?,
        env: environment,
        secrets,
    })
}

fn scalar(value: &Yaml) -> Option<String> {
    match value {
        Yaml::String(text) => Some(text.clone()),
        Yaml::Integer(number) => Some(number.to_string()),
        Yaml::Boolean(flag) => Some(flag.to_string()),
        Yaml::Real(text) => Some(text.clone()),
        _ => None,
    }
}

impl SessionAgentConfig {
    /// Its clear environment as the desired item carries it.
    pub fn env_json(&self) -> serde_json::Map<String, Value> {
        self.env
            .iter()
            .map(|(name, value)| (name.clone(), Value::String(value.clone())))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = "name: assistant\ntitle: Telo assistant\ndescription: Edits this workspace's manifests from a chat.\nport: 8790\nportEnv: PORT\ntokenEnv: ASSISTANT_TOKEN\nsource: oci://ghcr.io/telorun/authoring-agent:0.12.0\nenv: { MODEL: claude-sonnet-5-5 }\nsecrets: [ANTHROPIC_API_KEY]\n";

    fn env(name: &str) -> Option<String> {
        (name == "TELO_CONTROL_PLANE_SESSION_AGENT_SECRET_ANTHROPIC_API_KEY")
            .then(|| "sk-ant-test".to_owned())
    }

    #[test]
    fn the_file_is_closed_and_each_secret_comes_from_its_variable() {
        let agent = read(FILE, &env).unwrap();
        assert_eq!(
            (
                agent.name.as_str(),
                agent.port,
                agent.secrets["ANTHROPIC_API_KEY"].as_str()
            ),
            ("assistant", 8790, "sk-ant-test")
        );
        assert!(!format!("{agent:?}").contains("sk-ant-test"));
        for (text, why) in [
            (FILE.replace("port: 8790", "port: 0"), "`port`"),
            (format!("{FILE}moduleRef: x\n"), "`moduleRef`"),
            (
                FILE.replace("ANTHROPIC_API_KEY", "OTHER_KEY"),
                "OTHER_KEY is not set",
            ),
            (FILE.replace("name: assistant", "name: Assistant"), "`name`"),
            (FILE.replace("portEnv: PORT\n", ""), "`portEnv` is required"),
            (FILE.replace("portEnv: PORT", "portEnv: 8-x"), "`portEnv`"),
            (FILE.replace("portEnv: PORT", "portEnv: ASSISTANT_TOKEN"), "`portEnv`"),
            (FILE.replace("MODEL:", "PORT: 1, MODEL:"), "`env` names PORT"),
            (FILE.replace("[ANTHROPIC_API_KEY]", "[PORT]"), "`portEnv`"),
        ] {
            let refused = read(&text, &env).unwrap_err();
            assert!(refused.contains(why), "{refused}");
        }
    }
}
