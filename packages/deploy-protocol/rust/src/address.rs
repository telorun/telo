use telorun_service_address::{normalize_address, InvalidAddressError};
use url::Url;

/// Where a control plane at `address` says what it is: the well-known segment before its path.
pub fn discovery_url(address: &str) -> Result<String, InvalidAddressError> {
    let normalized = normalize_address(address)?;
    let url = Url::parse(&normalized).expect("a normalized address is a URL");
    let path = url.path();
    let path = path.strip_suffix('/').unwrap_or(path);
    Ok(format!("{}/.well-known/telo-deploy{path}", url.origin().ascii_serialization()))
}

/// Whether `url` is of the address's origin, as a generation's `url` must be.
pub fn shares_origin(address: &str, url: &str) -> bool {
    match (normalize_address(address).map(|normalized| Url::parse(&normalized)), Url::parse(url)) {
        (Ok(Ok(of_address)), Ok(url)) => url.origin() == of_address.origin(),
        _ => false,
    }
}
