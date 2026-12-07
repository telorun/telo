//! Reading TXT records, what proves a domain is somebody's, whether a name is a zone's apex, which can hold no
//! CNAME, and where a name leads, with how long that may be kept. No Node twin.
//!
//! The system's resolver answers addresses alone, so its servers are asked directly: one question over UDP,
//! and over TCP where the answer did not fit.

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::time::timeout;

use crate::bounds::{DNS_ANSWER_BYTES, DNS_SERVERS, DNS_TIMEOUT};
use crate::random::random;

const PORT: u16 = 53;
const TXT: u16 = 16;
const SOA: u16 = 6;
const A: u16 = 1;
const AAAA: u16 = 28;
const INTERNET: u16 = 1;
/// What is said to fit over UDP (EDNS).
const UDP_BYTES: u16 = 1232;
const OPT: u16 = 41;
const NAME_JUMPS: usize = 32;

/// Servers that are asked, in order.
#[derive(Debug, Clone)]
pub struct Resolver {
    servers: Vec<SocketAddr>,
    /// What one server may take.
    patience: Duration,
}

impl Resolver {
    /// The servers of `/etc/resolv.conf`; none where a platform has no such file (Windows), so a host there
    /// names its servers with `Resolver::of`.
    pub fn system() -> Self {
        let text = std::fs::read_to_string("/etc/resolv.conf").unwrap_or_default();
        Self::of(servers(&text))
    }

    pub fn of(servers: Vec<SocketAddr>) -> Self {
        Self { servers, patience: DNS_TIMEOUT }
    }

    /// The TXT records of a name; none where it has none. An error where no server could tell.
    pub async fn txt(&self, name: &str) -> Result<Vec<String>, String> {
        let found = self.ask(name, TXT).await?;
        Ok(found.into_iter().map(|(_, _, content)| text_of(&content)).collect::<Option<_>>().unwrap_or_default())
    }

    /// The addresses a name leads to, through whatever chain the answer follows, and the longest time to live any
    /// of the answers carried, in seconds; none where it has none. An error where no server could tell either.
    pub async fn addresses(&self, name: &str) -> Result<(Vec<IpAddr>, u32), String> {
        let (four, six) = tokio::join!(self.ask(name, A), self.ask(name, AAAA));
        let (four, six) = match (four, six) {
            (Err(why), Err(_)) => return Err(why),
            (four, six) => (four.unwrap_or_default(), six.unwrap_or_default()),
        };
        let mut addresses = Vec::new();
        let mut longest = 0;
        for (_, ttl, content) in four.into_iter().chain(six) {
            longest = longest.max(ttl);
            let address = match content.len() {
                4 => <[u8; 4]>::try_from(content.as_slice()).ok().map(IpAddr::from),
                16 => <[u8; 16]>::try_from(content.as_slice()).ok().map(IpAddr::from),
                _ => None,
            };
            addresses.extend(address.filter(|address| !addresses.contains(address)));
        }
        Ok((addresses, longest))
    }

    /// Whether a name is the apex of a zone: it holds the zone's SOA record. An error where no server could tell.
    pub async fn is_apex(&self, name: &str) -> Result<bool, String> {
        let found = self.ask(name, SOA).await?;
        Ok(found
            .iter()
            .any(|(owner, _, _)| owner.trim_end_matches('.').eq_ignore_ascii_case(name.trim_end_matches('.'))))
    }

    async fn ask(&self, name: &str, kind: u16) -> Result<Vec<(String, u32, Vec<u8>)>, String> {
        let mut why = "the machine names no DNS server".to_owned();
        for server in &self.servers {
            match timeout(self.patience, asked(*server, name, kind)).await {
                Ok(Ok(found)) => return Ok(found),
                Ok(Err(reason)) => why = reason,
                Err(_) => why = format!("{server} did not answer"),
            }
        }
        Err(why)
    }
}

fn servers(text: &str) -> Vec<SocketAddr> {
    let address = |line: &str| {
        let mut words = line.split_whitespace();
        let server = words.next().filter(|word| *word == "nameserver").and(words.next())?;
        // A zone is the interface a link-local server is on, which is not asked.
        server.parse::<IpAddr>().ok().map(|address| SocketAddr::new(address, PORT))
    };
    text.lines().filter_map(address).take(DNS_SERVERS).collect()
}

async fn asked(server: SocketAddr, name: &str, kind: u16) -> Result<Vec<(String, u32, Vec<u8>)>, String> {
    let failed = |error: std::io::Error| format!("{server} could not be asked: {error}");
    let id = random::<2>().map(u16::from_be_bytes).map_err(|error| error.to_string())?;
    let question = question(id, name, kind).ok_or("it is not a name of the DNS")?;
    let local: SocketAddr = match server {
        SocketAddr::V4(_) => ([0, 0, 0, 0], 0).into(),
        SocketAddr::V6(_) => ([0_u16; 8], 0).into(),
    };
    let socket = UdpSocket::bind(local).await.map_err(failed)?;
    socket.connect(server).await.map_err(failed)?;
    socket.send(&question).await.map_err(failed)?;
    let mut answer = vec![0; usize::from(UDP_BYTES)];
    loop {
        let read = socket.recv(&mut answer).await.map_err(failed)?;
        match records(&answer[..read], id, name, kind) {
            Some(Answer::Records(found)) => return Ok(found),
            Some(Answer::Cut) => break,
            Some(Answer::Failed(code)) => return Err(format!("{server} answered the code {code}")),
            // Nobody's answer to this question.
            None => {}
        }
    }
    let mut stream = TcpStream::connect(server).await.map_err(failed)?;
    let length = u16::try_from(question.len()).unwrap_or(0).to_be_bytes();
    stream.write_all(&[&length[..], &question].concat()).await.map_err(failed)?;
    let length = usize::from(stream.read_u16().await.map_err(failed)?).min(DNS_ANSWER_BYTES);
    let mut answer = vec![0; length];
    stream.read_exact(&mut answer).await.map_err(failed)?;
    match records(&answer, id, name, kind) {
        Some(Answer::Records(found)) => Ok(found),
        Some(Answer::Failed(code)) => Err(format!("{server} answered the code {code}")),
        _ => Err(format!("{server} answered something else")),
    }
}

fn question(id: u16, name: &str, kind: u16) -> Option<Vec<u8>> {
    let mut message = Vec::with_capacity(name.len() + 32);
    message.extend(id.to_be_bytes());
    // Recursion is desired; one question, and the size of an answer.
    message.extend([0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 1]);
    if name.len() > 253 {
        return None;
    }
    for label in name.split('.') {
        let length = u8::try_from(label.len()).ok().filter(|length| (1..=63).contains(length))?;
        message.push(length);
        message.extend(label.as_bytes());
    }
    message.push(0);
    message.extend(kind.to_be_bytes());
    message.extend(INTERNET.to_be_bytes());
    message.push(0);
    message.extend(OPT.to_be_bytes());
    message.extend(UDP_BYTES.to_be_bytes());
    message.extend([0; 6]);
    Some(message)
}

#[derive(Debug, PartialEq, Eq)]
enum Answer {
    /// The records of the kind asked for: each one's owner, time to live and content.
    Records(Vec<(String, u32, Vec<u8>)>),
    /// It did not fit.
    Cut,
    Failed(u8),
}

/// What an answer to the question says; `None` for anything else.
fn records(message: &[u8], id: u16, name: &str, kind: u16) -> Option<Answer> {
    let number = |at: usize| Some(u16::from_be_bytes([*message.get(at)?, *message.get(at + 1)?]));
    if number(0)? != id || message.get(2)? & 0x80 == 0 || number(4)? != 1 {
        return None;
    }
    let (asked, at) = name_at(message, 12)?;
    if !asked.eq_ignore_ascii_case(name) || number(at)? != kind {
        return None;
    }
    if message[2] & 0x02 != 0 {
        return Some(Answer::Cut);
    }
    match message[3] & 0x0f {
        // It is not there.
        3 => return Some(Answer::Records(Vec::new())),
        0 => {}
        code => return Some(Answer::Failed(code)),
    }
    let mut at = at + 4;
    let mut found = Vec::new();
    for _ in 0..number(6)? {
        let (owner, next) = name_at(message, at)?;
        let length = usize::from(number(next + 8)?);
        let content = message.get(next + 10..next + 10 + length)?;
        let ttl = (u32::from(number(next + 4)?) << 16) | u32::from(number(next + 6)?);
        at = next + 10 + length;
        if number(next)? == kind {
            found.push((owner, ttl, content.to_vec()));
        }
    }
    // A TXT record that does not read is no answer at all.
    if kind == TXT && found.iter().any(|(_, _, content)| text_of(content).is_none()) {
        return None;
    }
    Some(Answer::Records(found))
}

/// A TXT record's content: texts of at most 255 bytes, put together.
fn text_of(mut content: &[u8]) -> Option<String> {
    let mut text = Vec::new();
    while let Some((length, rest)) = content.split_first() {
        let (part, rest) = rest.split_at_checked(usize::from(*length))?;
        text.extend_from_slice(part);
        content = rest;
    }
    Some(String::from_utf8_lossy(&text).into_owned())
}

/// A name of a message, and where it ends.
fn name_at(message: &[u8], start: usize) -> Option<(String, usize)> {
    let mut name = String::new();
    let (mut at, mut end) = (start, None);
    for _ in 0..NAME_JUMPS * 4 {
        let length = *message.get(at)?;
        match length {
            0 => return Some((name, end.unwrap_or(at + 1))),
            1..=63 => {
                let label = message.get(at + 1..at + 1 + usize::from(length))?;
                if !name.is_empty() {
                    name.push('.');
                }
                name.push_str(&String::from_utf8_lossy(label));
                at += 1 + usize::from(length);
            }
            0xc0.. => {
                end = end.or(Some(at + 2));
                at = usize::from(length & 0x3f) << 8 | usize::from(*message.get(at + 1)?);
            }
            _ => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(found: Option<Answer>) -> Option<Vec<String>> {
        match found? {
            Answer::Records(found) => {
                Some(found.into_iter().map(|(_, _, content)| text_of(&content).unwrap()).collect())
            }
            _ => None,
        }
    }

    fn answer(id: u16, name: &str, flags: [u8; 2], texts: &[&[&str]]) -> Vec<u8> {
        let mut message = question(id, name, TXT).unwrap();
        message.truncate(message.len() - 11);
        message[2..4].copy_from_slice(&flags);
        message[6..8].copy_from_slice(&(texts.len() as u16).to_be_bytes());
        message[10..12].copy_from_slice(&[0, 0]);
        for parts in texts {
            let content: Vec<u8> =
                parts.iter().flat_map(|part| std::iter::once(part.len() as u8).chain(part.bytes())).collect();
            message.extend([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 60]);
            message.extend((content.len() as u16).to_be_bytes());
            message.extend(content);
        }
        message
    }

    #[test]
    fn an_answer_is_read_and_anything_else_is_not() {
        let name = "_telo.shop.example.com";
        let ok = [0x81, 0x80];
        let message = answer(7, name, ok, &[&["telo-verify=", "abc"], &["v=spf1"]]);
        let found = vec!["telo-verify=abc".to_owned(), "v=spf1".to_owned()];
        assert_eq!(texts(records(&message, 7, name, TXT)), Some(found));
        assert_eq!(records(&message, 8, name, TXT), None);
        assert_eq!(records(&message, 7, "_telo.other.example.com", TXT), None);
        assert_eq!(records(&message, 7, name, SOA), None);
        assert_eq!(records(&answer(7, name, [0x81, 0x83], &[]), 7, name, TXT), Some(Answer::Records(vec![])));
        assert_eq!(records(&answer(7, name, [0x81, 0x82], &[]), 7, name, TXT), Some(Answer::Failed(2)));
        assert_eq!(records(&answer(7, name, [0x83, 0x80], &[]), 7, name, TXT), Some(Answer::Cut));
        for cut in 0..message.len() {
            let whole = |answer| matches!(answer, Answer::Records(found) if found.len() == 2);
            assert!(!records(&message[..cut], 7, name, TXT).is_some_and(whole), "{cut}");
        }
        // A name that points at itself.
        let mut circular = message.clone();
        circular[12..14].copy_from_slice(&[0xc0, 12]);
        assert_eq!(records(&circular, 7, name, TXT), None);
    }

    #[test]
    fn a_zone_s_apex_holds_its_soa_record() {
        let soa = |owner_is_name: bool| {
            let mut message = question(9, "example.com", SOA).unwrap();
            message.truncate(message.len() - 11);
            message[2..4].copy_from_slice(&[0x81, 0x80]);
            message[6..8].copy_from_slice(&1_u16.to_be_bytes());
            message[10..12].copy_from_slice(&[0, 0]);
            if owner_is_name {
                message.extend([0xc0, 12]);
            } else {
                message.extend([3, b'w', b'w', b'w', 0xc0, 12]);
            }
            message.extend([0, 6, 0, 1, 0, 0, 0, 60, 0, 2, 0, 0]);
            message
        };
        let owners = |found: Option<Answer>| match found {
            Some(Answer::Records(found)) => found.into_iter().map(|(owner, _, _)| owner).collect::<Vec<_>>(),
            _ => panic!("no records"),
        };
        assert_eq!(owners(records(&soa(true), 9, "example.com", SOA)), ["example.com"]);
        assert_eq!(owners(records(&soa(false), 9, "example.com", SOA)), ["www.example.com"]);
        assert_eq!(records(&soa(true), 9, "example.com", TXT), None);
    }

    #[test]
    fn an_address_s_record_is_read_with_its_time_to_live() {
        let mut message = question(5, "shop.example.com", A).unwrap();
        message.truncate(message.len() - 11);
        message[2..4].copy_from_slice(&[0x81, 0x80]);
        message[6..8].copy_from_slice(&1_u16.to_be_bytes());
        message[10..12].copy_from_slice(&[0, 0]);
        message.extend([0xc0, 12, 0, 1, 0, 1, 0, 0, 0x01, 0x2c, 0, 4, 198, 51, 100, 7]);
        let found = records(&message, 5, "shop.example.com", A);
        assert_eq!(found, Some(Answer::Records(vec![("shop.example.com".to_owned(), 300, vec![198, 51, 100, 7])])));
    }

    #[test]
    fn the_system_s_servers_are_read() {
        let found = servers(
            "# a comment\nsearch example.com\nnameserver 10.0.0.2\nnameserver fe80::1%eth0\nnameserver 2001:db8::1\n",
        );
        assert_eq!(found, ["10.0.0.2:53".parse().unwrap(), "[2001:db8::1]:53".parse().unwrap()]);
    }
}
