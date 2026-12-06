# Normalization

`Url.Normalize` is a function kind (`capability: Telo.Callable`): declare an instance with a policy and call it from CEL as `Url.<instance>(url)`, or `Self.<instance>(url)` within the declaring module. `Url.normalize` is the exported default instance. A function cannot be an invocable, so it is reached from CEL only.

The argument is a `Telo.Url` or text that reads as one; the result is a `Telo.Url`, and its text — `string(result)` — is the key to compare or deduplicate on.

## Rules

Always applied, in this order:

1. **WHATWG parsing**: the scheme and host are lower-cased, a port that is the scheme's default is dropped, `.` and `..` segments are removed, an internationalized host becomes its ASCII form, and a URL with no path gets `/`.
2. **RFC 3986 §6.2.2 escapes**: a percent-encoded unreserved character (`A-Z a-z 0-9 - . _ ~`) is the character itself (`%7E` is `~`), and the hex digits of every other escape are upper-case (`%2f` is `%2F`). Applied to the path, the query and a kept fragment.
3. **Empty query**: a `?` with no parameters left is dropped.

Then the policy:

| Key | Default | Meaning |
| --- | --- | --- |
| `removeFragment` | `true` | Drop the fragment. A bare `#` is dropped even when kept. |
| `sortQuery` | `true` | Order the parameters by name (code-unit order of the name as written); the values of one name stay in the order read. |
| `query.keep` | none | RE2 patterns on parameter names. When present, a parameter is kept only when its name matches one. |
| `query.remove` | none | RE2 patterns on parameter names. A parameter whose name matches one is removed, after `keep`. |

A parameter name is matched as a form decodes it (`+` is a space, escapes are decoded) and a pattern matches anywhere in it, so anchor with `^` and `$`. Patterns are [RE2](https://github.com/google/re2/wiki/Syntax); a pattern RE2 cannot read is refused by `telo check`. Parameters keep the spelling they were written in apart from rule 2, and a parameter written with no `=` stays without one.

```yaml
kind: Url.Normalize
metadata: { name: pageKey }
query: { remove: ["^utm_", "^fbclid$"] }
---
# string(Self.pageKey("HTTP://Acme.example:80/a/./b/../c?utm_source=x&b=2&a=1#top"))
#   is "http://acme.example/a/c?a=1&b=2"
```

Which parameters identify a page is the site's policy, so choose them per crawl or per site; a policy that keeps everything and sorts is `Url.normalize`.

## Failure

Text that does not read as an absolute URL fails the call: the expression fails as `ERR_FUNCTION_FAILED` carrying `ERR_URL_NORMALIZE_INVALID`, with the reason and never the text, since a URL may carry a password. A `Telo.Url` argument cannot fail.
