//! Blobs as objects of a bucket: one `PutObject` each, of a known length. No Node twin.

use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;

use bytes::Bytes;
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, BodySender, Deadlines, HttpClient, IncomingBody, Request, Response};
use tokio::task::JoinHandle;

use super::directory::{read_file, sweep, Partial};
use super::location::S3Location;
use super::sigv4::{sign, Unsigned};
use super::{BlobError, ByteRange};
use crate::bounds::{S3_ANSWER_BYTES, S3_ATTEMPTS, S3_IDLE};
use crate::instants::now;
use crate::random::random;

#[derive(Clone)]
struct Bucket {
    http: HttpClient,
    location: std::sync::Arc<S3Location>,
}

pub struct S3Blobs {
    bucket: Bucket,
    spool: PathBuf,
}

const DEADLINES: Deadlines = Deadlines { connect: Duration::from_secs(30), idle: S3_IDLE, overall: None };

impl S3Blobs {
    pub(super) fn new(location: S3Location, http: HttpClient, spool: PathBuf) -> Self {
        Self { bucket: Bucket { http, location: location.into() }, spool }
    }

    pub(super) async fn begin(&self, key: &str, size: Option<u64>) -> Result<S3Writer, BlobError> {
        let target = match size {
            Some(size) => {
                let (sender, body) = Body::channel(Some(size));
                let (bucket, of) = (self.bucket.clone(), key.to_owned());
                let sent = tokio::spawn(async move { bucket.put(&of, body, size).await });
                Target::Streamed { sender: Some(sender), sent, size }
            }
            None => Target::Spooled(Partial::create(&self.spool).await?),
        };
        Ok(S3Writer { bucket: self.bucket.clone(), key: key.to_owned(), target, written: 0 })
    }

    pub(super) async fn get(&self, key: &str, range: Option<ByteRange>) -> Result<Option<Body>, BlobError> {
        let header = range.map(|range| ("range", format!("bytes={}-{}", range.start, range.end)));
        let response = retried(|| self.bucket.ask(Method::GET, key, header.clone(), Body::empty())).await?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if range.is_some() && response.status() != StatusCode::PARTIAL_CONTENT {
            return Err(BlobError::Other(format!("the object store answered a range with {}", response.status())));
        }
        Ok(Some(Body::streamed(response.into_body())))
    }

    pub(super) async fn delete(&self, key: &str) -> Result<(), BlobError> {
        self.bucket.delete(key).await
    }

    pub(super) async fn sweep(&self, age: Duration) -> Result<(), BlobError> {
        sweep(&self.spool, age).await
    }
}

enum Target {
    /// To the object store as it is written.
    Streamed { sender: Option<BodySender>, sent: JoinHandle<Result<(), BlobError>>, size: u64 },
    /// To a file, whose length is known once it is whole.
    Spooled(Partial),
}

pub struct S3Writer {
    bucket: Bucket,
    key: String,
    target: Target,
    written: u64,
}

impl S3Writer {
    pub(super) async fn write(&mut self, bytes: Bytes) -> Result<(), BlobError> {
        self.written += bytes.len() as u64;
        match &mut self.target {
            Target::Spooled(partial) => partial.write(&bytes).await,
            Target::Streamed { sender, sent, .. } => {
                let taken = match sender.as_mut() {
                    Some(sender) => sender.send(bytes).await,
                    None => false,
                };
                if taken {
                    return Ok(());
                }
                // The object store answered before it took everything.
                *sender = None;
                Err(match sent.await {
                    Ok(Err(error)) => error,
                    _ => BlobError::Other("the object store stopped reading an upload".to_owned()),
                })
            }
        }
    }

    pub(super) async fn finish(self) -> Result<u64, BlobError> {
        let Self { bucket, key, target, written } = self;
        match target {
            Target::Spooled(mut partial) => {
                let mut attempt = 1;
                loop {
                    let body = read_file(partial.reopened().await?, 0, written).await?;
                    match bucket.put(&key, body, written).await {
                        Err(BlobError::Unavailable(_)) if attempt < S3_ATTEMPTS => pause(attempt).await,
                        ended => {
                            ended?;
                            return Ok(written);
                        }
                    }
                    attempt += 1;
                }
            }
            Target::Streamed { sender, sent, size } => {
                if written != size {
                    // Dropping the sender gives the upload up, so nothing of it is stored.
                    drop(sender);
                    let _ = sent.await;
                    return Err(BlobError::Other("an upload is not of its declared length".to_owned()));
                }
                if let Some(sender) = sender {
                    sender.finish().await;
                }
                match sent.await {
                    Ok(stored) => stored?,
                    Err(_) => return Err(BlobError::Other("an upload to the object store was cut off".to_owned())),
                }
                Ok(written)
            }
        }
    }
}

impl Bucket {
    async fn put(&self, key: &str, body: Body, size: u64) -> Result<(), BlobError> {
        let response = self.ask(Method::PUT, key, Some(("content-length", size.to_string())), body).await?;
        match response.status() {
            StatusCode::NOT_FOUND => Err(BlobError::Other("the bucket is not there".to_owned())),
            _ => Ok(()),
        }
    }

    async fn delete(&self, key: &str) -> Result<(), BlobError> {
        retried(|| self.ask(Method::DELETE, key, None, Body::empty())).await.map(|_| ())
    }

    /// Asks once. What is not there is an answer; every other failure is told apart by what can be done.
    async fn ask(
        &self,
        method: Method,
        key: &str,
        header: Option<(&'static str, String)>,
        body: Body,
    ) -> Result<Response<IncomingBody>, BlobError> {
        let (scheme, host, path) = self.address(key);
        let unsigned =
            Unsigned { method: method.as_str(), path: &path, host: &host, region: &self.location.region, at: now() };
        let mut request = Request::builder().method(method.clone()).uri(format!("{scheme}://{host}{path}"));
        for (name, value) in sign(&unsigned, &self.location.credentials).into_iter().filter(|(name, _)| *name != "host")
        {
            request = request.header(name, value);
        }
        // A body's own size says its length; the header is only for an empty one.
        if let Some((name, value)) = header.filter(|(name, value)| *name != "content-length" || value == "0") {
            request = request.header(name, value);
        }
        let request = request.body(body).map_err(|_| BlobError::Other("a request cannot be written".to_owned()))?;
        let response = self.http.send(request, DEADLINES).await.map_err(|error| {
            BlobError::Unavailable(format!("the object store could not be reached: {}", error.message))
        })?;
        let status = response.status();
        if status.is_success() || status == StatusCode::NOT_FOUND {
            return Ok(response);
        }
        let text = response.into_body().read_to_end(S3_ANSWER_BYTES).await.unwrap_or_default();
        let text = String::from_utf8_lossy(&text);
        let code = element(&text, "Code").unwrap_or_default();
        const FULL: [&str; 3] = ["XMinioStorageFull", "QuotaExceeded", "InsufficientCapacity"];
        if status == StatusCode::INSUFFICIENT_STORAGE || FULL.iter().any(|known| code.starts_with(known)) {
            return Err(BlobError::Full);
        }
        let message = format!("the object store answered {} {code}", status.as_u16());
        Err(if status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error() {
            BlobError::Unavailable(message)
        } else {
            BlobError::Other(message)
        })
    }

    /// The scheme, the host and the encoded path of an object.
    fn address(&self, key: &str) -> (&str, String, String) {
        let S3Location { bucket, prefix, endpoint, region, .. } = &*self.location;
        let object = if prefix.is_empty() { key.to_owned() } else { format!("{prefix}/{key}") };
        let object = object.split('/').map(encoded).collect::<Vec<_>>().join("/");
        // A bucket with a dot is no name a wildcard certificate covers, and other stores rarely route by host.
        match endpoint.as_deref().and_then(|endpoint| endpoint.split_once("://")) {
            Some((scheme, rest)) => {
                let (host, base) =
                    rest.split_once('/').map_or((rest, String::new()), |(host, base)| (host, format!("/{base}")));
                (scheme, host.to_owned(), format!("{base}/{}/{object}", encoded(bucket)))
            }
            None if bucket.contains('.') => {
                ("https", format!("s3.{region}.amazonaws.com"), format!("/{}/{object}", encoded(bucket)))
            }
            None => ("https", format!("{bucket}.s3.{region}.amazonaws.com"), format!("/{object}")),
        }
    }
}

/// RFC 3986's unreserved letters as they are, everything else encoded: what is signed is what is sent.
fn encoded(segment: &str) -> String {
    let mut text = String::with_capacity(segment.len());
    for byte in segment.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            text.push(char::from(byte));
        } else {
            text.push_str(&format!("%{byte:02X}"));
        }
    }
    text
}

async fn retried<T, F: Future<Output = Result<T, BlobError>>>(work: impl Fn() -> F) -> Result<T, BlobError> {
    let mut attempt = 1;
    loop {
        match work().await {
            Err(BlobError::Unavailable(_)) if attempt < S3_ATTEMPTS => pause(attempt).await,
            ended => return ended,
        }
        attempt += 1;
    }
}

async fn pause(attempt: u32) {
    let jitter = random::<8>().map_or(0, u64::from_be_bytes) % 200;
    tokio::time::sleep(Duration::from_millis(200 * (1 << attempt.min(5)) + jitter)).await;
}

fn element(xml: &str, name: &str) -> Option<String> {
    let after = xml.split_once(&format!("<{name}>"))?.1;
    Some(after.split_once('<')?.0.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blobs::sigv4::AwsCredentials;

    fn bucket(name: &str, prefix: &str, endpoint: Option<&str>) -> Bucket {
        let credentials =
            AwsCredentials { access_key_id: "a".into(), secret_access_key: "b".into(), session_token: None };
        let location = S3Location {
            bucket: name.into(),
            prefix: prefix.into(),
            endpoint: endpoint.map(Into::into),
            region: "eu-west-1".into(),
            credentials,
        };
        Bucket { http: HttpClient::tcp(None, telorun_http_transport::EgressPolicy::open()), location: location.into() }
    }

    #[test]
    fn an_object_s_address() {
        assert_eq!(
            bucket("acme", "", None).address("archives/a"),
            ("https", "acme.s3.eu-west-1.amazonaws.com".into(), "/archives/a".into())
        );
        assert_eq!(
            bucket("acme.io", "a b", None).address("x"),
            ("https", "s3.eu-west-1.amazonaws.com".into(), "/acme.io/a%20b/x".into())
        );
        assert_eq!(
            bucket("acme", "p", Some("http://minio:9000/base")).address("x"),
            ("http", "minio:9000".into(), "/base/acme/p/x".into())
        );
    }
}
