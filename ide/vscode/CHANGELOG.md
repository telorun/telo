# Changelog

## 0.23.0 - 2027-01-02
### Added
* Breaking: a need is read as `needs.<name>`, not `resources.<name>`; the editor completes, hovers, colours and jumps to the definition of `needs`, and rename offers no need.

## 0.18.0 - 2026-12-21
### Added
* The extension shows a kind's role instead of its capability and completes the declarable roles at a declaration's `extends:`.

## 0.12.0 - 2026-11-29
### Fixed
* The extension's description says what Telo is for: a runtime for business applications, with their screens, APIs and processes declared in YAML.

## 0.9.0 - 2026-11-22
### Fixed
* The extension reports exactly its telo version instead of a development build identity (`0.138.0+unreleased`), and a release that moves the telo line no longer leaves a needless extension patch behind it: the shipped extension is built from sources at the version the release records, not from a build made before the version moved.

## 0.8.0 - 2026-11-19
### Added
* Released under the MIT license instead of the Sustainable Use License: the published artifact declares MIT and carries the MIT license text. Earlier releases keep the license they were published under.

## 0.7.1 - 2026-11-16
### Fixed
* The extension is published again: its release build failed on a clean checkout, so 0.7.0 was tagged but never shipped as a .vsix or to the Marketplace. This version ships it.

## 0.7.0 - 2026-11-15
### Fixed
* The shipped `.vsix` embeds the exact published version of the language engine it bundles, and its payload is exactly the file set `vsce` packages.

## 0.6.9

### Patch Changes

- Updated dependencies [4f3d623]
- Updated dependencies [330c28e]
  - @telorun/kernel@0.136.0

## 0.6.8

### Patch Changes

- Updated dependencies [07c52fa]
- Updated dependencies [c89d295]
- Updated dependencies [c89d295]
- Updated dependencies [2189641]
- Updated dependencies [b7fc7f2]
  - @telorun/kernel@0.135.0

## 0.6.7

### Patch Changes

- Updated dependencies [b1a4cb7]
- Updated dependencies [1a2bc03]
  - @telorun/kernel@0.134.0

## 0.6.6

### Patch Changes

- Updated dependencies [0c63ff5]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [93ef2a4]
- Updated dependencies [0d833e3]
  - @telorun/kernel@0.133.0

## 0.6.6-rc.0

### Patch Changes

- Updated dependencies [0c63ff5]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [0d833e3]
- Updated dependencies [93ef2a4]
- Updated dependencies [0d833e3]
  - @telorun/kernel@0.133.0-rc.0

## 0.6.5

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- e457b1a: The README links into the repository are relative paths, resolved to the release tag when the package is packed, instead of absolute links pinned to `main`.
- Updated dependencies [1bcbfd7]
- Updated dependencies [e457b1a]
- Updated dependencies [e457b1a]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [ba2e682]
  - @telorun/kernel@0.132.0
  - @telorun/editor-protocol@0.3.1
  - @telorun/language-host@0.4.1

## 0.6.5-rc.0

### Patch Changes

- e457b1a: A published package's README and markdown links to files in the repository are rewritten to the git tag of the release run that publishes it (`v<version>`, or `packages-<x.y>-<n>`) when it is packed, instead of pointing at whichever ref a reader's browser happens to resolve them against. Source files are left as written.
- e457b1a: The README links into the repository are relative paths, resolved to the release tag when the package is packed, instead of absolute links pinned to `main`.
- Updated dependencies [1bcbfd7]
- Updated dependencies [e457b1a]
- Updated dependencies [e457b1a]
- Updated dependencies [e457b1a]
- Updated dependencies [ba2e682]
- Updated dependencies [ba2e682]
  - @telorun/kernel@0.132.0-rc.0
  - @telorun/editor-protocol@0.3.1-rc.0
  - @telorun/language-host@0.4.1-rc.0

## 0.6.4

### Patch Changes

- @telorun/kernel@0.131.0

## 0.6.3

### Patch Changes

- Updated dependencies [6aa9a85]
- Updated dependencies [2ee5ef4]
- Updated dependencies [ba87b7a]
  - @telorun/kernel@0.130.0

## 0.6.2

### Patch Changes

- Updated dependencies [b9f2b23]
- Updated dependencies [a16bc53]
- Updated dependencies [a16bc53]
- Updated dependencies [bfc0827]
  - @telorun/kernel@0.129.0

## 0.6.1

### Patch Changes

- Updated dependencies [9013d2b]
  - @telorun/kernel@0.128.0

## 0.6.0

### Minor Changes

- 614124e: Add `telo format`: rewrites manifests to the canonical layout (scalar lists and small scalar maps in flow style, everything else untouched), with `--check` for CI. The language server answers document formatting with the same engine and the VS Code extension turns format-on-save on for Telo manifests.

### Patch Changes

- @telorun/kernel@0.127.0

## 0.5.31

### Patch Changes

- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
- Updated dependencies [9c17f98]
- Updated dependencies [769b40d]
  - @telorun/kernel@0.126.0
  - @telorun/editor-protocol@0.3.0
  - @telorun/language-host@0.4.0

## 0.5.30

### Patch Changes

- @telorun/kernel@0.125.1

## 0.5.29

### Patch Changes

- Updated dependencies [8a09248]
  - @telorun/kernel@0.125.0

## 0.5.28

### Patch Changes

- @telorun/kernel@0.124.0

## 0.5.27

### Patch Changes

- @telorun/kernel@0.123.1

## 0.5.26

### Patch Changes

- Updated dependencies [3a59a93]
- Updated dependencies [3a59a93]
- Updated dependencies [da3791b]
- Updated dependencies [da3791b]
  - @telorun/kernel@0.123.0

## 0.5.25

### Patch Changes

- Updated dependencies [327907c]
- Updated dependencies [76a2de5]
- Updated dependencies [76a2de5]
  - @telorun/kernel@0.122.0

## 0.5.24

### Patch Changes

- Updated dependencies [adf4eae]
- Updated dependencies [ad5633d]
- Updated dependencies [a6d17ff]
- Updated dependencies [a6d17ff]
- Updated dependencies [ad5633d]
- Updated dependencies [062d4d0]
- Updated dependencies [b9e6234]
- Updated dependencies [062d4d0]
- Updated dependencies [b9e6234]
- Updated dependencies [a6d17ff]
- Updated dependencies [832f24b]
- Updated dependencies [832f24b]
- Updated dependencies [a6d17ff]
- Updated dependencies [84f7424]
- Updated dependencies [a6d17ff]
- Updated dependencies [a6d17ff]
  - @telorun/kernel@0.121.0
  - @telorun/editor-protocol@0.2.0
  - @telorun/language-host@0.3.0

## 0.5.23

### Patch Changes

- Updated dependencies [f59cacb]
  - @telorun/kernel@0.120.1

## 0.5.22

### Patch Changes

- Updated dependencies [cc1a84e]
  - @telorun/kernel@0.120.0

## 0.5.21

### Patch Changes

- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
- Updated dependencies [63c81d0]
  - @telorun/kernel@0.119.0

## 0.5.20

### Patch Changes

- Updated dependencies [8d2a6a7]
- Updated dependencies [ae999ff]
  - @telorun/kernel@0.118.0

## 0.5.19

### Patch Changes

- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [972e899]
- Updated dependencies [f3071ab]
  - @telorun/kernel@0.117.0

## 0.5.18

### Patch Changes

- Updated dependencies [f72827b]
  - @telorun/kernel@0.116.0

## 0.5.17

### Patch Changes

- Updated dependencies [091f35d]
  - @telorun/kernel@0.115.2

## 0.5.16

### Patch Changes

- @telorun/kernel@0.115.1

## 0.5.15

### Patch Changes

- @telorun/kernel@0.115.0

## 0.5.14

### Patch Changes

- Updated dependencies [4761218]
  - @telorun/kernel@0.114.0

## 0.5.13

### Patch Changes

- Updated dependencies [2aec2f7]
- Updated dependencies [2aec2f7]
  - @telorun/kernel@0.113.0

## 0.5.12

### Patch Changes

- Updated dependencies [71da112]
  - @telorun/kernel@0.112.0

## 0.5.11

### Patch Changes

- Updated dependencies [587220a]
  - @telorun/editor-protocol@0.1.1
  - @telorun/language-host@0.2.1
  - @telorun/kernel@0.111.0

## 0.5.10

### Patch Changes

- Updated dependencies [9254474]
  - @telorun/kernel@0.110.0

## 0.5.9

### Patch Changes

- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
- Updated dependencies [3fe9d3d]
  - @telorun/kernel@0.109.0
  - @telorun/language-host@0.2.0

## 0.5.8

### Patch Changes

- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
- Updated dependencies [8c94cc0]
  - @telorun/kernel@0.108.0

## 0.5.7

### Patch Changes

- Updated dependencies [789a410]
- Updated dependencies [ced88ae]
- Updated dependencies [ced88ae]
- Updated dependencies [789a410]
- Updated dependencies [e620eef]
  - @telorun/kernel@0.107.0

## 0.5.6

### Patch Changes

- Updated dependencies [f37047a]
  - @telorun/kernel@0.106.0

## 0.5.5

### Patch Changes

- Updated dependencies [57045e6]
  - @telorun/kernel@0.105.0

## 0.5.4

### Patch Changes

- Updated dependencies [4641afc]
- Updated dependencies [4641afc]
  - @telorun/kernel@0.104.0

## 0.5.3

### Patch Changes

- @telorun/kernel@0.103.2

## 0.5.2

### Patch Changes

- @telorun/kernel@0.103.1

## 0.5.1

### Patch Changes

- @telorun/kernel@0.103.0

## 0.5.0

### Minor Changes

- eadb75a: Changed: the extension is an LSP client over `@telorun/language-host`. Every diagnostic and language feature comes from the engine of the telo version the active module is edited against, running in a worker; the bundled engine ships in the `.vsix`. New `telo.version` setting (`auto` or an exact engine identity, `0.102.0` or a development build's `0.102.0+unreleased`), a "Telo X" status item and the `Telo: Select Telo Version` command. An engine that crashes or never starts is shown as an error with **Retry**, and never holds activation up. `telo.manifestCacheUrl` is removed: upgrade candidates are read through the same transports as imports. Requires VS Code 1.91 or newer.

### Patch Changes

- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
- Updated dependencies [eadb75a]
  - @telorun/editor-protocol@0.1.0
  - @telorun/language-host@0.1.0
  - @telorun/kernel@0.102.0

## 0.4.0

### Minor Changes

- e42957e: Added: completion for a value's YAML tag. Typing `!` at a value (`root: !mo`) offers the tags that field takes — `!cel`, `!interpolate`, `!literal`, `!include-text`, `!include-bytes`, `!module-path`, or `!ref` alone at a reference slot — by the rule studio's schema form already applied: a tag's produced type must fit the field's declared schema (a union is compared branch by branch), and an expression tag is offered only where `telo check` evaluates the field. A field of an inline resource is resolved against its own kind. After `!include-text`, `!include-bytes` or `!module-path`, the value completes as a path relative to the module root (never the declaring file's directory), listing directories first, hiding dot-entries until the typed name starts with `.`, and offering nothing above the root or for an absolute path; a directory under a file-only tag inserts its `/` and reopens completion. VS Code and studio's source view gain `!` as a trigger character. The tag vocabulary is shared as `offeredValueTags` / `valueTag`, which studio's schema form now reads. `IdeEnvironmentAdapter` gains a required `listModuleEntries(relPath)`, resolved against the module root, and `CompletionResult` gains `retrigger` plus the `file` and `keyword` kinds. `AnalysisRegistry.celEvalModeAt(kind, path)` answers whether a field is evaluated, with the sites and gate the analysis pass uses for `CEL_IN_NON_EVAL_FIELD`.

### Patch Changes

- Updated dependencies [53e8f07]
- Updated dependencies [e42957e]
- Updated dependencies [e42957e]
  - @telorun/analyzer@0.84.0
  - @telorun/ide-support@0.24.0
  - @telorun/kernel@0.101.1

## 0.3.3

### Patch Changes

- Updated dependencies [cf3d802]
- Updated dependencies [cf3d802]
- Updated dependencies [5c3ec2f]
- Updated dependencies [cd12e1b]
- Updated dependencies [cf3d802]
- Updated dependencies [cf3d802]
  - @telorun/analyzer@0.83.0
  - @telorun/kernel@0.101.0
  - @telorun/ide-support@0.23.0

## 0.3.2

### Patch Changes

- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
- Updated dependencies [fd9e61f]
  - @telorun/analyzer@0.82.0
  - @telorun/kernel@0.100.0
  - @telorun/ide-support@0.22.2

## 0.3.1

### Patch Changes

- Updated dependencies [71fb621]
  - @telorun/kernel@0.99.0
  - @telorun/analyzer@0.81.0
  - @telorun/ide-support@0.22.1

## 0.3.0

### Minor Changes

- 95762d6: Host paths and module paths: a path is anchored by what declares it

  `x-telo-type: Telo.HostPath` is a new value type for an absolute path on the machine running the application. In CEL it is a type of its own: extend one with the new `.joinPath('sub/dir')`, which joins with the host's separator (`\` on Windows) and keeps it a host path, and read it as text with `string(path)`; a plain string where a host path is required is a static error. Every value-type brand now converts to its base the same way (`int(ports.http)`). A relative one is refused wherever it is held — `HOST_PATH_RELATIVE` at `telo check`, with a repair to `!module-path`, and `ERR_HOST_PATH_RELATIVE` at creation for a relative path an expression computes — except in an Application `variables:` / `secrets:` entry typed `Telo.HostPath`, whose env value or `default:` is resolved against the working directory at load. That is the directory `.env` is read from, and for a packaged executable started by double-click, the one it sits in.

  Nothing else anchors a relative host path, and `telo check` says so where it is written: a relative `default:` at a host-path field of a kind's schema or a library variable is `HOST_PATH_RELATIVE` at the declaring document, and a plain CEL reference feeding a host-path field from a source declared as something else (a `type: string` variable) is `HOST_PATH_UNTYPED_SOURCE` — at the resource field, and where an import supplies a library's host-path variable. A relative literal an import passes to a library's host-path variable, and an expression starting with a relative literal (`'data/' + variables.name`), are `HOST_PATH_RELATIVE` as well. A union field with a constant branch (`":memory:"`) beside a path now reads each value as the branch it names, statically and at runtime.

  `!module-path <path>` is a new tag naming a file or directory that ships with the module by its location. The kernel resolves it at resource creation to the absolute path on disk (`ERR_MODULE_PATH_NOT_FOUND` when nothing is there). `telo publish` and `telo package` carry everything beneath a named directory with no `files:` entry and refuse one that is missing or empty (`MODULE_PATH_NOT_FOUND` / `MODULE_PATH_EMPTY`). A missing one in the entry module is also reported by `telo check`, VS Code and Studio: the loader asks the new optional `ManifestSource.exists(base, relative)`, implemented by the Node, VS Code, Tauri and File System Access sources, and records it as `LoadedGraph.modulePathDiagnostics`. A tag on a document that is never instantiated is `MODULE_PATH_OUTSIDE_RESOURCE`, and `DiagnosticFix.tag` gains `module-path`. The Rust templating crate reads the tag and the Rust kernel resolves it.

  Studio offers `!module-path` as a path tag wherever its produced `Telo.HostPath` fits the field.

### Patch Changes

- Updated dependencies [95762d6]
- Updated dependencies [95762d6]
  - @telorun/analyzer@0.80.0
  - @telorun/kernel@0.98.0
  - @telorun/ide-support@0.22.0

## 0.2.33

### Patch Changes

- Updated dependencies [2cbf883]
- Updated dependencies [2cbf883]
- Updated dependencies [2cbf883]
  - @telorun/analyzer@0.79.0
  - @telorun/kernel@0.97.0
  - @telorun/ide-support@0.21.4

## 0.2.32

### Patch Changes

- Updated dependencies [abe08ab]
- Updated dependencies [abe08ab]
- Updated dependencies [abe08ab]
  - @telorun/analyzer@0.78.0
  - @telorun/kernel@0.96.0
  - @telorun/ide-support@0.21.3

## 0.2.31

### Patch Changes

- Updated dependencies [21b3486]
  - @telorun/kernel@0.95.0

## 0.2.30

### Patch Changes

- Updated dependencies [815f566]
  - @telorun/analyzer@0.77.1
  - @telorun/kernel@0.93.1
  - @telorun/ide-support@0.21.2

## 0.2.29

### Patch Changes

- Updated dependencies [0796a3c]
- Updated dependencies [0796a3c]
- Updated dependencies [0796a3c]
- Updated dependencies [814cd18]
- Updated dependencies [390b998]
  - @telorun/analyzer@0.77.0
  - @telorun/kernel@0.93.0
  - @telorun/ide-support@0.21.1

## 0.2.28

### Patch Changes

- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
- Updated dependencies [8f12158]
  - @telorun/analyzer@0.76.0
  - @telorun/kernel@0.92.0
  - @telorun/ide-support@0.21.0

## 0.2.27

### Patch Changes

- Updated dependencies [3372dac]
  - @telorun/kernel@0.91.0
  - @telorun/analyzer@0.75.0
  - @telorun/ide-support@0.20.2

## 0.2.26

### Patch Changes

- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [d47a229]
- Updated dependencies [40a5d50]
- Updated dependencies [40a5d50]
  - @telorun/analyzer@0.74.0
  - @telorun/kernel@0.90.0
  - @telorun/ide-support@0.20.1

## 0.2.25

### Patch Changes

- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [f4ac842]
- Updated dependencies [5e89ea5]
  - @telorun/kernel@0.89.0
  - @telorun/analyzer@0.73.0
  - @telorun/ide-support@0.20.0
  - @telorun/glob@0.3.0

## 0.2.24

### Patch Changes

- Updated dependencies [2d93519]
- Updated dependencies [a9d05db]
- Updated dependencies [2d93519]
  - @telorun/analyzer@0.72.0
  - @telorun/ide-support@0.19.0
  - @telorun/kernel@0.88.0

## 0.2.23

### Patch Changes

- Updated dependencies [7658f43]
- Updated dependencies [61ad85e]
- Updated dependencies [7658f43]
  - @telorun/kernel@0.87.0
  - @telorun/analyzer@0.71.0
  - @telorun/ide-support@0.18.3

## 0.2.22

### Patch Changes

- Updated dependencies [ad690e8]
- Updated dependencies [ad690e8]
- Updated dependencies [ad690e8]
- Updated dependencies [ad690e8]
- Updated dependencies [ad690e8]
- Updated dependencies [ad690e8]
  - @telorun/kernel@0.86.0
  - @telorun/analyzer@0.70.0
  - @telorun/ide-support@0.18.2

## 0.2.21

### Patch Changes

- Updated dependencies [7ddd502]
- Updated dependencies [8dc6e35]
  - @telorun/analyzer@0.69.0
  - @telorun/kernel@0.85.0
  - @telorun/ide-support@0.18.1

## 0.2.20

### Patch Changes

- Updated dependencies [d887374]
- Updated dependencies [c15b198]
  - @telorun/kernel@0.84.0
  - @telorun/analyzer@0.68.0
  - @telorun/ide-support@0.18.0

## 0.2.19

### Patch Changes

- Updated dependencies [7d49da2]
- Updated dependencies [46295b2]
- Updated dependencies [46295b2]
- Updated dependencies [46295b2]
  - @telorun/analyzer@0.67.0
  - @telorun/kernel@0.83.0
  - @telorun/ide-support@0.17.1

## 0.2.18

### Patch Changes

- Updated dependencies [cbc2a4d]
- Updated dependencies [68aa6dc]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
- Updated dependencies [b9c0dbe]
- Updated dependencies [c829d25]
- Updated dependencies [c829d25]
  - @telorun/analyzer@0.66.0
  - @telorun/ide-support@0.17.0
  - @telorun/kernel@0.82.1

## 0.2.17

### Patch Changes

- Updated dependencies [ffe8ca5]
- Updated dependencies [67cafc0]
- Updated dependencies [ffe8ca5]
- Updated dependencies [6dd29e6]
  - @telorun/analyzer@0.65.0
  - @telorun/kernel@0.82.0
  - @telorun/ide-support@0.16.1

## 0.2.16

### Patch Changes

- Updated dependencies [9f1d446]
  - @telorun/kernel@0.81.0

## 0.2.15

### Patch Changes

- Updated dependencies [b66a3bb]
- Updated dependencies [839fb45]
  - @telorun/kernel@0.80.0
  - @telorun/analyzer@0.64.0
  - @telorun/ide-support@0.16.0

## 0.2.14

### Patch Changes

- Updated dependencies [b5dc9d5]
- Updated dependencies [7463386]
- Updated dependencies [321f153]
- Updated dependencies [321f153]
- Updated dependencies [b5dc9d5]
- Updated dependencies [18a5d61]
- Updated dependencies [b5dc9d5]
- Updated dependencies [7463386]
- Updated dependencies [c7fdbd9]
- Updated dependencies [7463386]
- Updated dependencies [321f153]
- Updated dependencies [9ac2b8a]
- Updated dependencies [321f153]
  - @telorun/kernel@0.79.0
  - @telorun/analyzer@0.63.0
  - @telorun/ide-support@0.15.0

## 0.2.13

### Patch Changes

- Updated dependencies [afb2b05]
  - @telorun/kernel@0.78.0
  - @telorun/analyzer@0.62.1
  - @telorun/ide-support@0.14.1

## 0.2.12

### Patch Changes

- Updated dependencies [17584a7]
- Updated dependencies [17584a7]
- Updated dependencies [987decd]
- Updated dependencies [d08c3bd]
  - @telorun/analyzer@0.62.0
  - @telorun/ide-support@0.14.0
  - @telorun/kernel@0.77.0

## 0.2.11

### Patch Changes

- Updated dependencies [b8be55b]
- Updated dependencies [f4efb4b]
- Updated dependencies [b8be55b]
- Updated dependencies [b8be55b]
  - @telorun/kernel@0.76.0
  - @telorun/analyzer@0.61.0
  - @telorun/ide-support@0.13.3

## 0.2.10

### Patch Changes

- Updated dependencies [831c0c4]
- Updated dependencies [58bc988]
- Updated dependencies [831c0c4]
  - @telorun/analyzer@0.60.0
  - @telorun/kernel@0.75.0
  - @telorun/ide-support@0.13.2

## 0.2.9

### Patch Changes

- Updated dependencies [ccf56f5]
- Updated dependencies [35e1a58]
  - @telorun/analyzer@0.59.0
  - @telorun/kernel@0.74.0
  - @telorun/ide-support@0.13.1

## 0.2.8

### Patch Changes

- Updated dependencies [a434722]
- Updated dependencies [c8d457b]
  - @telorun/analyzer@0.58.0
  - @telorun/ide-support@0.13.0
  - @telorun/kernel@0.73.0

## 0.2.7

### Patch Changes

- Updated dependencies [55a7bef]
- Updated dependencies [e801bd2]
  - @telorun/analyzer@0.57.0
  - @telorun/ide-support@0.12.0
  - @telorun/kernel@0.72.0

## 0.2.6

### Patch Changes

- Updated dependencies [0ea1b8b]
- Updated dependencies [0ea1b8b]
- Updated dependencies [07fca98]
  - @telorun/kernel@0.70.0
  - @telorun/analyzer@0.56.1
  - @telorun/ide-support@0.11.3

## 0.2.5

### Patch Changes

- Updated dependencies [8cede51]
  - @telorun/analyzer@0.56.0
  - @telorun/kernel@0.69.0
  - @telorun/ide-support@0.11.2

## 0.2.4

### Patch Changes

- Updated dependencies [2373398]
- Updated dependencies [2373398]
- Updated dependencies [2373398]
  - @telorun/kernel@0.68.0
  - @telorun/analyzer@0.55.0
  - @telorun/ide-support@0.11.1

## 0.2.3

### Patch Changes

- Updated dependencies [8a9b494]
- Updated dependencies [e7853d5]
- Updated dependencies [0938ed4]
  - @telorun/kernel@0.67.0
  - @telorun/analyzer@0.54.0
  - @telorun/ide-support@0.11.0

## 0.2.2

### Patch Changes

- Updated dependencies [3bd2de9]
- Updated dependencies [0b971d6]
  - @telorun/analyzer@0.53.0
  - @telorun/kernel@0.66.0
  - @telorun/ide-support@0.10.1

## 0.2.1

### Patch Changes

- Updated dependencies [bd6398e]
- Updated dependencies [f94ff85]
- Updated dependencies [0bbbc3f]
  - @telorun/ide-support@0.10.0
  - @telorun/analyzer@0.52.0
  - @telorun/kernel@0.65.0

## 0.2.0

### Minor Changes

- 7edc69d: Remove the `telo.registryUrl` setting from the VS Code extension.

  The setting overrode the base URL of the module registry that resolves imports during analysis. Import resolution now uses the kernel transport registry's own default, so `registry://` and bare refs resolve exactly as they do under `telo check` with no configuration. Nothing else read the setting — `telo.hubUrl`, which drives federated import autocomplete and the upgrade lenses, is a separate concern and is unchanged.

### Patch Changes

- Updated dependencies [c28ee72]
- Updated dependencies [424aacf]
- Updated dependencies [a8402d9]
  - @telorun/ide-support@0.9.0
  - @telorun/analyzer@0.51.0
  - @telorun/kernel@0.64.0

## 0.1.0

### Minor Changes

- 3e9f802: Surface outdated `imports:` entries in the IDE, the way the telo editor's Imports view already does.

  `@telorun/analyzer` gains `newestModuleVersion(versions, { includePrerelease })` beside `isNewerModuleVersion`. Both halves of an upgrade check have to come from one rule: a host that decides "behind" through the shared ordering but reads "latest" off the head of a version list is answering with whatever order its index happened to return. For a module whose newest tag is a prerelease, list-order said the import was behind while the ordering rule said it was current — the same manifest against the same hub, two answers. Unparseable tags (an OCI digest, a moving `latest`) are dropped rather than ordered, and prereleases are excluded unless asked for, matching `telo upgrade`'s default. The editor's Imports view now derives its "latest" through it, so its badge no longer offers `-rc` builds as automatic upgrade targets; the per-import dropdown still lists every version for a deliberate pick.

  `@telorun/ide-support` gains `buildImportUpgrades(text, listVersions, docs?)` — a host-neutral builder that locates every `imports:` entry of a module document, asks a caller-supplied `ModuleVersionLookup` for each distinct base ref's versions, and returns the source edits that re-point the ones that are behind. Both authored shapes are handled: for the object form the now-stale `integrity:` line is deleted alongside the source rewrite, because the pin hashes the `telo.yaml` of the version being replaced and carrying it forward would turn the next install into a tamper error. An entry whose pin shares a line with other fields is reported as a skip — carrying its anchor and versions, so a host renders it in place of the upgrade affordance rather than showing nothing for an import that is behind.

  The VS Code extension renders it as CodeLenses: a summary lens on the `imports:` key (`2 imports outdated · Upgrade all`), a per-entry lens (`↑ 0.9.0 → 1.0.0`), and a warning lens for a skip. Version lists come from the hub, memoized so lens resolution stays off the keystroke path — failures are memoized too, on a shorter clock, or an unreachable hub would fire a request per base ref on every keystroke. A click that changes nothing now says which of the three reasons applied: a lookup that failed, a skip that named a reason, or genuinely current. Hub failures go to a new `Telo` output channel, reachable from the failure notification. New setting `telo.importUpgrades.enabled` turns the feature and its hub traffic off; new command `Telo: Check Imports for Updates` drops the memo and re-checks.

  `@telorun/cli` drops its private copy of the module-kind list in favour of the analyzer's `isModuleKind`.

### Patch Changes

- Updated dependencies [e52a2bf]
- Updated dependencies [e52a2bf]
- Updated dependencies [3e9f802]
  - @telorun/analyzer@0.50.0
  - @telorun/kernel@0.63.0
  - @telorun/ide-support@0.8.0

## 0.0.76

### Patch Changes

- Updated dependencies [15acf14]
- Updated dependencies [89ffea7]
- Updated dependencies [89ffea7]
- Updated dependencies [89ffea7]
  - @telorun/kernel@0.62.0
  - @telorun/analyzer@0.49.1
  - @telorun/ide-support@0.7.10

## 0.0.75

### Patch Changes

- Updated dependencies [bf324d2]
- Updated dependencies [2ee3598]
- Updated dependencies [bf324d2]
- Updated dependencies [bf324d2]
  - @telorun/kernel@0.61.0
  - @telorun/analyzer@0.49.0
  - @telorun/ide-support@0.7.9

## 0.0.74

### Patch Changes

- Updated dependencies [d23de89]
  - @telorun/analyzer@0.48.0
  - @telorun/kernel@0.60.0
  - @telorun/ide-support@0.7.8

## 0.0.73

### Patch Changes

- Updated dependencies [6376a66]
- Updated dependencies [6376a66]
- Updated dependencies [6376a66]
  - @telorun/analyzer@0.47.0
  - @telorun/kernel@0.59.0
  - @telorun/ide-support@0.7.7

## 0.0.72

### Patch Changes

- Updated dependencies [8353d0e]
  - @telorun/kernel@0.58.0
  - @telorun/analyzer@0.46.0
  - @telorun/ide-support@0.7.6

## 0.0.71

### Patch Changes

- Updated dependencies [3729559]
  - @telorun/analyzer@0.45.0
  - @telorun/kernel@0.57.0
  - @telorun/ide-support@0.7.5

## 0.0.70

### Patch Changes

- Updated dependencies [f3b044d]
  - @telorun/analyzer@0.44.0
  - @telorun/kernel@0.56.0
  - @telorun/ide-support@0.7.4

## 0.0.69

### Patch Changes

- Updated dependencies [cae53b0]
  - @telorun/kernel@0.55.0

## 0.0.68

### Patch Changes

- Updated dependencies [942c176]
- Updated dependencies [adc8459]
- Updated dependencies [adc8459]
  - @telorun/kernel@0.54.0
  - @telorun/analyzer@0.43.0
  - @telorun/ide-support@0.7.3

## 0.0.67

### Patch Changes

- Updated dependencies [de6c2aa]
  - @telorun/kernel@0.53.0
  - @telorun/analyzer@0.42.0
  - @telorun/ide-support@0.7.2

## 0.0.66

### Patch Changes

- Updated dependencies [84002d3]
  - @telorun/kernel@0.52.0
  - @telorun/analyzer@0.41.1
  - @telorun/ide-support@0.7.1

## 0.0.65

### Patch Changes

- Updated dependencies [0c1c8fd]
- Updated dependencies [2e1bb5c]
  - @telorun/analyzer@0.41.0
  - @telorun/ide-support@0.7.0
  - @telorun/kernel@0.51.2

## 0.0.64

### Patch Changes

- Updated dependencies [bdc21e9]
  - @telorun/ide-support@0.6.0

## 0.0.63

### Patch Changes

- Updated dependencies [6418e2a]
- Updated dependencies [6418e2a]
- Updated dependencies [6418e2a]
  - @telorun/kernel@0.51.0
  - @telorun/analyzer@0.40.0
  - @telorun/ide-support@0.5.0

## 0.0.62

### Patch Changes

- Updated dependencies [c1fef72]
  - @telorun/analyzer@0.39.0
  - @telorun/ide-support@0.4.45

## 0.0.61

### Patch Changes

- Updated dependencies [0368e6f]
- Updated dependencies [8af345f]
  - @telorun/analyzer@0.38.0
  - @telorun/ide-support@0.4.44

## 0.0.60

### Patch Changes

- Updated dependencies [ec524cd]
  - @telorun/analyzer@0.37.0
  - @telorun/ide-support@0.4.43

## 0.0.59

### Patch Changes

- Updated dependencies [bd4f3ac]
  - @telorun/analyzer@0.36.0
  - @telorun/ide-support@0.4.42

## 0.0.58

### Patch Changes

- Updated dependencies [56c810b]
- Updated dependencies [d88a397]
  - @telorun/analyzer@0.35.0
  - @telorun/ide-support@0.4.41

## 0.0.57

### Patch Changes

- Updated dependencies [cd3ec0b]
  - @telorun/analyzer@0.34.1
  - @telorun/ide-support@0.4.40

## 0.0.56

### Patch Changes

- Updated dependencies [8c24da2]
  - @telorun/analyzer@0.34.0
  - @telorun/ide-support@0.4.39

## 0.0.55

### Patch Changes

- Updated dependencies [3961e35]
- Updated dependencies [b5a325f]
- Updated dependencies [9a92bf1]
  - @telorun/analyzer@0.33.0
  - @telorun/ide-support@0.4.38

## 0.0.54

### Patch Changes

- Updated dependencies [2ff9027]
  - @telorun/analyzer@0.32.0
  - @telorun/ide-support@0.4.37

## 0.0.53

### Patch Changes

- Updated dependencies [36af5f5]
  - @telorun/analyzer@0.31.0
  - @telorun/ide-support@0.4.36

## 0.0.52

### Patch Changes

- Updated dependencies [5dd71ee]
  - @telorun/analyzer@0.30.1
  - @telorun/ide-support@0.4.35

## 0.0.51

### Patch Changes

- Updated dependencies [2d9323c]
- Updated dependencies [4e5d861]
  - @telorun/analyzer@0.30.0
  - @telorun/ide-support@0.4.34

## 0.0.50

### Patch Changes

- Updated dependencies [ebca26a]
  - @telorun/analyzer@0.29.0
  - @telorun/ide-support@0.4.33

## 0.0.49

### Patch Changes

- Updated dependencies [a9ac4ba]
  - @telorun/analyzer@0.28.1
  - @telorun/ide-support@0.4.32

## 0.0.48

### Patch Changes

- Updated dependencies [5ea5ff3]
- Updated dependencies [5ea5ff3]
  - @telorun/analyzer@0.28.0
  - @telorun/ide-support@0.4.31

## 0.0.47

### Patch Changes

- Updated dependencies [dded615]
  - @telorun/analyzer@0.27.0
  - @telorun/ide-support@0.4.30

## 0.0.46

### Patch Changes

- Updated dependencies [12f6d6f]
  - @telorun/analyzer@0.26.0
  - @telorun/ide-support@0.4.29

## 0.0.45

### Patch Changes

- Updated dependencies [d7fda97]
  - @telorun/analyzer@0.25.0
  - @telorun/ide-support@0.4.28

## 0.0.44

### Patch Changes

- @telorun/analyzer@0.24.1
- @telorun/ide-support@0.4.27

## 0.0.43

### Patch Changes

- Updated dependencies [aaa760d]
  - @telorun/analyzer@0.24.0
  - @telorun/ide-support@0.4.26

## 0.0.42

### Patch Changes

- Updated dependencies [d59e847]
  - @telorun/analyzer@0.23.2
  - @telorun/ide-support@0.4.25

## 0.0.41

### Patch Changes

- Updated dependencies [5973024]
  - @telorun/analyzer@0.23.1
  - @telorun/ide-support@0.4.24

## 0.0.40

### Patch Changes

- Updated dependencies [c89e79b]
- Updated dependencies [4794671]
  - @telorun/analyzer@0.23.0
  - @telorun/ide-support@0.4.23

## 0.0.39

### Patch Changes

- Updated dependencies [ee8926f]
  - @telorun/analyzer@0.22.0
  - @telorun/ide-support@0.4.22

## 0.0.38

### Patch Changes

- Updated dependencies [8586b39]
- Updated dependencies [2292a84]
  - @telorun/analyzer@0.21.0
  - @telorun/ide-support@0.4.21

## 0.0.37

### Patch Changes

- Updated dependencies [06cfcbf]
  - @telorun/analyzer@0.20.0
  - @telorun/ide-support@0.4.20

## 0.0.36

### Patch Changes

- @telorun/analyzer@0.19.1
- @telorun/ide-support@0.4.19

## 0.0.35

### Patch Changes

- Updated dependencies [81ebf47]
- Updated dependencies [ea57e10]
- Updated dependencies [81ebf47]
  - @telorun/analyzer@0.19.0
  - @telorun/ide-support@0.4.18

## 0.0.34

### Patch Changes

- Updated dependencies [d2294de]
  - @telorun/analyzer@0.18.0
  - @telorun/ide-support@0.4.17

## 0.0.33

### Patch Changes

- Updated dependencies [69a0a8d]
  - @telorun/analyzer@0.17.0
  - @telorun/ide-support@0.4.16

## 0.0.32

### Patch Changes

- Updated dependencies [0505e9b]
  - @telorun/ide-support@0.4.15

## 0.0.31

### Patch Changes

- Updated dependencies [c1432a6]
  - @telorun/analyzer@0.16.1
  - @telorun/ide-support@0.4.14

## 0.0.30

### Patch Changes

- Updated dependencies [0cd36a1]
  - @telorun/analyzer@0.16.0
  - @telorun/ide-support@0.4.13

## 0.0.29

### Patch Changes

- Updated dependencies [55b4ec5]
- Updated dependencies [adc248b]
  - @telorun/analyzer@0.15.0
  - @telorun/ide-support@0.4.12

## 0.0.28

### Patch Changes

- Updated dependencies [ae0bf77]
- Updated dependencies [222b3d6]
  - @telorun/analyzer@1.0.0
  - @telorun/ide-support@0.4.11

## 0.0.27

### Patch Changes

- Updated dependencies [bfe4967]
- Updated dependencies [1c37ee1]
  - @telorun/analyzer@0.13.0
  - @telorun/ide-support@0.4.10

## 0.0.26

### Patch Changes

- Updated dependencies [6ce1a52]
- Updated dependencies [6ce1a52]
  - @telorun/analyzer@0.12.1
  - @telorun/ide-support@0.4.9

## 0.0.25

### Patch Changes

- Updated dependencies [c0129c0]
  - @telorun/analyzer@1.5.0
  - @telorun/ide-support@0.4.8

## 0.0.24

### Patch Changes

- Updated dependencies [0331069]
  - @telorun/analyzer@1.4.0
  - @telorun/ide-support@0.4.7

## 0.0.23

### Patch Changes

- Updated dependencies [77c1c86]
- Updated dependencies [7889023]
  - @telorun/analyzer@1.3.0
  - @telorun/ide-support@0.4.6

## 0.0.22

### Patch Changes

- Updated dependencies [f3e5fbc]
- Updated dependencies [f3e5fbc]
  - @telorun/analyzer@1.2.0
  - @telorun/ide-support@0.4.5

## 0.0.21

### Patch Changes

- Updated dependencies [39aef08]
  - @telorun/analyzer@1.1.0
  - @telorun/ide-support@0.4.4

## 0.0.20

### Patch Changes

- Updated dependencies [849f57a]
- Updated dependencies [e411584]
- Updated dependencies [e411584]
- Updated dependencies [be79957]
  - @telorun/analyzer@1.0.0
  - @telorun/ide-support@0.4.3

## 0.0.19

### Patch Changes

- Updated dependencies [0f80fc5]
  - @telorun/analyzer@0.11.0
  - @telorun/ide-support@0.4.2

## 0.0.18

### Patch Changes

- @telorun/analyzer@0.10.1
- @telorun/ide-support@0.4.1

## 0.0.17

### Patch Changes

- Updated dependencies [d9df589]
- Updated dependencies [65647e0]
  - @telorun/ide-support@0.4.0
  - @telorun/analyzer@0.10.0

## 0.0.16

### Patch Changes

- Updated dependencies [07c881a]
- Updated dependencies [5c49834]
- Updated dependencies [50ae578]
  - @telorun/analyzer@0.9.0
  - @telorun/ide-support@0.3.0

## 0.0.15

### Patch Changes

- ec5b1b1: Register a `telo` language id and auto-promote yaml manifests to it so Red Hat's YAML extension stops firing `!cel` / `!literal` "unresolved tag" warnings on Telo manifests. Includes a stub TextMate grammar that delegates to `source.yaml` for highlighting and a basic language-configuration for brackets, comments, and indentation.
- Updated dependencies [30bcfef]
  - @telorun/analyzer@0.8.1
  - @telorun/ide-support@0.2.7

## 0.0.14

### Patch Changes

- Updated dependencies [88e5cb4]
- Updated dependencies [88e5cb4]
  - @telorun/analyzer@0.8.0
  - @telorun/ide-support@0.2.6

## 0.0.13

### Patch Changes

- Updated dependencies [019c62a]
  - @telorun/analyzer@0.7.0
  - @telorun/ide-support@0.2.5

## 0.0.12

### Patch Changes

- Updated dependencies [40ae3ea]
- Updated dependencies [0335074]
  - @telorun/analyzer@0.6.1
  - @telorun/ide-support@0.2.4

## 0.0.11

### Patch Changes

- Updated dependencies [b62e535]
  - @telorun/analyzer@0.6.0
  - @telorun/ide-support@0.2.3

## 0.0.10

### Patch Changes

- Updated dependencies [2e0ad31]
  - @telorun/analyzer@0.5.0
  - @telorun/ide-support@0.2.2

## 0.0.9

### Patch Changes

- Updated dependencies [80c3c03]
- Updated dependencies [f76dd0f]
- Updated dependencies [fc4a562]
  - @telorun/analyzer@0.4.0
  - @telorun/ide-support@0.2.1

## 0.0.8

### Patch Changes

- Updated dependencies [e35e2ee]
- Updated dependencies [c97da42]
- Updated dependencies [c97da42]
  - @telorun/analyzer@0.3.0
  - @telorun/ide-support@0.2.0

## 0.0.7

### Patch Changes

- @telorun/analyzer@0.2.1

## 0.0.6

### Patch Changes

- Updated dependencies [353d7e5]
- Updated dependencies [31d721e]
  - @telorun/analyzer@0.2.0

## 0.0.5

### Patch Changes

- Updated dependencies
  - @telorun/analyzer@0.1.4

## 0.0.4

### Patch Changes

- Updated dependencies
  - @telorun/analyzer@0.1.3

## 0.0.3

### Patch Changes

- Updated dependencies
  - @telorun/analyzer@0.1.2

## 0.0.2

### Patch Changes

- Updated dependencies
  - @telorun/analyzer@0.1.1
