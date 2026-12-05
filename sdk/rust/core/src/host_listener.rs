//! Held listeners — `kernel/specs/controller-protocol.md` §9.4, the twin of
//! `sdk/nodejs/src/host-listener.ts`.
//!
//! A socket of a port may be held by the host embedding a kernel, or by a kernel
//! that assigned it for a port supplied `0`. A server whose kind types an endpoint
//! `Telo.ListenAddress` claims the port from its `run` (`RunContext::claim_listener`
//! / `claim_datagram_listener`) and serves what the claim hands over instead of
//! binding: each connection as two byte streams, each datagram whole — never an OS
//! handle. The claimed types here hold the rules every SDK decides alike (the peer
//! grammar, the datagram bound, the refusals made before the socket); the hosting
//! backend supplies the transport behind them.

use std::io;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::Value;

use crate::error::ControllerError;
use crate::traits::Result;

/// Who holds a socket a server claims: the process embedding the kernel, or a
/// kernel that bound it for a port supplied `0`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ListenerSupplier {
    Host,
    Kernel,
}

impl ListenerSupplier {
    /// The wire spelling (`suppliedBy`): `host` or `kernel`.
    pub fn as_str(self) -> &'static str {
        match self {
            ListenerSupplier::Host => "host",
            ListenerSupplier::Kernel => "kernel",
        }
    }

    /// Read the wire spelling; `None` for any other text.
    pub fn from_wire(text: &str) -> Option<Self> {
        match text {
            "host" => Some(ListenerSupplier::Host),
            "kernel" => Some(ListenerSupplier::Kernel),
            _ => None,
        }
    }
}

/// The largest datagram a `datagram` channel carries and a claim sends: a UDP
/// payload's 16-bit length.
pub const MAX_DATAGRAM_BYTES: usize = 65535;

/// One datagram received on a held `udp` socket and handed over: its sender, in
/// [`read_peer`]'s grammar, and its bytes, whole.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandedDatagram {
    pub peer: String,
    pub data: Vec<u8>,
}

/// What a `peer` names: an address (an IPv6 one unbracketed, its zone kept) and a
/// port.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Peer {
    pub address: String,
    pub port: u16,
}

/// Read a `peer` (`Listener.Accept`, a `datagram` chunk): a numeric IPv4 address,
/// or a numeric IPv6 address in brackets with an optional `%zone`, then `:` and a
/// port 1–65535. Never a name, so nothing resolves one. The grammar is the
/// `pattern` both message schemas carry, recognized by hand so no regular
/// expression engine enters a runtime's build; anything outside it is
/// `ERR_INVALID_VALUE`.
pub fn read_peer(peer: &str) -> Result<Peer> {
    recognize_peer(peer).ok_or_else(|| {
        ControllerError::new(
            "ERR_INVALID_VALUE",
            format!(
                "a peer is a numeric `<IPv4 address>:<port>` or `[<IPv6 address>]:<port>`, never a name, not {}",
                serde_json::Value::from(peer)
            ),
        )
    })
}

fn recognize_peer(peer: &str) -> Option<Peer> {
    if !peer.is_ascii() {
        return None;
    }
    let (address, port) = if let Some(rest) = peer.strip_prefix('[') {
        // A zone holds no `]`, so the first one closes the address.
        let close = rest.find(']')?;
        let (inside, after) = (&rest[..close], &rest[close + 1..]);
        let (address, zone) = match inside.split_once('%') {
            Some((address, zone)) => (address, Some(zone)),
            None => (inside, None),
        };
        if !is_ipv6(address) || !zone.map_or(true, is_zone) {
            return None;
        }
        (inside, after.strip_prefix(':')?)
    } else {
        let (address, port) = peer.split_once(':')?;
        if !is_ipv4(address) {
            return None;
        }
        (address, port)
    };
    Some(Peer { address: address.to_string(), port: read_port(port)? })
}

/// `[1-9][0-9]{0,3}` … `6553[0-5]`: 1–65535 with no leading zero.
fn read_port(text: &str) -> Option<u16> {
    if text.is_empty() || text.len() > 5 || text.starts_with('0') || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port: u32 = text.parse().ok()?;
    u16::try_from(port).ok().filter(|port| *port != 0)
}

/// `25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9]`: 0–255 with no leading zero.
fn is_octet(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 3
        && text.bytes().all(|b| b.is_ascii_digit())
        && (text.len() == 1 || !text.starts_with('0'))
        && text.parse::<u16>().is_ok_and(|octet| octet <= 255)
}

fn is_ipv4(text: &str) -> bool {
    let mut parts = 0;
    for part in text.split('.') {
        parts += 1;
        if parts > 4 || !is_octet(part) {
            return false;
        }
    }
    parts == 4
}

fn is_hex_group(text: &str) -> bool {
    (1..=4).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The groups `text` (one side of `::`, or the whole address) spells, counting a
/// trailing IPv4 address as two; `None` when it is malformed, or holds an IPv4
/// address anywhere but last when `ipv4_last` allows one at all.
fn count_groups(text: &str, ipv4_last: bool) -> Option<usize> {
    if text.is_empty() {
        return Some(0);
    }
    let parts: Vec<&str> = text.split(':').collect();
    let mut count = 0;
    for (index, part) in parts.iter().enumerate() {
        if is_hex_group(part) {
            count += 1;
        } else if ipv4_last && index == parts.len() - 1 && is_ipv4(part) {
            count += 2;
        } else {
            return None;
        }
    }
    Some(count)
}

/// RFC 3986's `IPv6address`: eight groups, or `::` standing for at least one, the
/// last two groups optionally an IPv4 address.
fn is_ipv6(text: &str) -> bool {
    match text.split_once("::") {
        None => count_groups(text, true) == Some(8),
        Some((head, tail)) => {
            if tail.contains("::") {
                return false;
            }
            match (count_groups(head, false), count_groups(tail, true)) {
                (Some(head), Some(tail)) => head + tail <= 7,
                _ => false,
            }
        }
    }
}

/// `[0-9A-Za-z.-]+`.
fn is_zone(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
}

/// A held socket's transport, as a `Listener.Claim` names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ListenerTransport {
    Tcp,
    Udp,
}

/// The form a `Listener.Claim` answer takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ListenerClaimForm {
    /// No socket is held for the port.
    None,
    /// The `tcp` form: connections arrive as `Listener.Accept`.
    Stream,
    /// The `udp` form: datagrams cross the two channels the answer names.
    Datagram,
}

/// Which form a `Listener.Claim` answer's `ok` member takes, held to the claim's
/// `transport` (absent, `tcp`): a datagram-form answer to a `tcp` claim, or a
/// stream-form one to a `udp` claim, is `ERR_CONTROLLER_PROTOCOL_VIOLATION`. A
/// null `listener` is always valid.
pub fn listener_claim_answer_form(transport: Option<ListenerTransport>, answer: &Value) -> Result<ListenerClaimForm> {
    if answer.get("listener").map_or(true, Value::is_null) {
        return Ok(ListenerClaimForm::None);
    }
    let form = if answer.get("inbound").is_some() || answer.get("outbound").is_some() {
        ListenerClaimForm::Datagram
    } else {
        ListenerClaimForm::Stream
    };
    let claimed = transport.unwrap_or(ListenerTransport::Tcp);
    let (claimed_name, expected) = match claimed {
        ListenerTransport::Tcp => ("tcp", ListenerClaimForm::Stream),
        ListenerTransport::Udp => ("udp", ListenerClaimForm::Datagram),
    };
    if form != expected {
        let name = |form: ListenerClaimForm| if form == ListenerClaimForm::Datagram { "datagram" } else { "stream" };
        return Err(ControllerError::new(
            "ERR_CONTROLLER_PROTOCOL_VIOLATION",
            format!(
                "a {claimed_name} Listener.Claim was answered in the {} form; a {claimed_name} claim is answered in the {} form",
                name(form),
                name(expected)
            ),
        ));
    }
    Ok(form)
}

/// Why a connection is reset rather than ended: [`HandedConnection::close`]'s
/// `error`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CloseError {
    pub code: String,
    pub message: String,
}

impl CloseError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self { code: code.into(), message: message.into() }
    }
}

/// What a hosting backend supplies behind the claimed types. Not for controllers:
/// a controller receives the types, never builds them.
#[doc(hidden)]
pub mod backend {
    use super::{CloseError, HandedConnection, HandedDatagram, Result};

    /// A `tcp` claim's connections and its release.
    pub trait StreamClaim: Send + Sync {
        /// The next connection handed over, waiting for one; `None` once the claim
        /// is released and every connection handed over before it was taken.
        fn accept(&self) -> Result<Option<HandedConnection>>;
        fn release(&self) -> Result<()>;
    }

    /// A `udp` claim's datagrams, its sending and its release.
    pub trait DatagramClaim: Send + Sync {
        /// The next datagram, waiting for one; `None` once the claim is released
        /// and every datagram handed over before it was taken.
        fn recv(&self) -> Result<Option<HandedDatagram>>;
        /// Send one datagram, already held to the rules every SDK applies.
        fn send(&self, data: &[u8], peer: &str) -> Result<()>;
        fn release(&self) -> Result<()>;
    }

    /// One handed-over connection's two directions.
    pub trait ConnectionIo: Send {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize>;
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize>;
        fn close(self: Box<Self>, error: Option<CloseError>) -> Result<()>;
    }
}

/// A connection admitted on a held socket and handed over: a byte stream read and
/// written with [`io::Read`] / [`io::Write`], never an OS handle. Reading begins
/// with the bytes the holder already read while admitting the connection; its end
/// (`Ok(0)`) is the peer's end of the connection, and a connection that failed
/// reads as an error, never as its end. A write returns once the bytes are taken.
pub struct HandedConnection {
    peer: String,
    io: Box<dyn backend::ConnectionIo>,
}

impl HandedConnection {
    #[doc(hidden)]
    pub fn new(peer: String, io: Box<dyn backend::ConnectionIo>) -> Self {
        Self { peer, io }
    }

    /// The connection's remote end, in [`read_peer`]'s grammar.
    pub fn peer(&self) -> &str {
        &self.peer
    }

    /// End the connection once what was written is delivered — or, with an
    /// `error`, reset it at once. A connection dropped unclosed is ended.
    pub fn close(self, error: Option<CloseError>) -> Result<()> {
        self.io.close(error)
    }
}

impl io::Read for HandedConnection {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.io.read(buf)
    }
}

impl io::Write for HandedConnection {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.io.write(buf)
    }

    /// Every write has already been taken when it returns.
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// A held `tcp` socket a server claimed (`Listener.Claim`). Shareable across
/// threads: one serves [`accept`](Self::accept) while the claim's release sits in
/// the chain `run` returned.
pub struct ClaimedListener {
    address: String,
    supplied_by: ListenerSupplier,
    released: AtomicBool,
    claim: Box<dyn backend::StreamClaim>,
}

impl ClaimedListener {
    #[doc(hidden)]
    pub fn new(address: String, supplied_by: ListenerSupplier, claim: Box<dyn backend::StreamClaim>) -> Self {
        Self { address, supplied_by, released: AtomicBool::new(false), claim }
    }

    /// The address the held socket is bound to.
    pub fn address(&self) -> &str {
        &self.address
    }

    /// Who holds the socket.
    pub fn supplied_by(&self) -> ListenerSupplier {
        self.supplied_by
    }

    /// The next connection handed over, waiting for one. After the release, the
    /// connections handed over before it, then `None`.
    pub fn accept(&self) -> Result<Option<HandedConnection>> {
        self.claim.accept()
    }

    /// The claim's inverse (`Listener.Release`): no connection is handed over
    /// after it returns, and connections already handed over are untouched.
    /// Idempotent.
    pub fn release(&self) -> Result<()> {
        if self.released.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        self.claim.release()
    }
}

/// A held `udp` socket a server claimed (`Listener.Claim`, datagram form).
/// Shareable across threads, like [`ClaimedListener`].
pub struct ClaimedDatagramListener {
    address: String,
    supplied_by: ListenerSupplier,
    released: AtomicBool,
    claim: Box<dyn backend::DatagramClaim>,
}

impl ClaimedDatagramListener {
    #[doc(hidden)]
    pub fn new(address: String, supplied_by: ListenerSupplier, claim: Box<dyn backend::DatagramClaim>) -> Self {
        Self { address, supplied_by, released: AtomicBool::new(false), claim }
    }

    /// The address the held socket is bound to.
    pub fn address(&self) -> &str {
        &self.address
    }

    /// Who holds the socket.
    pub fn supplied_by(&self) -> ListenerSupplier {
        self.supplied_by
    }

    /// The next datagram arriving on the socket, waiting for one. After the
    /// release, the datagrams handed over before it, then `None`.
    pub fn recv(&self) -> Result<Option<HandedDatagram>> {
        self.claim.recv()
    }

    /// Send one datagram from the held socket to `peer`; returns once it is
    /// taken. Refused only for what is decided before the socket, as
    /// `ERR_INVALID_VALUE`: after the release, a `peer` outside [`read_peer`]'s
    /// grammar, or more than [`MAX_DATAGRAM_BYTES`]. The socket's own refusal is
    /// dropped and logged by the kernel (`telo.listener.send_refused`).
    pub fn send(&self, data: &[u8], peer: &str) -> Result<()> {
        if self.released.load(Ordering::SeqCst) {
            return Err(ControllerError::new(
                "ERR_INVALID_VALUE",
                format!("a datagram was sent on the udp socket held at {} after its claim was released", self.address),
            ));
        }
        read_peer(peer)?;
        if data.len() > MAX_DATAGRAM_BYTES {
            return Err(ControllerError::new(
                "ERR_INVALID_VALUE",
                format!(
                    "a datagram of {} bytes exceeds the {MAX_DATAGRAM_BYTES} a udp socket sends",
                    data.len()
                ),
            ));
        }
        self.claim.send(data, peer)
    }

    /// The claim's inverse (`Listener.Release`): no datagram is handed over after
    /// it returns. Idempotent.
    pub fn release(&self) -> Result<()> {
        if self.released.swap(true, Ordering::SeqCst) {
            return Ok(());
        }
        self.claim.release()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    const CHANNEL_DATA: &str = include_str!("../../../controller-protocol/messages/channel-data.json");
    const LISTENER_ACCEPT: &str = include_str!("../../../controller-protocol/messages/listener-accept.json");

    fn schema_pattern(entry: &str) -> String {
        let entry: Value = serde_json::from_str(entry).expect("a message file");
        entry["request"]["properties"]["peer"]["pattern"].as_str().expect("a peer pattern").to_string()
    }

    /// Candidates over the grammar's alphabet, from a fixed seed: every length up
    /// to 48, so all the IPv6 forms and their near misses are reached.
    fn generated_candidates() -> Vec<String> {
        const ALPHABET: &[u8] = b"0123456789aAfFgG:.[]%-z";
        let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        (0..60_000)
            .map(|index| {
                let length = index % 49;
                (0..length).map(|_| ALPHABET[(next() % ALPHABET.len() as u64) as usize] as char).collect()
            })
            .collect()
    }

    fn edge_candidates() -> Vec<String> {
        let ipv6 = [
            "::", "::1", "1::", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7::", "1::2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9",
            "1:2:3:4:5:6:7", "1::2::3", ":::", "1:2:3:4:5:6:1.2.3.4", "1:2:3:4:5:1.2.3.4", "::1.2.3.4",
            "::ffff:192.0.2.7", "1:2:3:4:5::1.2.3.4", "1:2:3:4:5:6::1.2.3.4", "1.2.3.4::", "1.2.3.4::1",
            "12345::", "fe80::1", "FE80::abcd:EF01", "::g", "1:::2", ":1::", "1::2:", "0:0:0:0:0:0:0:0",
            "::0:0:0:0:0:0:0", "::0:0:0:0:0:0", "0:0:0:0:0:0:0::", "0:0:0:0:0:0::0", "1:2:3:4:5:6:7:1.2.3.4",
        ];
        let mut candidates: Vec<String> = Vec::new();
        for address in ipv6 {
            for suffix in ["", "%eth0", "%", "%a.b-c", "%a]b"] {
                for port in ["80", "65535", "65536", "0", "08", ""] {
                    candidates.push(format!("[{address}{suffix}]:{port}"));
                }
            }
        }
        for address in [
            "0.0.0.0", "255.255.255.255", "256.1.1.1", "01.2.3.4", "1.2.3", "1.2.3.4.5", "1..2.3", "199.249.250.251",
            "1.2.3.04", "localhost", "", "1.2.3.4]",
        ] {
            for port in ["1", "9", "10", "99", "655", "6553", "65529", "65530", "65535", "65536", "99999", "123456", "0", "01", "+1", " 1", ""] {
                candidates.push(format!("{address}:{port}"));
            }
        }
        candidates.extend(["127.0.0.1", "127.0.0.1:", ":80", "[::1]", "[::1]80", "[::1]:80:", "é:80"].map(String::from));
        candidates
    }

    #[test]
    fn the_peer_grammar_is_the_pattern_both_message_schemas_carry() {
        let pattern = schema_pattern(CHANNEL_DATA);
        assert_eq!(schema_pattern(LISTENER_ACCEPT), pattern);
        let expression = regex::Regex::new(&pattern).expect("the pattern compiles");
        let mut accepted = 0;
        for candidate in edge_candidates().into_iter().chain(generated_candidates()) {
            let matched = expression.is_match(&candidate);
            assert_eq!(read_peer(&candidate).is_ok(), matched, "{candidate:?}");
            accepted += usize::from(matched);
        }
        assert!(accepted > 100, "the candidates reach the accepted half of the grammar ({accepted})");
    }

    #[test]
    fn reads_the_address_unbracketed_with_its_zone_and_the_port() {
        assert_eq!(read_peer("127.0.0.1:40000").unwrap(), Peer { address: "127.0.0.1".into(), port: 40000 });
        assert_eq!(read_peer("[fe80::1%eth0]:53").unwrap(), Peer { address: "fe80::1%eth0".into(), port: 53 });
        let refusal = read_peer("localhost:53").unwrap_err();
        assert_eq!(refusal.code, "ERR_INVALID_VALUE");
        assert_eq!(
            refusal.message,
            "a peer is a numeric `<IPv4 address>:<port>` or `[<IPv6 address>]:<port>`, never a name, not \"localhost:53\""
        );
    }

    #[test]
    fn refuses_a_listener_claim_answer_in_the_form_the_other_transport_names() {
        let stream = serde_json::json!({ "listener": "l1", "address": "127.0.0.1", "suppliedBy": "kernel" });
        let mut datagram = stream.clone();
        datagram["inbound"] = "c20".into();
        datagram["outbound"] = "c21".into();
        for (transport, answer) in [
            (None, &datagram),
            (Some(ListenerTransport::Tcp), &datagram),
            (Some(ListenerTransport::Udp), &stream),
        ] {
            let refusal = listener_claim_answer_form(transport, answer).unwrap_err();
            assert_eq!(refusal.code, "ERR_CONTROLLER_PROTOCOL_VIOLATION", "{transport:?}");
        }
        assert_eq!(
            listener_claim_answer_form(Some(ListenerTransport::Udp), &stream).unwrap_err().message,
            "a udp Listener.Claim was answered in the stream form; a udp claim is answered in the datagram form"
        );
        let none = serde_json::json!({ "listener": null });
        for transport in [None, Some(ListenerTransport::Tcp), Some(ListenerTransport::Udp)] {
            assert_eq!(listener_claim_answer_form(transport, &none).unwrap(), ListenerClaimForm::None);
        }
    }

    #[derive(Default)]
    struct RecordingClaim {
        sent: Mutex<Vec<(usize, String)>>,
        releases: Mutex<usize>,
    }

    impl backend::DatagramClaim for std::sync::Arc<RecordingClaim> {
        fn recv(&self) -> Result<Option<HandedDatagram>> {
            Ok(None)
        }
        fn send(&self, data: &[u8], peer: &str) -> Result<()> {
            self.sent.lock().unwrap().push((data.len(), peer.to_string()));
            Ok(())
        }
        fn release(&self) -> Result<()> {
            *self.releases.lock().unwrap() += 1;
            Ok(())
        }
    }

    #[test]
    fn a_send_is_refused_before_the_socket_only_after_release_for_a_bad_peer_or_an_oversized_datagram() {
        let recording = std::sync::Arc::new(RecordingClaim::default());
        let claim = ClaimedDatagramListener::new("127.0.0.1".into(), ListenerSupplier::Kernel, Box::new(recording.clone()));
        claim.send(&[0; MAX_DATAGRAM_BYTES], "[::1]:53").unwrap();
        for (data, peer) in [(vec![0; MAX_DATAGRAM_BYTES + 1], "127.0.0.1:53"), (vec![1], "localhost:53"), (vec![1], "::1:53")] {
            assert_eq!(claim.send(&data, peer).unwrap_err().code, "ERR_INVALID_VALUE", "{peer}");
        }
        claim.release().unwrap();
        claim.release().unwrap();
        assert_eq!(claim.send(b"late", "127.0.0.1:53").unwrap_err().code, "ERR_INVALID_VALUE");
        assert_eq!(*recording.sent.lock().unwrap(), vec![(MAX_DATAGRAM_BYTES, "[::1]:53".to_string())]);
        assert_eq!(*recording.releases.lock().unwrap(), 1);
    }
}
