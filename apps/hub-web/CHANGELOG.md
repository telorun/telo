# Changelog

## 0.6.0 - 2026-12-31
### Added
* A Purpose filter (`?purpose=`) in the catalogue, with a count of the examples and starters a listing leaves out.
  - Category and publisher lists follow the chosen purpose.
  - A category or publisher that only examples or starters have opens under that purpose.
  - A category the chosen purpose or type holds nothing of shows an empty listing instead of an error.

## 0.5.0 - 2026-12-23
### Added
* Install the site from the hub-web Helm chart (oci://ghcr.io/telorun/charts/hub-web), with hubApiOrigin and an ingress or httpRoute host.
### Fixed
* The hub web image's build context no longer admits the removed authoring-primer staging script, and its README no longer links the Studio directory.

## 0.4.0 - 2026-12-21
### Added
* The hub site shows each kind's role, read from the hub API's `role`, and needs a hub release that sends it.

## 0.3.2 - 2026-12-16
### Fixed
* The registration status client no longer reads a nextAttemptAt field; a failed module is read again when its digest, the ingest revision or the hub version changes.

## 0.3.0 - 2026-12-07
### Added
* An application's ports on a module page show their transport and exposure.

## 0.2.1 - 2026-12-05
### Security
* react-router is updated to 7.18.5, which fixes an unauthenticated denial of service (CVE-2026-139995).
* The image no longer ships npm, npx, corepack or yarn. The service runs `node` alone, and the package managers it never ran carried the node-tar advisories in npm's bundled tar, which no npm release fixes yet.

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
