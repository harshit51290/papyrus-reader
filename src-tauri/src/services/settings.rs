//! Settings use cases — a typed key-value store over the `settings` table.
//!
//! `settings.key` is a PRIMARY KEY, so every write goes through
//! `ON CONFLICT ... DO UPDATE`. A plain `INSERT` fails on the second write of
//! the same key, which is why there is no `insert_or_ignore` path here.

use rusqlite::{params, OptionalExtension};

use crate::database::models::Setting;
use crate::database::Database;
use crate::errors::{AppError, AppResult};

/// Reads a setting, returning `None` when the key is absent.
pub fn get(db: &Database, key: &str) -> AppResult<Option<Setting>> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let setting = conn
        .query_row(
            "SELECT key, value, updated_at FROM settings WHERE key = ?1",
            params![key],
            |row| {
                Ok(Setting {
                    key: row.get(0)?,
                    value: row.get(1)?,
                    updated_at: row.get(2)?,
                })
            },
        )
        .optional()?;
    Ok(setting)
}

/// Reads a setting, falling back to `default` when the key is absent.
///
/// This is the accessor UI code should use: a missing key is normal on a fresh
/// install, not an error.
pub fn get_or_default(db: &Database, key: &str, default: &str) -> AppResult<String> {
    Ok(get(db, key)?
        .map(|s| s.value)
        .unwrap_or_else(|| default.to_string()))
}

/// Writes a setting, replacing any existing value for that key.
pub fn set(db: &Database, key: &str, value: &str) -> AppResult<()> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    conn.execute(
        "INSERT INTO settings (key, value, updated_at)
         VALUES (?1, ?2, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')",
        params![key, value],
    )?;
    Ok(())
}

/// Reads and parses a JSON-encoded setting.
///
/// # Errors
/// [`AppError::Serialization`] if the stored value is not valid JSON for `T`.
pub fn get_json<T: serde::de::DeserializeOwned>(db: &Database, key: &str) -> AppResult<T> {
    let raw = get(db, key)?
        .map(|s| s.value)
        .unwrap_or_else(|| "null".to_string());
    Ok(serde_json::from_str(&raw)?)
}

/// Writes a JSON-encoded setting.
pub fn set_json<T: serde::Serialize>(db: &Database, key: &str, value: &T) -> AppResult<()> {
    set(db, key, &serde_json::to_string(value)?)
}

/// Deletes a setting. Returns whether a row was actually removed.
pub fn delete(db: &Database, key: &str) -> AppResult<bool> {
    let conn = db
        .conn()
        .lock()
        .map_err(|e| AppError::Other(e.to_string()))?;
    let changed = conn.execute("DELETE FROM settings WHERE key = ?1", params![key])?;
    Ok(changed > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_none_for_an_unset_key() {
        let db = Database::open_in_memory().unwrap();
        assert!(get(&db, "theme").unwrap().is_none());
    }

    #[test]
    fn get_or_default_falls_back_without_erroring() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(get_or_default(&db, "theme", "paper").unwrap(), "paper");
    }

    #[test]
    fn set_twice_replaces_the_value() {
        let db = Database::open_in_memory().unwrap();

        set(&db, "theme", "sepia").unwrap();
        assert_eq!(get_or_default(&db, "theme", "paper").unwrap(), "sepia");

        // The upsert is the whole point: no UNIQUE violation on the second write.
        set(&db, "theme", "midnight").unwrap();
        assert_eq!(get_or_default(&db, "theme", "paper").unwrap(), "midnight");
    }

    #[test]
    fn keys_are_independent() {
        let db = Database::open_in_memory().unwrap();

        set(&db, "theme", "oled").unwrap();
        set(&db, "density", "compact").unwrap();

        assert_eq!(get_or_default(&db, "theme", "").unwrap(), "oled");
        assert_eq!(get_or_default(&db, "density", "").unwrap(), "compact");
    }

    #[test]
    fn json_round_trip() {
        let db = Database::open_in_memory().unwrap();

        set_json(&db, "sidebar", &serde_json::json!({ "width": 320 })).unwrap();

        let back: serde_json::Value = get_json(&db, "sidebar").unwrap();
        assert_eq!(back["width"], 320);
    }

    #[test]
    fn json_default_is_null_when_unset() {
        let db = Database::open_in_memory().unwrap();
        let back: serde_json::Value = get_json(&db, "missing").unwrap();
        assert!(back.is_null());
    }

    #[test]
    fn delete_reports_whether_it_removed_anything() {
        let db = Database::open_in_memory().unwrap();

        set(&db, "theme", "ocean").unwrap();
        assert!(delete(&db, "theme").unwrap());
        assert!(!delete(&db, "theme").unwrap(), "second delete is a no-op");
        assert!(get(&db, "theme").unwrap().is_none());
    }

    #[test]
    fn corrupt_json_surfaces_as_a_serialization_error() {
        let db = Database::open_in_memory().unwrap();

        set(&db, "sidebar", "{not json").unwrap();

        let err = get_json::<serde_json::Value>(&db, "sidebar").unwrap_err();
        assert!(matches!(err, AppError::Serialization(_)));
    }
}
