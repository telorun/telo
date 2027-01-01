# Changelog

## 0.4.0 - 2026-12-31
### Added
* An export the endpoint refuses or fails is reported on its request's record with the error, and no longer on a second line of its own.

## 0.3.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.0 - 2026-12-07
### Added
* A new otlp-receiver module: OTLPReceiver.HttpEndpoint is a mount serving POST /v1/metrics (OTLP/HTTP, protobuf or JSON, optionally gzipped) into a Metrics.Store, bounding the body, reporting partial_success for points a store refused and answering 503 with Retry-After while the store fails, so a retried export is stored once.
* A series is stored under the job and instance its resource names (service.namespace/service.name and service.instance.id), and the resource's other attributes become one target_info series, so replicas that send a unique service.instance.id never merge into one series; the docs say how job, instance and target_info are derived.
