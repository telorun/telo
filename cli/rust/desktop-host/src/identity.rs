//! The application's name as the helper learns it from its command line, before the
//! toolkit starts: GTK reads the program name once, when the event loop is built,
//! and `Helper.Init` only arrives after that.
//!
//! No Node twin: this crate has none (see `lib.rs`).

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Identity {
    /// The application's `identifier`: the window class on Linux.
    pub identifier: Option<String>,
    /// The application's `productName`: what a taskbar group and a tray item read.
    pub product_name: Option<String>,
}

/// Reads `--identifier <value>` and `--product-name <value>` (each also as `--name=value`).
/// Anything else is refused so a mistyped option is not silently ignored.
pub fn parse<I: IntoIterator<Item = String>>(args: I) -> Result<Identity, String> {
    let mut identity = Identity::default();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let (name, inline) = match arg.split_once('=') {
            Some((name, value)) => (name.to_owned(), Some(value.to_owned())),
            None => (arg, None),
        };
        let slot = match name.as_str() {
            "--identifier" => &mut identity.identifier,
            "--product-name" => &mut identity.product_name,
            other => return Err(format!("unknown argument '{other}'")),
        };
        let value = match inline {
            Some(value) => value,
            None => args.next().ok_or_else(|| format!("'{name}' needs a value"))?,
        };
        if value.is_empty() {
            return Err(format!("'{name}' is empty"));
        }
        *slot = Some(value);
    }
    Ok(identity)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn reads_both_spellings() {
        let identity = parse(args(&["--identifier", "run.telo.x", "--product-name=My App"])).unwrap();
        assert_eq!(identity, Identity { identifier: Some("run.telo.x".into()), product_name: Some("My App".into()) });
        assert_eq!(parse(args(&[])).unwrap(), Identity::default());
    }

    #[test]
    fn refuses_unknown_missing_and_empty() {
        assert!(parse(args(&["--bogus"])).is_err());
        assert!(parse(args(&["--identifier"])).is_err());
        assert!(parse(args(&["--identifier="])).is_err());
    }
}
