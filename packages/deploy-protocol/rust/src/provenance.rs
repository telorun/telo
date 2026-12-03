/// A repository's URL without its credentials: the user information of an `http` or `https` URL, the
/// password of any other. Text that is no such URL (`git@host:path`, a local path) holds none.
pub fn without_credentials(repository: &str) -> String {
    let Some((scheme, rest)) = repository.split_once("://") else { return repository.to_owned() };
    let named = scheme.starts_with(|letter: char| letter.is_ascii_alphabetic())
        && scheme.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"+.-".contains(&byte));
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let Some(at) = authority.rfind('@').filter(|_| named) else { return repository.to_owned() };
    let user = authority[..at].split(':').next().unwrap_or("");
    let rest = &rest[at + 1..];
    let web = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
    if web || user.is_empty() {
        format!("{scheme}://{rest}")
    } else {
        format!("{scheme}://{user}@{rest}")
    }
}
