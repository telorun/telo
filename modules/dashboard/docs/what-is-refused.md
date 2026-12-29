# What is refused

Every check runs in `telo check`, when an application starts, and when a dashboard written as text is judged, with the same code at the same place.

| Written | Code |
| --- | --- |
| a dimension or measure the panel's dataset lacks, in its own `query` | `VALUE_UNKNOWN` |
| the same in a filter of the dashboard or in an overlay's `query`; a `sort` by a property not asked for | `SEMANTIC_LAYER_FIELD_UNKNOWN` |
| a property of `row`, `previous`, `parameters` or `repeat` that is not there | `CEL_UNKNOWN_FIELD` |
| `previous` read without a guard | `CEL_NULLABLE_ACCESS` |
| a grain on a dimension that is no time, or not asked for | `SEMANTIC_LAYER_GRAIN_INVALID` |
| a comparison along a dimension that is no time, or along instants the question groups by without a grain | `SEMANTIC_LAYER_COMPARISON_INVALID` |
| more dimensions or measures than the dataset's `limits` allow, in a panel's or an overlay's `query` | `SEMANTIC_LAYER_LIMIT_EXCEEDED` |
| an overlay on a chart with no axes | `VISUALIZATION_SCALE_MISMATCH` |
| a colour scale on `x`, or any scale on a channel it cannot draw | `REFERENCE_KIND_MISMATCH` |
| a `ShapeMark` in an overlay of a plot without `GeographicCoordinates` | `VISUALIZATION_COORDINATES_MISMATCH` |
| a control, a selection or `unfilteredBy` naming no parameter | `DASHBOARD_PARAMETER_UNKNOWN` |
| a filter's `parameter` naming no parameter | `VALUE_UNKNOWN` |
| a control or filter whose values do not fit its parameter | `DASHBOARD_PARAMETER_TYPE_MISMATCH` |
| two controls writing one parameter | `DASHBOARD_PARAMETER_CONTROL_DUPLICATE` |
| a period control whose presets start the week on another day than the dashboard | `DASHBOARD_WEEK_START_MISMATCH` |
| a period control starting at a period it does not offer | `UI_DATE_RANGE_PRESET_UNKNOWN` |
| a parameter's own `default` that does not fit its schema and names no period its control offers | `DASHBOARD_PARAMETER_DEFAULT_INVALID` |
| a repeat's `limit` above 100 | `SCHEMA_VIOLATION` |
| more than 10 `overlays` on one panel | `SCHEMA_VIOLATION` |
| a section without a `title` | `SCHEMA_VIOLATION` |
| a dashboard's `title` written with `values` | `SCHEMA_VIOLATION` |
| a placeholder in a dashboard's `title` | `MESSAGE_PLACEHOLDER_UNBOUND` |
| two panels side by side with one name: in the dashboard, in one section, or in the tabs of one panel | `DASHBOARD_PANEL_NAME_DUPLICATE` |
| two dashboards of a catalog with one name | `DASHBOARD_NAME_DUPLICATE` |

The `SEMANTIC_LAYER_*`, `VISUALIZATION_*` and `DASHBOARD_*` codes and `UI_DATE_RANGE_PRESET_UNKNOWN` name rules. The diagnostic itself is `RESOURCE_RULE_VIOLATED`, or `REFERRER_RULE_VIOLATED` for a control judged against the dashboard holding it, with the rule printed before it, as `rule` under `-o json`. A finding about a dashboard written as text carries it as `rule`.

A limit written as an expression is known only when the dataset is asked, so nothing is refused for it here. A `default` or a control's parameter that is computed, or a default that breaks a keyword the rule does not read, such as a `pattern`, is refused when the dashboard is saved, and for a declared one when it is opened: `ERR_DASHBOARD_INVALID`, with the mistake in its `issues`. To have a value of the deployment refused at the start, give its variable an `enum`.

## In a saved document

A document that is saved is also held to the catalog, at the place of the mistake:

| Written | Code |
| --- | --- |
| a dataset, composite, mark, chart or map the catalog has no key for | `UNRESOLVED_REFERENCE` |
| one written out, or named with `!ref`, where a key belongs; a `to` or `presets` that names anything of the application | `INVALID_REFERENCE` |
| a document that is no `Dashboards.Dashboard` | `UNDEFINED_KIND` |
| a `name` other than the one it is saved under, or a computed `name` or tag | `SCHEMA_VIOLATION` |
| an entry its reader may not use, which is all that is said of a mistake there | `DASHBOARD_FORBIDDEN` |
| lists and mappings nested past 100 levels | `SCHEMA_NESTING_EXCEEDED` |
| no YAML document, a key written twice, an alias inside the value its own anchor names, or aliases that repeat a value more than 100 times | `MANIFEST_PARSE_FAILED` |
| a tag other than `!cel`, `!interpolate` and `!literal`, such as `!!set` | `PREPARED_TAG_UNSUPPORTED` |
| more than one of the rules above can compare, at the list that holds it, or together | `PREPARED_LIMIT_EXCEEDED` |
| more than 256 KiB, 30,000 values, 5,000 expressions, 200 panels, 1,000 parts or 300 questions, which keeps the rest from being judged | `DASHBOARD_LIMIT_EXCEEDED` |

`DASHBOARD_FORBIDDEN` and `DASHBOARD_LIMIT_EXCEEDED` are what a read says of a stored dashboard. A save is refused whole there, with `ERR_DASHBOARD_FORBIDDEN` and `ERR_DASHBOARD_LIMIT_EXCEEDED`: [how large one may be](saving-dashboards.md#how-large-one-may-be).
