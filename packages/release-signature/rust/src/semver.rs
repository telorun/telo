use std::cmp::Ordering;

struct Semver<'a> {
    core: [&'a str; 3],
    prerelease: Option<&'a str>,
}

fn numeric(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn core_number(text: &str) -> bool {
    numeric(text) && (text == "0" || !text.starts_with('0'))
}

fn identifier(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn parse(text: &str) -> Option<Semver<'_>> {
    let (text, build) = text.split_once('+').map_or((text, None), |(text, build)| (text, Some(build)));
    let (core, prerelease) = text.split_once('-').map_or((text, None), |(core, pre)| (core, Some(pre)));
    let mut numbers = core.split('.');
    let core = [numbers.next()?, numbers.next()?, numbers.next()?];
    let valid = numbers.next().is_none()
        && core.into_iter().all(core_number)
        && build.is_none_or(|build| build.split('.').all(identifier))
        && prerelease.is_none_or(|prerelease| {
            prerelease.split('.').all(|part| identifier(part) && (!numeric(part) || core_number(part)))
        });
    valid.then_some(Semver { core, prerelease })
}

pub fn is_semver(text: &str) -> bool {
    parse(text).is_some()
}

/// Numbers of any length, without leading zeros.
fn by_number(a: &str, b: &str) -> Ordering {
    a.len().cmp(&b.len()).then_with(|| a.cmp(b))
}

/// SemVer 2.0.0 precedence, build metadata ignored; `None` when either is no SemVer version.
pub fn compare_semver(a: &str, b: &str) -> Option<Ordering> {
    let (a, b) = (parse(a)?, parse(b)?);
    let core = (0..3).map(|i| by_number(a.core[i], b.core[i])).find(|order| order.is_ne());
    Some(core.unwrap_or_else(|| match (a.prerelease, b.prerelease) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(a), Some(b)) => by_identifiers(a, b),
    }))
}

fn by_identifiers(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.split('.'), b.split('.'));
    loop {
        let order = match (a.next(), b.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(a), Some(b)) => match (numeric(a), numeric(b)) {
                (true, true) => by_number(a, b),
                (true, false) => Ordering::Less,
                (false, true) => Ordering::Greater,
                (false, false) => a.cmp(b),
            },
        };
        if order.is_ne() {
            return order;
        }
    }
}
