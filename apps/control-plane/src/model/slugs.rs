//! Slugs derived from names, and the labels addresses are made of. No Node twin.

use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use crate::error::Failure;
use crate::random::random;

const SLUG_LENGTH: usize = 63;
const LABEL_LENGTH: usize = 24;
const RANDOM_LENGTH: usize = 6;
/// What of the stage's slug stays readable beside a long app's.
const STAGE_LENGTH: usize = 6;

/// The slug of a name nobody gave one for.
pub fn slug_of(name: &str, fallback: &str) -> String {
    let mut slug = String::new();
    for letter in name.nfkd().filter(|letter| !is_combining_mark(*letter)).flat_map(char::to_lowercase) {
        if letter.is_ascii_lowercase() || letter.is_ascii_digit() {
            slug.push(letter);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
        if slug.len() >= SLUG_LENGTH {
            break;
        }
    }
    match slug.trim_matches('-') {
        "" => fallback.to_owned(),
        slug => slug.to_owned(),
    }
}

/// `<app>-<stage>-<random>`, at most 24 characters; `--` is kept for what is put after a label.
pub fn label_of(app_slug: &str, stage_slug: &str, random: &str) -> String {
    let single = |slug: &str| slug.split('-').filter(|part| !part.is_empty()).collect::<Vec<_>>().join("-");
    let cut =
        |slug: &str, length: usize| slug.get(..length.min(slug.len())).unwrap_or("").trim_end_matches('-').to_owned();
    let room = LABEL_LENGTH - RANDOM_LENGTH - 2;
    let app = single(app_slug);
    let stage = cut(&single(stage_slug), STAGE_LENGTH.max(room.saturating_sub(app.len())));
    format!("{}-{stage}-{random}", cut(&app, room - stage.len()))
}

/// Six letters and digits, evenly.
pub fn label_random() -> Result<String, Failure> {
    random_label(RANDOM_LENGTH)
}

/// `length` letters and digits, evenly.
pub fn random_label(length: usize) -> Result<String, Failure> {
    const ALPHABET: &[u8; 36] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    const EVEN: u8 = 252;
    let mut text = String::with_capacity(length);
    while text.len() < length {
        for byte in random::<16>()?.into_iter().filter(|byte| *byte < EVEN) {
            if text.len() < length {
                text.push(char::from(ALPHABET[usize::from(byte) % ALPHABET.len()]));
            }
        }
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_has_a_slug() {
        for (name, slug) in [("My Shop", "my-shop"), ("Café Élan!", "cafe-elan"), ("日本", "x"), ("--a--", "a")] {
            assert_eq!(slug_of(name, "x"), slug);
        }
        assert!(slug_of(&"a ".repeat(100), "x").len() <= 63);
    }

    #[test]
    fn a_label_is_at_most_24_characters() {
        assert_eq!(label_of("shop", "production", "abc123"), "shop-production-abc123");
        assert_eq!(label_of("a-very-long-application", "production", "abc123"), "a-very-lon-produc-abc123");
        assert_eq!(label_of("a--b", "s--t", "abc123"), "a-b-s-t-abc123");
        for app in ["a", "a-very-long-application-name"] {
            for stage in ["s", "a-very-long-stage-name"] {
                let label = label_of(app, stage, &label_random().unwrap());
                assert!(label.len() <= 24 && !label.contains("--"), "{label}");
            }
        }
    }
}
