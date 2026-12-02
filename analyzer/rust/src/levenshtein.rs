//! Classic Wagner-Fischer Levenshtein distance. Mirrors
//! `../../nodejs/src/levenshtein.ts`. [`distance`] counts characters (the identifiers it
//! compares are ASCII); [`distance_utf16`] counts UTF-16 code units, the units Node's
//! `charCodeAt` compares, for text an author may write anything in.

pub fn distance(a: &str, b: &str) -> usize {
    if a == b {
        return 0;
    }
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    units_distance(&a, &b)
}

/// The distance in UTF-16 code units, as Node measures it.
pub fn distance_utf16(a: &str, b: &str) -> usize {
    if a == b {
        return 0;
    }
    let (a, b): (Vec<u16>, Vec<u16>) = (a.encode_utf16().collect(), b.encode_utf16().collect());
    units_distance(&a, &b)
}

fn units_distance<T: PartialEq>(a: &[T], b: &[T]) -> usize {
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    // `b` is the shorter string so the row buffer stays small.
    let (a, b) = if a.len() < b.len() { (b, a) } else { (a, b) };
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut curr = vec![0; b.len() + 1];
    for i in 1..=a.len() {
        curr[0] = i;
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            curr[j] = (curr[j - 1] + 1).min(prev[j] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_edits() {
        assert_eq!(distance("Self.Thng", "Self.Thing"), 1);
        assert_eq!(distance("", "abc"), 3);
        assert_eq!(distance("kitten", "sitting"), 3);
    }

    #[test]
    fn counts_utf16_units_as_node_does() {
        // One astral character is two UTF-16 units.
        assert_eq!(distance("a", "a\u{1F600}"), 1);
        assert_eq!(distance_utf16("a", "a\u{1F600}"), 2);
    }
}
