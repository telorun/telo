# Changelog

## 0.2.0 - 2026-12-07
### Added
* A PostgreSQL wiring for the crawl module: one import over a connection gives a crawler its frontier and state, plus a target that creates the tables, so crawler replicas share one frontier and a crawl resumes after a restart.
