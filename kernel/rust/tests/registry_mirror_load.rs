//! A load with a malformed mirror setting is refused before anything is read.
//!
//! Its own test binary, because the settings are read from the process environment and no
//! other test may observe them set.

use telo_kernel::Kernel;

#[test]
fn a_malformed_mirror_setting_refuses_the_load() {
    for (name, value, code) in [
        ("TELO_OCI_MIRRORS", "ghcr.example", "ERR_OCI_MIRRORS_INVALID"),
        ("TELO_SOURCE_MIRROR", "mirror.example", "ERR_SOURCE_MIRROR_INVALID"),
    ] {
        std::env::set_var(name, value);
        let refusal = Kernel::new().load("/nonexistent/telo.yaml").expect_err(name);
        assert_eq!(refusal.code, code);
        std::env::remove_var(name);
    }
}
