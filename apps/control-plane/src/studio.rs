//! Studio's web build, served at the origin's `/`, and its `/config.json`. The build is embedded by `build.rs` from
//! the directory `TELO_CONTROL_PLANE_STUDIO` names; a build that embeds none answers every Studio path with a page
//! saying so. A path any route of the control plane's takes is never Studio's. Where `TELO_CONTROL_PLANE_STUDIO_URL`
//! names another origin, Studio is served at that host alone and every Studio path of the control plane's own host
//! is redirected there; with `TELO_CONTROL_PLANE_STUDIO_ENABLED=false` every Studio path answers a page saying how
//! Studio desktop connects. No Node twin.

use telorun_http_transport::http::header::{CACHE_CONTROL, CONTENT_TYPE, LOCATION};
use telorun_http_transport::http::{HeaderName, Method};
use telorun_http_transport::Bytes;

use crate::host::Host;
use crate::protocol::message::Outgoing;

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/studio.rs"));
}

/// Where Studio reads its control plane and its accounts from.
pub const CONFIG_PATH: &str = "/config.json";

/// The first segments of every route the control plane serves, at the origin and below its address's path.
const ROUTED: [&str; 10] =
    ["/deploy", "/runner", "/agent", "/oauth", "/.well-known", "/sign-in", "/sources", "/v2", "/healthz", "/api"];

/// Content-hashed by the build: a name changes when its bytes do.
const IMMUTABLE: [&str; 2] = ["/assets/", "/engine/"];

const NOT_BUILT: &str = "<!doctype html>\n<meta charset=\"utf-8\">\n<title>Studio is not in this build</title>\n\
    <p>This telo-control-plane was built without Studio's web build. A build embeds it from the directory \
    <code>TELO_CONTROL_PLANE_STUDIO</code> names (Studio's <code>dist</code>), as a released image does.</p>\n";

/// Whether a read of `path` is Studio's: no route of the control plane's begins with it, at the origin or below
/// its address's path (`root`). `/api/…` is answered 404 too, so a page reads the origin as one without Telo Cloud.
pub fn serves(root: &str, path: &str) -> bool {
    let routed = |path: &str| {
        ROUTED.iter().any(|segment| path.strip_prefix(segment).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')))
    };
    let below = (!root.is_empty()).then(|| path.strip_prefix(root)).flatten();
    path.starts_with('/') && !routed(path) && !below.is_some_and(routed)
}

/// Whether this build embeds Studio's web build.
pub fn embedded() -> bool {
    embedded::STUDIO.is_some()
}

/// The files of a web build, each by its path from the origin's `/`.
type Files = &'static [(&'static str, &'static [u8])];

/// The answer to a read of a Studio path (`serves`) at the control plane's own host: Studio's own, the page saying
/// Studio is off, or a redirect to the same path at Studio's own origin.
pub fn answer(host: &Host, method: &Method, path: &str, query: Option<&str>) -> Outgoing {
    if !host.studio.enabled {
        return off(&host.address, &host.root, method);
    }
    match host.studio.url.as_deref() {
        Some(studio) => moved(studio, &host.root, path, query),
        None => answer_from(&host.address, &host.address, embedded::STUDIO, method, path),
    }
}

/// Studio's answer at its own host (`TELO_CONTROL_PLANE_STUDIO_URL`): its own paths, its configuration naming the
/// control plane's address.
pub fn answer_at_own_host(host: &Host, studio: &str, method: &Method, path: &str) -> Outgoing {
    answer_from(&host.address, studio, embedded::STUDIO, method, path)
}

/// A redirect to the same path, below the address's path, at Studio's own origin.
fn moved(studio: &str, root: &str, path: &str, query: Option<&str>) -> Outgoing {
    let below = (!root.is_empty()).then(|| path.strip_prefix(root)).flatten().filter(|below| below.is_empty() || below.starts_with('/'));
    let below = match below.unwrap_or(path) {
        "" => "/",
        below => below,
    };
    let location = match query {
        Some(query) => format!("{studio}{below}?{query}"),
        None => format!("{studio}{below}"),
    };
    Outgoing::empty(302).header(LOCATION, location).header(CACHE_CONTROL, "no-cache")
}

/// The page every Studio path answers where Studio is off: how Studio desktop and a Studio hosted elsewhere connect.
fn off(address: &str, root: &str, method: &Method) -> Outgoing {
    let escaped = escape(address);
    let page = format!(
        "<!doctype html>\n<meta charset=\"utf-8\">\n<title>Studio is not served here</title>\n\
         <p>Studio is not served by this control plane.</p>\n\
         <p>In Studio desktop, choose <strong>Add server…</strong> under <strong>Run on</strong> in the workspace menu and enter <code>{escaped}</code>.</p>\n\
         <p>A Studio hosted at another address is admitted once an admin runs \
         <code>telo-control-plane origins add &lt;its origin&gt;</code>.</p>\n\
         <p>Invited? <a href=\"{}/sign-in\">Sign in</a> to set your password.</p>\n",
        escape(root)
    );
    let outgoing = secured(address, Outgoing::empty(404)).header(CONTENT_TYPE, "text/html; charset=utf-8");
    outgoing.header(CACHE_CONTROL, "no-cache").body(if *method == Method::HEAD { String::new() } else { page })
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Studio's answer to a read of `path`: `/config.json` naming `address`, a file of the build, or `index.html` for
/// any other path (the app routes it), but a missing content-hashed file, which is 404; `served_at` is the origin
/// the page is at.
fn answer_from(address: &str, served_at: &str, files: Option<Files>, method: &Method, path: &str) -> Outgoing {
    let head = *method == Method::HEAD;
    if path == CONFIG_PATH {
        let config = serde_json::json!({ "controlPlaneUrl": address, "accountsUrl": null });
        return secured(served_at, Outgoing::empty(200))
            .header(CONTENT_TYPE, "application/json")
            .header(CACHE_CONTROL, "no-cache")
            .body(if head { Vec::new() } else { config.to_string().into_bytes() });
    }
    let Some(files) = files else {
        let page = secured(served_at, Outgoing::empty(404)).header(CONTENT_TYPE, "text/html; charset=utf-8");
        return page.body(if head { "" } else { NOT_BUILT }.to_owned());
    };
    let file = |name: &str| files.iter().find(|(path, _)| *path == name);
    let immutable = IMMUTABLE.iter().any(|prefix| path.starts_with(prefix));
    let (name, bytes) = match (file(path), immutable) {
        (Some(found), _) => *found,
        (None, true) => return secured(served_at, Outgoing::empty(404)),
        (None, false) => *file("/index.html").unwrap_or_else(|| unreachable!("build.rs embeds no build without it")),
    };
    let caching = if immutable { "public, max-age=31536000, immutable" } else { "no-cache" };
    secured(served_at, Outgoing::empty(200))
        .header(CONTENT_TYPE, content_type(name))
        .header(CACHE_CONTROL, caching)
        .body(if head { Bytes::new() } else { Bytes::from_static(bytes) })
}

/// The headers the `studio-web` image sends with everything: no framing, no sniffing, the referrer's origin alone
/// across origins, and HSTS where the address is `https`.
fn secured(address: &str, outgoing: Outgoing) -> Outgoing {
    let named = |name: &'static str| HeaderName::from_static(name);
    let outgoing = outgoing
        .header(named("content-security-policy"), "frame-ancestors 'none'")
        .header(named("x-content-type-options"), "nosniff")
        .header(named("referrer-policy"), "strict-origin-when-cross-origin");
    match address.starts_with("https://") {
        true => outgoing.header(named("strict-transport-security"), "max-age=63072000; includeSubDomains"),
        false => outgoing,
    }
}

fn content_type(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, extension)| extension) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("wasm") => "application/wasm",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_route_of_the_control_plane_is_studio_s() {
        for path in ["/", "/index.html", "/assets/index-3f2a.js", "/config.json", "/workspace/shop", "/deployments"] {
            assert!(serves("", path), "{path}");
        }
        for path in [
            "/deploy/v1/projects", "/deploy/sign-in", "/runner/v1/sessions", "/agent/install.sh", "/agent/download/x",
            "/oauth/token", "/.well-known/telo-deploy", "/.well-known/anything", "/sign-in", "/sources", "/v2/",
            "/healthz", "/api/session",
        ] {
            assert!(!serves("", path), "{path}");
        }
        assert!(!serves("/acme", "/acme/deploy/v1/projects") && !serves("/acme", "/acme/sign-in"));
        assert!(serves("/acme", "/") && serves("/acme", "/acme"));
    }

    const BUILD: Files = &[
        ("/assets/index-3f2a.js", b"export {}"),
        ("/favicon.ico", b"ico"),
        ("/index.html", b"<!doctype html>"),
    ];

    fn read(files: Option<Files>, path: &str) -> (u16, Vec<(String, String)>, Vec<u8>) {
        whole(answer_from("https://telo.example.com", "https://telo.example.com", files, &Method::GET, path))
    }

    fn whole(answer: Outgoing) -> (u16, Vec<(String, String)>, Vec<u8>) {
        let headers = answer.headers.iter().map(|(name, value)| (name.to_string(), value.clone())).collect();
        let mut body = answer.body;
        let mut read = Vec::new();
        let waker = std::task::Waker::noop();
        let mut context = std::task::Context::from_waker(waker);
        // Each body here is whole in memory: every frame is ready at once.
        while let std::task::Poll::Ready(Some(frame)) =
            http_body::Body::poll_frame(std::pin::Pin::new(&mut body), &mut context)
        {
            read.extend_from_slice(frame.unwrap().data_ref().unwrap());
        }
        let body = read;
        (answer.status, headers, body)
    }

    fn named<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
        headers.iter().find(|(header, _)| header == name).map(|(_, value)| value.as_str())
    }

    #[test]
    fn the_build_is_served_with_its_types_caching_and_the_app_s_own_routes() {
        let (status, headers, body) = read(Some(BUILD), "/");
        assert_eq!((status, body.as_slice()), (200, &b"<!doctype html>"[..]));
        assert_eq!(named(&headers, "content-type"), Some("text/html; charset=utf-8"));
        assert_eq!(named(&headers, "cache-control"), Some("no-cache"));
        assert_eq!(named(&headers, "content-security-policy"), Some("frame-ancestors 'none'"));
        assert_eq!(named(&headers, "strict-transport-security"), Some("max-age=63072000; includeSubDomains"));
        let (status, headers, body) = read(Some(BUILD), "/assets/index-3f2a.js");
        assert_eq!((status, body.as_slice()), (200, &b"export {}"[..]));
        assert_eq!(named(&headers, "content-type"), Some("text/javascript; charset=utf-8"));
        assert_eq!(named(&headers, "cache-control"), Some("public, max-age=31536000, immutable"));
        // Any other path is the app's to route; a content-hashed name that is not there is not.
        assert_eq!(read(Some(BUILD), "/workspace/shop").2, b"<!doctype html>");
        let (status, headers, _) = read(Some(BUILD), "/assets/index-0000.js");
        assert_eq!((status, named(&headers, "cache-control")), (404, None));
    }

    #[test]
    fn the_configuration_names_this_control_plane_and_no_accounts() {
        let (status, headers, body) = read(None, CONFIG_PATH);
        assert_eq!((status, named(&headers, "content-type")), (200, Some("application/json")));
        let config: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(config, serde_json::json!({ "controlPlaneUrl": "https://telo.example.com", "accountsUrl": null }));
    }

    #[test]
    fn at_its_own_host_the_configuration_names_the_control_plane() {
        let answer = answer_from("https://cp.example.com", "https://studio.example.org", None, &Method::GET, CONFIG_PATH);
        let config: serde_json::Value = serde_json::from_slice(&whole(answer).2).unwrap();
        assert_eq!(config, serde_json::json!({ "controlPlaneUrl": "https://cp.example.com", "accountsUrl": null }));
    }

    #[test]
    fn at_the_control_plane_s_host_a_studio_path_moves_to_the_same_path_at_studio_s_origin() {
        let studio = "https://studio.example.org";
        for (root, path, query, location) in [
            ("", "/", None, "https://studio.example.org/"),
            ("", "/assets/index-3f2a.js", None, "https://studio.example.org/assets/index-3f2a.js"),
            ("", "/workspace/shop", Some("tab=files"), "https://studio.example.org/workspace/shop?tab=files"),
            ("/acme", "/acme", None, "https://studio.example.org/"),
            ("/acme", "/acme/config.json", None, "https://studio.example.org/config.json"),
        ] {
            let (status, headers, _) = whole(moved(studio, root, path, query));
            assert_eq!((status, named(&headers, "location")), (302, Some(location)), "{path}");
        }
    }

    #[test]
    fn turned_off_every_studio_path_says_how_studio_desktop_connects() {
        let (status, headers, body) = whole(off("https://cp.example.com", "", &Method::GET));
        let page = String::from_utf8(body).unwrap();
        assert_eq!((status, named(&headers, "content-type")), (404, Some("text/html; charset=utf-8")));
        assert!(page.contains("Studio is not served by this control plane."), "{page}");
        assert!(page.contains("<code>https://cp.example.com</code>") && page.contains("Add server…"), "{page}");
        assert!(page.contains("origins add") && page.contains("href=\"/sign-in\""), "{page}");
    }

    #[test]
    fn a_build_without_studio_says_so_at_every_path_of_it() {
        let (status, _, body) = read(None, "/");
        assert_eq!(status, 404);
        assert!(String::from_utf8(body).unwrap().contains("TELO_CONTROL_PLANE_STUDIO"));
    }
}
