//! What the generated shapes are declared with. No Node twin: there a union of literals is a type.

/// Text that is none of a closed list's words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnknownWord;

impl std::fmt::Display for UnknownWord {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the word is not one this generation defines")
    }
}

impl std::error::Error for UnknownWord {}

/// A list nothing else may come to: another word is refused.
macro_rules! closed_words {
    ($(#[$about:meta])* pub enum $name:ident { $($variant:ident = $word:literal),* $(,)? }) => {
        $(#[$about])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub enum $name { $($variant),* }

        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant),*];

            pub fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $word),* }
            }
        }

        impl std::str::FromStr for $name {
            type Err = $crate::words::UnknownWord;

            fn from_str(text: &str) -> Result<Self, Self::Err> {
                match text {
                    $($word => Ok(Self::$variant),)*
                    _ => Err($crate::words::UnknownWord),
                }
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                text.parse().map_err(serde::de::Error::custom)
            }
        }
    };
}

/// A list others may come to: a word not known is carried as it is.
macro_rules! open_words {
    ($(#[$about:meta])* pub enum $name:ident { $($variant:ident = $word:literal),* $(,)? }) => {
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub enum $name {
            $($variant,)*
            /// A word this generation does not define.
            Other(String),
        }

        impl $name {
            pub fn as_str(&self) -> &str {
                match self {
                    $(Self::$variant => $word,)*
                    Self::Other(word) => word,
                }
            }
        }

        impl From<&str> for $name {
            fn from(text: &str) -> Self {
                match text {
                    $($word => Self::$variant,)*
                    _ => Self::Other(text.to_owned()),
                }
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                Ok(Self::from(text.as_ref()))
            }
        }
    };
}

/// A member that holds one text and nothing else.
macro_rules! literal {
    ($name:ident, $word:literal) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
        pub struct $name;

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str($word)
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                if text != $word {
                    return Err(serde::de::Error::custom(concat!("the member is not ", $word)));
                }
                Ok(Self)
            }
        }
    };
}

/// A union told apart by one member, which others may come to: an object of a kind not known is
/// carried as it is, and one of a known kind is read as that kind or refused.
macro_rules! open_union {
    ($(#[$about:meta])* pub enum $name:ident by $tag:literal {
        $($variant:ident($shape:ty) = $word:literal),* $(,)?
    }) => {
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq)]
        pub enum $name {
            $($variant($shape),)*
            /// Of a kind this generation does not define.
            Other(Map<String, Value>),
        }

        const _: () = {
            #[derive(Serialize)]
            #[serde(tag = $tag)]
            enum Written<'a> {
                $(#[serde(rename = $word)] $variant(&'a $shape),)*
                #[serde(untagged)]
                Other(&'a Map<String, Value>),
            }

            #[derive(Deserialize)]
            #[serde(tag = $tag)]
            enum Known {
                $(#[serde(rename = $word)] $variant($shape),)*
            }

            impl Serialize for $name {
                fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                    match self {
                        $(Self::$variant(value) => Written::$variant(value),)*
                        Self::Other(value) => Written::Other(value),
                    }
                    .serialize(serializer)
                }
            }

            impl<'de> Deserialize<'de> for $name {
                fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                    use serde::de::Error;
                    let value = Map::deserialize(deserializer)?;
                    match value.get($tag).and_then(Value::as_str) {
                        Some($($word)|*) => match Known::deserialize(Value::Object(value)) {
                            $(Ok(Known::$variant(value)) => Ok(Self::$variant(value)),)*
                            Err(error) => Err(D::Error::custom(error)),
                        },
                        Some(_) => Ok(Self::Other(value)),
                        None => Err(D::Error::missing_field($tag)),
                    }
                }
            }
        };
    };
}

pub(crate) use {closed_words, literal, open_union, open_words};
