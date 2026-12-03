//! Where blobs are kept, as a variable says it. No Node twin.

use std::path::PathBuf;

use url::Url;

use super::sigv4::AwsCredentials;
use crate::error::ConfigError;

#[derive(Clone)]
pub enum BlobLocation {
    Directory(PathBuf),
    S3(S3Location),
}

#[derive(Clone)]
pub struct S3Location {
    pub bucket: String,
    /// Without a slash at either end; empty for the bucket itself.
    pub prefix: String,
    /// Without a slash at its end; `None` for AWS itself.
    pub endpoint: Option<String>,
    pub region: String,
    pub credentials: AwsCredentials,
}

const FORMS: &str =
    "a file:///… URL of an absolute directory, or s3://bucket[/prefix][?endpoint=<url>&region=<region>]";

pub fn read_blob_location(
    variable: &str,
    text: &str,
    env: &impl Fn(&str) -> Option<String>,
) -> Result<BlobLocation, ConfigError> {
    let refused = || ConfigError(format!("{variable} must be {FORMS}"));
    let url = Url::parse(text).map_err(|_| refused())?;
    if url.fragment().is_some() || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return Err(refused());
    }
    match url.scheme() {
        "file" if url.query().is_none() => url.to_file_path().map(BlobLocation::Directory).map_err(|()| refused()),
        "s3" => s3(variable, &url, env).map(BlobLocation::S3),
        _ => Err(refused()),
    }
}

fn s3(variable: &str, url: &Url, env: &impl Fn(&str) -> Option<String>) -> Result<S3Location, ConfigError> {
    let refused = || ConfigError(format!("{variable} must be {FORMS}"));
    let read = |name: &str| env(name).map(|value| value.trim().to_owned()).filter(|value| !value.is_empty());
    let first = |names: &[&str]| names.iter().find_map(|name| read(name));
    let (mut endpoint, mut region) = (None, None);
    for (name, value) in url.query_pairs() {
        match &*name {
            "endpoint" => endpoint = Some(value.into_owned()),
            "region" => region = Some(value.into_owned()),
            other => {
                return Err(ConfigError(format!("{variable} has the unknown parameter {other}; it must be {FORMS}")))
            }
        }
    }
    let (Some(access_key_id), Some(secret_access_key)) = (read("AWS_ACCESS_KEY_ID"), read("AWS_SECRET_ACCESS_KEY"))
    else {
        return Err(ConfigError(format!(
            "{variable} names an S3 bucket: set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY"
        )));
    };
    let endpoint = endpoint.or_else(|| first(&["AWS_ENDPOINT_URL_S3", "AWS_ENDPOINT_URL"]));
    let region = region.or_else(|| first(&["AWS_REGION", "AWS_DEFAULT_REGION"]));
    let bucket = url.host_str().filter(|host| !host.is_empty()).ok_or_else(refused)?.to_owned();
    let prefix = telorun_deploy_protocol::decode_segment(url.path()).ok_or_else(refused)?;
    Ok(S3Location {
        bucket,
        prefix: prefix.trim_matches('/').to_owned(),
        endpoint: endpoint.map(|text| s3_endpoint(variable, &text)).transpose()?,
        region: region.unwrap_or_else(|| "us-east-1".to_owned()),
        credentials: AwsCredentials { access_key_id, secret_access_key, session_token: read("AWS_SESSION_TOKEN") },
    })
}

fn s3_endpoint(variable: &str, text: &str) -> Result<String, ConfigError> {
    let url = Url::parse(text).ok().filter(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
    });
    let url = url.ok_or_else(|| ConfigError(format!("the S3 endpoint of {variable} must be an http or https URL")))?;
    Ok(url.as_str().trim_end_matches('/').to_owned())
}
