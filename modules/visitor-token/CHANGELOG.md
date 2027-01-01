# Changelog

## 0.2.0 - 2026-12-31
### Added
* Visitors who are not signed in keep one identity: `VisitorToken.Issue` mints and renews a signed token under a budget, `VisitorToken.Verifier` accepts it and `VisitorToken.isVisitor` recognises them.
