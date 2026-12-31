# Changelog

## 0.6.0 - 2026-12-31
### Added
* `Html.Extraction` is a `Codec.Extraction`. Breaking: `@telorun/html` no longer exports `isExtraction`; use `isExtraction` from `@telorun/codec` and `createHtmlExtraction`.

## 0.5.2 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.5.1 - 2026-12-23
### Fixed
* A form over Html.Field names its boxes in plain words (Selector, Read as, Every match, May be missing) and each hint says what to type.
### Security
* Html.MainContent bundles domutils 4.1.2 instead of 4.0.2, past the denial-of-service advisories fixed in 4.1.0; the module never ran the affected functions.

## 0.5.0 - 2026-12-21
### Added
* Html.Field is a shape a contract can take for a field map, ERR_HTML_FIELD_MISSING, ERR_HTML_FIELD_CONVERSION and ERR_HTML_NOT_SERIALIZABLE name a failing field by path in data.field, and @telorun/html runs an extraction from another module.
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.4.0 - 2026-12-07
### Added
* Html.Extraction reads a link as a typed URL: a field with type url resolves an attribute against the document's base URL and returns a Telo.Url, and an attribute that does not resolve is ERR_HTML_FIELD_CONVERSION. Every Html base URL is now a Telo.Url instead of a string — Html.Parsed baseUrl, the Html.JsonTree baseUrl input and the Html.Metadata baseUrl output — so compare its text with string(baseUrl).

## 0.3.3 - 2026-11-22
### Security
* Refreshed locked dependency versions within their declared ranges, as part of a workspace-wide refresh that clears known security advisories.

## 0.3.2 - 2026-11-09
### Fixed
* The telo requirement that static checking cannot see is now a `restrictions:` entry carrying its reason, and `requires.telo` holds the measured floor.

## 0.3.1 - 2026-11-01
### Fixed
* Reformatted the manifest to the canonical layout (short lists and maps in flow style); no change in behaviour.

## 0.3.0 - 2026-10-07
### Added
* Released under the MIT License from this version: the manifest declares license MIT, and the published artifact carries the MIT license text in a LICENSE file at the module root. Versions already published keep the license they shipped with.

## 0.2.0 - 2026-09-25
### Added
* Web page handling. Parse HTML text or bytes (charset sniffed from a byte order mark, a declared charset or a meta tag) into a plain-data page tree CEL can read, with the base URL a page links resolve against; tag and attribute names follow the start-tag alphabet and the parser's own case (lowercase HTML and MathML names, SVG uppercase only in the spec's adjusted names, no svg, math or image element outside its namespace), so a node cannot smuggle markup through a name. Select elements with CSS selectors checked by telo check and matched per Selectors Level 4, including :nth-child(An+B of S), complex selectors inside :is(), :where(), :not() and :has(), the column combinator, and form, language and direction pseudo-classes answered from the markup; pseudo-classes that need a live browser (:hover, :focus, :visited, :target and the like) match nothing. Extract typed fields (text, markup, attributes, numbers and integers, repeated and nested records) whose result is typed from the declaration, failing with ERR_HTML_FIELD_MISSING or ERR_HTML_FIELD_CONVERSION (an attribute is read from the element's own attributes only); a field selector or attribute name may be computed with !cel at any depth. Sanitize untrusted markup against an allowlist of elements, attributes and URL schemes, with the stripAll, basicFormatting and richContent presets; a policy that keeps a raw-text element such as script or style, keeps svg, math or image, lists javascript or vbscript in protocols, allows or forces an on* event handler, or names an element in attributes or setAttributes that elements does not list is refused by telo check at the offending entry (HTML_SANITIZE_RAW_TEXT_ELEMENT, HTML_SANITIZE_NOT_AN_HTML_ELEMENT, HTML_SANITIZE_SCRIPT_PROTOCOL, HTML_SANITIZE_EVENT_HANDLER, HTML_SANITIZE_EVENT_HANDLER_FORCED, HTML_SANITIZE_UNKNOWN_ELEMENT, HTML_SANITIZE_UNKNOWN_ELEMENT_FORCED) and by the controller at creation (ERR_HTML_SANITIZE_POLICY_INVALID), a comment that would end early is dropped, and output whose markup would read back differently is replaced by what it reads back as, so it always serializes (ERR_HTML_NOT_SERIALIZABLE if it does not settle); idPrefix prefixes kept id and name values, id-reference attributes and #fragment links whose target is kept. Serialize back to HTML, checked by parsing the output again: a tree that would not read back as itself (a comment or raw text that would end early, an element inside title or textarea, a child of a void element, a node in a namespace the parser would not give it there, a nested-form mutation) is refused with ERR_HTML_NOT_SERIALIZABLE naming the first differing node. Render plain text or Markdown with GitHub-flavored tables and task lists, read a page title, meta tags, links and JSON-LD, and isolate an article main content (ERR_HTML_NO_MAIN_CONTENT when there is none). Html.escape and Html.unescape are CEL functions.
