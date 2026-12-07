//! The sign-in page's HTML: written here, every value escaped, no script, framed nowhere. No Node twin.

use telorun_http_transport::http::header::{HeaderName, CONTENT_TYPE};

use crate::protocol::message::Outgoing;

// Studio's own tokens and its button, input and dialog shapes, light and dark.
const STYLE: &str = ":root{--background:oklch(.985 0 0);--foreground:oklch(.145 0 0);--card:oklch(1 0 0);\
--primary:oklch(.205 0 0);--primary-foreground:oklch(.985 0 0);--secondary:oklch(.97 0 0);\
--secondary-foreground:oklch(.205 0 0);--muted-foreground:oklch(.556 0 0);--border:oklch(.922 0 0);\
--input:oklch(.922 0 0);--ring:oklch(.708 0 0);--destructive:oklch(.577 .245 27.325);--radius:.625rem;color-scheme:light}\
@media (prefers-color-scheme:dark){:root{--background:oklch(.145 0 0);--foreground:oklch(.985 0 0);\
--card:oklch(.205 0 0);--primary:oklch(.985 0 0);--primary-foreground:oklch(.205 0 0);--secondary:oklch(.269 0 0);\
--secondary-foreground:oklch(.985 0 0);--muted-foreground:oklch(.708 0 0);--border:oklch(.269 0 0);\
--input:oklch(.269 0 0);--ring:oklch(.556 0 0);color-scheme:dark}}\
*{box-sizing:border-box}\
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1rem;\
font:14px/1.5 Geist,'Geist Variable',ui-sans-serif,system-ui,sans-serif;background:var(--background);\
color:var(--foreground);-webkit-font-smoothing:antialiased}\
main{width:100%;max-width:24rem;padding:1.5rem;background:var(--card);border-radius:calc(var(--radius) + 4px);\
box-shadow:0 0 0 1px color-mix(in oklch,var(--foreground) 10%,transparent),0 1px 3px #0000000f}\
h1{font-size:1rem;font-weight:500;line-height:1;margin:0 0 1rem}p{margin:.5rem 0}\
label{display:block;margin:.875rem 0 .375rem;font-size:.875rem;font-weight:500}\
input{width:100%;height:2rem;padding:.25rem .625rem;font:inherit;font-size:.875rem;color:inherit;\
background:transparent;border:1px solid var(--input);border-radius:var(--radius);outline:none;\
transition:border-color .15s,box-shadow .15s}\
input:focus-visible{border-color:var(--ring);box-shadow:0 0 0 3px color-mix(in oklch,var(--ring) 50%,transparent)}\
button{display:inline-flex;align-items:center;justify-content:center;height:2rem;margin:1rem .5rem 0 0;\
padding:0 .625rem;font:inherit;font-size:.875rem;font-weight:500;white-space:nowrap;cursor:pointer;\
border:1px solid transparent;border-radius:var(--radius);background:var(--primary);color:var(--primary-foreground);\
transition:background .15s}\
button:hover{background:color-mix(in oklch,var(--primary) 80%,transparent)}\
button:focus-visible{outline:none;border-color:var(--ring);box-shadow:0 0 0 3px color-mix(in oklch,var(--ring) 50%,transparent)}\
button:active{transform:translateY(1px)}\
button.other{background:var(--secondary);color:var(--secondary-foreground)}\
button.other:hover{background:color-mix(in oklch,var(--secondary) 80%,transparent)}\
form+form{margin-top:1.25rem;padding-top:.25rem;border-top:1px solid var(--border)}\
a{color:inherit;text-underline-offset:3px}\
.error{color:var(--destructive)}.quiet{color:var(--muted-foreground);font-size:.875rem}";

/// Text as HTML holds it.
pub fn escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for letter in text.chars() {
        match letter {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            _ => escaped.push(letter),
        }
    }
    escaped
}

/// A whole page.
pub fn page(status: u16, title: &str, body: &str) -> Outgoing {
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>{} · Telo</title><style>{STYLE}</style></head><body><main><h1>{}</h1>{body}</main></body></html>",
        escape(title),
        escape(title)
    );
    Outgoing::empty(status)
        .header(CONTENT_TYPE, "text/html; charset=utf-8")
        .header(
            HeaderName::from_static("content-security-policy"),
            "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        )
        .header(HeaderName::from_static("referrer-policy"), "no-referrer")
        .header(HeaderName::from_static("x-content-type-options"), "nosniff")
        .body(html)
}

/// A paragraph of text.
pub fn text(text: &str) -> String {
    format!("<p>{}</p>", escape(text))
}

pub fn error(text: &str) -> String {
    format!("<p class=\"error\" role=\"alert\">{}</p>", escape(text))
}

/// One field of a form.
pub enum Field<'a> {
    Hidden(&'a str, &'a str),
    Text { name: &'a str, label: &'a str, value: &'a str, kind: &'a str, autocomplete: &'a str },
}

/// A form posted to `action`, its fields and its buttons (name, value, label).
pub fn form(action: &str, fields: &[Field<'_>], buttons: &[(&str, &str, &str)]) -> String {
    let mut html = format!("<form method=\"post\" action=\"{}\">", escape(action));
    for field in fields {
        match field {
            Field::Hidden(name, value) => {
                html.push_str(&format!(
                    "<input type=\"hidden\" name=\"{}\" value=\"{}\">",
                    escape(name),
                    escape(value)
                ));
            }
            Field::Text { name, label, value, kind, autocomplete } => html.push_str(&format!(
                "<label for=\"{name}\">{}</label><input id=\"{name}\" name=\"{name}\" type=\"{kind}\" value=\"{}\" \
                 autocomplete=\"{autocomplete}\" required>",
                escape(label),
                escape(value),
                name = escape(name),
                kind = escape(kind),
                autocomplete = escape(autocomplete)
            )),
        }
    }
    for (index, (name, value, label)) in buttons.iter().enumerate() {
        let class = if index == 0 { "" } else { " class=\"other\"" };
        html.push_str(&format!(
            "<button type=\"submit\" name=\"{}\" value=\"{}\"{class}>{}</button> ",
            escape(name),
            escape(value),
            escape(label)
        ));
    }
    html.push_str("</form>");
    html
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_value_is_escaped() {
        assert_eq!(escape("<a href=\"x\">'&'</a>"), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
        let html = form("/sign-in", &[Field::Hidden("request", "\"><script>")], &[("go", "1", "Go")]);
        assert!(!html.contains("<script>"));
    }
}
