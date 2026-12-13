//! Central error types for Papyrus Reader.
//!
//! All subsystems convert their errors into [`AppError`] so that Tauri commands
//! can return a uniform `Result<T, String>` to the frontend.

use serde::Serialize;
use thiserror::Error;

/// Top-level application error that every subsystem maps into.
///
/// Serialises to a plain string so Tauri can return it over IPC: the frontend
/// renders the message and never inspects a variant tag. The `Serialize` impl
/// is written by hand because the derive would either need a
/// `From<AppError> for String` impl (which collides with Tauri's command
/// error handling) or drop the variant prefix entirely.
#[derive(Debug, Error)]
pub enum AppError {
    /// SQLite / rusqlite errors.
    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),

    /// Generic I/O errors (file open, read, write, etc.).
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    /// JSON serialization / deserialization errors.
    #[error("Serialization error: {0}")]
    Serialization(#[from] serde_json::Error),

    /// A resource (document, collection, bookmark, …) was not found.
    #[error("Not found: {0}")]
    NotFound(String),

    /// The caller supplied an invalid argument.
    #[error("Invalid argument: {0}")]
    InvalidArgument(String),

    /// Duplicate resource detected (e.g. importing the same PDF twice).
    #[error("Duplicate: {0}")]
    Duplicate(String),

    /// PDF-specific errors.
    #[error("PDF error: {0}")]
    Pdf(String),

    /// TTS engine errors.
    #[error("TTS error: {0}")]
    Tts(String),

    /// Dictionary lookup errors.
    #[error("Dictionary error: {0}")]
    Dictionary(String),

    /// OCR processing errors.
    #[error("OCR error: {0}")]
    Ocr(String),

    /// AI / LLM integration errors.
    #[error("AI error: {0}")]
    Ai(String),

    /// Export errors.
    #[error("Export error: {0}")]
    Export(String),

    /// Tauri runtime errors.
    #[error("Tauri error: {0}")]
    Tauri(String),

    /// Catch-all for unexpected failures.
    #[error("{0}")]
    Other(String),
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

/// Convenience alias used throughout the backend.
pub type AppResult<T> = Result<T, AppError>;

/// Narrows an `AppError` to the string the IPC boundary carries.
///
/// Prefer `.map_err(err)` over `?` inside `#[tauri::command]` bodies: the
/// implicit `From` conversion requires the error type to be a bare `String`,
/// and `AppError` is deliberately *not* one.
pub fn message(err: AppError) -> String {
    err.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn variants_render_readable_messages() {
        assert_eq!(
            AppError::NotFound("document d1".into()).to_string(),
            "Not found: document d1"
        );
        assert_eq!(
            AppError::Duplicate("/a.pdf".into()).to_string(),
            "Duplicate: /a.pdf"
        );
    }

    #[test]
    fn serialises_as_a_bare_string() {
        // Tauri ships the serialised form to the UI as `err.message`.
        let json = serde_json::to_value(AppError::Pdf("bad xref".into())).unwrap();
        assert_eq!(json, serde_json::json!("PDF error: bad xref"));
    }

    #[test]
    fn rusqlite_errors_convert_into_database_variant() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        let sql: Result<(), _> = conn.execute_batch("SELECT * FROM nope");
        let app: AppError = sql.unwrap_err().into();
        assert!(matches!(app, AppError::Database(_)));
    }

    #[test]
    fn message_helper_matches_display() {
        let e = AppError::Tts("voice pack missing".into());
        let expected = e.to_string();
        assert_eq!(message(e), expected);
    }
}
