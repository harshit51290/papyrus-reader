//! Service layer — use cases that own transactions and business rules.
//!
//! Commands call into these; they never touch SQL directly.

pub mod analysis;
pub mod annotations;
pub mod backup;
pub mod bookmarks;
pub mod export;
pub mod flashcards;
pub mod import;
pub mod insight;
pub mod interop;
pub mod library;
pub mod links;
pub mod model_store;
pub mod notes;
pub mod organise;
pub mod pdf;
pub mod properties;
pub mod recent;
pub mod saved_searches;
pub mod saved_words;
pub mod search;
pub mod session;
pub mod settings;
pub mod sm2;
pub mod study;
pub mod studytools;
pub mod system;
pub mod tts;
pub mod updates;
