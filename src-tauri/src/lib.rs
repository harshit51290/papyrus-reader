//! Papyrus Reader — application core.
//!
//! One Rust core, every platform. The Tauri shell (desktop + mobile) and the
//! WASM build both mount this crate; all platform-agnostic logic (storage,
//! text extraction, TTS, dictionary, search) lives behind the module tree here
//! and is surfaced to the UI as Tauri commands.
//!
//! ## Layering
//!
//! ```text
//! commands/   thin, serialisable Tauri command surface (one fn == one IPC call)
//! services/   use cases; owns transactions, calls into database/ and pdf/
//! database/   SQLite + FTS5 persistence, one writer connection
//! errors.rs   the single AppError every subsystem converts into
//! ```
//!
//! Commands must stay thin: they validate input, call a service, and map
//! `AppError` to a `String` for the IPC boundary. Anything with real logic
//! belongs in a service so it can be unit-tested without a Tauri runtime.

pub mod commands;
pub mod database;
pub mod dictionary;
pub mod errors;
pub mod services;
pub mod tts;

use tauri::Manager;

use crate::database::Database;
use crate::errors::message;

/// Managed application state, injected into every command via `tauri::State`.
///
/// Cheap to clone: the database holds an `Arc<Mutex<Connection>>`.
pub struct AppState {
    pub db: Database,
}

/// Resolves the per-user data directory for this platform and creates it.
///
/// Portable mode wins: when the portable marker sits beside the executable,
/// the configuration lives in that folder and nowhere else. This also
/// collapses the second copy of the derivation — the one in
/// `services::model_store` is the one that is now called.
fn data_dir() -> std::path::PathBuf {
    let dir = crate::services::system::resolve_data_dir();
    // Best-effort: a failure here surfaces as a Database error on open().
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Liveness probe used by the frontend to confirm the IPC bridge is up.
#[tauri::command]
fn health_check() -> &'static str {
    "ok"
}

/// Returns the absolute path of the active database file (diagnostics panel).
///
/// Takes no state: the path is derived from the platform data directory, which is
/// the same directory `setup` opens. Both go through [`data_dir`] so the two can
/// never drift apart and report a path that is not the live one.
#[tauri::command]
fn database_path() -> String {
    data_dir().join("papyrus.db").to_string_lossy().into_owned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // Seed the one data-directory answer every subsystem shares.
            // On Android `dirs` has no answer and the fallback would be a
            // relative path the sandbox cannot create; Tauri's own
            // resolution names the app's files directory there, and the
            // same directory the desktop derivation already used.
            if let Ok(dir) = app.path().app_data_dir() {
                crate::services::model_store::set_app_data_dir(dir);
            }
            let db = Database::open(&data_dir().join("papyrus.db")).map_err(message)?;
            app.manage(AppState { db });
            // Feature 1007. The app's own log, in a file the reader can read
            // back in the app. The app never installed a logger before, so
            // there was no log to show.
            crate::services::system::init_logging(&data_dir());
            // Features 1004, 1005. A backup every week, keeping the last few.
            crate::services::system::start_backup_scheduler(
                app.state::<AppState>().db.clone(),
                data_dir(),
                crate::services::system::BACKUP_KEEP,
            );
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            health_check,
            database_path,
            commands::list_documents,
            commands::get_document,
            commands::create_document,
            commands::update_document,
            commands::delete_document,
            commands::library_stats,
            commands::documents::import_document,
            commands::documents::inspect_pdf,
            commands::documents::read_pdf_outline,
            commands::annotations::list_annotations,
            commands::annotations::annotations_on_page,
            commands::annotations::annotation_page_counts,
            commands::annotations::create_annotation,
            commands::annotations::update_annotation,
            commands::annotations::set_annotation_color,
            commands::annotations::trash_annotation,
            commands::annotations::restore_annotation,
            commands::annotations::delete_annotation,
            commands::annotations::search_annotations,
            commands::annotations::export_annotations_markdown,
            commands::bookmarks::list_bookmarks,
            commands::bookmarks::all_bookmarks,
            commands::bookmarks::get_bookmark,
            commands::bookmarks::reading_position,
            commands::bookmarks::create_bookmark,
            commands::bookmarks::update_bookmark,
            commands::bookmarks::delete_bookmark,
            commands::bookmarks::set_page_bookmark,
            commands::bookmarks::save_reading_position,
            commands::bookmarks::record_page_visit,
            commands::bookmarks::reading_history,
            commands::bookmarks::bookmark_page_counts,
            commands::bookmarks::bookmarks_on_page,
            commands::bookmarks::list_bookmark_folders,
            commands::bookmarks::create_bookmark_folder,
            commands::bookmarks::delete_bookmark_folder,
            commands::search::index_document_text,
            commands::search::search_document,
            commands::search::indexed_page_count,
            commands::search::search,
            commands::search::save_search,
            commands::search::list_saved_searches,
            commands::search::delete_saved_search,
            commands::search::record_search_history,
            commands::search::list_search_history,
            commands::search::clear_search_history,
            commands::tts::tts_open,
            commands::tts::tts_supply_pages,
            commands::tts::tts_play,
            commands::tts::tts_pause,
            commands::tts::tts_stop,
            commands::tts::tts_set_speed,
            commands::tts::tts_skip,
            commands::tts::tts_seek_utterance,
            commands::tts::tts_status,
            commands::tts::tts_is_following,
            commands::tts::tts_engine_info,
            commands::tts::tts_list_voices,
            commands::tts::tts_set_voice,
            commands::tts::tts_install_paradee,
            commands::tts::tts_speak_word,
            commands::tts::tts_cache_stats,
            commands::tts::tts_clear_cache,
            commands::insight::insight_summarize,
            commands::insight::insight_key_terms,
            commands::insight::insight_auto_chapters,
            commands::insight::insight_reading_level,
            commands::insight::insight_difficult_words,
            commands::insight::insight_auto_glossary,
            commands::insight::insight_suggest_highlights,
            commands::insight::insight_suggest_tags,
            commands::insight::insight_duplicate_paragraphs,
            commands::insight::insight_terminology_drift,
            commands::insight::insight_quiz,
            commands::export::export_merge_pdfs,
            commands::export::export_split_pdf,
            commands::export::export_extract_pages,
            commands::export::export_extract_text,
            commands::export::export_extract_fonts,
            commands::export::export_extract_embedded_files,
            commands::export::export_annotations_as,
            commands::export::export_annotations_to_file,
            commands::export::export_images_to_pdf,
            commands::notes::notes_create,
            commands::notes::notes_update,
            commands::notes::notes_get,
            commands::notes::notes_delete,
            commands::notes::notes_list,
            commands::notes::notes_backlinks,
            commands::notes::notes_outgoing_links,
            commands::notes::notes_graph,
            commands::notes::notes_daily,
            commands::notes::notes_templates,
            commands::notes::notes_export,
            commands::study::study_due_today,
            commands::study::study_streak,
            commands::study::study_heatmap,
            commands::study::study_weak_areas,
            commands::study::study_mastery_estimate,
            commands::study::study_record_session,
            commands::study::study_list_sessions,
            commands::study::study_set_goal,
            commands::study::study_goal_progress,
            commands::study::study_weekly_report,
            commands::study::study_export_data,
            commands::study::study_import_anki,
            commands::properties::document_properties,
            commands::properties::document_update_metadata,
            commands::properties::document_permissions,
            commands::properties::document_links,
            commands::properties::document_resolve_link,
            commands::properties::document_check_external_uri,
            commands::system::system_export_settings,
            commands::system::system_import_settings,
            commands::system::system_performance,
            commands::system::system_logs,
            commands::system::system_reset_preview,
            commands::system::system_factory_reset,
            commands::system::system_portable_mode,
            commands::system::system_set_portable_mode,
            commands::system::system_backup_now,
            commands::system::system_list_backups,
            commands::system::system_restore_backup,
            commands::system::system_pending_open,
            commands::system::system_resolve_uri,
            commands::system::system_maintenance,
            commands::system::system_crash_report,
            commands::system::system_ab_opt_out,
            commands::system::system_set_ab_opt_out,
            commands::library::library_list_collections,
            commands::library::library_create_collection,
            commands::library::library_rename_collection,
            commands::library::library_set_collection_colour,
            commands::library::library_set_collection_icon,
            commands::library::library_delete_collection,
            commands::library::library_list_tags,
            commands::library::library_create_tag,
            commands::library::library_rename_tag,
            commands::library::library_set_tag_colour,
            commands::library::library_delete_tag,
            commands::library::library_set_document_tags,
            commands::library::library_add_to_collection,
            commands::library::library_remove_from_collection,
            commands::library::library_move_to_collection,
            commands::library::library_set_rating,
            commands::library::library_set_read_status,
            commands::library::library_set_favorite,
            commands::library::library_pin_document,
            commands::library::library_hide_document,
            commands::library::library_trash_document,
            commands::library::library_restore_document,
            commands::library::library_purge_document,
            commands::library::library_list_trash,
            commands::library::library_find_duplicates,
            commands::library::library_merge_duplicates,
            commands::library::library_detect_missing_files,
            commands::library::library_extended_stats,
            commands::library::library_reading_streak,
            commands::library::library_reading_goals,
            commands::library::library_set_reading_goal,
            commands::library::library_storage_usage,
            commands::library::library_group_by_author,
            commands::library::library_group_by_series,
            commands::library::library_recent_documents,
            commands::library::library_continue_reading,
            commands::library::library_list_filtered,
            commands::library::library_batch_tag,
            commands::library::library_batch_delete,
            commands::search::search_run,
            commands::search::search_annotations_scope,
            commands::search::search_dictionary_history,
            commands::search::search_index_status,
            commands::search::search_rebuild_index,
            commands::search::search_exclude_path,
            commands::search::search_list_excluded,
            commands::search::search_duplicated_phrases,
            commands::search::search_cross_references,
            commands::recent::recent_list,
            commands::recent::recent_record_open,
            commands::recent::recent_clear,
            commands::tts::tts_read_selection,
            commands::tts::tts_export,
            commands::tts::tts_export_queue,
            commands::tts::tts_enqueue_export,
            commands::tts::tts_chapters,
            commands::tts::tts_history,
            commands::tts::tts_self_test,
            commands::tts::tts_pronunciation_rules,
            commands::tts::tts_add_pronunciation_rule,
            commands::tts::tts_remove_pronunciation_rule,
            commands::tts::tts_export_pronunciation_rules,
            commands::tts::tts_import_pronunciation_rules,
            commands::search::search_export_csv,
            commands::recent::recent_forget,
            commands::dictionary::dictionary_lookup,
            commands::dictionary::dictionary_list_packs,
            commands::dictionary::dictionary_record_lookup,
            commands::dictionary::dictionary_list_history,
            commands::dictionary::dictionary_match,
            commands::dictionary::dictionary_save_word,
            commands::dictionary::dictionary_list_saved_words,
            commands::dictionary::dictionary_delete_saved_word,
            commands::dictionary::dictionary_set_saved_word_starred,
            commands::dictionary::dictionary_set_saved_word_note,
            commands::dictionary::dictionary_list_decks,
            commands::dictionary::dictionary_create_deck,
            commands::dictionary::dictionary_delete_deck,
            commands::dictionary::dictionary_create_card,
            commands::dictionary::dictionary_list_cards,
            commands::dictionary::dictionary_due_cards,
            commands::dictionary::dictionary_review_card,
            commands::dictionary::dictionary_card_with_history,
            commands::dictionary::dictionary_set_card_suspended,
            commands::dictionary::dictionary_deck_stats,
            commands::dictionary::dictionary_export_anki,
            commands::dictionary::dictionary_import_anki,
            commands::dictionary::dictionary_make_card_from_word,
            commands::model_store::tts_voice_roster,
            commands::model_store::tts_install_model_variant,
            commands::model_store::tts_install_voices,
            commands::model_store::tts_remove_voices,
            commands::model_store::tts_cancel_voice_pack_download,
            commands::model_store::tts_voice_pack_storage,
            commands::library::library_batch_move,
            commands::analysis::analysis_related_concepts,
            commands::analysis::analysis_suggest_collections,
            commands::analysis::analysis_sentiment,
            commands::analysis::analysis_claims,
            commands::analysis::analysis_auto_index,
            commands::analysis::analysis_extract_citations,
            commands::analysis::analysis_convert_citations,
            commands::analysis::analysis_paper_checklist,
            commands::annotations::annotation_set_layer,
            commands::annotations::annotation_layers,
            commands::annotations::annotation_list_by_layer,
            commands::annotations::annotation_copy_to_page,
            commands::annotations::annotation_copy_to_document,
            commands::annotations::annotation_export_xfdf,
            commands::annotations::annotation_import_xfdf,
            commands::annotations::annotation_burn_in,
            commands::annotations::annotation_export_clean,
            commands::annotations::annotation_signatures,
            commands::annotations::annotation_save_signature,
            commands::annotations::annotation_delete_signature,
            commands::tts::tts_segment,
            commands::session::session_document_preferences,
            commands::session::session_save_document_preferences,
            commands::session::session_push_history,
            commands::session::session_history,
            commands::session::session_clear_history,
            commands::session::session_save,
            commands::session::session_load,
            commands::interop::interop_export_obsidian,
            commands::interop::interop_export_enex,
            commands::interop::interop_annotations_sheet,
            commands::interop::interop_import_text_pdf,
            commands::interop::interop_import_markdown_pdf,
            commands::interop::interop_parse_bibtex,
            commands::interop::interop_write_bibtex,
            commands::interop::interop_convert,
            commands::interop::interop_plugin_api,
            commands::studytools::studytools_templates,
            commands::studytools::studytools_generate_exercises,
            commands::studytools::studytools_grade,
            commands::studytools::studytools_focus_start,
            commands::studytools::studytools_focus_finish,
            commands::studytools::studytools_focus_log,
            commands::studytools::studytools_practice_exam,
            commands::studytools::studytools_literature_matrix,
            commands::studytools::studytools_study_plan,
            commands::studytools::studytools_quizlet_import,
            commands::studytools::studytools_calendar_ics,
            commands::studytools::studytools_shuffle,
            commands::organise::organise_rules,
            commands::organise::organise_set_rules,
            commands::organise::organise_apply_rules,
            commands::organise::organise_apply_effects,
            commands::organise::organise_templates,
            commands::organise::organise_set_templates,
            commands::organise::organise_render_filename,
            commands::organise::organise_series_order,
            commands::organise::organise_cache_status,
            commands::organise::organise_clear_cache,
            commands::organise::organise_integrity_check,
            commands::organise::organise_export_database,
            commands::organise::organise_backup_archive,
            commands::organise::organise_restore_archive,
            commands::organise::organise_browse_archive,
            commands::organise::organise_extract_archive,
            commands::organise::organise_link_documents,
            commands::organise::organise_related_documents,
            commands::organise::organise_document_note,
            commands::organise::organise_checksum,
            commands::organise::organise_enqueue_import,
            commands::organise::organise_import_progress,
            commands::organise::organise_print_document,
            commands::organise::organise_share_document,
            commands::system::system_save_update,
            commands::system::system_download_update,
            commands::system::system_install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Papyrus Reader");
}
