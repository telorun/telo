//! What a registry's `WWW-Authenticate` header asks for. Twins
//! `../../nodejs/src/registry-challenge.ts`.

use std::collections::HashMap;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RegistryChallenge {
    Bearer(HashMap<String, String>),
    Basic,
}

/// Read a `WWW-Authenticate` header, preferring a bearer challenge where a registry
/// offers both.
pub(crate) fn parse_registry_challenge(header: &str) -> RegistryChallenge {
    let bearer = scheme_position(header, "bearer");
    if bearer.is_none() && scheme_position(header, "basic").is_some() {
        return RegistryChallenge::Basic;
    }
    RegistryChallenge::Bearer(params(&header[bearer.unwrap_or(0)..]))
}

/// Where a challenge of `scheme` starts: at the header's start or after a comma, followed
/// by a space or the header's end.
fn scheme_position(header: &str, scheme: &str) -> Option<usize> {
    let mut start = 0;
    loop {
        let at = start + (header[start..].len() - header[start..].trim_start().len());
        let named = header.get(at..at + scheme.len()).is_some_and(|text| text.eq_ignore_ascii_case(scheme));
        if named && header[at + scheme.len()..].chars().next().is_none_or(char::is_whitespace) {
            return Some(at);
        }
        start += header[start..].find(',')? + 1;
    }
}

/// Each `<letters>="<value>"`, its key lowercased.
fn params(header: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut rest = header;
    // The key is the run of letters before `="`, which also steps over the scheme.
    while let Some(eq) = rest.find("=\"") {
        let key = rest[..eq]
            .rsplit(|c: char| !c.is_ascii_alphabetic())
            .next()
            .unwrap_or("");
        let value_start = eq + 2;
        let Some(len) = rest[value_start..].find('"') else {
            break;
        };
        if !key.is_empty() {
            out.insert(key.to_ascii_lowercase(), rest[value_start..value_start + len].to_string());
        }
        rest = &rest[value_start + len + 1..];
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_a_bearer_challenge_and_reads_its_parameters() {
        assert_eq!(parse_registry_challenge("Basic realm=\"the registry\""), RegistryChallenge::Basic);
        let expected = HashMap::from([("realm".to_string(), "https://r/token".to_string())]);
        for header in ["Bearer realm=\"https://r/token\"", "Basic realm=\"x\", bearer realm=\"https://r/token\""] {
            assert_eq!(parse_registry_challenge(header), RegistryChallenge::Bearer(expected.clone()), "{header}");
        }
    }
}
