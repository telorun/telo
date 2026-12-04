# Trace links

An exemplar carries the trace id it was recorded under. With `traceUrl` set on the explorer — an app-relative path or an absolute address with `{traceId}` — each exemplar row also carries `traceHref`, the address with the id filled in, drawn as a link. Without it `traceHref` is empty and the row shows its trace id only.
