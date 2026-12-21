# Changelog

## 0.3.0 - 2026-12-21
### Added
* Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.0 - 2026-12-07
### Added
* Adds the url module: Url.Normalize, a function kind that rewrites a URL to a canonical form (RFC 3986 section 6.2.2 normalization over WHATWG parsing, fragment removal, RE2 query.keep and query.remove on parameter names, query sorting), and the ready-made Url.normalize instance.
