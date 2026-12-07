//! What a request to the relay names by its `Host` and path: a share's tunnel at `<id>.<base domain>` and
//! `/v1/shares/<id>/tunnel`, or a visitor of one of its hosts, `<port>-<id>.<base domain>` or
//! `<label>--<port>-<id>.<base domain>`. Which hosts a share has is its tunnel's to say. No Node twin.

use telorun_http_transport::http::HeaderMap;

use crate::model::shares::SHARE_ID_LENGTH;

/// The request's `Host`, lowercased and without a port.
pub fn request_host(headers: &HeaderMap) -> Option<String> {
    let host = headers.get("host")?.to_str().ok()?.trim().to_ascii_lowercase();
    let bare = match host.rsplit_once(':') {
        Some((name, port)) if !name.ends_with(':') && port.bytes().all(|byte| byte.is_ascii_digit()) => name,
        _ => host.as_str(),
    };
    (!bare.is_empty()).then(|| bare.to_owned())
}

fn is_share_id(text: &str) -> bool {
    text.len() == SHARE_ID_LENGTH && text.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

fn first_label(host: &str) -> &str {
    host.split_once('.').map_or(host, |(label, _)| label)
}

/// The share whose tunnel's host this is: a first label that is a share id.
pub fn tunnel_host_share(host: &str) -> Option<&str> {
    let label = first_label(host);
    (host.contains('.') && is_share_id(label)).then_some(label)
}

/// The share whose tunnel endpoint the path names.
pub fn tunnel_path_share(path: &str) -> Option<&str> {
    let id = path.strip_prefix("/v1/shares/")?.strip_suffix("/tunnel")?;
    is_share_id(id).then_some(id)
}

/// The share a visitor's host is of: a first label ending in `-<id>`.
pub fn visitor_host_share(host: &str) -> Option<&str> {
    let label = first_label(host);
    let (_, id) = label.rsplit_once('-')?;
    (host.contains('.') && is_share_id(id)).then_some(id)
}
