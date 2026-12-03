//! What of an X.509 certificate is read here: whether it is an authority's, and until when. No Node twin.
//!
//! It verifies nothing: what a certificate vouches for is TLS's to judge.

use time::{Date, Month, OffsetDateTime, Time};

const SEQUENCE: u8 = 0x30;
const BOOLEAN: u8 = 0x01;
const OCTET_STRING: u8 = 0x04;
const OBJECT_IDENTIFIER: u8 = 0x06;
const UTC_TIME: u8 = 0x17;
const GENERALIZED_TIME: u8 = 0x18;
const VERSION: u8 = 0xa0;
const EXTENSIONS: u8 = 0xa3;
/// 2.5.29.19
const BASIC_CONSTRAINTS: &[u8] = &[0x55, 0x1d, 0x13];

#[derive(Debug, PartialEq, Eq)]
pub struct CertificateFacts {
    pub authority: bool,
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
    // The serial number, the algorithm and the issuer.
    for _ in 0..3 {
        next(&mut body)?;
    }
    let mut validity = of(&mut body, SEQUENCE)?;
    next(&mut validity)?;
    let not_after = instant(next(&mut validity)?)?;
    let mut authority = false;
    while let Some((tag, content)) = next(&mut body) {
        if tag == EXTENSIONS {
            let mut list = content;
            authority = is_authority(of(&mut list, SEQUENCE)?)?;
        }
    }
    Some(CertificateFacts { authority, not_after })
}

fn is_authority(mut extensions: &[u8]) -> Option<bool> {
    while !extensions.is_empty() {
        let mut extension = of(&mut extensions, SEQUENCE)?;
        if of(&mut extension, OBJECT_IDENTIFIER)? != BASIC_CONSTRAINTS {
            continue;
        }
        let (mut tag, mut content) = next(&mut extension)?;
        if tag == BOOLEAN {
            (tag, content) = next(&mut extension)?;
        }
        if tag != OCTET_STRING {
            return None;
        }
        let mut constraints = of(&mut content, SEQUENCE)?;
        return Some(matches!(next(&mut constraints), Some((BOOLEAN, [value, ..])) if *value != 0));
    }
    Some(false)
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
    use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair};

    use super::*;

    #[test]
    fn an_authority_is_told_from_a_server_s_certificate() {
        let key = KeyPair::generate().unwrap();
        let facts = |is_ca, year| {
            let mut params = CertificateParams::new(vec!["a.example.com".to_owned()]).unwrap();
            params.is_ca = is_ca;
            params.not_after = rcgen::date_time_ymd(year, 3, 4);
            certificate_facts(params.self_signed(&key).unwrap().der()).unwrap()
        };
        let ends = |year| rcgen::date_time_ymd(year, 3, 4).unix_timestamp();
        let authority = || IsCa::Ca(BasicConstraints::Unconstrained);
        assert_eq!(facts(authority(), 2040), CertificateFacts { authority: true, not_after: ends(2040) });
        assert_eq!(facts(authority(), 2090), CertificateFacts { authority: true, not_after: ends(2090) });
        assert_eq!(facts(IsCa::NoCa, 2040), CertificateFacts { authority: false, not_after: ends(2040) });
        assert!(!facts(IsCa::ExplicitNoCa, 2040).authority);
    }

    #[test]
    fn bytes_that_are_no_certificate_are_none() {
        let key = KeyPair::generate().unwrap();
        let der = CertificateParams::default().self_signed(&key).unwrap().der().to_vec();
        for cut in 0..der.len() {
            assert_eq!(certificate_facts(&der[..cut]), None, "{cut}");
        }
        assert_eq!(certificate_facts(&[&der[..], &[0]].concat()), None);
        assert_eq!(certificate_facts(&[0x30, 0x84, 0xff, 0xff, 0xff, 0xff]), None);
    }
}
