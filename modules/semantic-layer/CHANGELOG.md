# Changelog

## 0.2.0 - 2026-12-31
### Added
* New module: revenue, orders and other figures defined once and asked for by name.
  - Declare what records can be grouped by, how each figure is computed and written, who may see which, and how much one question may read.
  - `SemanticLayer.Query` answers figures by month, region or any dimension, beside those of an earlier period, in the caller's time zone.
  - `SemanticLayer.Evaluate` is an alerting rule's source; `SemanticLayer.RowsDataset` groups the rows any operation answers.
  - `cache` serves answers again, never across restrictions or time zones; `cache.name` shares them between replicas.
  - Misspelt names, a grain or comparison on a category and figures that cannot be added up are refused by `telo check`.
