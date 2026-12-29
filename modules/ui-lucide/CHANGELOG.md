# Changelog

## 0.21.0 - 2026-12-29
### Added
* Its screens and docs write page nodes as `ui` kinds (`Ui.Value`, `Ui.QueryView`, `Ui.NavigationPage`), so they need the `ui` release that declares them.
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.20.0 - 2026-12-26
### Fixed
* The documented application example holds its page in a `Ui.PageRouter`, as `UiReact.App` now requires.

## 0.19.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.17.0 - 2026-12-07
### Added
* Requires the next telo release: a module it imports now declares grammar only that release reads, so older runtimes refuse it at load.

## 0.15.0 - 2026-11-29
### Added
* The last published version, which pins ui 0.17.0, now stops reading at the telo release this change ships in, through a restrictions: entry: that ui declares an accessor-template field the new telo refuses when the kind registers. An application importing it moves to the new release of the module.

## 0.14.0 - 2026-11-27
### Added
* Requires the telo release carrying the widened context reading that ui now uses, since the module imports ui.
* Requires the telo release that checks format: path-template, as the ui module it is built with does: an older telo no longer selects this version.

## 0.12.0 - 2026-11-22
### Added
* Each staged source declares the package its files are a release of (`purl` in `sources:`), the identity a software bill of materials lists.
* Requires the telo release the `ui` module it imports needs.

## 0.11.0 - 2026-11-19
### Added
* Requires the telo release that reads `x-telo-context-withheld` beside `x-telo-context-from-referrer`, since the `ui` module it imports declares its destinations' roots that way.

## 0.10.0 - 2026-11-15
### Fixed
* The README example places its navigation entry in a Ui.Navbar of the application's page layout, as UiReact.App no longer takes a navigation.

## 0.8.0 - 2026-11-09
### Fixed
* `requires.telo` now holds the measured floor, raised to the highest floor among the workspace modules this module imports.

## 0.7.1 - 2026-11-08
### Fixed
* Documentation links now point at telo.run pages and hub module pages instead of the repository tree.

## 0.5.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.2.0 - 2026-10-23
### Added
* An icon used once is declared inline where the entry names it, as icon: { kind: UiLucide.Icon, name: house } — name is the kind's own field, so the object is a declaration — on a runtime from telo 0.121.0.
* New module: UiLucide.Icon is one glyph of the Lucide icon set, named as Lucide names it and provided as its SVG file, for a navigation entry's icon; a name outside the set is refused before the app runs. The glyphs of Lucide 1.8.0 are staged from the lucide-static release with Lucide's ISC notice, and the names and the staged files are one generated list.
