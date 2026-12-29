# Changelog

## 0.3.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.2 - 2026-12-20
### Fixed
* The documentation's example applications name the resource a boot entry invokes with `!ref`, so they no longer fail `telo check` with `INVALID_REFERENCE`.

## 0.2.0 - 2026-11-22
### Added
* New module osv with the Osv.Query kind: looks up known vulnerabilities for components given as package URLs and exact versions, returning each component's advisories and whether its package type is matched by version; fails with ADVISORY_LOOKUP_FAILED when the database gives no answer.
* Osv.Query takes an optional vcs: { url, revision } on each component — the git repository and commit embedded code is built from — and echoes it; such a component is checked by its commit when the database records the repository, its advisories name the fixing commits, and every advisory says whether the version or the commit matched it (matchedBy).
