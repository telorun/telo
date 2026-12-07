//! The intermediate a machine's edge issues from for its base domains, signed by the authority the control plane's
//! tokens name, so a client that pins that authority verifies the machine's hosts too. No Node twin.

use crate::bounds::{CERTIFICATES_BYTES, HOSTS, SIGNING_REQUEST_CHARACTERS};
use crate::common::host_pattern;
use crate::shape::{list, objects, text, text_of, Text};

/// The word of `features` both sides announce (§9): an agent says the request for its edge's intermediate, and a
/// control plane answers the intermediate it signed.
pub const EDGE_INTERMEDIATE_FEATURE: &str = "edgeIntermediate";

const BEGIN: &str = "-----BEGIN CERTIFICATE REQUEST-----";
const END: &str = "-----END CERTIFICATE REQUEST-----";

/// One PKCS #10 request as PEM; what it says is the control plane's to verify.
pub(crate) fn signing_request() -> Text {
    text_of("a certificate signing request (PEM)", SIGNING_REQUEST_CHARACTERS, |text| {
        text.starts_with(BEGIN) && text.trim_end().ends_with(END) && text.matches(BEGIN).count() == 1
    })
}

objects! {
    /// What a machine's edge issues from for the hosts below its target's base domains.
    pub struct EdgeIntermediate {
        /// The intermediate (PEM), for the key of the machine's own request, constrained to `domains`.
        certificate: String = "certificate", text(1, CERTIFICATES_BYTES);
        /// The authority that signed it (PEM): the certificate new tokens name.
        issuer: String = "issuer", text(1, CERTIFICATES_BYTES);
        /// The target's base domains, the only names it signs for, each with every name below it.
        domains: Vec<String> = "domains", list(HOSTS, host_pattern());
    }
}
