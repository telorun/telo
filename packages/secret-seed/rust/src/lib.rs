//! The secret seed: 32 random bytes from which a Telo host derives the generated secrets of the
//! applications it runs. The twin of `@telorun/secret-seed`, whose README is the specification and
//! whose `conformance/` both run.

#![forbid(unsafe_code)]

mod seed_derivation;
mod seed_encoding;
mod seed_file;

pub use seed_derivation::derive_child_seed;
pub use seed_encoding::{
    decode_secret_seed, encode_secret_seed, generate_secret_seed, SecretSeed, SecretSeedError, SecretSeedSource,
    SECRET_SEED_BYTES,
};
pub use seed_file::{read_or_create_secret_seed_file, SecretSeedFileError, SECRET_SEED_FILE_NAME};
