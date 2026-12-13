//! Audits a real reader database against the current schema.
//!
//! The fixture databases in `database/tests.rs` are made by the current build,
//! so they cannot answer the question this file exists for: *does the database
//! on a reader's disk open cleanly, and what does the migration do to it?*
//!
//! ## Usage
//!
//! ```text
//! cargo run --example upgrade_check -- path/to/copy/of/papyrus.db
//! ```
//!
//! **Pass a copy.** The tool opens the file with `Database::open`, which
//! applies every pending migration and writes to it. Point it at a copy and the
//! reader's own data is never at risk.
//!
//! ## What it reports
//!
//! - the schema version before and after the open, and which migrations ran
//! - the tables that exist, with a row count for each
//! - `PRAGMA integrity_check`
//! - `PRAGMA foreign_key_check`
//!
//! ## What it deliberately does not do
//!
//! **It does not assert that the version equals `CURRENT_VERSION`.** An earlier
//! version of this file did, and that assertion is what made the tool a
//! liability rather than a tool: the moment a migration was added, the check
//! stopped being a check and became a failure that read like a bug in the
//! migration. The version after the open is a *fact to report*, not a
//! condition to satisfy — a database on an older schema is the normal case
//! this tool exists to describe.

use std::path::PathBuf;

use papyrus_reader_lib::database::migrations;
use papyrus_reader_lib::database::Database;

fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("pass the path to a COPY of the reader database");

    let path = PathBuf::from(path);
    if !path.is_file() {
        eprintln!("{} is not a file", path.display());
        std::process::exit(2);
    }

    // The version the file carries on disk, read before anything opens it.
    let before = match rusqlite::Connection::open(&path) {
        Ok(conn) => conn
            .pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0))
            .unwrap_or(-1),
        Err(e) => {
            eprintln!("{} could not be opened: {e}", path.display());
            std::process::exit(2);
        }
    };

    // `Database::open` applies every migration the file has not seen.
    let db = match Database::open(&path) {
        Ok(db) => db,
        Err(e) => {
            eprintln!("the shipping open failed: {e}");
            std::process::exit(1);
        }
    };

    let after: i32 = db
        .conn()
        .lock()
        .unwrap()
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();

    println!("database   {}", path.display());
    println!(
        "version    {before} -> {after} (current = {})",
        migrations::CURRENT_VERSION
    );
    if before != after {
        println!(
            "migrations {} ran",
            if before < after {
                (before + 1)..=after
            } else {
                std::ops::RangeInclusive::new(before, before)
            }
            .map(|v| format!("v{v}"))
            .collect::<Vec<_>>()
            .join(", ")
        );
    }

    let conn = db.conn().lock().unwrap();

    let mut tables: Vec<String> = conn
        .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|r| r.unwrap())
        .collect();
    tables.sort();

    println!();
    println!("tables");
    for table in &tables {
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap_or(-1);
        println!("  {table:<24} {count}");
    }

    println!();
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .unwrap_or_else(|e| format!("could not run: {e}"));
    println!("integrity  {integrity}");

    // A foreign-key violation is a real defect in a migrated database, and it
    // is invisible to `integrity_check`.
    let mut violations = 0usize;
    let mut stmt = conn.prepare("PRAGMA foreign_key_check").unwrap();
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
        })
        .unwrap();
    for row in rows {
        let (table, rowid) = row.unwrap();
        violations += 1;
        println!("  fk  {table} row {rowid:?}");
    }
    drop(stmt);
    if violations == 0 {
        println!("foreign keys  no violations");
    } else {
        println!("foreign keys  {violations} violation(s)");
    }

    println!();
    if integrity == "ok" && violations == 0 {
        println!("OK");
    } else {
        eprintln!("PROBLEMS FOUND — see above.");
        std::process::exit(1);
    }
}
