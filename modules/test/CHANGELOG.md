# Changelog

## 0.17.3 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.17.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.16.0 - 2026-12-20
### Added
* Requires the telo release whose kernel-clock waits keep an application running; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME instead of ending mid-wait.
### Fixed
* Waits, timeouts and retries run on the application clock (ctx.clock), so a host stepping its time drives them, and housekeeping timers never keep a finished app alive.

## 0.15.0 - 2026-12-13
### Added
* A suite takes reporters, called once each when the run ends, also when no tests are found or the run is cancelled, with the run as a Test.SuiteResult: the tests, each failed one with its failure, one-line cause and the last 64 KiB of its output. Test.JUnitReporter writes one JUnit XML file per run (file, a host path or null for none) that GitLab, Jenkins and others show; Test.GitHubActionsReporter annotates failed tests at the failing line, within GitHub's ten annotations per step, and fills the job summary, and writes nothing outside GitHub Actions. A FAIL line carries its cause, a multi-test run repeats every failure under the counts, a failing reporter fails the suite with ERR_TEST_REPORTER_FAILED, and a cancelled suite cancels its running tests and still reports.
* Test.Suite takes isolation: process to run each test in an OS process of its own; under either isolation concurrency defaults to the available cores minus one, at least 1.
* Test.Suite takes shard: "<index>/<total>" (1-based, each part at most nine digits), running one slice of the sorted discovered tests so parallel CI jobs split a run; an index above the total is refused by telo check when written literally (rule TEST_SHARD_INDEX_OUT_OF_RANGE) and at run when computed (ERR_TEST_SHARD_INDEX_OUT_OF_RANGE), an empty slice passes, and Test.SuiteResult carries shard { index, total, discovered } when sharded.
### Fixed
* A Test.Suite with no concurrency fails when the host reports no core count, instead of running none of its tests and reporting an empty run.

## 0.14.2 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.14.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.14.0 - 2026-11-01
### Added
* Test.Suite fails with a non-zero exit when it discovers no tests, so a mistyped include or filter cannot pass as green; set allowEmpty: true to accept an empty run. The repository's own test suites take --allow-empty.

## 0.13.1 - 2026-10-23
### Fixed
* Test.Suite accepts a 'concurrency' supplied as a 64-bit integer — what any !cel integer expression produces — instead of failing with a BigInt conversion error.

## 0.13.0 - 2026-10-14
### Added
* Test.Suite.env: environment variables every test manifest runs with, evaluated at startup so a value may be computed from another resource, such as the address of a database the suite's application started. It wins over the forwarded host environment and the tests' env files.

## 0.12.1 - 2026-10-08
### Fixed
* Test discovery no longer walks directories it will discard: a directory an exclude pattern rules out whole (dir/** or dir/), and every node_modules, .git and .telo directory, is skipped instead of being listed and then filtered. The selected tests are unchanged; a suite over a checkout holding other worktrees starts in milliseconds instead of a minute.

## 0.12.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.11.0 - 2026-09-24
### Added
* Test.Suite fields `include`, `exclude`, `filter` and `concurrency` now take CEL evaluated at startup, so the suite application decides which of them the command line sets: a `variables:` entry bound with `arg:`, passed in as `!cel "variables.include"`. Breaking for a suite relying on the controller reading the command line itself — `--filter`, `-f` and the bare positional filter work only once the suite application declares them.

## 0.10.2 - 2026-08-16
### Fixed
* Controllers ship as one bundle per module, selected by PURL fragment, and a module-owned library is resolved at load through the import graph instead of being copied into each dependent's bundle. A shared source file compiled into two bundles was two module scopes, so state a module kept beside its instances silently became two of them.
* Paths emitted into manifest data use `/` separators on every host. `Fs.DirectoryListing`'s `entries[].path`, `Fs.TreeSnapshot`'s `files[].path` and `Test.Suite`'s test labels were built with `path.relative` and left unnormalized, so on Windows they came back as `a\b.txt` — a CEL filter like `f.path == 'a/b.txt'` matched on Linux and silently found nothing there. Inputs are unchanged and still accept either separator.

## 0.10.0 - 2026-08-09
### Added
* metadata.name is now Test, so the module contributes its kinds under the `Test.<Kind>` canonical prefix instead of `test.<Kind>` — a name rather than a slug, in the PascalCase form the manifest grammar asks for. Importers are unaffected: a kind is always written through the import alias the consumer picks (`<Alias>.<Kind>`), and the `exports.kinds` list is unchanged. Only a manifest that names the canonical `<module>.<Kind>` form directly — a legacy bare-string `x-telo-ref`, or a diagnostic matched by its text — sees the new prefix.## 0.9.0 - 2026-08-01
### Added
* The controller now ships inside the module artifact as a bundle (pkg:telo/local/js) instead of being fetched from npm at load. Importing this module needs no npm registry at run time, and its version is a single number again: metadata.version. The kernel builds the controller from source while the module is a working copy, so a checkout needs no build step.## 0.8.2 - 2026-08-01
### Fixed
* Update controller @telorun/test to 0.5.2.## 0.8.1 - 2026-07-31
### Fixed
* Update controller @telorun/test to 0.5.1.## 0.8.0 - 2026-07-30
### Added
* Update controller @telorun/test to 0.5.0.## 0.7.3 - 2026-07-29
### Fixed
* Update controller @telorun/test to 0.4.58.## 0.7.2 - 2026-07-29
### Fixed
* Update controller @telorun/test to 0.4.57.## 0.7.1 - 2026-07-27
### Fixed
* Update controller @telorun/test to 0.4.56.## 0.7.0 - 2026-07-27
### Added
* Drop `metadata.namespace`. A module's location is the ref it is published under, never anything it declares about itself, and nothing reads the field any more.
### Fixed
* Update controller @telorun/test to 0.4.55.## 0.6.8 - 2026-07-27
### Fixed
* Update controller @telorun/test to 0.4.54.
* Rewrite the library and kind descriptions for the hub's semantic search: each one now states what it does in a single paragraph, without kind names, references to the modules that implement it, or wording that only made sense against the module's history. The README is corrected alongside: reference and CEL syntax the analyzer no longer accepts, unpinned version tags, and examples that named fields or kinds that do not exist.
Declare `metadata.categories` — the domain labels the hub groups its browse view by and the editor filters its resource picker with.## 0.6.7 - 2026-07-27
### Fixed
* Update controller @telorun/test to 0.4.53.## 0.6.6 - 2026-07-25
### Fixed
* Update controller @telorun/test to 0.4.52.## 0.6.5 - 2026-07-23
### Fixed
* Update controller @telorun/test to 0.4.51.## 0.6.4 - 2026-07-22
### Fixed
* Update controller @telorun/test to 0.4.50.## 0.6.3 - 2026-07-21
### Fixed
* Update controller @telorun/test to 0.4.49.## 0.6.2 - 2026-07-20
### Fixed
* Update controller @telorun/test to 0.4.48.## 0.6.1 - 2026-07-19
### Fixed
* Update controller @telorun/test to 0.4.47.## 0.6.0 - 2026-07-19
### Added
* Declare repository and license in module metadata, published as org.opencontainers.image.* annotations on OCI.
### Fixed
* Update controller @telorun/test to 0.4.46.## 0.5.5 - 2026-07-18
### Fixed
* Update controller @telorun/test to 0.4.45.## 0.5.4 - 2026-07-18
### Fixed
* Update controller @telorun/test to 0.4.44.## 0.5.3 - 2026-07-17
### Fixed
* Update controller @telorun/test to 0.4.43.## 0.5.2 - 2026-07-14
### Fixed
* Update controller @telorun/test to 0.4.42.## 0.5.1 - 2026-07-14
### Fixed
* Update controller @telorun/test to 0.4.41.## 0.5.0 - 2026-07-12
### Added
* Describe exported resource kinds via metadata.description for semantic discovery.
### Fixed
* Update controller @telorun/test to 0.4.40.## 0.4.39 - 2026-07-10
### Fixed
* Update controller @telorun/test to 0.4.39.## 0.4.38 - 2026-07-09
### Fixed
* Update controller @telorun/test to 0.4.38.## 0.4.37 - 2026-07-06
### Fixed
* Update controller @telorun/test to 0.4.37.## 0.4.36 - 2026-07-05
### Fixed
* Update controller @telorun/test to 0.4.36.## 0.4.35 - 2026-06-28
### Fixed
* Update controller @telorun/test to 0.4.35.## 0.4.34 - 2026-06-26
### Fixed
* Update controller @telorun/test to 0.4.34.## 0.4.33 - 2026-06-24
### Fixed
* Update controller @telorun/test to 0.4.33.## 0.4.32 - 2026-06-23
### Fixed
* Update controller @telorun/test to 0.4.32.## 0.4.31 - 2026-06-21
### Fixed
* Update controller @telorun/test to 0.4.31.## 0.4.30 - 2026-06-20
### Fixed
* Update controller @telorun/test to 0.4.30.## 0.4.29 - 2026-06-20
### Fixed
* Update controller @telorun/test to 0.4.29.## 0.4.28 - 2026-06-20
### Fixed
* Update controller @telorun/test to 0.4.28.## 0.4.27 - 2026-06-20
### Fixed
* Update controller @telorun/test to 0.4.27.## 0.4.26 - 2026-06-18
### Fixed
* Update controller @telorun/test to 0.4.26.## 0.4.25 - 2026-06-16
### Fixed
* Update controller @telorun/test to 0.4.25.## 0.4.24 - 2026-06-15
### Fixed
* Update controller @telorun/test to 0.4.24.## 0.4.23 - 2026-06-15
### Fixed
* Update controller @telorun/test to 0.4.23.## 0.4.22 - 2026-06-14
### Fixed
* Update controller @telorun/test to 0.4.22.## 0.4.21 - 2026-06-14
### Fixed
* Update controller @telorun/test to 0.4.21.## 0.4.20 - 2026-06-13
### Fixed
* Update controller @telorun/test to 0.4.20.## 0.4.19 - 2026-06-13
### Fixed
* Update controller @telorun/test to 0.4.19.## 0.4.18 - 2026-06-11
### Fixed
* Update controller @telorun/test to 0.4.18.## 0.4.17 - 2026-06-11
### Fixed
* Update controller @telorun/test to 0.4.17.## 0.4.16 - 2026-06-10
### Fixed
* Update controller @telorun/test to 0.4.16.## 0.4.15 - 2026-06-08
### Fixed
* Update controller @telorun/test to 0.4.15.## 0.4.14 - 2026-06-07
### Fixed
* Update controller @telorun/test to 0.4.14.## 0.4.13 - 2026-06-07
### Fixed
* Update controller @telorun/test to 0.4.13.## 0.4.12 - 2026-06-07
### Fixed
* Update controller @telorun/test to 0.4.12.## 0.4.11 - 2026-06-06
### Fixed
* Update controller @telorun/test to 0.4.11.## 0.4.10 - 2026-06-06
### Fixed
* Update controller @telorun/test to 0.4.10.## 0.4.9 - 2026-06-06
### Fixed
* Update controller @telorun/test to 0.4.9.## 0.4.8 - 2026-06-05
### Fixed
* Update controller @telorun/test to 0.4.8.## 0.4.7 - 2026-06-05
### Fixed
* Update controller @telorun/test to 0.4.7.## 0.4.6 - 2026-06-04
### Fixed
* Update controller @telorun/test to 0.4.6.## 0.4.5 - 2026-06-03
### Fixed
* Update controller @telorun/test to 0.4.5.## 0.4.4
