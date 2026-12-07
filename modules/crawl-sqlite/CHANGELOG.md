# Changelog

## 0.2.0 - 2026-12-07
### Added
* A SQLite wiring for the crawl module: one import gives a crawler its frontier and state in a file inside a durable directory, plus a target that creates the tables, so a crawl on one machine resumes after a restart.
