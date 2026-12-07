# Changelog

## 0.3.0 - 2026-12-07
### Added
* A /v1 session port mapping now carries the application protocol as `protocol` (`http`, `https`, `grpc`, `mqtt`, ...) with required `transport` (`tcp` | `udp`) and `exposure` (`network` | `local`); a mapping without them is still read with the old meaning (its `protocol` as the transport, `tcp` meaning `http`, exposure `network`). This changes what `protocol` means for implementers of the contract.

## 0.2.0 - 2026-12-05
### Added
* `openUrlPort(url)`, the port of the app's own machine a URL names: the rule deciding the `port` and `reach` of an `openUrl` event, which the README now states.
* The `openUrl` event gains `reach: "public"`: the URL is an address this runner serves the session on, `port` is the port behind it, and a client opens it as written. `reach` is decided once every port change announced before the request is routed or has failed, or 10 seconds have passed since it was announced, judged then by what is served. A client treats a `reach` it does not know as `external`.

## 0.1.1 - 2026-11-29
### Fixed
* The README says how a run that went away with its workload is reported, and that the workspace routes answer 409 session_busy while the workload is being removed or replaced.

## 0.1.0 - 2026-11-22
### Added
* New package: the runner's client-facing /v1 contract — a normative README, runner-protocol-schema.json holding every request, response, event and error shape, and matching TypeScript types — including the share routes (features.shares, POST/GET /v1/shares, DELETE /v1/shares/{id}), whose name and application are at most 512 characters. The README links the share tunnel's protocol spec. It has no dependencies.
