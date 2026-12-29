# Changelog

## 0.2.3 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.2.2 - 2026-12-05
### Security
* Upgraded re2js to 2.8.7, fixing GHSA-gg6h-894w-4m9c (quadratic-time matching in its lookbehind mode, which Telo never enables). Its RE2 parser now refuses a pattern that compiles to more than 1,398,101 instructions (previously 3,355,443) as `expression too large`; the Rust CEL engine holds the same limit.

## 0.2.0 - 2026-11-24
### Added
* New module HttpSignature: the shared grammar of signed HTTP requests (RFC 9421 signature base, Signature-Input and Signature fields, Content-Digest, webhook base parts) as code a transport calls with a plain request description, and the HttpSignature.BasePart shape.
