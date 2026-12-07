//! The kernel's packet filter, nf_tables, over its own netlink interface: messages it takes all of or none
//! of, what it holds, and word of whoever changed it. No Node twin.

use std::io;
use std::net::Ipv4Addr;
use std::time::Duration;

use rustix::fd::OwnedFd;
use rustix::net::netlink::{SocketAddrNetlink, NETFILTER};
use rustix::net::sockopt::{set_socket_send_buffer_size_force, set_socket_timeout, Timeout};
use rustix::net::{
    bind, getsockname, recv, sendto, socket_with, AddressFamily, RecvFlags, SendFlags, SocketFlags, SocketType,
};
use tokio::io::unix::AsyncFd;

use super::subnets::Subnet;
use crate::bounds::{FILTER_ANSWER_BYTES, FILTER_TRIES, FILTER_WITHIN};

// Of linux/netfilter/nf_tables.h; all of its numbers are big-endian.
const SUBSYSTEM: u16 = 10;
const BATCH_BEGIN: u16 = 16;
const BATCH_END: u16 = 17;
pub const NEW_TABLE: u16 = 0;
pub const DELETE_TABLE: u16 = 2;
pub const NEW_CHAIN: u16 = 3;
pub const GET_CHAIN: u16 = 4;
pub const DELETE_CHAIN: u16 = 5;
pub const NEW_RULE: u16 = 6;
pub const GET_RULE: u16 = 7;
pub const DELETE_RULE: u16 = 8;
pub const NEW_SET: u16 = 9;
pub const GET_SET: u16 = 10;
pub const NEW_ELEMENT: u16 = 12;
pub const GET_ELEMENT: u16 = 13;
pub const DELETE_ELEMENT: u16 = 14;
const REQUEST: u16 = 0x1;
const ACKNOWLEDGE: u16 = 0x4;
const DUMP: u16 = 0x300;
pub const CREATE: u16 = 0x400;
pub const APPEND: u16 = 0x800;
/// Of a dump during which something changed.
const INTERRUPTED: u16 = 0x10;
const ERROR: u16 = 2;
const DONE: u16 = 3;
const IPV4: u8 = 2;
const NESTED: u16 = 0x8000;
const KIND: u16 = 0x3fff;
/// Everybody's changes of every table.
const CHANGES: u32 = 1 << 6;
/// Of a message, and of what nf_tables adds to it.
const HEAD: usize = 16;
const WHOLE_HEAD: usize = 20;

pub const PRE_ROUTING: u32 = 0;
/// Of what is for the machine itself.
pub const LOCAL_IN: u32 = 1;
/// Of what passes through the machine.
pub const FORWARD: u32 = 2;
/// Of what the machine itself sends.
pub const LOCAL_OUT: u32 = 3;
/// Of everything leaving.
pub const POST_ROUTING: u32 = 4;
/// Before addresses are translated.
pub const PRIORITY_RAW: i32 = -300;
/// Where destinations are.
pub const PRIORITY_TRANSLATED: i32 = -100;
pub const PRIORITY_FILTER: i32 = 0;
/// Where sources are.
pub const PRIORITY_SOURCE_TRANSLATED: i32 = 100;
pub const TCP: u8 = 6;
pub const UDP: u8 = 17;
pub const ACCEPT: u32 = 1;
pub const DROP: u32 = 0;
/// -4, as it is sent.
const GO_TO: u32 = 0xffff_fffc;
/// Where of an IPv4 header.
pub const SOURCE: u32 = 12;
pub const DESTINATION: u32 = 16;
const NETWORK_HEADER: u32 = 1;
const TRANSPORT_HEADER: u32 = 2;
/// Registers: what a verdict is in, and 16 bytes each.
const VERDICT: u32 = 0;
const FIRST: u32 = 1;
const SECOND: u32 = 2;
/// The second four bytes of the first.
const FIRST_BESIDE: u32 = 9;
const SET_IS_MAP: u32 = 0x8;
const VERDICTS: u32 = 0xffff_ff00;
/// How a comparison compares.
const EQUAL: u32 = 0;
const UNEQUAL: u32 = 1;
/// What `meta` and `ct` load.
const META_PROTOCOL: u32 = 16;
const META_SOCKET_USER: u32 = 10;
const META_IN_NAME: u32 = 6;
const META_OUT_NAME: u32 = 7;
const CT_STATE: u32 = 0;
/// A connection's packets after its first, and those of a connection it opened.
const ESTABLISHED_OR_RELATED: u32 = 1 << 1 | 1 << 2;
/// `reject`'s kinds, and ICMP's "communication administratively prohibited".
const REJECT_TCP_RESET: u32 = 1;
const REJECT_ICMP: u32 = 0;
const ICMP_PROHIBITED: u8 = 13;
/// What an address, and an address with a port, are called where a person lists them.
const TYPE_ADDRESS: u32 = 7;
const TYPE_ADDRESS_AND_PORT: u32 = 7 << 6 | 13;
/// An interface's name, twice; each is 16 bytes, as a register holds them.
const TYPE_INTERFACE_PAIR: u32 = 41 << 6 | 41;
const INTERFACE_NAME: usize = 16;
/// A lookup that matches what the set does not hold.
const LOOKUP_NOT_IN: u32 = 1;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Attributes(Vec<u8>);

/// Each attribute: its kind, whether it holds others, and its content.
fn attributes(bytes: &[u8]) -> impl Iterator<Item = (u16, bool, &[u8])> {
    let mut rest = bytes;
    std::iter::from_fn(move || {
        let head = rest.get(..4)?;
        let length = usize::from(u16::from_ne_bytes([head[0], head[1]]));
        let kind = u16::from_ne_bytes([head[2], head[3]]);
        let content = rest.get(4..length)?;
        rest = rest.get(length.next_multiple_of(4)..).unwrap_or_default();
        Some((kind & KIND, kind & NESTED != 0, content))
    })
}

/// The first attribute of a kind.
pub fn attribute(bytes: &[u8], kind: u16) -> Option<&[u8]> {
    attributes(bytes).find(|(of, ..)| *of == kind).map(|(.., content)| content)
}

pub fn text_of(bytes: &[u8], kind: u16) -> Option<&str> {
    std::str::from_utf8(attribute(bytes, kind)?.strip_suffix(b"\0")?).ok()
}

/// Each content of what is listed in an attribute.
pub fn listed(bytes: &[u8], kind: u16) -> impl Iterator<Item = &[u8]> {
    attributes(attribute(bytes, kind).unwrap_or_default()).map(|(.., content)| content)
}

/// Whether `seen` says all that `said` does. The kernel adds what it was not told.
pub fn says(said: &[u8], seen: &[u8]) -> bool {
    attributes(said).enumerate().all(|(at, (kind, ..))| {
        let of = |bytes| attributes(bytes).filter(move |(of, ..)| *of == kind);
        // Each kind once, with all of it.
        if attributes(said).take(at).any(|(of, ..)| of == kind) {
            return true;
        }
        of(said).count() == of(seen).count()
            && of(said).zip(of(seen)).all(|((_, nested, said), (.., seen))| match nested {
                true => says(said, seen),
                false => said == seen,
            })
    })
}

impl Attributes {
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }

    pub fn and(mut self, others: &Self) -> Self {
        self.0.extend_from_slice(&others.0);
        self
    }

    pub fn put(mut self, kind: u16, content: &[u8]) -> Self {
        let length = u16::try_from(content.len() + 4).unwrap_or(u16::MAX);
        self.0.extend_from_slice(&length.to_ne_bytes());
        self.0.extend_from_slice(&kind.to_ne_bytes());
        self.0.extend_from_slice(content);
        self.0.resize(self.0.len().next_multiple_of(4), 0);
        self
    }

    pub fn text(self, kind: u16, text: &str) -> Self {
        self.put(kind, &[text.as_bytes(), b"\0"].concat())
    }

    pub fn number(self, kind: u16, number: u32) -> Self {
        self.put(kind, &number.to_be_bytes())
    }

    pub fn nested(self, kind: u16, inner: &Self) -> Self {
        self.put(kind | NESTED, &inner.0)
    }

    fn value(content: &[u8]) -> Self {
        Self::default().put(1, content)
    }

    // ---- a chain

    /// Where packets come by.
    pub fn hooked(kind: &str, hook: u32, priority: i32) -> Self {
        let hook = Self::default().number(1, hook).put(2, &priority.to_be_bytes());
        Self::default().nested(4, &hook).number(5, ACCEPT).text(7, kind)
    }

    // ---- a set

    /// Addresses.
    pub fn addresses() -> Self {
        Self::default().number(4, TYPE_ADDRESS).number(5, 4)
    }

    /// Where to go on, by an address and a port.
    pub fn verdicts() -> Self {
        Self::default().number(3, SET_IS_MAP).number(4, TYPE_ADDRESS_AND_PORT).number(5, 8).number(6, VERDICTS)
    }

    /// Pairs of interface names.
    pub fn interface_pairs() -> Self {
        Self::default().number(4, TYPE_INTERFACE_PAIR).number(5, 2 * INTERFACE_NAME as u32)
    }

    /// The key of an interface paired with itself, as `between` loads a packet's two interfaces.
    pub fn interface_with_itself(name: &str) -> Vec<u8> {
        let mut padded = [0u8; INTERFACE_NAME];
        let bytes = &name.as_bytes()[..name.len().min(INTERFACE_NAME - 1)];
        padded[..bytes.len()].copy_from_slice(bytes);
        [padded, padded].concat()
    }

    pub fn element(key: &[u8], chain: Option<&str>) -> Self {
        let element = Self::default().nested(1, &Self::value(key));
        match chain {
            Some(chain) => element.nested(2, &Self::to(GO_TO, Some(chain))),
            None => element,
        }
    }

    fn to(code: u32, chain: Option<&str>) -> Self {
        let verdict = Self::default().number(1, code);
        let verdict = match chain {
            Some(chain) => verdict.text(2, chain),
            None => verdict,
        };
        Self::default().nested(2, &verdict)
    }

    // ---- a rule

    /// One expression of a rule.
    fn expression(self, name: &str, data: &Self) -> Self {
        self.nested(1, &Self::default().text(1, name).nested(2, data))
    }

    /// Loads `length` bytes of a header, at `offset`.
    fn payload(self, to: u32, header: u32, offset: u32, length: u32) -> Self {
        let data = Self::default().number(1, to).number(2, header).number(3, offset).number(4, length);
        self.expression("payload", &data)
    }

    fn compares(self, how: u32, content: &[u8]) -> Self {
        self.compares_in(FIRST, how, content)
    }

    fn compares_in(self, register: u32, how: u32, content: &[u8]) -> Self {
        let data = Self::default().number(1, register).number(2, how).nested(3, &Self::value(content));
        self.expression("cmp", &data)
    }

    fn equals(self, content: &[u8]) -> Self {
        self.compares(EQUAL, content)
    }

    fn meta(self, key: u32) -> Self {
        self.meta_to(FIRST, key)
    }

    fn meta_to(self, register: u32, key: u32) -> Self {
        self.expression("meta", &Self::default().number(1, register).number(2, key))
    }

    /// The address at `offset` of the IPv4 header is in `subnet`.
    pub fn within(self, offset: u32, subnet: &Subnet) -> Self {
        self.masked(offset, subnet).equals(&subnet.network().octets())
    }

    /// The address at `offset` of the IPv4 header is not in `subnet`.
    pub fn outside(self, offset: u32, subnet: &Subnet) -> Self {
        self.masked(offset, subnet).compares(UNEQUAL, &subnet.network().octets())
    }

    /// It is sent by a socket of the user `uid`.
    pub fn sent_by(self, uid: u32) -> Self {
        self.meta(META_SOCKET_USER).equals(&uid.to_ne_bytes())
    }

    /// It is of a connection already open, or one such a connection opened.
    pub fn established(self) -> Self {
        let state = self.expression("ct", &Self::default().number(1, FIRST).number(2, CT_STATE));
        let masked = Self::default()
            .number(1, FIRST)
            .number(2, FIRST)
            .number(3, 4)
            .nested(4, &Self::value(&ESTABLISHED_OR_RELATED.to_ne_bytes()))
            .nested(5, &Self::value(&[0; 4]));
        state.expression("bitwise", &masked).compares(UNEQUAL, &[0; 4])
    }

    /// It came in, and goes out, by interfaces whose names begin with `prefix`, and not by one and the same:
    /// the pair of them is not in `same`, a set of each interface paired with itself.
    pub fn between(self, prefix: &str, same: &str) -> Self {
        let arrived = self.meta(META_IN_NAME).equals(prefix.as_bytes());
        let left = arrived.meta_to(SECOND, META_OUT_NAME).compares_in(SECOND, EQUAL, prefix.as_bytes());
        let data = Self::default().text(1, same).number(2, FIRST).number(5, LOOKUP_NOT_IN);
        left.expression("lookup", &data)
    }

    /// Its source becomes the address of the interface it leaves by.
    pub fn masqueraded(self) -> Self {
        self.expression("masq", &Self::default())
    }

    /// Refused as by a filter, whatever its protocol.
    pub fn prohibited(self) -> Self {
        let data = Self::default().number(1, REJECT_ICMP).put(2, &[ICMP_PROHIBITED]);
        self.expression("reject", &data)
    }

    fn masked(self, offset: u32, subnet: &Subnet) -> Self {
        let masked = Self::default()
            .number(1, FIRST)
            .number(2, FIRST)
            .number(3, 4)
            .nested(4, &Self::value(&subnet.mask().octets()))
            .nested(5, &Self::value(&[0; 4]));
        let loaded = self.payload(FIRST, NETWORK_HEADER, offset, 4);
        loaded.expression("bitwise", &masked)
    }

    pub fn of_protocol(self, protocol: u8) -> Self {
        self.meta(META_PROTOCOL).equals(&[protocol])
    }

    /// The packet is of a protocol, and to a port of it.
    pub fn at_port(self, protocol: u8, port: u16) -> Self {
        self.of_protocol(protocol).payload(FIRST, TRANSPORT_HEADER, 2, 2).equals(&port.to_be_bytes())
    }

    /// It goes on where the map says, by where it is to.
    pub fn goes_by(self, map: &str) -> Self {
        let loaded = self.payload(FIRST, NETWORK_HEADER, DESTINATION, 4);
        let loaded = loaded.payload(FIRST_BESIDE, TRANSPORT_HEADER, 2, 2);
        loaded.expression("lookup", &Self::default().text(1, map).number(2, FIRST).number(3, VERDICT))
    }

    /// It is to one of the set.
    pub fn is_to(self, set: &str) -> Self {
        let loaded = self.payload(FIRST, NETWORK_HEADER, DESTINATION, 4);
        loaded.expression("lookup", &Self::default().text(1, set).number(2, FIRST))
    }

    /// One of so many, whichever.
    pub fn one_of(self, many: u32) -> Self {
        let random = Self::default().number(1, FIRST).number(2, many).number(3, 1);
        self.expression("numgen", &random).equals(&[0; 4])
    }

    /// Its destination is another, as is every other packet's of its connection.
    pub fn leads_to(self, address: Ipv4Addr, port: u16) -> Self {
        let load = |to: u32, content: &[u8]| Self::default().number(1, to).nested(2, &Self::value(content));
        let translated = Self::default().number(1, 1).number(2, u32::from(IPV4)).number(3, FIRST).number(5, SECOND);
        let loaded = self.expression("immediate", &load(FIRST, &address.octets()));
        loaded.expression("immediate", &load(SECOND, &port.to_be_bytes())).expression("nat", &translated)
    }

    /// Refused, as by a machine where nothing listens.
    pub fn refused(self) -> Self {
        self.expression("reject", &Self::default().number(1, REJECT_TCP_RESET))
    }

    pub fn verdict(self, code: u32) -> Self {
        self.expression("immediate", &Self::default().number(1, VERDICT).nested(2, &Self::to(code, None)))
    }
}

/// Why messages were not taken, and what the one it failed at is for.
#[derive(Debug)]
pub struct Failed {
    pub error: io::Error,
    pub at: &'static str,
}

/// Messages the kernel takes all of or none of.
pub struct Batch {
    bytes: Vec<u8>,
    /// Where each begins, and what it is for.
    asked: Vec<(usize, &'static str)>,
}

impl Batch {
    pub fn begun() -> Self {
        let mut batch = Self { bytes: Vec::new(), asked: Vec::new() };
        batch.message(BATCH_BEGIN, REQUEST, 0, SUBSYSTEM, &Attributes::default(), "");
        batch
    }

    fn message(
        &mut self,
        kind: u16,
        flags: u16,
        family: u8,
        resource: u16,
        attributes: &Attributes,
        what: &'static str,
    ) {
        self.asked.push((self.bytes.len(), what));
        self.bytes.extend(message(kind, flags, family, resource, 0, attributes));
    }

    pub fn ask(&mut self, operation: u16, flags: u16, attributes: &Attributes, what: &'static str) {
        self.message(SUBSYSTEM << 8 | operation, REQUEST | flags, IPV4, 0, attributes, what);
    }
}

fn message(kind: u16, flags: u16, family: u8, resource: u16, sequence: u32, attributes: &Attributes) -> Vec<u8> {
    let length = u32::try_from(WHOLE_HEAD + attributes.0.len()).unwrap_or(u32::MAX);
    let mut bytes = Vec::with_capacity(WHOLE_HEAD + attributes.0.len());
    bytes.extend_from_slice(&length.to_ne_bytes());
    bytes.extend_from_slice(&kind.to_ne_bytes());
    bytes.extend_from_slice(&flags.to_ne_bytes());
    bytes.extend_from_slice(&sequence.to_ne_bytes());
    bytes.extend_from_slice(&0u32.to_ne_bytes());
    bytes.extend_from_slice(&[family, 0]);
    bytes.extend_from_slice(&resource.to_be_bytes());
    bytes.extend_from_slice(&attributes.0);
    bytes
}

/// One message that was read.
struct Read<'a> {
    kind: u16,
    flags: u16,
    sequence: u32,
    /// Whose request it answers, or tells of.
    of: u32,
    content: &'a [u8],
}

fn messages(bytes: &[u8]) -> impl Iterator<Item = Read<'_>> {
    let mut rest = bytes;
    std::iter::from_fn(move || {
        let head = rest.get(..HEAD)?;
        let word = |at: usize| u32::from_ne_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
        let short = |at: usize| u16::from_ne_bytes([head[at], head[at + 1]]);
        let length = usize::try_from(word(0)).ok()?;
        let content = rest.get(HEAD..length)?;
        rest = rest.get(length.next_multiple_of(4)..).unwrap_or_default();
        Some(Read { kind: short(4), flags: short(6), sequence: word(8), of: word(12), content })
    })
}

/// What an `ERROR` says; `Ok` where it is none.
fn result_of(content: &[u8]) -> io::Result<()> {
    let code = content.get(..4).map_or(0, |code| i32::from_ne_bytes([code[0], code[1], code[2], code[3]]));
    match code {
        0 => Ok(()),
        code => Err(io::Error::from_raw_os_error(code.wrapping_neg())),
    }
}

/// One conversation with the kernel.
pub struct Connection {
    socket: OwnedFd,
    /// What its requests are told by.
    id: u32,
    sequence: u32,
}

fn bound(groups: u32, flags: SocketFlags) -> io::Result<OwnedFd> {
    let flags = SocketFlags::CLOEXEC | flags;
    let socket = socket_with(AddressFamily::NETLINK, SocketType::RAW, flags, Some(NETFILTER))?;
    bind(&socket, &SocketAddrNetlink::new(0, groups))?;
    Ok(socket)
}

impl Connection {
    pub fn open() -> io::Result<Self> {
        let socket = bound(0, SocketFlags::empty())?;
        set_socket_timeout(&socket, Timeout::Recv, Some(FILTER_WITHIN))?;
        set_socket_timeout(&socket, Timeout::Send, Some(Duration::from_secs(1)))?;
        let id = SocketAddrNetlink::try_from(getsockname(&socket)?)?.pid();
        Ok(Self { socket, id, sequence: 0 })
    }

    pub fn id(&self) -> u32 {
        self.id
    }

    fn send(&self, bytes: &[u8]) -> io::Result<()> {
        // One batch is sent at once. Where it may not be as large as it is, sending it says so.
        let _ = set_socket_send_buffer_size_force(&self.socket, bytes.len().saturating_mul(2).max(1 << 18));
        sendto(&self.socket, bytes, SendFlags::empty(), &SocketAddrNetlink::new(0, 0))?;
        Ok(())
    }

    /// Has all of a batch done, or none of it.
    pub fn commit(&mut self, mut batch: Batch) -> Result<(), Failed> {
        let begun = self.sequence + 1;
        batch.message(BATCH_END, REQUEST, 0, SUBSYSTEM, &Attributes::default(), "");
        for (at, (begins, _)) in batch.asked.iter().enumerate() {
            let sequence = begun.wrapping_add(u32::try_from(at).unwrap_or(u32::MAX));
            batch.bytes[begins + 8..begins + 12].copy_from_slice(&sequence.to_ne_bytes());
            self.sequence = sequence;
        }
        // The last of it says when it is done, and whatever fails says so unasked.
        let last = batch.asked.len() - 2;
        let begins = batch.asked[last].0 + 6;
        let flags = u16::from_ne_bytes([batch.bytes[begins], batch.bytes[begins + 1]]) | ACKNOWLEDGE;
        batch.bytes[begins..begins + 2].copy_from_slice(&flags.to_ne_bytes());
        let last = begun.wrapping_add(u32::try_from(last).unwrap_or(u32::MAX));
        let nowhere = |error: io::Error| Failed { error, at: "" };
        self.send(&batch.bytes).map_err(nowhere)?;
        let mut buffer = vec![0; FILTER_ANSWER_BYTES];
        loop {
            let (_, read) =
                recv(&self.socket, &mut buffer[..], RecvFlags::empty()).map_err(|error| nowhere(error.into()))?;
            for answer in messages(&buffer[..read.min(FILTER_ANSWER_BYTES)]) {
                // Of a batch before it, whose end was not waited for.
                if answer.kind != ERROR || answer.sequence < begun {
                    continue;
                }
                if let Err(error) = result_of(answer.content) {
                    let at = usize::try_from(answer.sequence - begun).ok().and_then(|at| batch.asked.get(at));
                    return Err(Failed { error, at: at.map_or("", |(_, what)| what) });
                }
                if answer.sequence == last {
                    return Ok(());
                }
            }
        }
    }

    /// Each thing the kernel has of a kind, as its attributes; none where what it is of is not there.
    pub fn dump(&mut self, operation: u16, of: &Attributes) -> io::Result<Vec<Vec<u8>>> {
        for _ in 0..FILTER_TRIES {
            match self.dump_once(operation, of) {
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
                done => return done,
            }
        }
        Err(io::Error::other("the packet filter changes faster than it can be read"))
    }

    fn dump_once(&mut self, operation: u16, of: &Attributes) -> io::Result<Vec<Vec<u8>>> {
        self.sequence += 1;
        self.send(&message(SUBSYSTEM << 8 | operation, REQUEST | DUMP, IPV4, 0, self.sequence, of))?;
        let (mut found, mut interrupted) = (Vec::new(), false);
        let mut buffer = vec![0; FILTER_ANSWER_BYTES];
        loop {
            let (_, read) = recv(&self.socket, &mut buffer[..], RecvFlags::empty())?;
            for answer in messages(&buffer[..read.min(FILTER_ANSWER_BYTES)]) {
                if answer.sequence != self.sequence {
                    continue;
                }
                interrupted |= answer.flags & INTERRUPTED != 0;
                match answer.kind {
                    ERROR => result_of(answer.content)?,
                    DONE if interrupted => return Err(io::ErrorKind::Interrupted.into()),
                    DONE => return Ok(found),
                    _ => found.extend(answer.content.get(WHOLE_HEAD - HEAD..).map(<[u8]>::to_vec)),
                }
            }
        }
    }
}

/// Hears of everybody's changes from when it was made on.
pub struct Changes(AsyncFd<OwnedFd>);

impl Changes {
    // Its successor is `unsafe`, for types that may close or change their descriptor; this one owns it.
    #[allow(deprecated)]
    pub fn heard() -> io::Result<Self> {
        Ok(Self(AsyncFd::new(bound(CHANGES, SocketFlags::NONBLOCK)?)?))
    }

    /// Resolves once somebody else than `own` changed something of `table`, or may have.
    pub async fn of(&self, table: &str, own: impl Fn() -> u32) -> io::Result<()> {
        let mut buffer = vec![0; FILTER_ANSWER_BYTES];
        loop {
            let mut ready = self.0.readable().await?;
            let received = ready.try_io(|socket| Ok(recv(socket.get_ref(), &mut buffer[..], RecvFlags::empty())?));
            let read = match received {
                Err(_) => continue,
                // There was more than was read in time.
                Ok(Err(error)) if error.raw_os_error() == Some(rustix::io::Errno::NOBUFS.raw_os_error()) => {
                    return Ok(());
                }
                Ok(read) => read?.1,
            };
            let own = own();
            let by_another = |change: Read<'_>| {
                let content = change.content.get(WHOLE_HEAD - HEAD..).unwrap_or_default();
                change.kind >> 8 == SUBSYSTEM && change.of != own && text_of(content, 1) == Some(table)
            };
            if messages(&buffer[..read.min(FILTER_ANSWER_BYTES)]).any(by_another) {
                return Ok(());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_seen_says_what_was_said_and_more() {
        let said = Attributes::default().leads_to(Ipv4Addr::new(10, 214, 0, 2), 8080).one_of(2);
        assert!(says(said.bytes(), said.bytes()));
        // As the kernel answers: with more in it, and nothing marked as holding others.
        let inner = Attributes::default().number(1, 1).number(2, 2).number(4, 7);
        let seen = Attributes::default().put(3, b"x").put(1, inner.bytes());
        let of = |inner: &Attributes| Attributes::default().nested(1, inner);
        assert!(says(of(&Attributes::default().number(2, 2)).bytes(), seen.bytes()));
        assert!(!says(of(&Attributes::default().number(2, 3)).bytes(), seen.bytes()));
        assert!(!says(of(&Attributes::default().number(5, 0)).bytes(), seen.bytes()));
        // One more of a kind is another list.
        let twice = Attributes::default().number(1, 1).number(1, 2);
        assert!(!says(Attributes::default().number(1, 1).bytes(), twice.bytes()));
    }
}
