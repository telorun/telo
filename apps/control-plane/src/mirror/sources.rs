//! `/sources?url=`: the files modules are built from, public and over TLS alone. No Node twin.

use std::sync::Arc;

use telorun_deploy_protocol::ProblemCode;
use telorun_http_transport::http::header::{
    HeaderMap, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_TYPE, ETAG, IF_NONE_MATCH, LOCATION,
};
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, Deadlines, IncomingBody, Request, Response};
use url::Url;

use super::cache::{body, held, relayed, Described, EntryRow, Upstream};
use super::registry::{reader, Reader};
use super::{Mirror, MirrorFailure, CONNECT};
use crate::bounds::{MIRROR_ENTRY_NAME_BYTES, MIRROR_IDLE, SOURCE_BYTES, SOURCE_FETCH, SOURCE_REDIRECTS};
use crate::error::Failure;
use crate::host::Host;
use crate::protocol::message::{header, held as held_until_sent, Incoming, Outgoing};
use crate::protocol::refusal::Refusal;

pub const SOURCES_PATH: &str = "/sources";

/// Answers a file by its URL, to an agent.
pub async fn serve(host: &Arc<Host>, incoming: Incoming) -> Result<Outgoing, Failure> {
    let not_found = || Failure::from(Refusal::new(ProblemCode::NotFound));
    let (request, query) = (incoming.head.clone(), incoming.query());
    drop(incoming);
    if reader(host, header(&request.headers, "authorization")).await? != Reader::Agent {
        return Err(not_found());
    }
    let head = request.method == Method::HEAD;
    if !head && request.method != Method::GET {
        return Err(not_found());
    }
    let url = query.iter().find(|(name, _)| name == "url").map(|(_, value)| value.as_str());
    let refused = || Refusal::malformed("/query/url", "is not the https URL of a file");
    let url = url.and_then(|url| public(&host.mirror, url)).ok_or_else(refused)?;
    let name = format!("source:{url}");
    if name.len() > MIRROR_ENTRY_NAME_BYTES {
        return Err(refused().into());
    }
    let found = held(host, &name).await?;
    let mirror = &host.mirror;
    let host_name = url.host_str().unwrap_or_default().to_owned();
    if found.is_some() && mirror.was_unreachable(&host_name) {
        if let Some(answer) = answer_held(host, found.as_ref(), head).await? {
            return Ok(answer);
        }
    }
    let turn = mirror.turn().await?;
    let etag = found.as_ref().and_then(|entry| entry.etag.clone());
    let response = match fetched(mirror, url, etag.as_deref()).await {
        Ok(response) => response,
        Err(why) => {
            mirror.note(&host_name, false);
            drop(turn);
            let held = answer_held(host, found.as_ref(), head).await?;
            return held.ok_or_else(|| MirrorFailure::Unreachable(why).into());
        }
    };
    mirror.note(&host_name, true);
    let status = response.status().as_u16();
    if status != 200 {
        drop(turn);
        if status == 304 || !matches!(status, 404 | 410) {
            if let Some(answer) = answer_held(host, found.as_ref(), head).await? {
                return Ok(answer);
            }
        }
        let why = format!("the source answered {status}");
        return Err(match status {
            404 | 410 => MirrorFailure::Missing(why).into(),
            _ => MirrorFailure::Unreachable(why).into(),
        });
    }
    if response.headers().contains_key(CONTENT_ENCODING) {
        return Err(
            MirrorFailure::Unreachable("the source answered an encoded body nobody asked for".to_owned()).into()
        );
    }
    let media_type = header(response.headers(), CONTENT_TYPE.as_str()).map(str::to_owned);
    let etag = strong_etag(response.headers());
    let size = response.body().size();
    if size.is_some_and(|size| size > SOURCE_BYTES) {
        return Err(MirrorFailure::Unreachable(format!("the source is larger than {SOURCE_BYTES} bytes")).into());
    }
    let mut answer = Outgoing::empty(200).header(CONTENT_TYPE, media_type.clone().unwrap_or_else(octets));
    if let Some(size) = size {
        answer = answer.header(CONTENT_LENGTH, size.to_string());
    }
    if head {
        return Ok(answer);
    }
    let described = Described { name, digest: None, media_type, etag, release: false };
    let upstream = Upstream::Body(response.into_body());
    let body = relayed(Arc::clone(host), upstream, described, size, SOURCE_BYTES, turn).await?;
    Ok(answer.body(body))
}

fn octets() -> String {
    "application/octet-stream".to_owned()
}

async fn answer_held(host: &Host, entry: Option<&EntryRow>, head: bool) -> Result<Option<Outgoing>, Failure> {
    let Some(entry) = entry else { return Ok(None) };
    let answer = Outgoing::empty(200)
        .header(CONTENT_TYPE, entry.media_type.clone().unwrap_or_else(octets))
        .header(CONTENT_LENGTH, entry.bytes.to_string());
    if head {
        return Ok(Some(answer));
    }
    let download = Arc::clone(&host.limits.downloads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    Ok(body(host, entry, None).await?.map(|body| answer.body(held_until_sent(body, download))))
}

/// A URL that may be fetched: `https`, to a host, with no credential.
fn public(mirror: &Mirror, text: &str) -> Option<Url> {
    let mut url = Url::parse(text).ok()?;
    let secure = url.scheme() == "https" || (mirror.plain_sources && url.scheme() == "http");
    let plain = url.username().is_empty() && url.password().is_none();
    url.set_fragment(None);
    (secure && plain && url.host_str().is_some()).then_some(url)
}

/// Asks for a file, following its redirects, each held to the same rules.
async fn fetched(mirror: &Mirror, mut url: Url, etag: Option<&str>) -> Result<Response<IncomingBody>, String> {
    for _ in 0..=SOURCE_REDIRECTS {
        let mut request = Request::get(url.as_str()).header("user-agent", "telo-control-plane");
        if let Some(etag) = etag {
            request = request.header(IF_NONE_MATCH, etag);
        }
        let request = request.body(Body::empty()).map_err(|error| error.to_string())?;
        let deadlines = Deadlines { connect: CONNECT, idle: MIRROR_IDLE, overall: Some(SOURCE_FETCH) };
        let response = mirror.sources.send(request, deadlines).await.map_err(|error| error.message)?;
        if !matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            return Ok(response);
        }
        let location = header(response.headers(), LOCATION.as_str()).unwrap_or_default();
        let next = url.join(location).ok().and_then(|next| public(mirror, next.as_str()));
        url = next.ok_or("the source redirects to what may not be fetched")?;
    }
    Err("the source redirects too often".to_owned())
}

fn strong_etag(headers: &HeaderMap) -> Option<String> {
    header(headers, ETAG.as_str()).filter(|etag| etag.len() <= 256).map(str::to_owned)
}
