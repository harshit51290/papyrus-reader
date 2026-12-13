//! Voice-pack commands — downloading the model and its voices (feature 266).
//!
//! Thin shells over [`crate::services::model_store`], exactly as the narration
//! commands are over `services::tts`. Three jobs and no more: reject a request
//! that names something the manifest does not have, delegate, and narrow the
//! error to the string the IPC bridge carries.
//!
//! # The two downloads are blocking work, so they are not run here
//!
//! A 92 MB model takes seconds to minutes. Running it inside an `async`
//! command would park a runtime worker for that whole time — legal, and what
//! `services::tts` does for a two-second synthesis, but the wrong trade at this
//! length. So the two install commands hand the work to
//! `tokio::task::spawn_blocking` and await the handle. The command body
//! therefore contains no `.await` **while holding a lock**: the cancel registry
//! is claimed inside the blocking task, not here, so no guard is alive across
//! the suspension point.

use tauri::{AppHandle, Emitter};

use crate::commands::CmdResult;
use crate::errors::message;
use crate::services::model_store::{self, InstallReport, RemoveReport, StorageUsage, VoiceRoster};
use crate::tts::model_store::Progress;

/// The event a running download emits.
pub const PROGRESS_EVENT: &str = "tts://voice-pack-progress";

/// Longest voice-id list one call may carry.
///
/// The full set is 55 and the largest voice is half a megabyte, so this is not a
/// practical limit — it is a bound on what one IPC payload may allocate.
const MAX_VOICE_IDS: usize = 64;

/// Every voice and model variant, with what is installed.
#[tauri::command]
pub fn tts_voice_roster() -> CmdResult<VoiceRoster> {
    model_store::roster().map_err(message)
}

/// Installs one quantisation of the Kokoro model.
///
/// An empty `variant_id` takes the manifest's recommendation for a CPU, which
/// is what the settings screen's primary button sends.
#[tauri::command]
pub async fn tts_install_model_variant(
    app: AppHandle,
    variant_id: String,
) -> CmdResult<InstallReport> {
    if variant_id.len() > 64 {
        return Err(message(crate::errors::AppError::InvalidArgument(
            "that is not a model variant name".into(),
        )));
    }
    // The closure is `'static + Send` because it outlives this call on a
    // blocking worker; it owns its `AppHandle` clone rather than borrowing one.
    let emit = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        model_store::install_variant(&variant_id, move |progress: Progress| {
            let _ = emit.emit(PROGRESS_EVENT, progress);
        })
    })
    .await;
    flatten(result).map_err(message)
}

/// Installs the named voice packs, and only those.
#[tauri::command]
pub async fn tts_install_voices(
    app: AppHandle,
    voice_ids: Vec<String>,
) -> CmdResult<InstallReport> {
    let ids = validate_voice_ids(&voice_ids)?;
    let emit = app.clone();
    let result = tokio::task::spawn_blocking(move || {
        model_store::install_voices(&ids, move |progress: Progress| {
            let _ = emit.emit(PROGRESS_EVENT, progress);
        })
    })
    .await;
    flatten(result).map_err(message)
}

/// Removes the named voice packs.
#[tauri::command]
pub fn tts_remove_voices(voice_ids: Vec<String>) -> CmdResult<RemoveReport> {
    let ids = validate_voice_ids(&voice_ids)?;
    model_store::remove_voices(&ids).map_err(message)
}

/// Stops the running download. `false` when nothing is running.
///
/// Deliberately not an error when there is nothing to stop: the button is
/// pressed, the download has just finished, and a failure would put an error
/// on screen for a request that was already satisfied.
#[tauri::command]
pub fn tts_cancel_voice_pack_download() -> CmdResult<bool> {
    Ok(model_store::cancel_download())
}

/// Bytes the voice pack is using.
#[tauri::command]
pub fn tts_voice_pack_storage() -> CmdResult<StorageUsage> {
    model_store::storage().map_err(message)
}

/// Rejects a list of ids that is empty, unbounded, or not plain pack names.
///
/// Every id becomes a filename, so this is a path-traversal boundary reached
/// from a string the frontend supplied. It is checked here rather than in the
/// service because the service's own check exists to catch a *manifest* that is
/// wrong, not a *caller* that is hostile — two different mistakes, and the
/// caller-facing one belongs at the edge.
fn validate_voice_ids(ids: &[String]) -> Result<Vec<String>, String> {
    if ids.is_empty() {
        return Err(message(crate::errors::AppError::InvalidArgument(
            "name at least one voice".into(),
        )));
    }
    if ids.len() > MAX_VOICE_IDS {
        return Err(message(crate::errors::AppError::InvalidArgument(format!(
            "at most {MAX_VOICE_IDS} voices per call"
        ))));
    }
    for id in ids {
        crate::tts::model_store::voice_pack_name(id).map_err(message)?;
    }
    Ok(ids.to_vec())
}

/// A panic inside the blocking task arrives as a join error, not an
/// `AppError`. Named rather than stringified at the call site so both install
/// commands read the same.
fn flatten(
    result: Result<Result<InstallReport, crate::errors::AppError>, tokio::task::JoinError>,
) -> Result<InstallReport, crate::errors::AppError> {
    result.map_err(|e| {
        crate::errors::AppError::Other(format!("the voice pack download stopped unexpectedly: {e}"))
    })?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_traversing_voice_id_never_reaches_the_service() {
        for bad in [
            "../../etc/passwd",
            "af_heart/../../x",
            "AF_Heart",
            "af heart",
            "",
        ] {
            assert!(
                validate_voice_ids(&[bad.to_string()]).is_err(),
                "{bad:?} must not survive to become a filename"
            );
        }
    }

    #[test]
    fn a_list_of_real_voice_ids_is_accepted() {
        let ids = vec!["af_heart".to_string(), "jf_alpha".to_string()];
        assert_eq!(validate_voice_ids(&ids).unwrap(), ids);
    }

    #[test]
    fn an_empty_list_is_refused_rather_than_installing_nothing_silently() {
        // A request for no voices is a bug in the caller, not a no-op: it means
        // the button was wired to nothing.
        let error = validate_voice_ids(&[]).unwrap_err();
        assert!(error.contains("at least one voice"), "got {error}");
    }

    #[test]
    fn an_unbounded_list_is_refused() {
        let ids: Vec<String> = (0..=MAX_VOICE_IDS).map(|i| format!("af_v{i}")).collect();
        let error = validate_voice_ids(&ids).unwrap_err();
        assert!(error.contains(&MAX_VOICE_IDS.to_string()), "got {error}");
    }

    #[test]
    fn an_error_from_the_download_reaches_the_ipc_boundary_unchanged() {
        // The blocking task hands back the service's own error, so the reader
        // sees the digest mismatch or the unreachable origin verbatim rather
        // than a wrapper that hides which one it was.
        let inner: Result<InstallReport, crate::errors::AppError> = Err(
            crate::errors::AppError::Tts("kokoro.onnx did not match its checksum".into()),
        );
        let error = flatten(Ok(inner)).unwrap_err().to_string();
        assert!(error.contains("did not match its checksum"), "got {error}");
    }
}
