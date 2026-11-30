# Changelog

## 0.2.0 - 2026-11-29
### Added
* The image build carries the CEL function catalog's data, which the built-in vocabulary is now rendered from.
### Security
* The image installs the Debian security updates published since its base image was built, among them the linux-pam fix for CVE-2025-6020.

## 0.1.4 - 2026-11-24
### Security
* The image carries npm 11's latest release, whose bundled undici and brace-expansion are fixed.

## 0.1.3 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.1.1 - 2026-11-15
### Fixed
* The image is built from only the files it uses: a `Dockerfile.dockerignore` beside the Dockerfile admits the workspace packages it installs and the inputs of the root `prepare`, and the install is filtered to this image's packages.
