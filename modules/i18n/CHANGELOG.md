# Changelog

## 0.5.0 - 2026-12-31
### Added
* Code writes numbers, dates and times in the viewer's language with `compileNumberFormat` and `compileDateTimeFormat` from `@telorun/i18n`.
  - A kind can hold an `I18n.NumberFormat` (`unit`, `decimals`, `compact`, `suffix`), which `compileNumberFormat` writes.
  - `compileDateTimeFormat` writes an instant in a time zone as one of the `DateTimeFields` sets.

## 0.4.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.4.0 - 2026-12-21
### Added
* I18n.translateRecord(record, lang?, values?) translates and formats a text record received at run time, such as a failure's displayMessage.
* Its kinds state their role with `extends:` instead of `capability:`.

## 0.3.0 - 2026-11-04
### Added
* Breaking: I18n.Negotiator is removed (the request language is request.lang), I18n.Translator loses catalogs and is no longer exported, the @telorun/i18n code export (catalogSetOf) is removed, and one exported instance, translate, formats a text through the application translations: I18n.translate(text, request.lang, values). I18n.Catalog is deprecated in favour of the built-in Telo.TextTranslations and still works.

## 0.2.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.2.0 - 2026-10-23
### Added
* New module. I18n.Catalog holds one language's translations — each entry a source text, an optional context and the message translating it, plural cases included — written literally and checked against its source. I18n.Translator is a deterministic CEL function, called as Self.t(text, lang, values?): the text is written at the call, lang is one tag, and the translation is looked up through the tag's shorter variants (pl-PL, then pl) before the source is formatted as written in its own language; numbers and plural cases follow the chosen language's CLDR rules. Its catalogs are one catalog set, so a text translated twice in one language across them is refused before the app runs. I18n.Negotiator, called with an Accept-Language value, answers the best of the translator's catalog languages and its default by quality and RFC 4647 lookup, skipping malformed ranges and falling back to the default. The @telorun/i18n code specifier reads a translator's catalog set for a dependent module's controller (catalogSetOf).
