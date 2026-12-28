//! Safe local handling of a downloaded update asset.
//!
//! The network fetch happens in the webview, where the browser's TLS stack is
//! available. This service receives the bytes, refuses a bad file name or a
//! bad checksum, writes under the app's own data directory, and launches the
//! installer only on Windows. An APK cannot be installed silently by a webview
//! on Android: the phone owner confirms that install, and the app says so.

use std::path::Path;

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::errors::{AppError, AppResult};

/// Where downloaded assets are kept, inside the app's data directory.
pub const UPDATE_SUBDIR: &str = "updates";

/// The only place an update may be downloaded from: this repository's
/// published releases. Redirects to the asset host are fine — ureq
/// follows them — but the URL the app starts from is always this one.
pub const RELEASE_DOWNLOAD_PREFIX: &str =
    "https://github.com/harshit51290/papyrus-reader/releases/download/";

/// The largest update asset we will download. Setups are tens of
/// megabytes; anything past half a gigabyte is not an update.
pub const MAX_UPDATE_BYTES: u64 = 512 * 1024 * 1024;

/// The file name at the end of a release-asset URL, when it is a name we
/// would be willing to save under.
pub fn asset_name_from_url(url: &str) -> Option<String> {
    let name = url.rsplit('/').next()?;
    let name = name.split(['?', '#']).next()?;
    valid_asset_name(name).then(|| name.to_string())
}

/// Whether `url` is a download link on this repository's releases,
/// naming an installer-shaped file.
pub fn valid_download_url(url: &str) -> bool {
    url.starts_with(RELEASE_DOWNLOAD_PREFIX)
        && !url.split('/').any(|segment| segment == "..")
        && asset_name_from_url(url).is_some()
}

/// What a saved asset looks like to the frontend.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SavedUpdate {
    pub path: String,
    pub bytes: usize,
}

/// A file name we are willing to write: no separators, no traversal, a known
/// installer extension. A release asset name is untrusted input.
pub fn valid_asset_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 120 || name.chars().any(|c| matches!(c, '/' | '\\' | '\0')) {
        return false;
    }
    if name.starts_with('.') || name.contains("..") {
        return false;
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return false;
    }
    name.to_ascii_lowercase().ends_with(".msi")
        || name.to_ascii_lowercase().ends_with(".exe")
        || name.to_ascii_lowercase().ends_with(".apk")
}

/// Lowercase hex sha256 of a byte slice.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Verify and save an update asset under `data_dir/updates`.
///
/// A checksum is optional only for older manifests that did not publish one;
/// when it is present it must match exactly. Nothing outside the app's own
/// directory can be written, whatever the release manifest says.
pub fn save_update(
    data_dir: &Path,
    file_name: &str,
    bytes: &[u8],
    expected_sha256: Option<&str>,
) -> AppResult<SavedUpdate> {
    if !valid_asset_name(file_name) {
        return Err(AppError::InvalidArgument(format!(
            "{file_name:?} is not a safe release asset name"
        )));
    }
    let expected = expected_sha256.ok_or_else(|| {
        AppError::InvalidArgument(
            "a published sha256 checksum is required to save an update asset".to_string(),
        )
    })?;
    let expected = expected.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(AppError::InvalidArgument(
            "the release checksum is not a sha256 hex string".to_string(),
        ));
    }
    if sha256_hex(bytes) != expected {
        return Err(AppError::InvalidArgument(
            "the downloaded asset does not match its published checksum".to_string(),
        ));
    }
    let directory = data_dir.join(UPDATE_SUBDIR);
    std::fs::create_dir_all(&directory)?;
    let path = directory.join(file_name);
    std::fs::write(&path, bytes)?;
    Ok(SavedUpdate {
        path: path.to_string_lossy().into_owned(),
        bytes: bytes.len(),
    })
}

/// Launch a saved Windows installer strictly confined to `data_dir/updates`.
///
/// Other platforms return a clear refusal: a webview cannot install an APK on
/// Android, and a macOS installer needs a different workflow.
pub fn install_update_in(path: &str, data_dir: &Path) -> AppResult<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(AppError::InvalidArgument(
            "the saved update path is invalid".to_string(),
        ));
    }
    let file = Path::new(trimmed);
    if !file.is_file() {
        return Err(AppError::InvalidArgument(
            "the saved update asset no longer exists".to_string(),
        ));
    }
    let updates_dir = data_dir.join(UPDATE_SUBDIR);
    let canon_dir = updates_dir.canonicalize().map_err(|_| {
        AppError::InvalidArgument("the updates directory does not exist".to_string())
    })?;
    let canon_file = file.canonicalize().map_err(|_| {
        AppError::InvalidArgument("the saved update asset could not be resolved".to_string())
    })?;
    if !canon_file.starts_with(&canon_dir) {
        return Err(AppError::InvalidArgument(
            "only an update asset saved inside the app updates directory can be installed"
                .to_string(),
        ));
    }
    #[cfg(target_os = "windows")]
    {
        let name = canon_file
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("");
        let lower = name.to_ascii_lowercase();
        if !valid_asset_name(name) || !(lower.ends_with(".msi") || lower.ends_with(".exe")) {
            return Err(AppError::InvalidArgument(
                "only a saved Windows installer can be launched automatically".to_string(),
            ));
        }
        // An .msi must go through msiexec; a setup .exe (NSIS) takes /S.
        // Passing installer flags straight to an .msi does nothing.
        if lower.ends_with(".msi") {
            std::process::Command::new("msiexec")
                .args(["/i"])
                .arg(&canon_file)
                .args(["/quiet", "/norestart"])
                .spawn()?;
        } else {
            std::process::Command::new(&canon_file).arg("/S").spawn()?;
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = canon_file;
        Err(AppError::InvalidArgument(
            "automatic install is available on Windows; open the download page on this platform"
                .to_string(),
        ))
    }
}

/// Download a published update asset in Rust, verify its checksum, and
/// save it under the app's updates directory — ready to install.
///
/// Doing this here instead of in the webview keeps the bytes off the IPC
/// bridge entirely (a setup file is tens of megabytes) and sidesteps
/// browser CORS rules on the release download redirect.
pub fn download_update_in(
    url: &str,
    data_dir: &Path,
    expected_sha256: Option<&str>,
) -> AppResult<SavedUpdate> {
    if !valid_download_url(url) {
        return Err(AppError::InvalidArgument(
            "that download link is not one of this app's published releases".to_string(),
        ));
    }
    let file_name = asset_name_from_url(url).ok_or_else(|| {
        AppError::InvalidArgument("the download link does not name a setup file".to_string())
    })?;

    let config = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(600)))
        .http_status_as_error(false)
        .build();
    let agent = config.new_agent();
    let response = agent.get(url).call().map_err(|_| {
        AppError::Other(
            "The download could not start. Check your internet connection and try again."
                .to_string(),
        )
    })?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err(AppError::Other(format!(
            "The download failed (the server answered {status})."
        )));
    }

    use std::io::Read;
    let mut bytes = Vec::new();
    response
        .into_body()
        .into_reader()
        .take(MAX_UPDATE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| {
            AppError::Other("The download did not finish. Please try again.".to_string())
        })?;
    if bytes.len() as u64 > MAX_UPDATE_BYTES {
        return Err(AppError::Other(
            "That file is larger than an update should be, so it was not downloaded.".to_string(),
        ));
    }

    save_update(data_dir, &file_name, &bytes, expected_sha256)
}

/// Convenience wrapper using the active application data directory.
pub fn download_update(url: &str, expected_sha256: Option<&str>) -> AppResult<SavedUpdate> {
    download_update_in(
        url,
        &crate::services::system::resolve_data_dir(),
        expected_sha256,
    )
}

/// Convenience wrapper using the active application data directory.
pub fn install_update(path: &str) -> AppResult<()> {
    install_update_in(path, &crate::services::system::resolve_data_dir())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_dir(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("papyrus-updates-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn asset_names_accept_installers_and_refuse_traversal() {
        assert!(valid_asset_name("Papyrus-Reader-1.0.0.msi"));
        assert!(valid_asset_name("app_1.apk"));
        assert!(!valid_asset_name("../evil.msi"));
        assert!(!valid_asset_name("a/b.exe"));
        assert!(!valid_asset_name(".hidden"));
        assert!(!valid_asset_name("notes.txt"));
    }

    #[test]
    fn checksum_is_a_known_sha256_hex() {
        assert_eq!(
            sha256_hex(b"hello"),
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
    }

    #[test]
    fn saves_a_verified_asset_under_the_data_directory() {
        let dir = temp_dir("save");
        let bytes = b"installer bytes";
        let expected = sha256_hex(bytes);
        let saved = save_update(&dir, "app-1.msi", bytes, Some(&expected)).unwrap();
        assert!(saved.path.contains("updates"));
        assert_eq!(saved.bytes, bytes.len());
        assert_eq!(std::fs::read(&saved.path).unwrap(), bytes);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_a_checksum_mismatch_missing_checksum_and_unsafe_name() {
        let dir = temp_dir("refuse");
        assert!(save_update(&dir, "app.msi", b"x", Some(&"0".repeat(64))).is_err());
        assert!(save_update(&dir, "app.msi", b"x", None).is_err());
        assert!(save_update(&dir, "../app.msi", b"x", None).is_err());
        assert!(save_update(&dir, "app.msi", b"x", Some("nope")).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn download_urls_must_be_this_repos_releases() {
        let good = "https://github.com/harshit51290/papyrus-reader/releases/download/v0.3.0/papyrus-reader-v0.3.0-windows-x64-setup.exe";
        assert!(valid_download_url(good));
        assert_eq!(
            asset_name_from_url(good).as_deref(),
            Some("papyrus-reader-v0.3.0-windows-x64-setup.exe")
        );
        // Another repository, another host, a traversal name, a non-installer.
        assert!(!valid_download_url(
            "https://github.com/someone/else/releases/download/v1/app-setup.exe"
        ));
        assert!(!valid_download_url("https://example.com/app-setup.exe"));
        assert!(!valid_download_url(
            "http://github.com/harshit51290/papyrus-reader/releases/download/v1/app-setup.exe"
        ));
        assert!(!valid_download_url(
            "https://github.com/harshit51290/papyrus-reader/releases/download/v1/notes.txt"
        ));
        assert!(!valid_download_url(
            "https://github.com/harshit51290/papyrus-reader/releases/download/v1/../app-setup.exe"
        ));
    }

    #[test]
    fn refuses_to_launch_a_missing_or_outside_asset() {
        assert!(install_update("C:\\definitely\\missing\\app.msi").is_err());
        let dir = temp_dir("confine");
        std::fs::create_dir_all(dir.join(UPDATE_SUBDIR)).unwrap();
        let outside = dir.join("outside.msi");
        std::fs::write(&outside, b"x").unwrap();
        let err = install_update_in(outside.to_str().unwrap(), &dir).unwrap_err();
        assert!(err.to_string().contains("updates directory"), "{err}");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
