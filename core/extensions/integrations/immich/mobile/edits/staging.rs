//! Durable, account-scoped originals for card transfers. Unlike a gallery import
//! or the transient selection cache, these survive restart and never enter Fotos.
use super::{
    AppHandle, Manager, Result, STORAGE, active_session, files, fs, is_supported_image_file,
};
use crate::platform::documents::Documents;
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;

static STAGING: Mutex<()> = Mutex::const_new(());
const MISSING: &str = "missing-copy";

fn storage_error(error: std::io::Error) -> &'static str {
    if error.kind() == std::io::ErrorKind::StorageFull {
        "no-space"
    } else {
        STORAGE
    }
}

pub(super) fn job_dir(app: &AppHandle, scope: &str, job: &str) -> Result<PathBuf> {
    // The configured offline account also has an active session.
    active_session(scope)?;
    let id = uuid::Uuid::parse_str(job).map_err(|_| "invalid")?;
    let owner = blake3::Hash::from_hex(scope).map_err(|_| "invalid")?;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| STORAGE)?
        .join("transfers")
        .join(owner.to_string())
        .join(id.to_string()))
}

fn directory(job: &Path, path: &str) -> Result<PathBuf> {
    if !path.starts_with("source:") {
        return Err("invalid");
    }
    Ok(job.join(blake3::hash(path.as_bytes()).to_string()))
}

fn receipt(folder: &Path) -> Result<(PathBuf, String)> {
    let bytes = fs::read(folder.join(".receipt")).map_err(|_| MISSING)?;
    let (name, checksum): (String, String) = serde_json::from_slice(&bytes).map_err(|_| MISSING)?;
    if Path::new(&name).file_name().and_then(|n| n.to_str()) != Some(name.as_str())
        || name.starts_with('.')
        || !is_supported_image_file(&name)
        || checksum.len() != 40
        || !checksum.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(MISSING);
    }
    Ok((folder.join(name), checksum))
}

pub(super) fn original(
    app: &AppHandle,
    scope: &str,
    job: &str,
    path: &str,
) -> Result<(PathBuf, String)> {
    receipt(&directory(&job_dir(app, scope, job)?, path)?)
}

async fn verify(folder: &Path, expected: Option<&str>) -> Result<String> {
    let (file, checksum) = receipt(folder)?;
    if expected.is_some_and(|expected| expected != checksum) {
        return Err(MISSING);
    }
    let digest = tauri::async_runtime::spawn_blocking(move || files::sha1_file(&file))
        .await
        .map_err(|_| STORAGE)?
        .map_err(|_| MISSING)?;
    if hex::encode(digest) != checksum {
        return Err(MISSING);
    }
    Ok(checksum)
}

#[tauri::command]
pub async fn mobile_immich_stage_original(
    app: AppHandle,
    scope: String,
    job_id: String,
    path: String,
    required: u64,
    checksum: Option<String>,
) -> Result<String> {
    // A previous WebView may still be copying. Only one invocation may own .partial.
    let _guard = STAGING.lock().await;
    let job = job_dir(&app, &scope, &job_id)?;
    let folder = directory(&job, &path)?;
    // A crash between publishing the directory and saving the queue is recoverable
    // even if the user has already removed the card.
    if let Ok(verified) = verify(&folder, None).await {
        if checksum
            .as_ref()
            .is_some_and(|expected| expected != &verified)
        {
            return Err(MISSING);
        }
        active_session(&scope)?;
        return Ok(verified);
    }
    let expected = checksum.or_else(|| receipt(&folder).ok().map(|(_, digest)| digest));
    fs::create_dir_all(&job).map_err(storage_error)?;
    let partial = job.join(".partial");
    if partial.exists() {
        fs::remove_dir_all(&partial).map_err(storage_error)?;
    }
    fs::create_dir(&partial).map_err(storage_error)?;
    let result = async {
        app.state::<Documents>()
            .stage_source(&path, &partial, required)
            .await
            .map_err(|error| {
                if error.contains("no-space") || error.contains("ENOSPC") {
                    "no-space"
                } else {
                    "source"
                }
            })?;
        let verified = verify(&partial, expected.as_deref()).await?;
        active_session(&scope)?;
        // Only a damaged copy can be here. Never replace it until its replacement
        // has passed both the provider revision and checksum checks.
        if folder.exists() {
            fs::remove_dir_all(&folder).map_err(storage_error)?;
        }
        fs::rename(&partial, &folder).map_err(storage_error)?;
        fs::File::open(&job)
            .and_then(|directory| directory.sync_all())
            .map_err(storage_error)?;
        Ok(verified)
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_dir_all(&partial);
    }
    result
}
