//! The closure store of a cluster: closure archives, as the control plane stores them, kept by digest on the claim
//! `closure-store` of `<prefix>-closures`, outliving the chart. It serves two ports. On the read port, which
//! application namespaces reach, `GET /closures/<digest>` (with `Range`) answers an archive to whoever presents its
//! token, the HMAC of the digest under the store's key; there is no listing. On the write port, which only the
//! agent reaches, `PUT`, `DELETE` and a paged `GET /closures` are each authorised by the HMAC of `"<METHOD>
//! <path>"`, and a `PUT` commits only an archive whose own unpack verifies it as the digest in its path. The read
//! route, the token and the `closure` init container's arguments are frozen across agent generations
//! (`apps/agent/vectors/closure-store.json`). No Node twin.

use std::collections::BTreeSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

use aws_lc_rs::hmac;
use serde_json::{json, Value};
use telo_agent_protocol::bounds::CLOSURE_BYTES;
use telorun_application_archive::{ArchiveEvent, ArchiveReader, Sha2Sha256, UnpackOptions, CLOSURE_ARCHIVE_MEDIA_TYPE};
use telorun_http_transport::http::header::{
    ACCEPT_RANGES, AUTHORIZATION, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE,
};
use telorun_http_transport::http::{HeaderMap, Method, StatusCode};
use telorun_http_transport::{
    serve as serve_http, Body, Deadlines, EgressPolicy, HttpClient, IncomingBody, Listener, Peer, Request, Response,
    ServerOptions,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::sleep;

use super::objects::restricted_container;
use super::settings::Settings;
use crate::bounds::{
    CLOSURE_STORE_LIST_PAGE, CLOSURE_STORE_PART_STALE, CLUSTER_STEP_CPU_MILLICORES, CLUSTER_STEP_MEMORY_MIB,
    TRANSFER_TRIES, UPLOAD_IDLE,
};
use crate::control_plane::Backoff;
use crate::files::{blocking, remove_file};
use crate::machine::tree::{unpack, TreeError};

/// Where application namespaces read, and where the agent alone writes.
pub const READ_PORT: u16 = 8080;
pub const WRITE_PORT: u16 = 8081;
/// The name of the claim, the Deployment, the Service and (with `-key`) the Secret of the key.
pub const STORE: &str = "closure-store";
/// The variable the `closure` init container reads its token from, and the key of the Secret holding it.
pub const TOKEN_VARIABLE: &str = "TELO_CLOSURE_TOKEN";
pub const TOKEN_KEY: &str = "token";
/// Where the `closure` init container mounts the volume an instance reads at `/telo`, and the directory of it
/// that is the tree.
pub const FETCH_MOUNT: &str = "/work";
pub const FETCH_TREE: &str = "telo";
const CHUNK: usize = 64 * 1024;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 {
        return None;
    }
    (0..text.len()).step_by(2).map(|at| u8::from_str_radix(text.get(at..at + 2)?, 16).ok()).collect()
}

fn signed(key: &[u8], message: &[u8]) -> String {
    hex(hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), message).as_ref())
}

/// Whether `given` is the HMAC of `message` under `key`, compared in constant time.
fn holds(key: &[u8], message: &[u8], given: &str) -> bool {
    unhex(given).is_some_and(|tag| hmac::verify(&hmac::Key::new(hmac::HMAC_SHA256, key), message, &tag).is_ok())
}

/// What reads a closure: the HMAC of its digest under the store's key, in hex. Frozen.
pub fn read_token(key: &[u8], digest: &str) -> String {
    signed(key, digest.as_bytes())
}

/// What a write is authorised by: the HMAC of `"<METHOD> <path>"`, so the key never travels.
pub fn write_bearer(key: &[u8], method: &str, path: &str) -> String {
    signed(key, format!("{method} {path}").as_bytes())
}

/// The route of a closure, on either port. Frozen.
pub fn closure_path(digest: &str) -> String {
    format!("/closures/{digest}")
}

/// The hex of a `sha256:<64 hex>` digest.
pub fn hex_of(digest: &str) -> Option<&str> {
    digest
        .strip_prefix("sha256:")
        .filter(|hex| hex.len() == 64 && hex.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
}

/// Where the store is read in a cluster.
pub fn read_base(settings: &Settings) -> String {
    format!("http://{STORE}.{}.svc:{READ_PORT}", settings.closures_namespace())
}

pub fn write_base(settings: &Settings) -> String {
    format!("http://{STORE}.{}.svc:{WRITE_PORT}", settings.closures_namespace())
}

/// The init container that fills an instance's `/telo` with the closure it runs, from the image pinned in its
/// version's run record. Frozen: a newer agent writes it for an older image.
pub fn closure_init_container(image: &str, store: &str, digest: &str, token_secret: &str) -> Value {
    let mut container = restricted_container(
        "closure",
        image,
        CLUSTER_STEP_MEMORY_MIB,
        CLUSTER_STEP_CPU_MILLICORES,
        json!([
            "closure",
            "fetch",
            "--store",
            store,
            "--digest",
            digest,
            "--into",
            format!("{FETCH_MOUNT}/{FETCH_TREE}")
        ]),
    );
    container["env"] = json!([{
        "name": TOKEN_VARIABLE,
        "valueFrom": { "secretKeyRef": { "name": token_secret, "key": TOKEN_KEY } },
    }]);
    container["volumeMounts"] = json!([{ "name": "closure", "mountPath": FETCH_MOUNT }]);
    container
}

/// The Secret of an application's namespace holding the token of a closure it runs.
pub fn token_secret(namespace: &str, digest: &str, token: &str) -> (String, Value) {
    let name = format!("closure-{}", hex_of(digest).map_or(digest, |hex| &hex[..16]));
    let secret = json!({
        "apiVersion": "v1", "kind": "Secret", "type": "Opaque", "immutable": true,
        "metadata": { "name": name, "namespace": namespace },
        "stringData": { TOKEN_KEY: token },
    });
    (name, secret)
}

// ---------------------------------------------------------------------------------------------------------------
// The server.

struct Store {
    directory: PathBuf,
    key: Vec<u8>,
}

impl Store {
    fn archive(&self, hex: &str) -> PathBuf {
        self.directory.join("sha256").join(hex)
    }

    fn parts(&self) -> PathBuf {
        self.directory.join("parts")
    }
}

fn empty(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    response
}

fn said(status: StatusCode, message: &str) -> Response<Body> {
    let mut response = Response::new(Body::from(json!({ "message": message }).to_string()));
    *response.status_mut() = status;
    response.headers_mut().insert(CONTENT_TYPE, "application/json".parse().expect("a media type"));
    response
}

fn bearer(headers: &HeaderMap) -> &str {
    let value = headers.get(AUTHORIZATION).and_then(|value| value.to_str().ok()).unwrap_or_default();
    value.strip_prefix("Bearer ").unwrap_or_default()
}

/// `telo-agent closure-store serve`: the store over `directory`, its key read from `key_file`, for as long as it
/// runs.
pub async fn serve(directory: PathBuf, key_file: PathBuf, read: u16, write: u16) -> Result<(), String> {
    let key =
        tokio::fs::read(&key_file).await.map_err(|error| format!("{} cannot be read: {error}", key_file.display()))?;
    let key = String::from_utf8(key).ok().and_then(|text| unhex(text.trim()));
    let key = key.filter(|key| key.len() >= 32).ok_or("the store's key is not 32 bytes in hex")?;
    let bind = |port: u16| async move {
        TcpListener::bind(("::", port))
            .await
            .or(TcpListener::bind(("0.0.0.0", port)).await)
            .map_err(|error| format!("port {port} cannot be listened on: {error}"))
    };
    let (read, write) = (bind(read).await?, bind(write).await?);
    serving(directory, key, read, write).await.map_err(|error| error.to_string())
}

/// The same over listeners already bound: what a test serves.
pub async fn serving(directory: PathBuf, key: Vec<u8>, read: TcpListener, write: TcpListener) -> io::Result<()> {
    let store = Arc::new(Store { directory, key });
    for made in [store.directory.join("sha256"), store.parts()] {
        tokio::fs::create_dir_all(&made).await?;
    }
    remove_stale_parts(&store.parts()).await?;
    let reads = {
        let store = Arc::clone(&store);
        let options = ServerOptions { body_bytes: 0, ..ServerOptions::default() };
        let handler = move |request: Request<IncomingBody>, _: Peer| {
            let store = Arc::clone(&store);
            async move { answer_read(&store, request).await }
        };
        serve_http(Listener::Tcp(read), options, handler, std::future::pending())
    };
    let writes = {
        let options =
            ServerOptions { body_bytes: CLOSURE_BYTES, body_idle_timeout: UPLOAD_IDLE, ..ServerOptions::default() };
        let handler = move |request: Request<IncomingBody>, _: Peer| {
            let store = Arc::clone(&store);
            async move { answer_write(&store, request).await }
        };
        serve_http(Listener::Tcp(write), options, handler, std::future::pending())
    };
    tokio::join!(reads, writes);
    Ok(())
}

/// What a store that ended mid-upload left, once nobody can still be writing it.
async fn remove_stale_parts(parts: &Path) -> io::Result<()> {
    let mut entries = tokio::fs::read_dir(parts).await?;
    while let Some(entry) = entries.next_entry().await? {
        let modified = entry.metadata().await?.modified()?;
        let age = SystemTime::now().duration_since(modified).unwrap_or_default();
        if age > CLOSURE_STORE_PART_STALE {
            remove_file(&entry.path())?;
        }
    }
    Ok(())
}

/// `bytes=<from>-` or `bytes=<from>-<to>`, of an archive of `size` bytes: what is answered, or `None` for a
/// range outside it.
fn range_of(headers: &HeaderMap, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(asked) = headers.get(RANGE).and_then(|value| value.to_str().ok()) else { return Ok(None) };
    let (from, to) = asked.strip_prefix("bytes=").and_then(|range| range.split_once('-')).ok_or(())?;
    let from: u64 = from.parse().map_err(|_| ())?;
    let to: u64 = match to {
        "" => size.saturating_sub(1),
        to => to.parse::<u64>().map_err(|_| ())?.min(size.saturating_sub(1)),
    };
    if from >= size || to < from {
        return Err(());
    }
    Ok(Some((from, to)))
}

async fn answer_read(store: &Store, request: Request<IncomingBody>) -> Response<Body> {
    let (method, path) = (request.method().clone(), request.uri().path().to_owned());
    if path == "/healthz" && method == Method::GET {
        return empty(StatusCode::OK);
    }
    let Some(digest) = path.strip_prefix("/closures/") else { return empty(StatusCode::NOT_FOUND) };
    let Some(hex) = hex_of(digest) else { return empty(StatusCode::NOT_FOUND) };
    if !matches!(method, Method::GET | Method::HEAD) {
        return empty(StatusCode::METHOD_NOT_ALLOWED);
    }
    if !holds(&store.key, digest.as_bytes(), bearer(request.headers())) {
        return empty(StatusCode::FORBIDDEN);
    }
    let mut file = match tokio::fs::File::open(store.archive(hex)).await {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return empty(StatusCode::NOT_FOUND),
        Err(error) => return said(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    };
    let size = match file.metadata().await {
        Ok(metadata) => metadata.len(),
        Err(error) => return said(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    };
    let (status, from, length) = match range_of(request.headers(), size) {
        Ok(None) => (StatusCode::OK, 0, size),
        Ok(Some((from, to))) => (StatusCode::PARTIAL_CONTENT, from, to - from + 1),
        Err(()) => {
            let mut response = empty(StatusCode::RANGE_NOT_SATISFIABLE);
            let whole = format!("bytes */{size}").parse().expect("a header value");
            response.headers_mut().insert(CONTENT_RANGE, whole);
            return response;
        }
    };
    let mut response = empty(status);
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, CLOSURE_ARCHIVE_MEDIA_TYPE.parse().expect("a media type"));
    headers.insert(ACCEPT_RANGES, "bytes".parse().expect("a header value"));
    headers.insert(CONTENT_LENGTH, length.into());
    if status == StatusCode::PARTIAL_CONTENT {
        let range = format!("bytes {from}-{}/{size}", from + length - 1).parse().expect("a header value");
        headers.insert(CONTENT_RANGE, range);
    }
    if method == Method::HEAD {
        return response;
    }
    if let Err(error) = file.seek(io::SeekFrom::Start(from)).await {
        return said(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string());
    }
    let (mut sender, body) = Body::channel(Some(length));
    tokio::spawn(async move {
        let mut left = length;
        while left > 0 {
            let mut chunk = vec![0; CHUNK.min(usize::try_from(left).unwrap_or(CHUNK))];
            match file.read(&mut chunk).await {
                Ok(0) => return sender.fail(io::Error::other("the archive is shorter than it was")).await,
                Ok(read) => {
                    chunk.truncate(read);
                    left -= read as u64;
                    if !sender.send(chunk).await {
                        return;
                    }
                }
                Err(error) => return sender.fail(error).await,
            }
        }
        sender.finish().await;
    });
    *response.body_mut() = body;
    response
}

async fn answer_write(store: &Store, request: Request<IncomingBody>) -> Response<Body> {
    let (method, path) = (request.method().clone(), request.uri().path().to_owned());
    if !holds(&store.key, format!("{method} {path}").as_bytes(), bearer(request.headers())) {
        return empty(StatusCode::FORBIDDEN);
    }
    if path == "/closures" && method == Method::GET {
        let after = request.uri().query().and_then(|query| {
            url::form_urlencoded::parse(query.as_bytes())
                .find(|(name, _)| name == "after")
                .map(|(_, value)| value.into_owned())
        });
        return list(store, after.as_deref()).await;
    }
    let Some(hex) = path.strip_prefix("/closures/").and_then(hex_of).map(str::to_owned) else {
        return empty(StatusCode::NOT_FOUND);
    };
    match method {
        Method::PUT => put(store, &hex, request.into_body()).await,
        Method::DELETE => match tokio::fs::remove_file(store.archive(&hex)).await {
            Ok(()) => empty(StatusCode::NO_CONTENT),
            Err(error) if error.kind() == io::ErrorKind::NotFound => empty(StatusCode::NO_CONTENT),
            Err(error) => said(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
        },
        _ => empty(StatusCode::METHOD_NOT_ALLOWED),
    }
}

async fn list(store: &Store, after: Option<&str>) -> Response<Body> {
    let directory = store.directory.join("sha256");
    let listed = blocking(move || {
        let mut names: Vec<String> = Vec::new();
        for entry in std::fs::read_dir(&directory)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if hex_of(&format!("sha256:{name}")).is_some() {
                names.push(name);
            }
        }
        names.sort();
        Ok(names)
    });
    let names = match listed.await {
        Ok(names) => names,
        Err(error) => return said(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    };
    let after = after.and_then(hex_of).unwrap_or_default();
    let page: Vec<String> = names
        .iter()
        .filter(|name| name.as_str() > after)
        .take(CLOSURE_STORE_LIST_PAGE)
        .map(|name| format!("sha256:{name}"))
        .collect();
    let next = (page.len() == CLOSURE_STORE_LIST_PAGE).then(|| page.last().cloned()).flatten();
    let mut response = Response::new(Body::from(json!({ "digests": page, "next": next }).to_string()));
    response.headers_mut().insert(CONTENT_TYPE, "application/json".parse().expect("a media type"));
    response
}

/// Feeds `chunk` to an archive's reader, every event of it read.
pub fn feed(
    reader: &mut ArchiveReader<Sha2Sha256>,
    chunk: &[u8],
    mut event: impl FnMut(ArchiveEvent<'_>),
) -> Result<(), String> {
    let mut input = chunk;
    loop {
        match reader.next_event(&mut input) {
            Ok(ArchiveEvent::NeedInput) => return Ok(()),
            Ok(other) => event(other),
            Err(error) => return Err(error.message),
        }
    }
}

/// Takes an archive, and keeps it under its digest only once its own unpack verified it as that digest.
async fn put(store: &Store, hex: &str, mut body: IncomingBody) -> Response<Body> {
    let archive = store.archive(hex);
    if tokio::fs::metadata(&archive).await.is_ok() {
        return empty(StatusCode::OK);
    }
    let part = store.parts().join(match crate::random::random_hex::<16>() {
        Ok(name) => name,
        Err(refusal) => return said(StatusCode::INTERNAL_SERVER_ERROR, &refusal.to_string()),
    });
    let taken = take(&part, hex, &mut body).await;
    let answer = match taken {
        Ok(()) => match commit(&part, &archive).await {
            Ok(()) => return empty(StatusCode::CREATED),
            Err(error) => said(StatusCode::INSUFFICIENT_STORAGE, &error.to_string()),
        },
        Err(answer) => answer,
    };
    if let Err(error) = tokio::fs::remove_file(&part).await {
        if error.kind() != io::ErrorKind::NotFound {
            tracing::warn!(why = %error, "a refused upload's part is not removed");
        }
    }
    answer
}

async fn take(part: &Path, hex: &str, body: &mut IncomingBody) -> Result<(), Response<Body>> {
    let failed = |error: io::Error| said(StatusCode::INSUFFICIENT_STORAGE, &error.to_string());
    let mut file = tokio::fs::File::create(part).await.map_err(failed)?;
    let options = UnpackOptions { expected_digest: format!("sha256:{hex}"), links: true, bounds: None };
    let mut reader = ArchiveReader::<Sha2Sha256>::new(options);
    let mut held = 0u64;
    loop {
        match body.chunk().await {
            Ok(Some(chunk)) => {
                held += chunk.len() as u64;
                if held > CLOSURE_BYTES {
                    return Err(said(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        &format!("it is larger than {CLOSURE_BYTES} bytes"),
                    ));
                }
                feed(&mut reader, &chunk, |_| {}).map_err(|why| said(StatusCode::UNPROCESSABLE_ENTITY, &why))?;
                file.write_all(&chunk).await.map_err(failed)?;
            }
            Ok(None) => break,
            Err(error) => return Err(said(StatusCode::BAD_REQUEST, &error.message)),
        }
    }
    reader.finish().map_err(|error| said(StatusCode::UNPROCESSABLE_ENTITY, &error.message))?;
    file.sync_all().await.map_err(failed)
}

async fn commit(part: &Path, archive: &Path) -> io::Result<()> {
    tokio::fs::rename(part, archive).await?;
    let directory = archive.parent().unwrap_or(Path::new("/")).to_owned();
    blocking(move || std::fs::File::open(directory)?.sync_all()).await
}

// ---------------------------------------------------------------------------------------------------------------
// The agent's client.

/// Why the store did not do it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    /// It never will: a refused archive, a refused token.
    Refused(String),
    Unavailable(String),
}

impl StoreError {
    pub fn why(&self) -> &str {
        match self {
            Self::Refused(why) | Self::Unavailable(why) => why,
        }
    }
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.why())
    }
}

/// The store, as the agent asks it.
pub struct ClosureStore {
    http: HttpClient,
    read: String,
    write: String,
    key: Vec<u8>,
}

impl ClosureStore {
    pub fn new(read: &str, write: &str, key: Vec<u8>) -> Self {
        Self { http: HttpClient::tcp(None, EgressPolicy::open()), read: read.to_owned(), write: write.to_owned(), key }
    }

    pub fn in_cluster(settings: &Settings, key: Vec<u8>) -> Self {
        Self::new(&read_base(settings), &write_base(settings), key)
    }

    pub fn read_base(&self) -> &str {
        &self.read
    }

    /// The token of a closure, which the pods that run it present.
    pub fn token(&self, digest: &str) -> String {
        read_token(&self.key, digest)
    }

    async fn send(
        &self,
        method: Method,
        base: &str,
        path: &str,
        query: &str,
        authorization: String,
        headers: &[(&str, String)],
        body: Body,
    ) -> Result<telorun_http_transport::http::Response<IncomingBody>, StoreError> {
        let mut request = Request::builder()
            .method(method)
            .uri(format!("{base}{path}{query}"))
            .header(AUTHORIZATION, format!("Bearer {authorization}"));
        for (name, value) in headers {
            request = request.header(*name, value.as_str());
        }
        let request = request.body(body).map_err(|error| StoreError::Unavailable(error.to_string()))?;
        let deadlines = Deadlines { idle: UPLOAD_IDLE, ..Deadlines::default() };
        let answer = self.http.send(request, deadlines).await;
        answer.map_err(|error| StoreError::Unavailable(format!("the closure store is not reached: {}", error.message)))
    }

    async fn refusal(answer: telorun_http_transport::http::Response<IncomingBody>) -> StoreError {
        let status = answer.status();
        let body = answer.into_body().read_to_end(64 * 1024).await.unwrap_or_default();
        let said: Value = serde_json::from_slice(&body).unwrap_or_default();
        let why =
            said["message"].as_str().map_or_else(|| format!("the closure store answered {status}"), str::to_owned);
        match status.as_u16() {
            400 | 403 | 404 | 413 | 416 | 422 => StoreError::Refused(why),
            _ => StoreError::Unavailable(why),
        }
    }

    /// Whether it answers.
    pub async fn answers(&self) -> Result<(), StoreError> {
        let request = Request::builder().uri(format!("{}/healthz", self.read)).body(Body::empty());
        let request = request.map_err(|error| StoreError::Unavailable(error.to_string()))?;
        let answer = self.http.send(request, Deadlines::default()).await;
        let answer =
            answer.map_err(|error| StoreError::Unavailable(format!("it is not reached: {}", error.message)))?;
        match answer.status() {
            StatusCode::OK => Ok(()),
            status => Err(StoreError::Unavailable(format!("it answered {status}"))),
        }
    }

    /// Whether it keeps `digest`, asked as the pods that run it ask.
    pub async fn holds(&self, digest: &str) -> Result<bool, StoreError> {
        let path = closure_path(digest);
        let answer = self.send(Method::HEAD, &self.read, &path, "", self.token(digest), &[], Body::empty()).await?;
        match answer.status() {
            StatusCode::OK => Ok(true),
            StatusCode::NOT_FOUND => Ok(false),
            _ => Err(Self::refusal(answer).await),
        }
    }

    /// Hands an archive to the store, which keeps it only as `digest`.
    pub async fn put(&self, digest: &str, body: Body) -> Result<(), StoreError> {
        let path = closure_path(digest);
        let authorization = write_bearer(&self.key, "PUT", &path);
        let headers = [(CONTENT_TYPE.as_str(), CLOSURE_ARCHIVE_MEDIA_TYPE.to_owned())];
        let answer = self.send(Method::PUT, &self.write, &path, "", authorization, &headers, body).await?;
        match answer.status() {
            StatusCode::OK | StatusCode::CREATED => Ok(()),
            _ => Err(Self::refusal(answer).await),
        }
    }

    /// An archive from `offset` on, read as the pods that run it read it.
    pub async fn read(&self, digest: &str, offset: u64) -> Result<IncomingBody, StoreError> {
        let headers: Vec<(&str, String)> = match offset {
            0 => Vec::new(),
            from => vec![(RANGE.as_str(), format!("bytes={from}-"))],
        };
        let path = closure_path(digest);
        let answer = self.send(Method::GET, &self.read, &path, "", self.token(digest), &headers, Body::empty()).await?;
        match answer.status() {
            StatusCode::OK | StatusCode::PARTIAL_CONTENT => Ok(answer.into_body()),
            _ => Err(Self::refusal(answer).await),
        }
    }

    pub async fn remove(&self, digest: &str) -> Result<(), StoreError> {
        let path = closure_path(digest);
        let authorization = write_bearer(&self.key, "DELETE", &path);
        let answer = self.send(Method::DELETE, &self.write, &path, "", authorization, &[], Body::empty()).await?;
        match answer.status() {
            StatusCode::NO_CONTENT => Ok(()),
            _ => Err(Self::refusal(answer).await),
        }
    }

    /// Every digest it keeps, page by page.
    pub async fn digests(&self) -> Result<Vec<String>, StoreError> {
        let mut all = Vec::new();
        let mut after: Option<String> = None;
        loop {
            let query = match &after {
                Some(after) => format!("?after={after}"),
                None => String::new(),
            };
            let authorization = write_bearer(&self.key, "GET", "/closures");
            let answer =
                self.send(Method::GET, &self.write, "/closures", &query, authorization, &[], Body::empty()).await?;
            if answer.status() != StatusCode::OK {
                return Err(Self::refusal(answer).await);
            }
            let page = answer.into_body().read_to_end(1024 * 1024).await;
            let page = page.map_err(|error| StoreError::Unavailable(error.message))?;
            let page: Value = serde_json::from_slice(&page)
                .map_err(|_| StoreError::Unavailable("the closure store's listing does not read".to_owned()))?;
            let digests = page["digests"].as_array().into_iter().flatten().filter_map(Value::as_str);
            all.extend(digests.map(str::to_owned));
            match page["next"].as_str() {
                Some(next) => after = Some(next.to_owned()),
                None => return Ok(all),
            }
        }
    }

    /// Removes every archive but those `keep` names, called only while nothing is being fetched; it stops where
    /// `fetching` says something began to be meanwhile.
    pub async fn retain(&self, keep: &BTreeSet<String>, fetching: impl Fn() -> bool) -> Result<usize, StoreError> {
        let mut removed = 0;
        for digest in self.digests().await? {
            if fetching() {
                return Ok(removed);
            }
            if !keep.contains(&digest) {
                self.remove(&digest).await?;
                removed += 1;
            }
        }
        Ok(removed)
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The `closure` init container.

/// Why an instance's closure is not there.
#[derive(Debug)]
pub enum FetchError {
    /// What the store holds under the digest is not it, or the token is not the digest's.
    Refused(String),
    Unavailable(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(why) | Self::Unavailable(why) => f.write_str(why),
        }
    }
}

/// `telo-agent closure fetch`: streams the archive `digest` from the store at `store`, verifies it with the
/// archive's own unpack and puts it at `into`, which is there only once it was verified whole.
pub async fn fetch(store: &str, digest: &str, token: &str, into: &Path) -> Result<(), FetchError> {
    if hex_of(digest).is_none() {
        return Err(FetchError::Refused(format!("{digest:?} is no digest")));
    }
    if tokio::fs::metadata(into).await.is_ok() {
        return Ok(());
    }
    let part = into.with_extension("tar.gz.part");
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let mut backoff = Backoff::default();
    let mut tries = 0;
    loop {
        match fetch_once(&http, store, digest, token, &part).await {
            Ok(()) => break,
            Err(FetchError::Refused(why)) => {
                remove_file(&part).map_err(|error| FetchError::Unavailable(error.to_string()))?;
                return Err(FetchError::Refused(why));
            }
            Err(FetchError::Unavailable(why)) => {
                tries += 1;
                if tries >= TRANSFER_TRIES {
                    return Err(FetchError::Unavailable(why));
                }
                tracing::info!(why, "the closure is fetched again");
                sleep(backoff.next(None)).await;
            }
        }
    }
    let (from, to, digest) = (part.clone(), into.to_owned(), digest.to_owned());
    let unpacked = blocking(move || Ok(unpack(&mut std::fs::File::open(&from)?, &digest, true, &to))).await;
    remove_file(&part).map_err(|error| FetchError::Unavailable(error.to_string()))?;
    match unpacked.map_err(|error| FetchError::Unavailable(error.to_string()))? {
        Ok(_) => Ok(()),
        Err(TreeError::Refused(why)) => {
            Err(FetchError::Refused(format!("the closure the store holds is refused: {why}")))
        }
        Err(TreeError::Io(error)) => Err(FetchError::Unavailable(error.to_string())),
    }
}

async fn fetch_once(http: &HttpClient, store: &str, digest: &str, token: &str, part: &Path) -> Result<(), FetchError> {
    let had = tokio::fs::metadata(part).await.map_or(0, |metadata| metadata.len());
    let mut request = Request::builder()
        .uri(format!("{store}{}", closure_path(digest)))
        .header(AUTHORIZATION, format!("Bearer {token}"));
    if had > 0 {
        request = request.header(RANGE, format!("bytes={had}-"));
    }
    let request = request.body(Body::empty()).map_err(|error| FetchError::Refused(error.to_string()))?;
    let answer = http.send(request, Deadlines::default()).await;
    let answer = answer
        .map_err(|error| FetchError::Unavailable(format!("the closure store is not reached: {}", error.message)))?;
    let resumed = match answer.status() {
        StatusCode::OK => false,
        StatusCode::PARTIAL_CONTENT => true,
        StatusCode::RANGE_NOT_SATISFIABLE => {
            remove_file(part).map_err(|error| FetchError::Unavailable(error.to_string()))?;
            return Err(FetchError::Unavailable("its transfer began anew".to_owned()));
        }
        StatusCode::FORBIDDEN => {
            return Err(FetchError::Refused(format!("the closure store refuses this pod {digest}")))
        }
        StatusCode::NOT_FOUND => return Err(FetchError::Unavailable(format!("the closure store holds no {digest}"))),
        status => return Err(FetchError::Unavailable(format!("the closure store answered {status}"))),
    };
    let mut options = tokio::fs::OpenOptions::new();
    options.create(true).write(true);
    if resumed {
        options.append(true);
    } else {
        options.truncate(true);
    }
    let failed = |error: io::Error| FetchError::Unavailable(error.to_string());
    let mut file = options.open(part).await.map_err(failed)?;
    let mut held = if resumed { had } else { 0 };
    let mut body = answer.into_body();
    loop {
        match body.chunk().await {
            Ok(Some(chunk)) => {
                held += chunk.len() as u64;
                if held > CLOSURE_BYTES {
                    return Err(FetchError::Refused(format!("it is larger than {CLOSURE_BYTES} bytes")));
                }
                file.write_all(&chunk).await.map_err(failed)?;
            }
            Ok(None) => return file.flush().await.map_err(failed),
            Err(error) => {
                file.flush().await.map_err(failed)?;
                return Err(FetchError::Unavailable(error.message));
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::machine::tree::pack;

    pub(crate) const KEY: [u8; 32] = [7; 32];

    /// A closure tree packed: its archive's bytes and digest.
    pub(crate) fn closure(files: &[(&str, &str)]) -> (Vec<u8>, String) {
        let tree = tempfile::tempdir().unwrap();
        for (path, content) in files {
            let at = tree.path().join(path);
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            std::fs::write(at, content).unwrap();
        }
        let mut bytes = Vec::new();
        let packed = pack(tree.path(), &mut bytes).unwrap();
        (bytes, packed.digest)
    }

    pub(crate) async fn started(directory: &Path) -> ClosureStore {
        let read = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let write = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (read_at, write_at) = (read.local_addr().unwrap(), write.local_addr().unwrap());
        tokio::spawn(serving(directory.to_owned(), KEY.to_vec(), read, write));
        let store = ClosureStore::new(&format!("http://{read_at}"), &format!("http://{write_at}"), KEY.to_vec());
        for _ in 0..100 {
            if store.answers().await.is_ok() {
                break;
            }
            sleep(std::time::Duration::from_millis(10)).await;
        }
        store
    }

    async fn status_of(store: &ClosureStore, digest: &str, token: &str) -> u16 {
        let request = Request::builder()
            .uri(format!("{}{}", store.read_base(), closure_path(digest)))
            .header(AUTHORIZATION, format!("Bearer {token}"))
            .body(Body::empty())
            .unwrap();
        HttpClient::tcp(None, EgressPolicy::open()).send(request, Deadlines::default()).await.unwrap().status().as_u16()
    }

    #[tokio::test]
    async fn an_archive_is_kept_only_as_its_own_digest_and_read_only_with_its_token() {
        let directory = tempfile::tempdir().unwrap();
        let store = started(directory.path()).await;
        let (bytes, digest) = closure(&[("closure.json", "{}"), ("app/telo.yaml", "kind: Telo.Application\n")]);
        let (_, other) = closure(&[("closure.json", "[]")]);
        // Another digest's archive, a cut one and a forged write are refused, and nothing is kept of them.
        let refused = store.put(&other, Body::from(bytes.clone())).await.unwrap_err();
        assert!(matches!(refused, StoreError::Refused(_)), "{refused:?}");
        let cut = store.put(&digest, Body::from(bytes[..bytes.len() / 2].to_vec())).await.unwrap_err();
        assert!(matches!(cut, StoreError::Refused(_)), "{cut:?}");
        let forged = ClosureStore::new(store.read_base(), &store.write, vec![8; 32]);
        assert!(matches!(forged.put(&digest, Body::from(bytes.clone())).await, Err(StoreError::Refused(_))));
        assert!(store.digests().await.unwrap().is_empty());
        assert_eq!(std::fs::read_dir(directory.path().join("parts")).unwrap().count(), 0);
        store.put(&digest, Body::from(bytes.clone())).await.unwrap();
        assert_eq!(store.read(&digest, 0).await.unwrap().read_to_end(u64::MAX).await.unwrap(), bytes);
        assert_eq!(store.read(&digest, 10).await.unwrap().read_to_end(u64::MAX).await.unwrap(), bytes[10..]);
        // Another closure's token reads nothing, and a pod is never told what else is kept.
        assert_eq!(status_of(&store, &digest, &store.token(&other)).await, 403);
        assert_eq!(status_of(&store, &digest, "").await, 403);
        let listing = Request::builder().uri(format!("{}/closures", store.read_base())).body(Body::empty()).unwrap();
        let listing = HttpClient::tcp(None, EgressPolicy::open()).send(listing, Deadlines::default()).await.unwrap();
        assert_eq!(listing.status(), StatusCode::NOT_FOUND);
        assert_eq!(store.digests().await.unwrap(), [digest.clone()]);
        assert_eq!(store.retain(&BTreeSet::from([digest.clone()]), || false).await.unwrap(), 0);
        assert_eq!(store.retain(&BTreeSet::new(), || true).await.unwrap(), 0);
        assert_eq!(store.retain(&BTreeSet::new(), || false).await.unwrap(), 1);
        assert_eq!(status_of(&store, &digest, &store.token(&digest)).await, 404);
    }

    #[tokio::test]
    async fn an_instance_gets_its_closure_verified_and_a_corrupted_one_never() {
        let directory = tempfile::tempdir().unwrap();
        let store = started(directory.path()).await;
        let (bytes, digest) = closure(&[("closure.json", "{}"), ("app/telo.yaml", "kind: Telo.Application\n")]);
        store.put(&digest, Body::from(bytes.clone())).await.unwrap();
        let work = tempfile::tempdir().unwrap();
        let into = work.path().join(FETCH_TREE);
        fetch(store.read_base(), &digest, &store.token(&digest), &into).await.unwrap();
        assert_eq!(std::fs::read_to_string(into.join("app/telo.yaml")).unwrap(), "kind: Telo.Application\n");
        // What the store holds is changed under it: the init container fails, and the instance has no tree.
        let mut corrupted = bytes.clone();
        let middle = corrupted.len() / 2;
        corrupted[middle] ^= 0xff;
        std::fs::write(directory.path().join("sha256").join(hex_of(&digest).unwrap()), corrupted).unwrap();
        let into = work.path().join("again");
        let refused = fetch(store.read_base(), &digest, &store.token(&digest), &into).await.unwrap_err();
        assert!(matches!(refused, FetchError::Refused(_)), "{refused}");
        assert!(!into.exists());
        assert!(!into.with_extension("tar.gz.part").exists());
    }

    #[test]
    fn the_read_route_the_token_and_the_init_container_are_the_frozen_ones() {
        let vectors: Value = serde_json::from_str(include_str!("../../../vectors/closure-store.json")).unwrap();
        for vector in vectors["tokens"].as_array().unwrap() {
            let key = unhex(vector["key"].as_str().unwrap()).unwrap();
            let digest = vector["digest"].as_str().unwrap();
            assert_eq!(read_token(&key, digest), vector["token"], "{vector}");
            assert_eq!(closure_path(digest), vector["route"], "{vector}");
        }
        let init = &vectors["initContainer"];
        let made = closure_init_container(
            init["image"].as_str().unwrap(),
            init["store"].as_str().unwrap(),
            init["digest"].as_str().unwrap(),
            init["tokenSecret"].as_str().unwrap(),
        );
        assert_eq!(made["args"], init["args"]);
        assert_eq!(made["env"], init["env"]);
        assert_eq!(made["volumeMounts"], init["volumeMounts"]);
        assert_eq!(made["name"], "closure");
    }
}
