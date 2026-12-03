//! Rows read and written whole. No Node twin.

use super::values::{Row, Value};
use super::{placeholders, Tx};
use crate::error::Failure;

/// A row of one table, with every column the program reads or writes of it.
pub trait Record: Sized {
    const TABLE: &'static str;
    const COLUMNS: &'static [&'static str];

    fn read(row: Row) -> Result<Self, Failure>;
    fn values(&self) -> Vec<Value>;
}

/// `SELECT <columns> FROM <table> <rest>`.
pub async fn select<R: Record>(tx: &Tx<'_>, rest: &str, values: Vec<Value>) -> Result<Vec<R>, Failure> {
    let sql = format!("SELECT {} FROM {} {rest}", R::COLUMNS.join(", "), R::TABLE);
    tx.all(&sql, values).await?.into_iter().map(R::read).collect()
}

pub async fn select_one<R: Record>(tx: &Tx<'_>, rest: &str, values: Vec<Value>) -> Result<Option<R>, Failure> {
    Ok(select(tx, rest, values).await?.into_iter().next())
}

pub async fn by_id<R: Record>(tx: &Tx<'_>, id: &str) -> Result<Option<R>, Failure> {
    select_one(tx, "WHERE id = ?", vec![id.into()]).await
}

/// `INSERT INTO <table> … <rest>`; answers how many rows were inserted.
pub async fn insert<R: Record>(tx: &Tx<'_>, record: &R, rest: &str) -> Result<u64, Failure> {
    let columns = R::COLUMNS;
    let sql =
        format!("INSERT INTO {} ({}) VALUES {} {rest}", R::TABLE, columns.join(", "), placeholders(columns.len()));
    tx.run(&sql, record.values()).await
}

/// Declares the struct of a table's rows, its members named as the columns.
#[macro_export]
macro_rules! record {
    ($(#[$about:meta])* pub struct $name:ident of $table:literal { $($(#[$on:meta])* $column:ident: $type:ty),* $(,)? }) => {
        $(#[$about])*
        #[derive(Debug, Clone)]
        pub struct $name { $($(#[$on])* pub $column: $type),* }

        impl $crate::store::records::Record for $name {
            const TABLE: &'static str = $table;
            const COLUMNS: &'static [&'static str] = &[$(stringify!($column)),*];

            fn read(mut row: $crate::store::Row) -> Result<Self, $crate::error::Failure> {
                Ok(Self { $($column: row.take(stringify!($column))?),* })
            }

            fn values(&self) -> Vec<$crate::store::Value> {
                vec![$($crate::store::Value::from(self.$column.clone())),*]
            }
        }
    };
}
