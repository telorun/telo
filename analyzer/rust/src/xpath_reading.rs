//! XPath 1.0 expressions and the streamable XSLT pattern profile — the one reader of
//! both grammars, for the `xpath` and `xslt-pattern` formats and for the namespace
//! prefixes `x-telo-namespaces-from` judges. Mirrors `../../nodejs/src/xpath-reading.ts`,
//! word for word; both run `analyzer/xpath-conformance/vectors.json`. Offsets count code
//! points.

/// A prefixed name test, at the offset of its prefix.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrefixUse {
    pub prefix: String,
    pub offset: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum XPathReading {
    Prefixes(Vec<PrefixUse>),
    Invalid { reason: String, offset: usize },
}

/// The prefix XML binds itself (Namespaces in XML 1.0 §3), declared nowhere.
pub const XML_PREFIX: &str = "xml";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Name,
    Star,
    Literal,
    Number,
    Variable,
    End,
    Punct,
    Error,
}

/// A token: a name's local part (`*` for `prefix:*`), a punctuator, a literal's,
/// number's or variable's text, or an error token's reason.
#[derive(Clone)]
struct Token {
    kind: Kind,
    at: usize,
    text: String,
    prefix: Option<String>,
}

struct Refusal {
    reason: String,
    offset: usize,
}

type Parsed = Result<(), Refusal>;

const AXES: [&str; 13] = [
    "ancestor",
    "ancestor-or-self",
    "attribute",
    "child",
    "descendant",
    "descendant-or-self",
    "following",
    "following-sibling",
    "namespace",
    "parent",
    "preceding",
    "preceding-sibling",
    "self",
];

const NODE_TYPES: [&str; 4] = ["comment", "text", "processing-instruction", "node"];

/// The core function library: the least and most arguments each takes, `None` for no most.
fn arity(name: &str) -> Option<(usize, Option<usize>)> {
    Some(match name {
        "last" | "position" | "true" | "false" => (0, Some(0)),
        "count" | "id" | "boolean" | "not" | "lang" | "sum" | "floor" | "ceiling" | "round" => (1, Some(1)),
        "local-name" | "namespace-uri" | "name" | "string" | "string-length" | "normalize-space" | "number" => {
            (0, Some(1))
        }
        "concat" => (2, None),
        "starts-with" | "contains" | "substring-before" | "substring-after" => (2, Some(2)),
        "substring" => (2, Some(3)),
        "translate" => (3, Some(3)),
        _ => return None,
    })
}

const NAME_TEST: &str = "a name, '*' or 'prefix:*'";
const NODE_TEST: &str = "expected a node test — a name, '*', 'prefix:*' or a node type such as 'text()' —";
const NO_VARIABLES: &str =
    "a variable reference names a binding, and no variables are bound where a selector is evaluated";
const ATTRIBUTE_STEP: &str = "an attribute step picks an attribute, and a pattern picks an element: test the attribute in a predicate instead ('x[@name]')";
const ATTRIBUTES_ONLY: &str = "a predicate in the streamable profile reads only the element's attributes ('@name')";
const ARITHMETIC: &str =
    "arithmetic is outside the streamable profile's predicates, which compare an attribute with a literal";

fn is_name_start(c: char) -> bool {
    matches!(c as u32,
        0x41..=0x5a | 0x5f | 0x61..=0x7a | 0xc0..=0xd6 | 0xd8..=0xf6 | 0xf8..=0x2ff | 0x370..=0x37d
        | 0x37f..=0x1fff | 0x200c..=0x200d | 0x2070..=0x218f | 0x2c00..=0x2fef | 0x3001..=0xd7ff
        | 0xf900..=0xfdcf | 0xfdf0..=0xfffd | 0x10000..=0xeffff)
}

fn is_name_char(c: char) -> bool {
    is_name_start(c) || matches!(c as u32, 0x2d | 0x2e | 0x30..=0x39 | 0xb7 | 0x300..=0x36f | 0x203f..=0x2040)
}

fn is_digit(c: Option<char>) -> bool {
    matches!(c, Some('0'..='9'))
}

fn is_space(c: Option<char>) -> bool {
    matches!(c, Some(' ' | '\t' | '\r' | '\n'))
}

fn token(kind: Kind, at: usize, text: impl Into<String>) -> Token {
    Token { kind, at, text: text.into(), prefix: None }
}

/// Every token of `chars`; a character no token starts with ends the list with an
/// error token there, which the parser reports when it reaches it.
fn tokenize(chars: &[char]) -> Vec<Token> {
    let mut tokens = Vec::new();
    let text = |from: usize, to: usize| chars[from..to].iter().collect::<String>();
    let at_char = |i: usize| chars.get(i).copied();
    let mut i = 0;
    loop {
        while is_space(at_char(i)) {
            i += 1;
        }
        let at = i;
        let Some(c) = at_char(i) else {
            tokens.push(token(Kind::End, at, ""));
            return tokens;
        };
        let next = at_char(i + 1);
        let punct = |v: &str, tokens: &mut Vec<Token>, i: &mut usize| {
            *i += v.chars().count();
            tokens.push(token(Kind::Punct, at, v));
        };
        match c {
            '(' | ')' | '[' | ']' | '@' | ',' | '|' | '+' | '-' | '=' => {
                punct(&c.to_string(), &mut tokens, &mut i);
            }
            '.' => {
                if next == Some('.') {
                    punct("..", &mut tokens, &mut i);
                } else if is_digit(next) {
                    i += 1;
                    while is_digit(at_char(i)) {
                        i += 1;
                    }
                    tokens.push(token(Kind::Number, at, text(at, i)));
                } else {
                    punct(".", &mut tokens, &mut i);
                }
            }
            ':' => {
                if next == Some(':') {
                    punct("::", &mut tokens, &mut i);
                } else {
                    tokens.push(token(
                        Kind::Error,
                        at,
                        "a ':' stands only between a prefix and a local name, or in '::' after an axis name",
                    ));
                    return tokens;
                }
            }
            '/' => punct(if next == Some('/') { "//" } else { "/" }, &mut tokens, &mut i),
            '!' => {
                if next == Some('=') {
                    punct("!=", &mut tokens, &mut i);
                } else {
                    tokens.push(token(Kind::Error, at, "a '!' stands only in '!='"));
                    return tokens;
                }
            }
            '<' | '>' => {
                let v = if next == Some('=') { format!("{c}=") } else { c.to_string() };
                punct(&v, &mut tokens, &mut i);
            }
            '*' => {
                i += 1;
                tokens.push(token(Kind::Star, at, "*"));
            }
            '"' | '\'' => match chars[i + 1..].iter().position(|&d| d == c) {
                Some(found) => {
                    i = i + 1 + found + 1;
                    tokens.push(token(Kind::Literal, at, text(at, i)));
                }
                None => {
                    tokens.push(token(Kind::Error, at, "a string literal opened here is never closed"));
                    return tokens;
                }
            },
            '0'..='9' => {
                while is_digit(at_char(i)) {
                    i += 1;
                }
                if at_char(i) == Some('.') {
                    i += 1;
                    while is_digit(at_char(i)) {
                        i += 1;
                    }
                }
                tokens.push(token(Kind::Number, at, text(at, i)));
            }
            '$' => {
                i += 1;
                if !at_char(i).is_some_and(is_name_start) {
                    tokens.push(token(Kind::Error, at, "a '$' must be followed by a variable name"));
                    return tokens;
                }
                while at_char(i).is_some_and(is_name_char) {
                    i += 1;
                }
                if at_char(i) == Some(':') && at_char(i + 1).is_some_and(is_name_start) {
                    i += 1;
                    while at_char(i).is_some_and(is_name_char) {
                        i += 1;
                    }
                }
                tokens.push(token(Kind::Variable, at, text(at, i)));
            }
            c if is_name_start(c) => {
                while at_char(i).is_some_and(is_name_char) {
                    i += 1;
                }
                let first = text(at, i);
                if at_char(i) == Some(':') && at_char(i + 1) != Some(':') {
                    let colon = i;
                    i += 1;
                    if at_char(i) == Some('*') {
                        i += 1;
                        tokens.push(Token { kind: Kind::Name, at, text: "*".into(), prefix: Some(first) });
                    } else if at_char(i).is_some_and(is_name_start) {
                        let start = i;
                        while at_char(i).is_some_and(is_name_char) {
                            i += 1;
                        }
                        tokens.push(Token { kind: Kind::Name, at, text: text(start, i), prefix: Some(first) });
                    } else {
                        tokens.push(token(
                            Kind::Error,
                            colon + 1,
                            format!("expected a local name or '*' after the prefix '{first}:'"),
                        ));
                        return tokens;
                    }
                } else {
                    tokens.push(token(Kind::Name, at, first));
                }
            }
            c => {
                tokens.push(token(Kind::Error, at, format!("unexpected character '{c}'")));
                return tokens;
            }
        }
    }
}

fn describe(token: &Token) -> String {
    match token.kind {
        Kind::End => "the end".into(),
        Kind::Name => match &token.prefix {
            Some(prefix) => format!("'{prefix}:{}'", token.text),
            None => format!("'{}'", token.text),
        },
        Kind::Literal => "a string literal".into(),
        Kind::Number => format!("the number {}", token.text),
        Kind::Error => "an unreadable character".into(),
        Kind::Punct | Kind::Star | Kind::Variable => format!("'{}'", token.text),
    }
}

struct Cursor {
    tokens: Vec<Token>,
    index: usize,
    prefixes: Vec<PrefixUse>,
}

impl Cursor {
    fn peek(&self, ahead: usize) -> &Token {
        &self.tokens[(self.index + ahead).min(self.tokens.len() - 1)]
    }

    fn next(&mut self) -> Token {
        let token = self.peek(0).clone();
        if self.index < self.tokens.len() - 1 {
            self.index += 1;
        }
        token
    }

    fn is(&self, v: &str, ahead: usize) -> bool {
        let token = self.peek(ahead);
        token.kind == Kind::Punct && token.text == v
    }

    /// An unprefixed name token spelled `word`.
    fn is_word(&self, word: &str) -> bool {
        let token = self.peek(0);
        token.kind == Kind::Name && token.prefix.is_none() && token.text == word
    }

    fn kind(&self) -> Kind {
        self.peek(0).kind
    }

    fn is_comparison(&self) -> bool {
        ["=", "!=", "<", "<=", ">", ">="].iter().any(|v| self.is(v, 0))
    }

    /// A refusal at `token`; an unreadable character there is refused for what it is.
    fn fail_at<T>(&self, reason: impl Into<String>, token: &Token) -> Result<T, Refusal> {
        if token.kind == Kind::Error {
            return Err(Refusal { reason: token.text.clone(), offset: token.at });
        }
        Err(Refusal { reason: reason.into(), offset: token.at })
    }

    fn fail<T>(&self, reason: impl Into<String>) -> Result<T, Refusal> {
        self.fail_at(reason, self.peek(0))
    }

    fn expect(&mut self, v: &str, purpose: &str) -> Parsed {
        if !self.is(v, 0) {
            return self.fail(format!("expected '{v}' {purpose}, found {}", describe(self.peek(0))));
        }
        self.next();
        Ok(())
    }

    /// Records the prefix of the name test at the cursor, then steps past it.
    fn name_test(&mut self) {
        let token = self.next();
        if token.kind == Kind::Name {
            if let Some(prefix) = token.prefix {
                self.prefixes.push(PrefixUse { prefix, offset: token.at });
            }
        }
    }

    /// An axis name and its '::' at the cursor; a name that is no axis refused.
    fn axis(&mut self) -> Parsed {
        let token = self.peek(0);
        if token.kind != Kind::Name || token.prefix.is_some() || !AXES.contains(&token.text.as_str()) {
            return self.fail(format!("{} is no axis; the axes are {}", describe(token), AXES.join(", ")));
        }
        self.next();
        self.next();
        Ok(())
    }

    fn finish(&self, purpose: &str) -> Parsed {
        if self.kind() != Kind::End {
            return self.fail(format!("expected {purpose}, found {}", describe(self.peek(0))));
        }
        Ok(())
    }
}

fn reading(text: &str, parse: impl FnOnce(&mut Cursor) -> Parsed) -> XPathReading {
    let chars: Vec<char> = text.chars().collect();
    let mut cursor = Cursor { tokens: tokenize(&chars), index: 0, prefixes: Vec::new() };
    match parse(&mut cursor) {
        Ok(()) => XPathReading::Prefixes(cursor.prefixes),
        Err(refusal) => XPathReading::Invalid { reason: refusal.reason, offset: refusal.offset },
    }
}

/// An XPath 1.0 expression, read to the prefixes its name tests write.
pub fn read_xpath(text: &str) -> XPathReading {
    reading(text, |c| {
        expression(c)?;
        c.finish("an operator or the end")
    })
}

/// An XSLT pattern in the streamable profile, read to the prefixes its name tests write.
pub fn read_xslt_pattern(text: &str) -> XPathReading {
    reading(text, |c| {
        alternative(c)?;
        while c.is("|", 0) {
            c.next();
            alternative(c)?;
        }
        c.finish("'|', '/', '//' or the end")
    })
}

/// The uses in `prefixes` of a prefix `declared` does not hold, the first use of each;
/// the `xml` prefix is bound by XML itself.
pub fn undeclared_prefixes(prefixes: &[PrefixUse], declared: &[String]) -> Vec<PrefixUse> {
    let mut out: Vec<PrefixUse> = Vec::new();
    for used in prefixes {
        if used.prefix == XML_PREFIX || declared.contains(&used.prefix) {
            continue;
        }
        if out.iter().any(|held| held.prefix == used.prefix) {
            continue;
        }
        out.push(used.clone());
    }
    out
}

// The expression grammar.

fn expression(c: &mut Cursor) -> Parsed {
    binary(c, 0)
}

fn operator_at(c: &Cursor, level: usize) -> bool {
    match level {
        0 => c.is_word("or"),
        1 => c.is_word("and"),
        2 => c.is("=", 0) || c.is("!=", 0),
        3 => c.is("<", 0) || c.is("<=", 0) || c.is(">", 0) || c.is(">=", 0),
        4 => c.is("+", 0) || c.is("-", 0),
        _ => c.kind() == Kind::Star || c.is_word("div") || c.is_word("mod"),
    }
}

fn binary(c: &mut Cursor, level: usize) -> Parsed {
    if level == 6 {
        return unary(c);
    }
    binary(c, level + 1)?;
    while operator_at(c, level) {
        c.next();
        binary(c, level + 1)?;
    }
    Ok(())
}

fn unary(c: &mut Cursor) -> Parsed {
    if c.is("-", 0) {
        c.next();
        return unary(c);
    }
    path(c)?;
    while c.is("|", 0) {
        c.next();
        path(c)?;
    }
    Ok(())
}

fn starts_step(c: &Cursor) -> bool {
    let token = c.peek(0);
    match token.kind {
        Kind::Star => true,
        Kind::Punct => matches!(token.text.as_str(), "@" | "." | ".."),
        Kind::Name => {
            if c.is("::", 1) {
                true
            } else if c.is("(", 1) {
                token.prefix.is_none() && NODE_TYPES.contains(&token.text.as_str())
            } else {
                true
            }
        }
        _ => false,
    }
}

fn path(c: &mut Cursor) -> Parsed {
    if c.is("/", 0) {
        c.next();
        if starts_step(c) {
            relative_path(c)?;
        }
        return Ok(());
    }
    if c.is("//", 0) {
        c.next();
        return relative_path(c);
    }
    if starts_step(c) {
        return relative_path(c);
    }
    primary(c)?;
    while c.is("[", 0) {
        predicate(c)?;
    }
    if c.is("/", 0) || c.is("//", 0) {
        c.next();
        relative_path(c)?;
    }
    Ok(())
}

fn relative_path(c: &mut Cursor) -> Parsed {
    step(c)?;
    while c.is("/", 0) || c.is("//", 0) {
        c.next();
        step(c)?;
    }
    Ok(())
}

fn step(c: &mut Cursor) -> Parsed {
    if c.is(".", 0) || c.is("..", 0) {
        c.next();
        return Ok(());
    }
    if c.kind() == Kind::Name && c.is("::", 1) {
        c.axis()?;
    } else if c.is("@", 0) {
        c.next();
    }
    let token = c.peek(0).clone();
    if token.kind == Kind::Star {
        c.next();
    } else if token.kind == Kind::Name && c.is("(", 1) {
        if token.prefix.is_some() || !NODE_TYPES.contains(&token.text.as_str()) {
            return c.fail(format!("{NODE_TEST} found the function call {}", describe(&token)));
        }
        c.next();
        c.next();
        if token.text == "processing-instruction" && c.kind() == Kind::Literal {
            c.next();
        }
        c.expect(")", &format!("to close '{}('", token.text))?;
    } else if token.kind == Kind::Name {
        c.name_test();
    } else {
        return c.fail(format!("{NODE_TEST} found {}", describe(&token)));
    }
    while c.is("[", 0) {
        predicate(c)?;
    }
    Ok(())
}

fn predicate(c: &mut Cursor) -> Parsed {
    c.next();
    expression(c)?;
    c.expect("]", "to close the predicate")
}

fn primary(c: &mut Cursor) -> Parsed {
    let token = c.peek(0).clone();
    if token.kind == Kind::Variable {
        return c.fail(NO_VARIABLES);
    }
    if c.is("(", 0) {
        c.next();
        expression(c)?;
        return c.expect(")", "to close the parenthesis");
    }
    if matches!(token.kind, Kind::Literal | Kind::Number) {
        c.next();
        return Ok(());
    }
    if token.kind == Kind::Name && c.is("(", 1) {
        return call(c, &token);
    }
    c.fail(format!("expected an expression, found {}", describe(&token)))
}

fn call(c: &mut Cursor, token: &Token) -> Parsed {
    if token.prefix.is_some() {
        return c.fail(format!(
            "{} is no function of the XPath 1.0 core library; extension functions are not available",
            describe(token)
        ));
    }
    let Some((least, most)) = arity(&token.text) else {
        return c.fail(format!("{} is no function of the XPath 1.0 core library", describe(token)));
    };
    c.next();
    c.next();
    let mut count = 0;
    if !c.is(")", 0) {
        expression(c)?;
        count += 1;
        while c.is(",", 0) {
            c.next();
            expression(c)?;
            count += 1;
        }
    }
    c.expect(")", &format!("to close '{}('", token.text))?;
    if count < least || most.is_some_and(|most| count > most) {
        let takes = match most {
            Some(most) if most == least => format!("{least} argument{}", if least == 1 { "" } else { "s" }),
            None => format!("at least {least} arguments"),
            Some(most) => format!("{least} to {most} arguments"),
        };
        return c.fail_at(format!("'{}()' takes {takes}, not {count}", token.text), token);
    }
    Ok(())
}

// The streamable pattern profile.

#[derive(Clone, Copy, PartialEq, Eq)]
enum OperandKind {
    Attribute,
    Test,
    Literal,
    Number,
}

/// What a predicate operand is, and the token it starts at.
struct Operand {
    kind: OperandKind,
    at: Token,
}

fn alternative(c: &mut Cursor) -> Parsed {
    if c.is("/", 0) {
        let slash = c.next();
        if c.kind() == Kind::End || c.is("|", 0) {
            return c.fail_at(
                "'/' alone matches the document itself, which is no element: name the element after it ('/feed')",
                &slash,
            );
        }
    } else if c.is("//", 0) {
        c.next();
    }
    pattern_step(c)?;
    while c.is("/", 0) || c.is("//", 0) {
        c.next();
        pattern_step(c)?;
    }
    Ok(())
}

fn pattern_step(c: &mut Cursor) -> Parsed {
    let token = c.peek(0).clone();
    if c.is(".", 0) || c.is("..", 0) {
        return c.fail(format!(
            "{} is outside the streamable profile, which steps only to a child ('/') or a descendant ('//')",
            describe(&token)
        ));
    }
    if c.is("@", 0) {
        return c.fail(ATTRIBUTE_STEP);
    }
    if token.kind == Kind::Name && c.is("::", 1) {
        let axis = token.text.as_str();
        if token.prefix.is_none() && axis == "attribute" {
            return c.fail(ATTRIBUTE_STEP);
        }
        if token.prefix.is_none() && AXES.contains(&axis) && axis != "child" {
            return c.fail(format!(
                "the '{axis}' axis is outside the streamable profile, which steps only to a child ('/') or a descendant ('//')"
            ));
        }
        c.axis()?;
    }
    let test = c.peek(0).clone();
    if test.kind == Kind::Name && c.is("(", 1) {
        if test.prefix.is_none() && NODE_TYPES.contains(&test.text.as_str()) {
            return c.fail(format!(
                "'{}()' matches nodes that are no element; a pattern step is a name test — {NAME_TEST}",
                test.text
            ));
        }
        return c.fail(format!("a function is outside the streamable profile; a pattern step is a name test — {NAME_TEST}"));
    }
    if test.kind == Kind::Star {
        c.next();
    } else if test.kind == Kind::Name {
        c.name_test();
    } else {
        return c.fail(format!("expected a name test — {NAME_TEST} — found {}", describe(&test)));
    }
    while c.is("[", 0) {
        c.next();
        let operand = or(c)?;
        require_test(c, &operand)?;
        c.expect("]", "to close the predicate")?;
    }
    Ok(())
}

fn require_test(c: &Cursor, operand: &Operand) -> Parsed {
    match operand.kind {
        OperandKind::Number => c.fail_at(
            "a number in a predicate selects by position, which a stream cannot know on reaching the element; test an attribute instead ('[@name]')",
            &operand.at,
        ),
        OperandKind::Literal => c.fail_at(
            "a string alone tests no attribute; a predicate in the streamable profile tests '@name' or compares it ('[@type = \"x\"]')",
            &operand.at,
        ),
        _ => Ok(()),
    }
}

fn or(c: &mut Cursor) -> Result<Operand, Refusal> {
    let first = and(c)?;
    if !c.is_word("or") {
        return Ok(first);
    }
    require_test(c, &first)?;
    while c.is_word("or") {
        c.next();
        let next = and(c)?;
        require_test(c, &next)?;
    }
    Ok(Operand { kind: OperandKind::Test, at: first.at })
}

fn and(c: &mut Cursor) -> Result<Operand, Refusal> {
    let first = comparison(c)?;
    if !c.is_word("and") {
        return Ok(first);
    }
    require_test(c, &first)?;
    while c.is_word("and") {
        c.next();
        let next = comparison(c)?;
        require_test(c, &next)?;
    }
    Ok(Operand { kind: OperandKind::Test, at: first.at })
}

fn refuse_operators(c: &Cursor) -> Parsed {
    if c.is("+", 0) || c.is("-", 0) || c.kind() == Kind::Star || c.is_word("div") || c.is_word("mod") {
        return c.fail(ARITHMETIC);
    }
    if c.is("|", 0) {
        return c.fail("a union is outside the streamable profile's predicates");
    }
    Ok(())
}

fn comparison(c: &mut Cursor) -> Result<Operand, Refusal> {
    let left = operand(c)?;
    refuse_operators(c)?;
    if !c.is_comparison() {
        return Ok(left);
    }
    c.next();
    let right = operand(c)?;
    refuse_operators(c)?;
    if c.is_comparison() {
        return c.fail("a comparison compares two values; join comparisons with 'and' or 'or'");
    }
    if left.kind != OperandKind::Attribute && right.kind != OperandKind::Attribute {
        return c.fail_at(
            "this comparison reads no attribute; a predicate in the streamable profile compares an attribute with a literal or another attribute",
            &left.at,
        );
    }
    Ok(Operand { kind: OperandKind::Test, at: left.at })
}

fn operand(c: &mut Cursor) -> Result<Operand, Refusal> {
    let token = c.peek(0).clone();
    if c.is("(", 0) {
        c.next();
        let inner = or(c)?;
        c.expect(")", "to close the parenthesis")?;
        return Ok(Operand { kind: inner.kind, at: token });
    }
    if c.is("@", 0) {
        c.next();
        attribute_name(c)?;
        return Ok(Operand { kind: OperandKind::Attribute, at: token });
    }
    if token.kind == Kind::Name && c.is("::", 1) {
        if token.prefix.is_none() && token.text == "attribute" {
            c.axis()?;
            attribute_name(c)?;
            return Ok(Operand { kind: OperandKind::Attribute, at: token });
        }
        if token.prefix.is_none() && AXES.contains(&token.text.as_str()) {
            return c.fail(format!(
                "the '{}' axis reads beyond the element's attributes; {ATTRIBUTES_ONLY}",
                token.text
            ));
        }
        c.axis()?;
    }
    if matches!(token.kind, Kind::Literal | Kind::Number) {
        c.next();
        let kind = if token.kind == Kind::Literal { OperandKind::Literal } else { OperandKind::Number };
        return Ok(Operand { kind, at: token });
    }
    if c.is("-", 0) {
        c.next();
        if c.kind() != Kind::Number {
            return c.fail_at(ARITHMETIC, &token);
        }
        c.next();
        return Ok(Operand { kind: OperandKind::Number, at: token });
    }
    if token.kind == Kind::Variable {
        return c.fail(NO_VARIABLES);
    }
    if token.kind == Kind::Name && c.is("(", 1) {
        if token.prefix.is_none() && NODE_TYPES.contains(&token.text.as_str()) {
            return c.fail(format!("'{}()' reads beyond the element's attributes; {ATTRIBUTES_ONLY}", token.text));
        }
        return c.fail("a function is outside the streamable profile; a predicate compares the element's attributes with literals");
    }
    if matches!(token.kind, Kind::Name | Kind::Star) {
        return c.fail(format!("{} reads child elements; {ATTRIBUTES_ONLY}", describe(&token)));
    }
    if c.is(".", 0) || c.is("..", 0) || c.is("/", 0) || c.is("//", 0) {
        return c.fail(format!("{} reads beyond the element's attributes; {ATTRIBUTES_ONLY}", describe(&token)));
    }
    c.fail(format!("expected an attribute ('@name'), a string or a number, found {}", describe(&token)))
}

fn attribute_name(c: &mut Cursor) -> Parsed {
    let token = c.peek(0).clone();
    if token.kind == Kind::Star || (token.kind == Kind::Name && !c.is("(", 1)) {
        c.name_test();
    } else {
        return c.fail(format!("expected an attribute name — {NAME_TEST} — found {}", describe(&token)));
    }
    if c.is("/", 0) || c.is("//", 0) || c.is("[", 0) {
        return c.fail(format!(
            "a predicate in the streamable profile reads an attribute's value alone, found {}",
            describe(c.peek(0))
        ));
    }
    Ok(())
}
