# Changelog

## 0.5.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.0 - 2026-12-21
### Added
* Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-11-09
### Added
* Adds ApplyPatch, a function kind, and its ready-made applyPatch instance: applies SEARCH/REPLACE sections to a text in order and returns the patched text, or a refusal naming the code and the failing section; a patch that does not apply is a returned result, never an error.

## 0.3.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-10-03
### Added
* New module. TextDiff.LineDiff is a deterministic CEL function kind that compares two texts line by line and returns the counts of added and removed lines and the changes as hunks, each with its line ranges on both sides and its lines tagged context, added or removed; a final line without a newline is marked noNewline. contextLines (default 3) sets the unchanged lines kept around a change, and a text over maxInputBytes (default 262144) is reported as comparable: false with null counts and hunks instead of being compared. The exported instance lineDiff uses both defaults, called as TextDiff.lineDiff(before, after). Past an internal bound on comparison work the result is still a correct diff but no longer the shortest one.
