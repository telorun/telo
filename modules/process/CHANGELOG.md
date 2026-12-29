# Changelog

## 0.2.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.2.0 - 2026-12-26
### Added
* `Process.Instance` runs a local program beside an application, waits for its ports, restarts it when it exits and ends its processes with the application.
