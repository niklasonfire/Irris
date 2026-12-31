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

// Bind the verified asset to the exact staged bytes, even for an Immich duplicate.
// Only the native upload path writes this evidence, after checking ownership.
pub(super) async fn confirm(
    app: &AppHandle,
    scope: &str,
    job: &str,
    path: &str,
    checksum: &str,
    asset: &str,
) -> Result<()> {
    let _guard = STAGING.lock().await;
    let folder = directory(&job_dir(app, scope, job)?, path)?;
    if receipt(&folder)?.1 != checksum {
        return Err(MISSING);
    }
    let bytes = serde_json::to_vec(&(checksum, asset)).map_err(|_| STORAGE)?;
    super::write_file_atomic(&folder.join(".confirmed"), &bytes).map_err(storage_error)
}

// Do not accept a subset of a job or any paths supplied as filesystem names.
async fn check_copies(
    scope: &str,
    job: &Path,
    copies: Vec<(String, String, String)>,
) -> Result<()> {
    let mut folders = std::collections::HashSet::new();
    for entry in fs::read_dir(job).map_err(storage_error)? {
        let entry = entry.map_err(storage_error)?;
        if !entry.file_type().map_err(storage_error)?.is_dir() {
            return Err(MISSING);
        }
        folders.insert(entry.path());
    }
    if copies.is_empty() || copies.len() != folders.len() {
        return Err(MISSING);
    }
    for (path, checksum, asset) in copies {
        let folder = directory(job, &path)?;
        if !folders.remove(&folder) || receipt(&folder)?.1 != checksum {
            return Err(MISSING);
        }
        let marker = folder.join(".confirmed");
        if marker.try_exists().map_err(storage_error)? {
            let bytes = fs::read(marker).map_err(storage_error)?;
            let verified: (String, String) = serde_json::from_slice(&bytes).map_err(|_| MISSING)?;
            if verified != (checksum, asset) {
                return Err(MISSING);
            }
        } else {
            // Jobs created before native confirmation receipts require proof from Immich.
            let online = super::super::connection(scope)?.ok_or("offline")?;
            super::super::save::verified_asset(&online.client, &asset, &checksum, &online.user_id)
                .await?;
            online.ensure_current(scope)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn mobile_immich_remove_copies(
    app: AppHandle,
    scope: String,
    job_id: String,
    copies: Vec<(String, String, String)>,
) -> Result<()> {
    let _guard = STAGING.lock().await;
    let job = job_dir(&app, &scope, &job_id)?;
    let pending = job.with_extension("removing");
    let owner = job.parent().ok_or(STORAGE)?;
    if job.try_exists().map_err(storage_error)? {
        if pending.try_exists().map_err(storage_error)?
            || fs::symlink_metadata(&job)
                .map_err(storage_error)?
                .is_symlink()
        {
            return Err(MISSING);
        }
        check_copies(&scope, &job, copies).await?;
        // Keep account changes out of the atomic commit. After a crash only
        // this renamed directory may be partially removed, never a live job.
        let session = super::super::ACTIVE.read().unwrap();
        if session
            .as_ref()
            .is_none_or(|current| current.scope != scope)
        {
            return Err("unauthorized");
        }
        fs::rename(&job, &pending).map_err(storage_error)?;
    }
    active_session(&scope)?;
    if pending.try_exists().map_err(storage_error)? {
        let directory = fs::File::open(owner).map_err(storage_error)?;
        directory.sync_all().map_err(storage_error)?;
        fs::remove_dir_all(&pending).map_err(storage_error)?;
        directory.sync_all().map_err(storage_error)?;
    }
    Ok(())
}
