# Changelog

## 0.4.0 - 2026-12-31
### Added
* `Xml.Extraction` reads one typed record from a whole XML document by XPath, sharing the `Xml.Field` shape with `Xml.Records`.

## 0.3.1 - 2026-12-29
### Fixed
* The controller holds no comment and is ASCII, so Node keeps it in memory at one byte per character; the license notices of the code it inlines ship as `<path>.LEGAL.txt` beside it.

## 0.3.0 - 2026-12-21
### Added
* Requires the telo release that reads a kind's role from `extends:`; an older runtime refuses it with MODULE_REQUIRES_NEWER_RUNTIME.

  - Its kinds state their role with `extends:` instead of `capability:`.

## 0.2.0 - 2026-12-07
### Added
* Adds the xml module: Xml.Parse reads a document into a tree of elements, attributes, text and namespaces, and Xml.Records streams typed records out of XML of any size with an XSLT match pattern and XPath fields (text, numbers, booleans, timestamps, URLs resolved against xml:base). Entity declarations and external entities are refused.
