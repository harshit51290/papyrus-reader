//! Database layer for Papyrus Reader.
//!
//! Provides a SQLite-backed storage engine with:
//! - Automatic schema creation and migrations
//! - A single-writer connection for mutations
//! - Multiple reader connections for queries
//! - FTS5 full-text search indexes

pub mod migrations;
pub mod models;

#[cfg(test)]
mod tests;

use std::path::Path;
use std::sync::{Arc, Mutex};

use log::info;
use rusqlite::Connection;

use crate::errors::{AppError, AppResult};

/// Manages SQLite database connections for the application.
///
/// Uses a single writer pattern: one [`Connection`] behind a [`Mutex`] for all
/// writes, and the same connection (serialised) for reads. For a desktop app
/// with a single user this is sufficient and avoids WAL contention issues.
#[derive(Debug, Clone)]
pub struct Database {
    /// The single database connection, protected by a mutex.
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    /// Opens (or creates) the database at `path` and runs all pending
    /// migrations.
    ///
    /// # Errors
    /// Returns [`AppError::Database`] if the file cannot be opened or a
    /// migration fails.
    pub fn open(path: &Path) -> AppResult<Self> {
        let conn = Connection::open(path)?;

        // Enable WAL mode for better concurrency characteristics.
        conn.execute_batch("PRAGMA journal_mode=WAL;")?;
        // Enable foreign key enforcement.
        conn.execute_batch("PRAGMA foreign_keys=ON;")?;
        // Reasonable busy timeout (5 s).
        conn.busy_timeout(std::time::Duration::from_secs(5))?;

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };

        db.run_migrations()?;

        info!("Database opened successfully at {:?}", path);
        Ok(db)
    }

    /// Opens an **in-memory** database — useful for tests.
    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys=ON;")?;

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };

        db.run_migrations()?;

        info!("In-memory database opened successfully");
        Ok(db)
    }

    /// Returns a reference to the connection mutex.
    ///
    /// Callers should lock the mutex, execute their queries, and drop the guard
    /// promptly.
    pub fn conn(&self) -> &Mutex<Connection> {
        &self.conn
    }

    /// Runs all pending migrations in order.
    fn run_migrations(&self) -> AppResult<()> {
        let conn = self
            .conn
            .lock()
            .map_err(|e| AppError::Other(e.to_string()))?;
        migrations::run_all(&conn)
    }
}
