//! What of a certificate is told of it: who issued it, until when it is, and its key. It verifies nothing. No
//! Node twin.

use time::{Date, Month, OffsetDateTime, Time};

const SEQUENCE: u8 = 0x30;
const SET: u8 = 0x31;
const OBJECT_IDENTIFIER: u8 = 0x06;
const UTC_TIME: u8 = 0x17;
const GENERALIZED_TIME: u8 = 0x18;
const VERSION: u8 = 0xa0;
/// 2.5.4.3 and 2.5.4.10: a common name, and an organization.
const COMMON_NAME: &[u8] = &[0x55, 0x04, 0x03];
const ORGANIZATION: &[u8] = &[0x55, 0x04, 0x0a];
/// UTF8String, PrintableString, T61String and IA5String: the kinds read as they are.
const TEXTS: [u8; 4] = [0x0c, 0x13, 0x14, 0x16];
const ISSUER_CHARACTERS: usize = 255;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CertificateFacts {
    pub issuer: String,
    /// Seconds since the epoch.
    pub not_after: i64,
}

/// The next value of `input`: its tag and its content.
fn next<'a>(input: &mut &'a [u8]) -> Option<(u8, &'a [u8])> {
    let (&tag, rest) = input.split_first()?;
    let (&first, mut rest) = rest.split_first()?;
    let length = match first {
        0..=0x7f => usize::from(first),
        0x81..=0x84 => {
            let (bytes, after) = rest.split_at_checked(usize::from(first & 0x7f))?;
            rest = after;
            bytes.iter().fold(0, |length, byte| length << 8 | usize::from(*byte))
        }
        _ => return None,
    };
    let (content, after) = rest.split_at_checked(length)?;
    *input = after;
    Some((tag, content))
}

fn of<'a>(input: &mut &'a [u8], wanted: u8) -> Option<&'a [u8]> {
    next(input).filter(|(tag, _)| *tag == wanted).map(|(_, content)| content)
}

/// What a certificate (DER) says of itself; `None` for bytes that are none.
pub fn certificate_facts(der: &[u8]) -> Option<CertificateFacts> {
    let mut whole = der;
    let mut certificate = of(&mut whole, SEQUENCE)?;
    let mut body = of(&mut certificate, SEQUENCE).filter(|_| whole.is_empty())?;
    if body.first() == Some(&VERSION) {
        next(&mut body)?;
    }
    // The serial number and the algorithm.
    next(&mut body)?;
    next(&mut body)?;
    let issuer = name(of(&mut body, SEQUENCE)?)?;
    let mut validity = of(&mut body, SEQUENCE)?;
    next(&mut validity)?;
    let not_after = instant(next(&mut validity)?)?;
    Some(CertificateFacts { issuer, not_after })
}

/// The subject public key info (DER) a certificate (DER) holds; `None` for bytes that are none.
pub fn public_key_of(der: &[u8]) -> Option<&[u8]> {
    let mut whole = der;
    let mut certificate = of(&mut whole, SEQUENCE)?;
    let mut body = of(&mut certificate, SEQUENCE).filter(|_| whole.is_empty())?;
    if body.first() == Some(&VERSION) {
        next(&mut body)?;
    }
    // The serial number, the algorithm, the issuer, the validity and the subject.
    for _ in 0..5 {
        next(&mut body)?;
    }
    let before = body;
    of(&mut body, SEQUENCE)?;
    Some(&before[..before.len() - body.len()])
}

/// The common name of a name, else its organization.
fn name(mut parts: &[u8]) -> Option<String> {
    let mut found: [Option<String>; 2] = [None, None];
    while !parts.is_empty() {
        let mut set = of(&mut parts, SET)?;
        let mut attribute = of(&mut set, SEQUENCE)?;
        let at = match of(&mut attribute, OBJECT_IDENTIFIER)? {
            COMMON_NAME => 0,
            ORGANIZATION => 1,
            _ => continue,
        };
        let (tag, text) = next(&mut attribute)?;
        if TEXTS.contains(&tag) {
            let text = String::from_utf8_lossy(text);
            let text = text.chars().filter(|letter| !letter.is_control()).take(ISSUER_CHARACTERS).collect();
            found[at] = Some(text);
        }
    }
    let [common, organization] = found;
    Some(common.or(organization).unwrap_or_default())
}

fn instant((tag, content): (u8, &[u8])) -> Option<i64> {
    let text = std::str::from_utf8(content).ok()?.strip_suffix('Z')?;
    if !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let number = |at: usize| text.get(at..at + 2)?.parse::<u8>().ok();
    let (year, at) = match (tag, text.len()) {
        (UTC_TIME, 12) => {
            let year = i32::from(number(0)?);
            (if year < 50 { 2000 + year } else { 1900 + year }, 2)
        }
        (GENERALIZED_TIME, 14) => (text.get(..4)?.parse().ok()?, 4),
        _ => return None,
    };
    let month = Month::try_from(number(at)?).ok()?;
    let date = Date::from_calendar_date(year, month, number(at + 2)?).ok()?;
    let time = Time::from_hms(number(at + 4)?, number(at + 6)?, number(at + 8)?).ok()?;
    Some(OffsetDateTime::new_utc(date, time).unix_timestamp())
}

#[cfg(test)]
mod tests {
    use rcgen::{CertificateParams, DnType, KeyPair};

    use super::*;

    #[test]
    fn a_certificate_says_who_issued_it_and_until_when() {
        let key = KeyPair::generate().unwrap();
        for (kind, year) in [(DnType::CommonName, 2049), (DnType::OrganizationName, 2051)] {
            let mut params = CertificateParams::new(vec!["a.example.com".to_owned()]).unwrap();
            params.distinguished_name = rcgen::DistinguishedName::new();
            params.distinguished_name.push(kind, "R13");
            params.not_after = rcgen::date_time_ymd(year, 3, 4);
            let certificate = params.self_signed(&key).unwrap();
            let facts = certificate_facts(certificate.der()).unwrap();
            assert_eq!((facts.issuer.as_str(), facts.not_after), ("R13", params.not_after.unix_timestamp()));
            let spki = rcgen::PublicKeyData::subject_public_key_info(&key);
            assert_eq!(public_key_of(certificate.der()), Some(spki.as_slice()));
            for cut in 0..certificate.der().len() {
                assert_eq!(certificate_facts(&certificate.der()[..cut]), None);
                assert_eq!(public_key_of(&certificate.der()[..cut]), None);
            }
        }
    }
}
